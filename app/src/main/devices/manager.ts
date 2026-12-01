import { EventEmitter } from 'node:events'
import { usb } from 'usb'
import { SerialPort } from 'serialport'
import type { DeviceInfo } from '@shared/ipc'
import { deviceId, MarsUsbCamera } from './marsUsb'
import { UvcSerialCamera } from './uvcSerial'
import type { Camera } from './camera'

/** Known camera USB ids and the transport that drives each. */
const KNOWN = [
  { vid: 0x04b4, pid: 0xf8f8, kind: 'uvc-serial', name: 'Infrared Camera (UVC + serial)' },
  { vid: 0x04b4, pid: 0xf7f7, kind: 'mars-usb', name: 'Mars (USB2)' },
  { vid: 0x0525, pid: 0xa4a0, kind: 'mars-usb', name: 'Mars (USB2, legacy id)' },
] as const

/** Finds supported cameras and reports hot-plug changes. */
export class DeviceManager extends EventEmitter<{ changed: [DeviceInfo[]] }> {
  private timer?: NodeJS.Timeout

  start(): void {
    const refresh = (): void => void this.list().then((d) => this.emit('changed', d))
    usb.on('attach', () => setTimeout(refresh, 800))
    usb.on('detach', refresh)
    // Serial ports appear a little after the USB device; poll lightly as a fallback.
    this.timer = setInterval(refresh, 5000)
  }

  stop(): void {
    clearInterval(this.timer)
    usb.removeAllListeners('attach')
    usb.removeAllListeners('detach')
  }

  async list(): Promise<DeviceInfo[]> {
    const ports = await SerialPort.list().catch(() => [])
    const out: DeviceInfo[] = []
    for (const d of usb.getDeviceList()) {
      const { idVendor, idProduct } = d.deviceDescriptor
      const k = KNOWN.find((x) => x.vid === idVendor && x.pid === idProduct)
      if (!k) continue
      const hex = (n: number): string => n.toString(16).padStart(4, '0')
      const serial = ports.find(
        (p) => p.vendorId?.toLowerCase() === hex(idVendor) && p.productId?.toLowerCase() === hex(idProduct),
      )
      const same = usb.getDeviceList().filter((x) => x.deviceDescriptor.idVendor === idVendor && x.deviceDescriptor.idProduct === idProduct)
      out.push({
        id: deviceId(d),
        kind: k.kind,
        // Different models share the same USB id; tell them apart by firmware version / port.
        name: same.length > 1 ? `${k.name} · fw ${(d.deviceDescriptor.bcdDevice >> 8).toString(16)}.${(d.deviceDescriptor.bcdDevice & 0xff).toString(16).padStart(2, '0')} · USB ${d.busNumber}-${d.portNumbers?.join('.') ?? ''}` : k.name,
        vendorId: idVendor,
        productId: idProduct,
        serialPath: k.kind === 'uvc-serial' ? serial?.path : undefined,
      })
    }
    return out
  }

  create(info: DeviceInfo): Camera {
    return info.kind === 'mars-usb' ? new MarsUsbCamera(info) : new UvcSerialCamera(info)
  }
}
