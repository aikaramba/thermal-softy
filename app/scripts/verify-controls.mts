/**
 * Hardware check of image / format / fps controls. For each control it runs the same
 * translated original handler the UI uses, records the camera's acknowledgement,
 * measures whether the picture (or frame rate) really changes, then restores it.
 *
 * Run: npx tsx --tsconfig tsconfig.node.json scripts/verify-controls.mts <deviceIndex> [out.json]
 * (UVC cameras need camera permission: run it from Terminal.app.)
 */
import { writeFileSync } from 'node:fs'
import { DeviceManager } from '../src/main/devices/manager'
import { SETTERS, EVENTS } from '../src/shared/handlers.generated'
import { PAGE_EVENTS, RECEIVERS, DERIVED } from '../src/shared/readback.generated'
import { COMMANDS as DEFS } from '../src/shared/protocol/commands.generated'
import { buildFromDef } from '../src/shared/protocol/packet'
import { applyStatusPage, emptyCoin } from '../src/renderer/src/state/cameraModel'
import type { HandlerCtx } from '../src/shared/handlerCtx'
import type { CommandDef, Reply } from '../src/shared/protocol/types'
import type { Frame } from '../src/shared/protocol/video'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const withTimeout = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, j) => setTimeout(() => j(new Error(`timeout: ${what}`)), ms))])
const mgr = new DeviceManager()
const devs = await mgr.list()
const info = devs[Number(process.argv[2] ?? 0)]
if (!info) throw new Error('no such device')
const cam = mgr.create(info)
await cam.open()
console.log(`camera: ${info.name}, ${cam.width}x${cam.height}, content ${cam.videoContent}`)

// ---------------------------------------------------------------- mini runtime (as in the renderer)
const state = new Map<string, any>()
const st = {
  get: (k: string) => {
    const d = DERIVED[k]
    return d ? Number(state.get(d.key)) === d.eq : state.get(k)
  },
  set: (k: string, v: any) => {
    const d = DERIVED[k]
    if (d) {
      if (v) state.set(d.key, d.eq)
    } else state.set(k, v)
  },
}
let coin = emptyCoin(info.kind === 'mars-usb' ? 'USB2' : 'USB3')
const hp: Record<string, any> = { curConnectMode: coin.connect }
let reading = false
let acks: number[] = []
cam.on('reply', (r: Reply) => {
  if (r.isAck) acks.push(r.raw[3])
})
const ctx: HandlerCtx = {
  st,
  get coin() {
    return coin
  },
  hp,
  async send(command) {
    if (reading) return
    const def = (DEFS as Record<string, CommandDef>)[command]
    if (!def) throw new Error(`unknown command ${command}`)
    const v: Record<string, number> = {}
    for (const p of def.params) if (hp[p.name] !== undefined) v[p.name] = Math.trunc(Number(hp[p.name]))
    sentLog.push(command)
    await (cam as any).send(buildFromDef(def, v))
  },
  sleep,
  async emit(ev, value) {
    const f = (EVENTS as any)[ev]
    if (f) await f(ctx, value)
  },
  request: () => ({}),
  getProp: (n) => st.get(n),
  async setProp(n, v) {
    const f = (SETTERS as any)[n]
    if (f && !active.has(n)) {
      active.add(n)
      try {
        await f(ctx, v)
      } finally {
        active.delete(n)
      }
    } else st.set(n, v)
  },
  async call() {
    return undefined
  },
  message: () => undefined,
  enable: () => undefined,
}
let sentLog: string[] = []
const active = new Set<string>()

async function readAll(): Promise<void> {
  reading = true
  for (const key of ['00.00', ...Object.keys(PAGE_EVENTS)]) {
    const [p, s] = key.split('.').map((x) => parseInt(x, 16))
    try {
      const r = await cam.query(p, s)
      if (key === '00.00') coin = applyStatusPage(coin, r.raw)
      for (const [ev, v] of PAGE_EVENTS[key]?.(r.raw) ?? []) {
        if ((EVENTS as any)[ev]) await (EVENTS as any)[ev](ctx, v)
        else if (RECEIVERS[ev]) for (const [k, f] of RECEIVERS[ev]) st.set(k, f(Number(v)))
        else st.set(ev.replace(/^Update/, ''), v)
      }
    } catch {
      /* page not supported */
    }
  }
  reading = false
}

// ---------------------------------------------------------------- measurement
let frames: Frame[] = []
cam.on('frame', (f: Frame) => frames.push(f))
async function capture(ms = 700): Promise<{ img: Float64Array; fps: number; n: number }> {
  await sleep(250) // let the change propagate
  frames = []
  const t0 = Date.now()
  await sleep(ms)
  const got = frames.slice()
  const n = got[0]?.data.length ?? 0
  const img = new Float64Array(n)
  for (const f of got) for (let i = 0; i < n; i++) img[i] += f.data[i] / got.length
  return { img, fps: (got.length * 1000) / (Date.now() - t0), n: got.length }
}
const diff = (a: Float64Array, b: Float64Array): number => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / Math.max(a.length, 1)
}

