/** Measure the true frame period (rows) of a Mars-type stream by autocorrelation. */
import { usb, type InEndpoint } from 'usb'
const [bus, W] = process.argv.slice(2).map(Number)
const dev = usb.getDeviceList().find((d) => d.deviceDescriptor.idProduct === 0xf7f7 && d.busNumber === bus)!
dev.open()
if (!dev.interfaces?.length) await new Promise<void>((r, j) => dev.setConfiguration(1, (e) => (e ? j(e) : r())))
const i = dev.interface(0); i.claim()
const vid = i.endpoint(0x81) as InEndpoint
const chunks: Buffer[] = []
vid.on('data', (b: Buffer) => chunks.push(Buffer.from(b))); vid.on('error', () => undefined)
vid.startPoll(4, 65536)
await new Promise((r) => setTimeout(r, 2000))
await new Promise<void>((r) => vid.stopPoll(() => r()))
const d = Buffer.concat(chunks)
const n = Math.floor(d.length / 2), y = new Float64Array(n)
for (let k = 0; k < n; k++) y[k] = d[k * 2 + 1]
const mean = y.reduce((a, b) => a + b, 0) / n
let v = 0; for (const x of y) v += (x - mean) ** 2; v /= n
const corr = (lag: number) => { let s = 0, c = 0; for (let k = 0; k + lag < n; k += 3) { s += (y[k] - mean) * (y[k + lag] - mean); c++ } return s / c / v }
const res: string[] = []
let best = [0, -1]
for (let rows = 280; rows <= 300; rows++) { const c = corr(W * rows); res.push(`${rows}:${c.toFixed(3)}`); if (c > best[1]) best = [rows, c] }
console.log('chroma unique:', new Set(Array.from({ length: 5000 }, (_, k) => d[k * 2])).size, ' best period rows', best[0], best[1].toFixed(3))
console.log(res.join(' '))
i.release(true, () => { dev.close(); process.exit(0) })
