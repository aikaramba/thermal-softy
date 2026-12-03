import { app, BrowserWindow, dialog, ipcMain, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'
import { writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { RawRecorder } from './recording'
import { ffmpegPath } from './devices/ffmpeg'
import { join } from 'node:path'
import { CH, type CameraStatus, type DeviceInfo, type ReplyEvent } from '@shared/ipc'
import { buildCommand, buildFromDef, applyChecksum, toHex } from '@shared/protocol/packet'
import { COMMANDS, type CommandId } from '@shared/protocol/commands.generated'
import type { CommandDef, Reply } from '@shared/protocol/types'
import type { VideoContent } from '@shared/protocol/video'
import type { DeviceManager } from './devices/manager'
import type { Camera } from './devices/camera'

let win: BrowserWindow | null = null
let camera: Camera | null = null
let status: CameraStatus = { device: null, state: 'closed' }
let raw: RawRecorder | null = null
/**
 * Loaded at startup inside a try/catch: the USB/serial layer uses native modules, and if
 * one fails to load on a machine, the app should still open and say why instead of
 * dying with an exception before any window appears.
 */
let devices: DeviceManager | null = null
let devicesError: string | null = null
async function loadDevices(): Promise<void> {
  try {
    const { DeviceManager } = await import('./devices/manager')
    devices = new DeviceManager()
  } catch (e) {
    devicesError = `USB support could not be loaded on this computer: ${(e as Error).message}`
    console.error(devicesError)
  }
}
function requireDevices(): DeviceManager {
  if (!devices) throw new Error(devicesError ?? 'USB support not loaded')
  return devices
}

const send = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}
const setStatus = (s: CameraStatus): CameraStatus => {
  status = s
  send(CH.status, s)
  return s
}
const replyEvent = (r: Reply): ReplyEvent => ({ hex: toHex(r.raw), isAck: r.isAck, page: r.page, sub: r.sub, bytes: Array.from(r.raw) })

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Thermal Studio',
    // Window/taskbar icon on Windows and Linux (macOS uses the bundle icon).
    icon: join(__dirname, '../../build/icon.png'),
    backgroundColor: '#0c0d0f',
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarOverlay: { color: '#141518', symbolColor: '#c9ccd2', height: 40 } }),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true },
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

async function closeCamera(): Promise<void> {
  const c = camera
  camera = null
  if (c) {
    c.removeAllListeners()
    await c.close().catch(() => undefined)
  }
  setStatus({ device: null, state: 'closed' })
}

async function openCamera(info: DeviceInfo): Promise<CameraStatus> {
  await closeCamera()
  if (info.kind === 'uvc-serial' && process.platform === 'darwin') {
    // UVC video needs macOS Camera permission (the USB2 cameras do not).
    const granted = await systemPreferences.askForMediaAccess('camera').catch(() => false)
    if (!granted || systemPreferences.getMediaAccessStatus('camera') === 'denied') {
      return setStatus({
        device: info,
        state: 'error',
        error: 'Camera access is off for Thermal Studio. Turn it on in System Settings > Privacy & Security > Camera, then reconnect.',
      })
    }
  }
  const c = requireDevices().create(info)
  camera = c
  setStatus({ device: info, state: 'opening' })
  c.on('frame', (f) => {
    raw?.write(f)
    send(CH.frame, f)
  })
  c.on('reply', (r) => send(CH.reply, replyEvent(r)))
  c.on('log', (l) => {
    send(CH.log, l)
    // THERMAL_TRACE=1 mirrors protocol traffic to stdout for debugging
    if (process.env.THERMAL_TRACE) console.log(`[trace] ${l}`)
  })
  c.on('error', (e) => {
    send(CH.log, `error: ${e.message}`)
    setStatus({ ...status, state: 'error', error: e.message })
  })
  try {
    await c.open()
    return setStatus({ device: info, state: 'open', videoContent: c.videoContent })
  } catch (e) {
    camera = null
    await c.close().catch(() => undefined)
    return setStatus({ device: info, state: 'error', error: (e as Error).message })
  }
}

