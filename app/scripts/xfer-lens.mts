/** Request oversized bulk transfers and report their lengths (frame-aligned short packets?). */
import { usb, type InEndpoint } from 'usb'
const bus = Number(process.argv[2])
const dev = usb.getDeviceList().find((d) => d.deviceDescriptor.idVendor === 0x04b4 && d.deviceDescriptor.idProduct === 0xf7f7 && d.busNumber === bus)!
dev.open()
if (!dev.interfaces?.length) await new Promise<void>((r, j) => dev.setConfiguration(1, (e) => (e ? j(e) : r())))
const i = dev.interface(0); i.claim()
const ep = i.endpoint(0x81) as InEndpoint
const lens: number[] = []
const t0 = Date.now()
ep.on('data', (b: Buffer) => lens.push(b.length))
ep.on('error', (e: Error) => console.log('err', e.message))
ep.startPoll(2, Number(process.argv[3] ?? 1048576))
await new Promise((r) => setTimeout(r, 2000))
await new Promise<void>((r) => ep.stopPoll(() => r()))
const counts = new Map<number, number>()
for (const l of lens) counts.set(l, (counts.get(l) ?? 0) + 1)
console.log(`${lens.length} transfers in ${Date.now() - t0} ms; lengths:`, [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6))
i.release(true, () => { dev.close(); process.exit(0) })
