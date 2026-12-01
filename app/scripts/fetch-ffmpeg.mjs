// Download the ffmpeg binary for another platform next to the host one (used for cross builds).
// Usage: node scripts/fetch-ffmpeg.mjs win32 x64
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
const [platform, arch] = process.argv.slice(2)
const exe = new URL(`../node_modules/ffmpeg-static/ffmpeg${platform === 'win32' ? '.exe' : ''}`, import.meta.url)
if (existsSync(exe)) {
  console.log('ffmpeg for', platform, 'already present')
} else {
  execFileSync(process.execPath, ['node_modules/ffmpeg-static/install.js'], {
    stdio: 'inherit',
    env: { ...process.env, npm_config_platform: platform, npm_config_arch: arch },
  })
}
