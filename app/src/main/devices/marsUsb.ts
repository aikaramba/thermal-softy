import { usb, type Device, type InEndpoint, type OutEndpoint, type Interface } from 'usb'
import { FrameAssembler } from '@shared/frameSync'
import { MarkerFrameAssembler } from '@shared/markerSync'
import { buildRaw } from '@shared/protocol/packet'
import { pixelKindOf, VideoContent, type PixelKind } from '@shared/protocol/video'
import type { DeviceInfo } from '@shared/ipc'
import { Camera } from './camera'

const EP_VIDEO = 0x81
const EP_CMD_OUT = 0x02
const EP_CMD_IN = 0x83
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * USB2 cameras stream frames with no delimiter, but their "+ param" modes start every
 * frame with a parameter line beginning AA 55 38 00. We run the camera in the param
 * variant of the format the user picks and cut frames exactly at that marker
 * (TMP + param is rejected by the Mars, so temperature mode keeps data-based sync).
 */
const PARAM_VARIANT: Partial<Record<VideoContent, VideoContent>> = {
  [VideoContent.YUV]: VideoContent.YUV_PARAM,
  [VideoContent.Y16]: VideoContent.Y16_PARAM,
  [VideoContent.TMP]: VideoContent.TMP_PARAM,
}
const PARAM_MODES = new Set([1, 3, 5, 7, 9, 11])
/** Format shown to the user for what is on the wire (the param line is ours to strip). */
const baseOf = (wire: VideoContent): VideoContent => (PARAM_MODES.has(wire) ? ((wire - 1) as VideoContent) : wire)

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
  private marker = new MarkerFrameAssembler('y8')
  /** Mode actually set on the camera (may be the param variant of `content`). */
  private wire: VideoContent = VideoContent.YUV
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
    // Switch to the param variant before video starts (safe: no read pending).
    const want = PARAM_VARIANT[baseOf(this.wire)]
    if (want !== undefined && want !== this.wire) await this.setWire(want, baseOf(this.wire))
    this.setKinds()
    this.startVideo()
  }

  /** Camera reports the wire mode; the UI sees the format without the param line. */
  override async readVideoContent(): Promise<VideoContent> {
    const wire = await super.readVideoContent()
    this.wire = wire
    this.content = baseOf(wire)
    return this.content
  }

  private setKinds(): void {
    const kind = pixelKindOf(this.content)
    this.assembler.setKind(kind)
    this.marker = new MarkerFrameAssembler(kind)
  }

  /** Send a content mode (video must be paused) and fall back if the camera rejects it. */
  private async setWire(target: VideoContent, fallback: VideoContent): Promise<void> {
    await this.send(buildRaw(0x02, 0x01, 0x03, target))
    await sleep(400)
    await this.readVideoContent().catch(() => undefined)
    if (this.wire !== target && fallback !== this.wire) {
      this.emit('log', `camera rejected mode ${target}; using ${fallback}`)
      await this.send(buildRaw(0x02, 0x01, 0x03, fallback))
      await sleep(400)
      await this.readVideoContent().catch(() => undefined)
    }
    this.emit('log', `video mode on camera: ${this.wire}${PARAM_MODES.has(this.wire) ? ' (frame sync on param-line marker)' : ''}`)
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
      const chunk = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
      const frames = PARAM_MODES.has(this.wire) ? this.marker.push(chunk) : this.assembler.push(chunk)
      for (const f of frames) this.emit('frame', f)
    })
    ep.on('error', (e: Error) => this.switching || this.emit('error', e))
    ep.startPoll(4, PARAM_MODES.has(this.wire) ? 65536 : this.assembler.frameBytes)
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
      const target = PARAM_VARIANT[content] ?? content
      await this.setWire(target, content)
      this.setKinds()
      // ~1 s of frames already buffered in the camera are still in the old format.
      this.dropUntil = Date.now() + 1500
      this.startVideo()
      await sleep(2500)
      if (this.lastFrameAt < Date.now() - 1500) {
        await this.recover()
        // After a firmware reboot the camera is back in its default mode: apply ours again.
        await this.readVideoContent().catch(() => undefined)
        if (this.wire !== target) {
          await this.stopVideo()
          await this.setWire(target, content)
          this.setKinds()
          this.dropUntil = Date.now() + 1500
          this.startVideo()
        }
      }
      return this.content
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
