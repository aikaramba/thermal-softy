import { usb } from 'usb'
for (const d of usb.getDeviceList().filter((d) => d.deviceDescriptor.idVendor === 0x04b4)) {
  const dd = d.deviceDescriptor
  console.log(`== bus ${d.busNumber} port ${d.portNumbers?.join('.')} addr ${d.deviceAddress} ${dd.idVendor.toString(16)}:${dd.idProduct.toString(16)} class ${dd.bDeviceClass}/${dd.bDeviceSubClass} bcdDevice ${dd.bcdDevice.toString(16)}`)
  try {
    d.open()
    const g = (i: number) => new Promise<string>((r) => (i ? d.getStringDescriptor(i, (_e, s) => r(s ?? '')) : r('')))
    console.log('  strings:', await g(dd.iManufacturer), '|', await g(dd.iProduct), '|', await g(dd.iSerialNumber))
    for (const c of d.allConfigDescriptors) {
      console.log(`  config ${c.bConfigurationValue}: ${c.interfaces.length} interfaces, maxPower ${c.bMaxPower * 2}mA`)
      for (const alts of c.interfaces) for (const i of alts)
        console.log(`    if ${i.bInterfaceNumber} alt ${i.bAlternateSetting} class ${i.bInterfaceClass}/${i.bInterfaceSubClass}/${i.bInterfaceProtocol} eps: ${i.endpoints.map((e) => `${e.bEndpointAddress.toString(16)}(${['ctrl','iso','bulk','int'][e.bmAttributes & 3]} ${e.wMaxPacketSize})`).join(' ')}`)
    }
    d.close()
  } catch (e) { console.log('  open failed:', String(e)) }
}
process.exit(0)
