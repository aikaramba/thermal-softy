/** Switch a Mars-type camera to a content mode with a param line and look for a per-frame signature. */
import { usb, type InEndpoint } from 'usb'
import { buildRaw, buildQuery, toHex } from '../src/shared/protocol/packet.ts'
const [bus, mode, W, H] = process.argv.slice(2).map(Number)
const dev = usb.getDeviceList().find((d) => d.deviceDescriptor.idProduct === 0xf7f7 && d.busNumber === bus)!
dev.open()
if (!dev.interfaces?.length) await new Promise<void>((r, j) => dev.setConfiguration(1, (e) => (e ? j(e) : r())))
const i = dev.interface(0); i.claim()
const vid = i.endpoint(0x81) as InEndpoint, cin = i.endpoint(0x83) as InEndpoint, out = i.endpoint(0x02) as any
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const tx = (p: Uint8Array) => new Promise<void>((r) => out.transfer(Buffer.from(p), () => r()))
const rep: Buffer[] = []
cin.on('data', (b: Buffer) => rep.push(b)); cin.on('error', () => undefined); cin.startPoll(2, 512)
await tx(buildRaw(2, 1, 3, mode)); await sleep(600)
await tx(buildQuery(2, 1)); await sleep(400)
console.log('status:', rep.map((b) => toHex(new Uint8Array(b))).join(' | '))
const chunks: Buffer[] = []
vid.on('data', (b: Buffer) => chunks.push(Buffer.from(b))); vid.on('error', () => undefined)
vid.startPoll(4, 65536)
await sleep(2500)
await new Promise<void>((r) => vid.stopPoll(() => r()))
const data = Buffer.concat(chunks).subarray(2_000_000) // skip buffered old-mode data
const rows = H + 1, F = W * rows * 2
console.log(`collected ${data.length} bytes = ${(data.length / F).toFixed(2)} frames of ${W}x${rows}`)
// find a 32-byte window that repeats exactly every F bytes
let found = -1
for (let o = 0; o < F && found < 0; o += 2) {
  const a = data.subarray(o, o + 16)
  if (a.every((x, k) => k % 2 === 0 ? x === 0x80 : true) && new Set(a).size < 3) continue // skip flat image
  let ok = true
  for (let k = 1; k <= 3 && ok; k++) ok = data.subarray(o + k * F, o + k * F + 16).equals(a)
  if (ok) found = o
}
console.log('repeating 16-byte signature at offset', found, found >= 0 ? toHex(new Uint8Array(data.subarray(found, found + 48))) : '')
if (found >= 0) {
  const rowStart = found - (found % (W * 2))
  console.log('param row candidate starts at byte', rowStart, 'row', rowStart / (W * 2), ':', toHex(new Uint8Array(data.subarray(rowStart, rowStart + 64))))
}
// rows (of W pixels) whose chroma bytes are not all 0x80
const nonImage: number[] = []
for (let r = 0; r * W * 2 + W * 2 <= data.length && nonImage.length < 12; r++) {
  let bad = 0
  for (let k = 0; k < W * 2; k += 2) if (data[r * W * 2 + k] !== 0x80) bad++
  if (bad > W / 8) nonImage.push(r)
}
console.log('rows with non-0x80 chroma: ' + JSON.stringify(nonImage) + ' diffs: ' + JSON.stringify(nonImage.slice(1).map((v, k) => v - nonImage[k])))
if (nonImage.length) console.log('first such row:', toHex(new Uint8Array(data.subarray(nonImage[0] * W * 2, nonImage[0] * W * 2 + 64))))
// byte-level: runs of even (chroma) bytes != 0x80
const runs: [number, number][] = []
let start = -1
for (let k = 0; k < Math.min(data.length, 2_000_000); k += 2) {
  const bad = data[k] !== 0x80
  if (bad && start < 0) start = k
  if (!bad && start >= 0) {
    if (k - start > 64) runs.push([start, k - start])
    start = -1
  }
}
console.log('param runs [offset,len]: ' + JSON.stringify(runs.slice(0, 6)) + ' periods: ' + JSON.stringify(runs.slice(1, 6).map((r, i) => r[0] - runs[i][0])))
if (runs.length) console.log('param run head: ' + toHex(new Uint8Array(data.subarray(runs[0][0], runs[0][0] + 96))))
if (runs.length > 1) console.log('next run head: ' + toHex(new Uint8Array(data.subarray(runs[1][0], runs[1][0] + 96))))
if (runs.length > 1) {
  const R = W * 2, p0 = runs[0][0], period = runs[1][0] - p0
  const info: string[] = []
  for (let r = 0; r < period / R; r++) {
    const row = data.subarray(p0 + r * R, p0 + r * R + R)
    let sum = 0, cz = 0, u = new Set<number>()
    for (let k = 0; k < R; k += 2) { sum += row[k + 1]; if (row[k] !== 0x80) cz++; u.add(row[k + 1]) }
    if (r < 4 || r > period / R - 5) info.push(`r${r}: chromaNon80=${cz} meanY=${(sum / W).toFixed(0)} uniqY=${u.size} head=${toHex(new Uint8Array(row.subarray(0, 12)))}`)
  }
  console.log('LAYOUT\n' + info.join('\n'))
}
if (process.argv[7]) (await import('node:fs')).writeFileSync(process.argv[7], data)
await tx(buildRaw(2, 1, 3, Number(process.argv[6] ?? 0))) // restore
await sleep(300)
i.release(true, () => { dev.close(); process.exit(0) })