function requireCamera(): Camera {
  if (!camera) throw new Error('no camera open')
  return camera
}

async function askSavePath(defaultName: string, filterName: string, extensions: string[]): Promise<string | null> {
  const r = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: filterName, extensions }] })
  return r.canceled || !r.filePath ? null : r.filePath
}

function registerIpc(): void {
  ipcMain.handle(CH.saveFile, async (_e, data: Uint8Array, name: string, filterName: string, ext: string[]) => {
    const path = await askSavePath(name, filterName, ext)
    if (path) await writeFile(path, data)
    return path
  })
  ipcMain.handle(CH.rawStart, async (_e, maxFps?: number) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const path = await askSavePath(`thermal_${stamp}.thraw`, 'Raw thermal recording', ['thraw'])
    if (!path) return null
    raw = new RawRecorder(path, maxFps ?? 0)
    return path
  })
  ipcMain.handle(CH.rawStop, async () => {
    const r = raw
    raw = null
    if (!r) return null
    await r.close()
    return { path: r.path, frames: r.frames }
  })
  ipcMain.handle(CH.webmToMp4, async (_e, webm: Uint8Array, name: string) => {
    const path = await askSavePath(name, 'MP4 video', ['mp4'])
    if (!path) return null
    const dir = await mkdtemp(join(tmpdir(), 'thermal-'))
    const src = join(dir, 'in.webm')
    await writeFile(src, webm)
    await new Promise<void>((resolve, reject) =>
      execFile(ffmpegPath(), ['-y', '-i', src, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '18', '-movflags', '+faststart', path], (e) => (e ? reject(e) : resolve())),
    )
    await rm(dir, { recursive: true, force: true })
    return path
  })
  ipcMain.handle(CH.listDevices, () => (devices ? devices.list() : []))
  ipcMain.handle(CH.open, async (_e, id: string) => {
    const info = (await requireDevices().list()).find((d) => d.id === id)
    if (!info) throw new Error(`device ${id} not connected`)
    return openCamera(info)
  })
  ipcMain.handle(CH.close, () => closeCamera())
  ipcMain.handle(CH.sendCommand, async (_e, id: string, values?: Record<string, number>) => {
    const def = (COMMANDS as Record<string, CommandDef>)[id]
    if (!def) throw new Error(`unknown command ${id}`)
    const pkt = values ? buildFromDef(def, values) : buildCommand(id as CommandId)
    await requireCamera().send(pkt)
    return toHex(pkt)
  })
  ipcMain.handle(CH.sendRaw, async (_e, bytes: number[]) => {
    const pkt = applyChecksum(Uint8Array.from(bytes))
    await requireCamera().send(pkt)
    return toHex(pkt)
  })
  ipcMain.handle(CH.query, async (_e, page: number, sub: number) => replyEvent(await requireCamera().query(page, sub)))
  ipcMain.handle(CH.setVideoContent, async (_e, content: VideoContent) => {
    const c = requireCamera()
    setStatus({ ...status, state: 'switching' })
    try {
      const now = await c.setVideoContent(content)
      setStatus({ ...status, state: 'open', videoContent: now })
      return now
    } catch (e) {
      setStatus({ ...status, state: 'error', error: (e as Error).message })
      throw e
    }
  })
}

app.whenReady().then(async () => {
  registerIpc()
  await loadDevices()
  devices?.on('changed', (d) => {
    send(CH.devices, d)
    // Close the session if its device was unplugged.
    if (camera && !d.some((x) => x.id === camera!.info.id)) void closeCamera()
  })
  try {
    devices?.start()
  } catch (e) {
    devicesError = `USB monitoring failed: ${(e as Error).message}`
  }
  createWindow()
  if (devicesError) dialog.showErrorBox('Thermal Studio', devicesError)
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('window-all-closed', () => {
  void closeCamera().finally(() => {
    devices?.stop()
    if (process.platform !== 'darwin') app.quit()
  })
})
