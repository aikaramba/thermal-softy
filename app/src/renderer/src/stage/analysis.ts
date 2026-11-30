import type { Frame } from '@shared/protocol/video'

/** Measurement objects, in sensor pixel coordinates (original: AnalyseObject). */
export type Shape =
  | { id: number; kind: 'spot'; x: number; y: number }
  | { id: number; kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { id: number; kind: 'rect'; x1: number; y1: number; x2: number; y2: number }
  | { id: number; kind: 'circle'; cx: number; cy: number; r: number }

export type Tool = Shape['kind'] | null

export interface ShapeStats {
  max: number
  min: number
  avg: number
  maxAt: [number, number]
  minAt: [number, number]
}

const scale = (f: Frame): number => (f.kind === 'tmp' ? 0.1 : 1)

/** Pixels covered by a shape, as [x, y] pairs (clipped to the frame). */
function* pixels(s: Shape, w: number, h: number): Generator<[number, number]> {
  const inb = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h
  switch (s.kind) {
    case 'spot':
      if (inb(s.x, s.y)) yield [s.x, s.y]
      return
    case 'line': {
      const n = Math.max(Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1), 1)
      for (let i = 0; i <= n; i++) {
        const x = Math.round(s.x1 + ((s.x2 - s.x1) * i) / n)
        const y = Math.round(s.y1 + ((s.y2 - s.y1) * i) / n)
        if (inb(x, y)) yield [x, y]
      }
      return
    }
    case 'rect': {
      const [x0, x1] = [Math.min(s.x1, s.x2), Math.max(s.x1, s.x2)]
      const [y0, y1] = [Math.min(s.y1, s.y2), Math.max(s.y1, s.y2)]
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inb(x, y)) yield [x, y]
      return
    }
    case 'circle': {
      const r = Math.max(1, s.r)
      for (let y = Math.floor(s.cy - r); y <= Math.ceil(s.cy + r); y++)
        for (let x = Math.floor(s.cx - r); x <= Math.ceil(s.cx + r); x++)
          if ((x - s.cx) ** 2 + (y - s.cy) ** 2 <= r * r && inb(x, y)) yield [x, y]
    }
  }
}

export function shapeStats(s: Shape, f: Frame): ShapeStats | null {
  let max = -Infinity
  let min = Infinity
  let sum = 0
  let n = 0
  let maxAt: [number, number] = [0, 0]
  let minAt: [number, number] = [0, 0]
  for (const [x, y] of pixels(s, f.width, f.height)) {
    const v = f.data[y * f.width + x]
    sum += v
    n++
    if (v > max) {
      max = v
      maxAt = [x, y]
    }
    if (v < min) {
      min = v
      minAt = [x, y]
    }
  }
  if (!n) return null
  const k = scale(f)
  return { max: max * k, min: min * k, avg: (sum / n) * k, maxAt, minAt }
}

export function hitTest(s: Shape, x: number, y: number, tol: number): boolean {
  switch (s.kind) {
    case 'spot':
      return Math.hypot(s.x - x, s.y - y) <= tol * 2
    case 'line': {
      const dx = s.x2 - s.x1
      const dy = s.y2 - s.y1
      const t = Math.max(0, Math.min(1, ((x - s.x1) * dx + (y - s.y1) * dy) / (dx * dx + dy * dy || 1)))
      return Math.hypot(s.x1 + t * dx - x, s.y1 + t * dy - y) <= tol
    }
    case 'rect':
      return (
        x >= Math.min(s.x1, s.x2) - tol && x <= Math.max(s.x1, s.x2) + tol && y >= Math.min(s.y1, s.y2) - tol && y <= Math.max(s.y1, s.y2) + tol
      )
    case 'circle':
      return Math.hypot(s.cx - x, s.cy - y) <= s.r + tol
  }
}
