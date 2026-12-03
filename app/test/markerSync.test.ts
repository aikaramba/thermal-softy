import { describe, expect, it } from 'vitest'
import { MarkerFrameAssembler, PARAM_MAGIC } from '@shared/markerSync'

/** Build a "+ param" stream like the cameras send: marker row, then H image rows of W pixels. */
function stream(frames: number, W: number, H: number): Uint8Array {
  const rowBytes = W * 2
  const per = rowBytes * (H + 1)
  const out = new Uint8Array(per * frames)
  for (let f = 0; f < frames; f++) {
    const base = f * per
    out.set(PARAM_MAGIC, base)
    for (let k = 4; k < rowBytes; k++) out[base + k] = (k * 7 + f) & 0xff // param payload
    for (let r = 0; r < H; r++)
      for (let x = 0; x < W; x++) {
        out[base + rowBytes * (r + 1) + x * 2] = 0x80
        out[base + rowBytes * (r + 1) + x * 2 + 1] = (r + f) & 0xff // luma encodes row + frame
      }
  }
  return out
}

describe('MarkerFrameAssembler', () => {
  it('locks onto the param-line marker and derives geometry (Mars: 384x289 per frame)', () => {
    const s = stream(6, 384, 288)
    const a = new MarkerFrameAssembler('y8')
    const frames = [] as ReturnType<typeof a.push>
    for (let o = 5000; o < s.length; o += 30001) frames.push(...a.push(s.subarray(o, o + 30001)))
    expect(a.geometry).toEqual([384, 288])
    expect(frames.length).toBe(4) // first partial frame dropped; a frame is emitted once the next marker is confirmed
    for (const f of frames) {
      expect([f.width, f.height]).toEqual([384, 288])
      expect(f.data[0]).toBe((f.data[384 * 5] - 5) & 0xff) // rows are in order: row 0 is the first image row
    }
  })

  it('handles the GSTIR layout (384 x 291 rows per frame)', () => {
    const a = new MarkerFrameAssembler('y8')
    const frames = a.push(stream(4, 384, 290))
    expect(a.geometry).toEqual([384, 290])
    expect(frames.length).toBe(3) // the last frame waits for the next marker
  })

  it('re-locks after lost bytes instead of drifting', () => {
    const s = stream(8, 256, 192)
    const lossy = new Uint8Array(s.length - 1000)
    const cut = 256 * 2 * 193 * 3 + 7000 // drop 1000 bytes inside frame 3
    lossy.set(s.subarray(0, cut))
    lossy.set(s.subarray(cut + 1000), cut)
    const a = new MarkerFrameAssembler('y8')
    const frames = a.push(lossy)
    // every emitted frame must be intact: rows consecutive within the frame
    for (const f of frames) for (let r = 1; r < f.height; r++) expect(f.data[r * f.width]).toBe((f.data[0] + r) & 0xff)
    expect(frames.length).toBeGreaterThanOrEqual(5)
  })
})
