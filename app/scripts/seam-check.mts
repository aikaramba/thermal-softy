/** Grab frames through the app's Mars driver and report horizontal/vertical seams. */
import { DeviceManager } from '../src/main/devices/manager'
import type { Frame } from '../src/shared/protocol/video'
const mgr = new DeviceManager()
const info = (await mgr.list()).find((d) => d.kind === 'mars-usb')!
const cam = mgr.create(info)
const frames: Frame[] = []
cam.on('frame', (f: Frame) => frames.push(f))
await cam.open()
await new Promise((r) => setTimeout(r, Number(process.argv[2] ?? 3000)))
await cam.close()
// seam score: strongest column/row discontinuity vs median, averaged over the last 20 frames
const score = (f: Frame) => {
  const { width: W, height: H, data: d } = f
  const col = new Float64Array(W), row = new Float64Array(H)
  for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) col[x] += Math.abs(d[y * W + x] - d[y * W + x - 1])
  for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) row[y] += Math.abs(d[y * W + x] - d[(y - 1) * W + x])
  const best = (a: Float64Array) => {
    const s = Array.from(a).slice(1).sort((p, q) => p - q), med = s[Math.floor(s.length / 2)] || 1
    let bi = 1
    for (let i = 1; i < a.length; i++) if (a[i] > a[bi]) bi = i
    return [bi, +(a[bi] / med).toFixed(1)]
  }
  return { col: best(col), row: best(row) }
}
const last = frames.slice(-20).map(score)
console.log(`${frames.length} frames ${frames[0]?.width}x${frames[0]?.height}; column seams:`, last.slice(-5).map((s) => s.col.join('@x')).join(' '), ' row seams:', last.slice(-5).map((s) => s.row.join('@x')).join(' '))
process.exit(0)
