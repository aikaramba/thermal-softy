import type { Frame, PixelKind } from './protocol/video'

/**
 * Reassembles frames from a raw, header-less byte stream (the Mars USB2 camera
 * streams back-to-back frames on a bulk endpoint with no delimiter).
 *
 * Alignment is found by looking for the row boundary with the largest
 * discontinuity, which repeats every frame (bottom row of frame N vs top row of
 * frame N+1). It re-checks periodically and re-syncs only when a different
 * boundary wins several checks in a row, so ordinary scene edges don't cause jumps.
 *
 * Every pixel is 2 bytes on the wire. For y8 (YUV) content the luma is the odd byte.
 */
export class FrameAssembler {
  private buf: Uint8Array = new Uint8Array(0)
  private synced = false
  private seq = 0
  private sinceCheck = 0
  private pendingOffset: number | null = null
  private pendingVotes = 0

  constructor(
    readonly width: number,
    readonly height: number,
    private kind: PixelKind,
    private readonly opts: { recheckEvery?: number; votesToResync?: number; minRatio?: number } = {},
  ) {}

  get frameBytes(): number {
    return this.width * this.height * 2
  }

  setKind(kind: PixelKind): void {
    this.kind = kind
    this.reset()
  }

  reset(): void {
    this.buf = new Uint8Array(0)
    this.synced = false
    this.pendingOffset = null
    this.pendingVotes = 0
  }

  push(chunk: Uint8Array): Frame[] {
    this.append(chunk)
    const fb = this.frameBytes
    const out: Frame[] = []

    if (!this.synced) {
      if (this.buf.length < fb * 2) return out
      const off = this.findBoundaryRow(this.buf.subarray(0, fb * 2))
      // If no clear boundary (uniform scene), fall back to the transfer alignment.
      this.drop((off ?? 0) * this.width * 2)
      this.synced = true
    }

    while (this.buf.length >= fb) {
      // Periodic re-check while we still hold two frames of data.
      if (++this.sinceCheck >= (this.opts.recheckEvery ?? 25) && this.buf.length >= fb * 2) {
        this.sinceCheck = 0
        const off = this.findBoundaryRow(this.buf.subarray(0, fb * 2))
        if (off !== null && off !== 0) {
          if (off === this.pendingOffset) this.pendingVotes++
          else {
            this.pendingOffset = off
            this.pendingVotes = 1
          }
          if (this.pendingVotes >= (this.opts.votesToResync ?? 3)) {
            this.drop(off * this.width * 2)
            this.pendingOffset = null
            this.pendingVotes = 0
            continue
          }
        } else {
          this.pendingOffset = null
          this.pendingVotes = 0
        }
      }
      out.push(this.decode(this.buf.subarray(0, fb)))
      this.drop(fb)
    }
    return out
  }

  /** Decode one aligned frame's bytes into pixels. */
  decode(bytes: Uint8Array): Frame {
    const n = this.width * this.height
    let data: Uint8Array | Int16Array
    if (this.kind === 'y8') {
      data = new Uint8Array(n)
      for (let i = 0; i < n; i++) data[i] = bytes[i * 2 + 1]
    } else {
      data = new Int16Array(n)
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let i = 0; i < n; i++) data[i] = dv.getInt16(i * 2, true)
    }
    return { width: this.width, height: this.height, kind: this.kind, data, seq: this.seq++, timestamp: Date.now() }
  }

  /**
   * Given two frames' worth of bytes, return the row (0..height-1) where a new
   * frame starts, or null if no boundary stands out.
   */
  findBoundaryRow(bytes: Uint8Array): number | null {
    const W = this.width
    const H = this.height
    const rows = Math.floor(bytes.length / (W * 2))
    const px = (r: number, c: number): number =>
      this.kind === 'y8'
        ? bytes[(r * W + c) * 2 + 1]
        : (bytes[(r * W + c) * 2] | (bytes[(r * W + c) * 2 + 1] << 8)) << 16 >> 16
    const jump = new Float64Array(rows)
    for (let r = 1; r < rows; r++) {
      let s = 0
      for (let c = 0; c < W; c++) s += Math.abs(px(r, c) - px(r - 1, c))
      jump[r] = s / W
    }
    // Fold by frame period: a true boundary shows up in both frames.
    const score = new Float64Array(H)
    for (let r = 1; r < rows; r++) score[r % H] += jump[r]
    const sorted = Array.from(score).sort((a, b) => a - b)
    const median = sorted[Math.floor(H / 2)] || 1e-9
    let best = 0
    for (let r = 1; r < H; r++) if (score[r] > score[best]) best = r
    return score[best] / median >= (this.opts.minRatio ?? 6) ? best : null
  }

  private append(chunk: Uint8Array): void {
    const merged = new Uint8Array(this.buf.length + chunk.length)
    merged.set(this.buf)
    merged.set(chunk, this.buf.length)
    this.buf = merged
  }

  private drop(n: number): void {
    this.buf = this.buf.slice(n)
  }
}
