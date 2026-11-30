import type { Frame } from '@shared/protocol/video'

export interface Stats {
  min: number
  max: number
  mean: number
  minIdx: number
  maxIdx: number
}

/** Value of a pixel in display units: °C for tmp frames, raw counts otherwise. */
export function valueAt(frame: Frame, idx: number): number {
  const v = frame.data[idx]
  return frame.kind === 'tmp' ? v / 10 : v
}

export function stats(frame: Frame): Stats {
  const d = frame.data
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let minIdx = 0
  let maxIdx = 0
  for (let i = 0; i < d.length; i++) {
    const v = d[i]
    sum += v
    if (v < min) {
      min = v
      minIdx = i
    }
    if (v > max) {
      max = v
      maxIdx = i
    }
  }
  const k = frame.kind === 'tmp' ? 0.1 : 1
  return { min: min * k, max: max * k, mean: (sum / d.length) * k, minIdx, maxIdx }
}

/**
 * Map a frame through a 256-entry RGB palette into RGBA pixels.
 * `range` is in display units; omit it for auto (min/max of the frame).
 */
export function colorize(frame: Frame, lut: Uint8Array, out: Uint8ClampedArray, range?: [number, number], s?: Stats): void {
  const d = frame.data
  const k = frame.kind === 'tmp' ? 0.1 : 1
  const st = s ?? stats(frame)
  const lo = (range ? range[0] : st.min) / k
  const hi = (range ? range[1] : st.max) / k
  const scale = 255 / Math.max(hi - lo, frame.kind === 'y8' ? 1 : 1e-6)
  for (let i = 0; i < d.length; i++) {
    let idx = ((d[i] - lo) * scale) | 0
    idx = idx < 0 ? 0 : idx > 255 ? 255 : idx
    const o = i * 4
    const p = idx * 3
    out[o] = lut[p]
    out[o + 1] = lut[p + 1]
    out[o + 2] = lut[p + 2]
    out[o + 3] = 255
  }
}
