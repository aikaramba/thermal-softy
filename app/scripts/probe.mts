/** Probe a camera on the given USB bus: status/video pages, stream rate and frame size. */
import { usb, type InEndpoint } from 'usb'
import { buildQuery, toHex } from '../src/shared/protocol/packet.ts'
const bus = Number(process.argv[2] ?? 1)
const dev = usb.getDeviceList().find((d) => d.deviceDescriptor.idVendor === 0x04b4 && d.busNumber === bus)!
dev.open()
if (!dev.interfaces?.length) {
  console.log('device unconfigured -> selecting configuration 1')
  await new Promise<void>((r, j) => dev.setConfiguration(1, (e) => (e ? j(e) : r())))
}
const i = dev.interface(0); i.claim()
const vid = i.endpoint(0x81) as InEndpoint, cin = i.endpoint(0x83) as InEndpoint, out = i.endpoint(0x02) as any
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const replies: Buffer[] = []
cin.on('data', (b: Buffer) => replies.push(b)); cin.on('error', () => undefined); cin.startPoll(2, 512)
for (const [p, s] of [[0, 0], [2, 1], [2, 0], [1, 0]]) {
  replies.length = 0
  await new Promise<void>((r) => out.transfer(Buffer.from(buildQuery(p, s)), () => r()))
  await sleep(400)
  console.log(`query ${p}.${s}:`, replies.map((b) => toHex(new Uint8Array(b))).join(' | ') || '(no reply)')
}
const chunks: Buffer[] = []
let total = 0, sizes = new Map<number, number>()
vid.on('data', (b: Buffer) => { total += b.length; sizes.set(b.length, (sizes.get(b.length) ?? 0) + 1); if (chunks.length < 64) chunks.push(Buffer.from(b)) })
vid.on('error', (e: Error) => console.log('video error', e.message))
vid.startPoll(4, 65536)
await sleep(2000)
console.log(`video: ${(total / 2 / 1e6).toFixed(2)} MB/s, transfer sizes`, [...sizes.entries()].slice(0, 5))
const data = Buffer.concat(chunks)
const even = new Set<number>(), odd = new Set<number>()
for (let k = 0; k < Math.min(data.length, 200000); k += 2) { even.add(data[k]); odd.add(data[k + 1]) }
console.log(`byte lanes: even uniq ${even.size}, odd uniq ${odd.size}; first bytes ${toHex(new Uint8Array(data.subarray(0, 24)))}`)
// frame-size autocorrelation on 16-bit samples
const n = Math.floor(data.length / 2), v = new Float64Array(n)
for (let k = 0; k < n; k++) v[k] = data.readUInt16LE(k * 2)
const mean = v.reduce((a, b) => a + b, 0) / n; let varr = 0; for (const x of v) varr += (x - mean) ** 2; varr /= n
const corr = (lag: number) => { let s = 0, c = 0; for (let k = 0; k + lag < n; k += 7) { s += (v[k] - mean) * (v[k + lag] - mean); c++ } return s / c / varr }
const cands = [[256, 192], [384, 288], [640, 512], [320, 256], [160, 120], [256, 193], [384, 289], [640, 513], [1280, 1024]]
console.log('frame-size correlation:', cands.map(([w, h]) => `${w}x${h}=${corr(w * h).toFixed(3)}`).join(' '))
console.log('row-width correlation:', [160, 256, 320, 384, 512, 640].map((w) => `${w}=${corr(w).toFixed(3)}`).join(' '))
console.log(`estimated fps at 256x192x2: ${(total / 2 / (256 * 192 * 2)).toFixed(1)}, at 384x288x2: ${(total / 2 / (384 * 288 * 2)).toFixed(1)}, at 640x512x2: ${(total / 2 / (640 * 512 * 2)).toFixed(1)}`)
const { writeFileSync } = await import('node:fs')
writeFileSync(process.argv[3] ?? '/tmp/probe.bin', data)
await new Promise<void>((r) => vid.stopPoll(() => r())); await new Promise<void>((r) => cin.stopPoll(() => r()))
i.release(true, () => { dev.close(); process.exit(0) })
