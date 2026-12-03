// Fail if a packaged app contains native binaries for another platform.
// Usage: node scripts/check-package.mjs <unpacked app resources dir> <win|mac>
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
const [dir, target] = process.argv.slice(2)
const bad = []
const walk = (d) => {
  for (const e of readdirSync(d)) {
    const p = join(d, e)
    if (statSync(p).isDirectory()) {
      // prebuilds/<platform>-<arch> folders are selected at runtime; only check loose binaries
      if (e === 'prebuilds') continue
      walk(p)
    } else if (p.endsWith('.node') || /ffmpeg(\.exe)?$/.test(p)) {
      const h = readFileSync(p).subarray(0, 4)
      const isPE = h[0] === 0x4d && h[1] === 0x5a
      const isMachO = [0xcafebabe, 0xfeedfacf, 0xcffaedfe, 0xbebafeca].includes(h.readUInt32BE(0))
      if ((target === 'win' && !isPE) || (target === 'mac' && !isMachO)) bad.push(p)
    }
  }
}
walk(dir)
if (bad.length) {
  console.error(`foreign binaries in ${target} package:\n  ` + bad.join('\n  '))
  process.exit(1)
}
console.log(`${target} package: native binaries OK`)
