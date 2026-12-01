import { createWriteStream, type WriteStream } from 'node:fs'
import type { Frame } from '@shared/protocol/video'

/**
 * Raw recording: every camera frame exactly as received (before any display
 * processing), so recordings keep full 16-bit data / temperatures.
 *
 * File format ".thraw" (little-endian):
 *   header (32 bytes):
 *     0  char[4]  "THRW"
 *     4  u16      version = 1
 *     6  u16      width
 *     8  u16      height
 *    10  u8       pixel kind: 0 = y8 (8-bit luma), 1 = y16 (raw counts, int16), 2 = tmp (int16, 0.1 degC)
 *    11  u8       bytes per pixel (1 or 2)
 *    12  f64      start time, ms since Unix epoch
 *    20  12 bytes reserved (zero)
 *   then per frame:
 *     f64 timestamp (ms since Unix epoch), then width*height pixels
 * A frame with a different size/kind than the header starts a new header block.
 * Reader: reverse/tools/read_thraw.py
 */
const KIND_CODE = { y8: 0, y16: 1, tmp: 2 } as const

export class RawRecorder {
  private out: WriteStream
  private header: string | null = null
  private last = 0
  frames = 0

  /** @param maxFps decimate to at most this rate (0 = every camera frame). */
  constructor(
    readonly path: string,
    private readonly maxFps = 0,
  ) {
    this.out = createWriteStream(path)
  }

  write(f: Frame): void {
    if (this.maxFps > 0 && f.timestamp - this.last < 1000 / this.maxFps - 2) return
    this.last = f.timestamp
    const key = `${f.width}x${f.height}:${f.kind}`
    if (key !== this.header) {
      const h = Buffer.alloc(32)
      h.write('THRW', 0, 'ascii')
      h.writeUInt16LE(1, 4)
      h.writeUInt16LE(f.width, 6)
      h.writeUInt16LE(f.height, 8)
      h.writeUInt8(KIND_CODE[f.kind], 10)
      h.writeUInt8(f.kind === 'y8' ? 1 : 2, 11)
      h.writeDoubleLE(f.timestamp, 12)
      this.out.write(h)
      this.header = key
    }
    const ts = Buffer.alloc(8)
    ts.writeDoubleLE(f.timestamp, 0)
    this.out.write(ts)
    const d = f.data
    this.out.write(Buffer.from(d.buffer, d.byteOffset, d.byteLength))
    this.frames++
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.out.end(resolve))
  }
}
