import { app, BrowserWindow, ipcMain, systemPreferences } from 'electron'
import { join } from 'node:path'
import { CH, type CameraStatus, type DeviceInfo, type ReplyEvent } from '@shared/ipc'
import { buildCommand, buildFromDef, applyChecksum, toHex } from '@shared/protocol/packet'
import { COMMANDS, type CommandId } from '@shared/protocol/commands.generated'
import type { CommandDef, Reply } from '@shared/protocol/types'
import type { VideoContent } from '@shared/protocol/video'
import { DeviceManager } from './devices/manager'
import type { Camera } from './devices/camera'

let win: BrowserWindow | null = null
let camera: Camera | null = null
let status: CameraStatus = { device: null, state: 'closed' }
const devices = new DeviceManager()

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
    await systemPreferences.askForMediaAccess('camera').catch(() => false)
  }
  const c = devices.create(info)
  camera = c
  setStatus({ device: info, state: 'opening' })
  c.on('frame', (f) => send(CH.frame, f))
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

function registerIpc(): void {
  ipcMain.handle(CH.listDevices, () => devices.list())
  ipcMain.handle(CH.open, async (_e, id: string) => {
    const info = (await devices.list()).find((d) => d.id === id)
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

app.whenReady().then(() => {
  registerIpc()
  devices.on('changed', (d) => {
    send(CH.devices, d)
    // Close the session if its device was unplugged.
    if (camera && !d.some((x) => x.id === camera!.info.id)) void closeCamera()
  })
  devices.start()
  createWindow()
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('window-all-closed', () => {
  void closeCamera().finally(() => {
    devices.stop()
    if (process.platform !== 'darwin') app.quit()
  })
})
