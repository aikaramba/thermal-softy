/**
 * Hardware smoke test: opens the first connected camera with the app's own
 * driver code, checks frames arrive in the current mode and in temperature mode.
 * Run: npx tsx scripts/smoke.mts
 */
import { DeviceManager } from '../src/main/devices/manager'
import { VideoContent } from '../src/shared/protocol/video'
import type { Frame } from '../src/shared/protocol/video'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function collect(cam: { on: Function; off: Function }, ms: number): Promise<Frame[]> {
  const frames: Frame[] = []
  const h = (f: Frame) => frames.push(f)
  cam.on('frame', h)
  await wait(ms)
  cam.off('frame', h)
  return frames
}

function describe(frames: Frame[], label: string): void {
  const f = frames.at(-1)
  if (!f) return console.log(`${label}: NO FRAMES`)
  let min = Infinity, max = -Infinity
  for (const v of f.data) { if (v < min) min = v; if (v > max) max = v }
  const k = f.kind === 'tmp' ? 0.1 : 1
  console.log(`${label}: ${f.width}x${f.height}, ${frames.length} frames (${(frames.length / 2).toFixed(1)} fps), kind=${f.kind}, ` +
    `range ${(min * k).toFixed(1)}..${(max * k).toFixed(1)}${f.kind === 'tmp' ? ' °C' : ''}`)
}

const mgr = new DeviceManager()
const devs = await mgr.list()
console.log('devices:', devs)
if (!devs.length) process.exit(1)
const cam = mgr.create(devs[Number(process.argv[2] ?? 0)])
cam.on('log', (l: string) => /<<|>>/.test(l) || console.log('  log:', l))
cam.on('error', (e: Error) => console.log('  error:', e.message))
await cam.open()
console.log('video content after open:', cam.videoContent)
describe(await collect(cam, 2000), 'initial mode')
if (process.argv[3] !== 'switch') {
  await cam.close()
  process.exit(0)
}
console.log('set Y16 ->', await cam.setVideoContent(VideoContent.Y16))
await wait(300)
describe(await collect(cam, 2000), 'Y16 mode')
console.log('set TMP ->', await cam.setVideoContent(VideoContent.TMP))
await wait(300)
describe(await collect(cam, 2000), 'TMP mode')
console.log('set YUV ->', await cam.setVideoContent(VideoContent.YUV))
await wait(300)
describe(await collect(cam, 2000), 'YUV mode')
await cam.close()
process.exit(0)