console.log('reading settings...')
await withTimeout(readAll(), 60000, 'readAll')
console.log(`model ${coin.CoinIndex} (${coin.CoinName || '?'}) ASIC2=${!!coin.IsASIC2} CoinFunc=${coin.CoinFunc}`)

// Noise floor: two captures with no change.
const b1 = await capture()
const b2 = await capture()
const noise = diff(b1.img, b2.img)
console.log(`baseline ${b1.fps.toFixed(1)} fps, noise floor ${noise.toFixed(2)}`)

type Test = { name: string; kind: 'prop' | 'cmd'; target: string; values?: (number | boolean)[]; restoreCmd?: string; fps?: boolean }
const tests: Test[] = [
  { name: 'Brightness', kind: 'prop', target: 'Brightness', values: [10, 90] },
  { name: 'Contrast', kind: 'prop', target: 'Contrast', values: [10, 200] },
  { name: 'Detail enhance', kind: 'prop', target: 'IDEDetailGain', values: [0, 255] },
  { name: 'Spatial denoise', kind: 'prop', target: 'Denoise2D', values: [0, 8] },
  { name: 'Temporal denoise', kind: 'prop', target: 'TimeDomainRemoveDenoise', values: [0, 8] },
  { name: 'Image mode (ASIC)', kind: 'prop', target: 'ImageMode_ASIC', values: [0, 2, 3] },
  { name: 'Image mode (FPGA)', kind: 'prop', target: 'ImageMode_FPGA', values: [0, 2, 3] },
  { name: 'AGC', kind: 'prop', target: 'Dimming', values: [0, 1, 2] },
  { name: 'Orientation', kind: 'prop', target: 'ImageFlipMode', values: [1, 2] },
  { name: 'Tone: cool', kind: 'cmd', target: 'CoolTone', restoreCmd: 'WarmTone' },
  { name: 'Tone: green-hot', kind: 'cmd', target: 'MidTone', restoreCmd: 'WarmTone' },
  { name: 'Camera palette', kind: 'cmd', target: 'Palette' },
  { name: 'Frame rate', kind: 'prop', target: 'FPS', values: [0, 1, 2, 3], fps: true },
]

const results: any[] = []
for (const t of tests) {
  const orig = t.kind === 'prop' ? st.get(t.target) : undefined
  const before = await capture()
  const r: any = { name: t.name, target: t.target, original: orig, trials: [] }
  const values = t.kind === 'cmd' ? (t.target === 'Palette' ? [9, 2] : [1]) : t.values!
  for (const v of values) {
    acks = []
    sentLog = []
    try {
      console.log(`  -> ${t.name} = ${v}`)
      if (t.kind === 'prop') await withTimeout(ctx.setProp(t.target, v), 8000, `${t.target}=${v}`)
      else {
        if (t.target === 'Palette') hp.PaletteType = v
        await withTimeout(ctx.send(t.target), 8000, t.target)
      }
    } catch (e) {
      r.trials.push({ value: v, error: String(e) })
      continue
    }
    const after = await capture(t.fps ? 1500 : 700)
    r.trials.push({ value: v, sent: [...sentLog], acks: [...acks], change: +(diff(before.img, after.img) / Math.max(noise, 0.01)).toFixed(1), fps: +after.fps.toFixed(1) })
  }
  // restore
  try {
    if (t.kind === 'prop' && orig !== undefined) await withTimeout(ctx.setProp(t.target, orig), 8000, 'restore')
    if (t.restoreCmd) await ctx.send(t.restoreCmd)
    if (t.target === 'Palette') {
      hp.PaletteType = 0
      await ctx.send('Palette')
    }
  } catch {
    /* ignore */
  }
  results.push(r)
  const best = Math.max(0, ...r.trials.map((x: any) => x.change ?? 0))
  console.log(
    `${t.name.padEnd(20)} orig=${String(orig).padEnd(6)} ` +
      r.trials.map((x: any) => (x.error ? `${x.value}:ERR` : `${x.value}:${x.acks.length ? 'ack' : 'no-ack'} Δ${x.change}x${t.fps ? ` ${x.fps}fps` : ''}`)).join('  ') +
      (best > 3 ? '  => WORKS' : '  => no visible effect'),
  )
}
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify({ camera: info.name, model: coin.CoinIndex, asic2: !!coin.IsASIC2, coinFunc: coin.CoinFunc, noise, results }, null, 1))
await cam.close()
process.exit(0)
