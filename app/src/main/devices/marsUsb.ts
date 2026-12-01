import { usb, type Device, type InEndpoint, type OutEndpoint, type Interface } from 'usb'
import { FrameAssembler } from '@shared/frameSync'
import { buildRaw } from '@shared/protocol/packet'
import { pixelKindOf, type PixelKind, type VideoContent } from '@shared/protocol/video'
import type { DeviceInfo } from '@shared/ipc'
import { Camera } from './camera'

const EP_VIDEO = 0x81
const EP_CMD_OUT = 0x02
const EP_CMD_IN = 0x83
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * "Mars" USB2 camera (04b4:f7f7, older firmware 0525:a4a0): one vendor-specific
 * interface with bulk endpoints. Video streams continuously on 0x81 as raw
 * width x height x 2-byte frames without headers (resolution from the status
 * page: 256x192 on the original Mars, 384x288 on the GSTIR variant); commands go out on 0x02 and replies
 * come back on 0x83.
 *
 * Measured behaviour: changing the video content while a video read is pending
 * makes the firmware reboot (re-enumerates, back in its default mode after
 * ~8 s). With the video endpoint paused the switch is instant, but ~1 s of
 * frames in the old format are still buffered and must be dropped.
 *
 * macOS / Linux: works through libusb with no driver.
 * Windows: needs the WinUSB driver bound to the device (what Zadig did for the
 * original app); the installer is responsible for that.
 */
export class MarsUsbCamera extends Camera {
  private dev?: Device
  private iface?: Interface
  private videoIn?: InEndpoint
  private cmdIn?: InEndpoint
  private cmdOut?: OutEndpoint
  private assembler: FrameAssembler
  private lastFrameAt = 0
  private switching = false
  private dropUntil = 0

  constructor(info: DeviceInfo) {
    super(info)
    this.assembler = new FrameAssembler(this.width, this.height, 'y8')
  }

  async open(): Promise<void> {
    await this.connect()
    await this.detectResolution()
    this.assembler = new FrameAssembler(this.width, this.height, 'y8')
    try {
      await this.readVideoContent()
    } catch (e) {
      this.emit('log', `could not read video content: ${(e as Error).message}`)
    }
    this.assembler.setKind(pixelKindOf(this.content))
    this.startVideo()
  }

  /** Open the device and start listening for command replies. */
  private async connect(): Promise<void> {
    const dev = usb.getDeviceList().find((d) => deviceId(d) === this.info.id)
    if (!dev) throw new Error(`device ${this.info.id} not found`)
    this.dev = dev
    dev.open()
    // Some firmware (e.g. the GSTIR "chipup" variant) reports device class 0xFF, so no OS
    // driver selects a configuration and the interface does not exist until we do.
    if (!dev.interfaces?.length) {
      await new Promise<void>((resolve, reject) => dev.setConfiguration(1, (e) => (e ? reject(e) : resolve())))
    }
    const iface = dev.interface(0)
    if (process.platform === 'linux' && iface.isKernelDriverActive()) iface.detachKernelDriver()
    iface.claim()
    this.iface = iface
    this.videoIn = iface.endpoint(EP_VIDEO) as InEndpoint
    this.cmdIn = iface.endpoint(EP_CMD_IN) as InEndpoint
    this.cmdOut = iface.endpoint(EP_CMD_OUT) as OutEndpoint

    this.cmdIn.on('data', (b: Buffer) => this.handleCommandBytes(new Uint8Array(b)))
    this.cmdIn.on('error', (e: Error) => this.switching || this.emit('log', `cmd endpoint: ${e.message}`))
    this.cmdIn.startPoll(2, 512)
  }

  private startVideo(): void {
    const ep = this.videoIn
    if (!ep) return
    this.assembler.reset()
    ep.on('data', (b: Buffer) => {
      this.lastFrameAt = Date.now()
      if (this.lastFrameAt < this.dropUntil) return
      for (const f of this.assembler.push(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))) this.emit('frame', f)
    })
    ep.on('error', (e: Error) => this.switching || this.emit('error', e))
    ep.startPoll(4, this.assembler.frameBytes)
  }

  /** Stop transfers and release the device (keeps the Camera object usable). */
  private async disconnect(): Promise<void> {
    const stop = (ep?: InEndpoint): Promise<void> =>
      new Promise((resolve) => {
        if (!ep) return resolve()
        ep.removeAllListeners('data')
        if (!ep.pollActive) return resolve()
        const t = setTimeout(resolve, 1000) // stopPoll can hang if the device went away
        ep.stopPoll(() => {
          clearTimeout(t)
          resolve()
        })
      })
    await Promise.all([stop(this.videoIn), stop(this.cmdIn)])
    await new Promise<void>((resolve) => {
      if (!this.iface) return resolve()
      try {
        this.iface.release(true, () => resolve())
      } catch {
        resolve()
      }
    })
    try {
      this.dev?.close()
    } catch {
      /* already closed */
    }
    this.dev = this.iface = this.videoIn = this.cmdIn = this.cmdOut = undefined
  }

  protected override async applyVideoContent(content: VideoContent): Promise<VideoContent> {
    this.switching = true
    try {
      // Switching while a video read is pending makes the firmware reboot (and
      // come back in its default mode), so pause the video endpoint first.
      await this.stopVideo()
      await this.send(buildRaw(0x02, 0x01, 0x03, content))
      await sleep(400)
      const now = await this.readVideoContent().catch(() => content)
      this.assembler.setKind(pixelKindOf(now))
      // ~1 s of frames already buffered in the camera are still in the old format.
      this.dropUntil = Date.now() + 1500
      this.startVideo()
      await sleep(2500)
      if (this.lastFrameAt < Date.now() - 1500) await this.recover()
      return now
    } finally {
      this.switching = false
    }
  }

  /** Fallback when the camera stopped streaming: release and reopen until frames flow. */
  private async recover(): Promise<void> {
    this.emit('log', 'camera stopped streaming; reconnecting')
    await this.disconnect()
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      await sleep(1000)
      try {
        await this.connect()
        this.startVideo()
        const since = Date.now()
        await sleep(1500)
        if (this.lastFrameAt > since) return
      } catch (e) {
        this.emit('log', `reconnect: ${(e as Error).message}`)
      }
      await this.disconnect()
    }
    throw new Error('camera did not resume streaming')
  }

  private stopVideo(): Promise<void> {
    const ep = this.videoIn
    return new Promise((resolve) => {
      if (!ep) return resolve()
      ep.removeAllListeners('data')
      ep.removeAllListeners('error')
      if (!ep.pollActive) return resolve()
      const t = setTimeout(resolve, 1000)
      ep.stopPoll(() => {
        clearTimeout(t)
        resolve()
      })
    })
  }

  protected async write(pkt: Uint8Array): Promise<void> {
    const out = this.cmdOut
    if (!out) throw new Error('camera not open')
    await new Promise<void>((resolve, reject) => out.transfer(Buffer.from(pkt), (err) => (err ? reject(err) : resolve())))
  }

  protected async onContentChanged(kind: PixelKind): Promise<void> {
    if (this.assembler.frameBytes && pixelKindOf(this.content) !== kind) this.assembler.setKind(kind)
  }

  async close(): Promise<void> {
    await this.disconnect()
    this.emit('closed')
  }
}

export function deviceId(d: Device): string {
  return `usb:${d.busNumber}-${d.portNumbers?.join('.') ?? d.deviceAddress}`
}
