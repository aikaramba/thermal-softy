import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { SerialPort } from 'serialport'
import { FrameAssembler } from '@shared/frameSync'
import { pixelKindOf, type PixelKind } from '@shared/protocol/video'
import type { DeviceInfo } from '@shared/ipc'
import { Camera } from './camera'
import { ffmpegPath, findUvcInput } from './ffmpeg'

/**
 * USB3-style camera (04b4:f8f8 "InfraredCamera"): standard UVC video plus a CDC
 * serial port for commands (115200 8N1). Video is read with ffmpeg on every OS
 * (AVFoundation / DirectShow / V4L2), which is what the original app did on
 * Windows too. Pixels are 2 bytes; the container says UYVY/YUYV but in Y16/TMP
 * modes each pair is one little-endian int16.
 */
export class UvcSerialCamera extends Camera {
  private port?: SerialPort
  private ffmpeg?: ChildProcessWithoutNullStreams
  private assembler: FrameAssembler
  private pending = new Uint8Array(0)
  private closing = false

  constructor(info: DeviceInfo) {
    super(info)
    this.assembler = new FrameAssembler(this.width, this.height, 'y16')
  }

  async open(): Promise<void> {
    if (!this.info.serialPath) throw new Error('no serial port found for this camera')
    this.port = new SerialPort({ path: this.info.serialPath, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' })
    await new Promise<void>((resolve, reject) => this.port!.once('open', resolve).once('error', reject))
    this.port.on('data', (b: Buffer) => this.handleCommandBytes(new Uint8Array(b)))

    await this.detectResolution()
    this.assembler = new FrameAssembler(this.width, this.height, 'y16')
    try {
      await this.readVideoContent()
    } catch (e) {
      this.emit('log', `could not read video content: ${(e as Error).message}`)
    }
    await this.startVideo(pixelKindOf(this.content))
  }

  private async startVideo(kind: PixelKind): Promise<void> {
    this.stopVideo()
    this.assembler.setKind(kind)
    this.pending = new Uint8Array(0)
    const input = await findUvcInput(this.width, this.height)
    this.emit('log', `ffmpeg ${input.join(' ')}`)
    const proc = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', ...input, '-f', 'rawvideo', '-'])
    this.ffmpeg = proc
    const fb = this.assembler.frameBytes
    // macOS blocks camera access silently (no error, no frames) when the app lacks
    // Camera permission, so report it instead of waiting forever.
    let gotData = false
    const watchdog = setTimeout(() => {
      if (gotData || this.closing || this.ffmpeg !== proc) return
      const hint =
        process.platform === 'darwin'
          ? 'No video from the camera. Allow camera access for Thermal Studio in System Settings > Privacy & Security > Camera, then reconnect.'
          : 'No video from the camera. Check that no other program is using it, then reconnect.'
      this.emit('error', new Error(hint))
    }, 6000)
    proc.on('exit', () => clearTimeout(watchdog))
    proc.stdout.on('data', (b: Buffer) => {
      gotData = true
      const merged = new Uint8Array(this.pending.length + b.length)
      merged.set(this.pending)
      merged.set(b, this.pending.length)
      let off = 0
      while (merged.length - off >= fb) {
        this.emit('frame', this.assembler.decode(merged.subarray(off, off + fb)))
        off += fb
      }
      this.pending = merged.slice(off)
    })
    proc.stderr.on('data', (b: Buffer) => this.emit('log', `ffmpeg: ${b.toString().trim()}`))
    proc.on('exit', (code) => {
      if (!this.closing && this.ffmpeg === proc) this.emit('error', new Error(`video stopped (ffmpeg exit ${code})`))
    })
  }

  private stopVideo(): void {
    const p = this.ffmpeg
    this.ffmpeg = undefined
    p?.kill('SIGKILL')
  }

  protected async write(pkt: Uint8Array): Promise<void> {
    const port = this.port
    if (!port) throw new Error('camera not open')
    await new Promise<void>((resolve, reject) => port.write(Buffer.from(pkt), (err) => (err ? reject(err) : port.drain(() => resolve()))))
  }

  protected async onContentChanged(kind: PixelKind): Promise<void> {
    // Pixel layout on the wire stays 2 bytes/pixel, so ffmpeg keeps running.
    this.assembler.setKind(kind)
  }

  async close(): Promise<void> {
    this.closing = true
    this.stopVideo()
    await new Promise<void>((resolve) => (this.port?.isOpen ? this.port.close(() => resolve()) : resolve()))
    this.emit('closed')
  }
}
