import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import ffmpegStatic from 'ffmpeg-static'

/** Path to the bundled ffmpeg (unpacked from the asar archive in packaged builds). */
export function ffmpegPath(): string {
  const p = (ffmpegStatic as unknown as string) ?? 'ffmpeg'
  return p.replace('app.asar', 'app.asar.unpacked')
}

/** Names the thermal camera's UVC interface shows up under, per OS. */
const NAME_PATTERNS = [/InfraredCamera/i, /Video Control Interface/i, /Infrared/i]

function run(args: string[]): Promise<string> {
  return new Promise((resolve) =>
    execFile(ffmpegPath(), args, { timeout: 8000 }, (_err, stdout, stderr) => resolve(`${stdout}\n${stderr}`)),
  )
}

/** Build ffmpeg input arguments for the thermal camera's UVC stream on this OS. */
export async function findUvcInput(width: number, height: number): Promise<string[]> {
  const size = `${width}x${height}`
  switch (process.platform) {
    case 'darwin': {
      const out = await run(['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''])
      const video = out.split('audio devices')[0]
      const names = [...video.matchAll(/\[(\d+)\] (.+)$/gm)].map((m) => m[2].trim())
      const name = NAME_PATTERNS.map((re) => names.find((n) => re.test(n))).find(Boolean)
      if (!name) throw new Error(`thermal UVC camera not found among: ${names.join(', ')}`)
      return ['-f', 'avfoundation', '-framerate', '30', '-video_size', size, '-pixel_format', 'uyvy422', '-i', name]
    }
    case 'win32': {
      const out = await run(['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'])
      const names = [...out.matchAll(/"([^"]+)" \(video\)/g)].map((m) => m[1])
      const name = NAME_PATTERNS.map((re) => names.find((n) => re.test(n))).find(Boolean)
      if (!name) throw new Error(`thermal UVC camera not found among: ${names.join(', ')}`)
      return ['-f', 'dshow', '-video_size', size, '-pixel_format', 'yuyv422', '-i', `video=${name}`]
    }
    default: {
      // Linux: match the V4L2 device by its USB vendor/product id.
      const dev = readdirSync('/sys/class/video4linux').find((v) => {
        try {
          const base = `/sys/class/video4linux/${v}/device/..`
          const vid = readFileSync(`${base}/idVendor`, 'utf8').trim()
          const pid = readFileSync(`${base}/idProduct`, 'utf8').trim()
          return vid === '04b4' && pid === 'f8f8'
        } catch {
          return false
        }
      })
      if (!dev) throw new Error('thermal UVC camera not found under /sys/class/video4linux')
      return ['-f', 'v4l2', '-video_size', size, '-input_format', 'yuyv422', '-i', `/dev/${dev}`]
    }
  }
}
