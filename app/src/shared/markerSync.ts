import type { Frame, PixelKind } from './protocol/video'

/** First bytes of the camera's parameter line ("+ param" video modes). */
export const PARAM_MAGIC = [0xaa, 0x55, 0x38, 0x00] as const

/** Stream widths the cameras use (ProtocolMap.ResolutionMap), most likely first. */
const WIDTHS = [384, 256, 640, 320, 360, 400, 160, 800, 1280, 120]

/**
 * Exact frame sync for USB2 ("Mars"-type) cameras in a "+ param" video mode.
 *
 * Measured on hardware: each frame starts with one parameter row whose first bytes
 * are AA 55 38 00, followed by the image rows (e.g. 384x289 rows per frame on the
 * Mars and 384x291 on the GSTIR 384 module). Frame period and width are derived from
 * the distance between two markers, so no geometry is assumed; every later frame is
 * checked for the marker and the stream re-locks if bytes were lost.
 */
export class MarkerFrameAssembler {
  private buf = new Uint8Array(0)
  private period = 0
  private width = 0
  private seq = 0

  constructor(private kind: PixelKind) {}

  setKind(kind: PixelKind): void {
    this.kind = kind
  }

  reset(): void {
    this.buf = new Uint8Array(0)
    this.period = 0
  }

  /** Frame geometry once locked: [width, image rows]. */
  get geometry(): [number, number] | null {
    return this.period ? [this.width, this.period / (this.width * 2) - 1] : null
  }

  push(chunk: Uint8Array): Frame[] {
    const merged = new Uint8Array(this.buf.length + chunk.length)
    merged.set(this.buf)
    merged.set(chunk, this.buf.length)
    this.buf = merged
    const out: Frame[] = []

    for (;;) {
      if (!this.period) {
        // Lock: find two consecutive markers and derive the frame layout.
        const a = this.find(0)
        if (a < 0) return this.trim(out)
        const b = this.find(a + 4)
        if (b < 0) {
          this.buf = this.buf.slice(a)
          return out
        }
        const p = b - a
        const w = WIDTHS.find((x) => p % (2 * x) === 0 && p / (2 * x) - 1 >= x * 0.5 && p / (2 * x) - 1 <= x)
        if (!w) {
          this.buf = this.buf.slice(b) // spurious marker inside image data; try again from b
          continue
        }
        this.period = p
        this.width = w
        this.buf = this.buf.slice(a)
      }
      // Emit a frame only when the next frame's marker sits exactly one period later:
      // a frame that lost bytes in transit is dropped instead of shown torn.
      if (this.buf.length < this.period + 4) return out
      if (!this.isMarker(0) || !this.isMarker(this.period)) {
        const next = this.find(2)
        if (next < 0) {
          this.period = 0
          return this.trim(out)
        }
        this.buf = this.buf.slice(next)
        if (this.buf.length >= this.period + 4 && !this.isMarker(this.period)) this.period = 0 // layout changed: re-lock
        continue
      }
      const rowBytes = this.width * 2
      out.push(this.decode(this.buf.subarray(rowBytes, this.period), this.width, this.period / rowBytes - 1))
      this.buf = this.buf.slice(this.period)
    }
  }

  private isMarker(i: number): boolean {
    return PARAM_MAGIC.every((v, k) => this.buf[i + k] === v)
  }

  private find(from: number): number {
    for (let i = from; i + 4 <= this.buf.length; i += 2) if (this.isMarker(i)) return i
    return -1
  }

  /** Keep a short tail so a marker split across chunks is still found. */
  private trim(out: Frame[]): Frame[] {
    if (this.buf.length > 8) this.buf = this.buf.slice(this.buf.length - 8 - (this.buf.length % 2))
    return out
  }

  private decode(bytes: Uint8Array, width: number, height: number): Frame {
    const n = width * height
    let data: Uint8Array | Int16Array
    if (this.kind === 'y8') {
      data = new Uint8Array(n)
      for (let i = 0; i < n; i++) data[i] = bytes[i * 2 + 1]
    } else {
      data = new Int16Array(n)
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let i = 0; i < n; i++) data[i] = dv.getInt16(i * 2, true)
    }
    return { width, height, kind: this.kind, data, seq: this.seq++, timestamp: Date.now() }
  }
}
