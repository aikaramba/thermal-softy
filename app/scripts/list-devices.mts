import { DeviceManager } from '../src/main/devices/manager'
const d = await new DeviceManager().list()
d.forEach((x, i) => console.log(i, x.kind, x.name, x.serialPath ?? ''))
process.exit(0)
