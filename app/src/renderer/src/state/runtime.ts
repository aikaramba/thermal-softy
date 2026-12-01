import { COMMANDS as COMMAND_DEFS } from '@shared/protocol/commands.generated'
import { ACK_MESSAGES } from '@shared/protocol/tables.generated'
import type { CommandDef } from '@shared/protocol/types'
import { COMMANDS, EVENTS, GETS, GETTERS, METHODS, SETTERS } from '@shared/handlers.generated'
import { PAGE_EVENTS, RECEIVERS } from '@shared/readback.generated'
import type { HandlerArg, HandlerCtx } from '@shared/handlerCtx'
import type { CameraKind, ReplyEvent } from '@shared/ipc'
import * as S from './cameraState'
import { applyStatusPage, emptyCoin, type Coin } from './cameraModel'
import { push as log } from '../logStore'
import { SETTER_OVERRIDES } from './overrides'
import { applyAlgorithmReply } from '../screens/algorithm'

/**
 * Executes the translated original logic: setters, button commands, update
 * events and getters, against the live camera.
 */
let coin: Coin = emptyCoin()
const hp: Record<string, any> = {}
const exParam: Record<string, number> = {}
const mini212AExParam: Record<string, number> = {}
const disabled = new Set<string>()
const messageListeners = new Set<(text: string) => void>()
const activeSetters = new Set<string>()
async function runSetter(name: string, f: (c: HandlerCtx, v: any) => Promise<void>, value: any): Promise<void> {
  activeSetters.add(name)
  try {
    await f(ctx, value)
  } finally {
    activeSetters.delete(name)
  }
}
const ALL_SETTERS = { ...(SETTERS as Record<string, (c: HandlerCtx, v: any) => Promise<void>>), ...SETTER_OVERRIDES }
let connected = false
/**
 * >0 while applying a camera reply. Fix over the original: its receivers assign
 * properties through setters, so reading a page re-sent values to the camera
 * (e.g. the detector bias Idac_odd on every expert-page read). Reads never write here.
 */
let applyingReply = 0

const ctx: HandlerCtx = {
  st: { get: S.get, set: S.set },
  get coin() {
    return coin
  },
  hp,
  async send(command) {
    const def = (COMMAND_DEFS as Record<string, CommandDef>)[command]
    if (!def) {
      log(`unknown command ${command}`)
      return
    }
    if (!connected) return
    if (applyingReply > 0) {
      log(`(not sent while reading settings: ${command})`)
      return
    }
    const values: Record<string, number> = {}
    for (const p of def.params) {
      const v = hp[p.name]
      if (v !== undefined) values[p.name] = Math.trunc(Number(v))
    }
    await window.thermal.sendCommand(command, values)
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  async emit(event, value) {
    await dispatchEvent(event, value)
  },
  request(name, value) {
    if (name === 'GetExParam') return exParam
    if (name === 'GetMini212AExParam') return mini212AExParam
    const g = (GETS as Record<string, (c: HandlerCtx) => any>)[name]
    return g ? g(ctx) : value === undefined ? S.get(name.replace(/^Get/, '')) : undefined
  },
  getProp(name) {
    const g = (GETTERS as Record<string, (c: HandlerCtx) => any>)[name]
    if (!g) return S.get(name)
    try {
      return g({ ...ctx, st: S.scratch() })
    } catch {
      return S.get(name)
    }
  },
  async setProp(name, value) {
    const f = ALL_SETTERS[name]
    // Re-entrancy guard: the original has same-named properties in different view
    // models; a handler re-assigning its own property must store it, not re-run.
    if (f && !activeSetters.has(name)) await runSetter(name, f, value)
    else S.set(name, value)
  },
  async call(name, arg) {
    const f = (METHODS as Record<string, (c: HandlerCtx, a: HandlerArg) => Promise<any>>)[name]
    if (!f) {
      log(`not ported yet: ${name}()`)
      return undefined
    }
    return f(ctx, arg ?? {})
  },
  message(keyOrText) {
    messageListeners.forEach((f) => f(keyOrText))
  },
  enable(name, enabled) {
    if (enabled) disabled.delete(name)
    else disabled.add(name)
    S.set('__disabled', disabled.size + Math.random())
  },
}

/** Route an update event like NotifyCenter did: translated receivers, else simple mapping. */
async function dispatchEvent(event: string, value: any): Promise<void> {
  const f = (EVENTS as Record<string, (c: HandlerCtx, v: any) => Promise<void>>)[event]
  if (f) {
    try {
      await f(ctx, value)
    } catch (e) {
      log(`event ${event}: ${String(e)}`)
    }
    return
  }
  const recv = RECEIVERS[event]
  if (recv) for (const [key, fn] of recv) S.set(key, fn(Number(value)))
  else S.set(event.replace(/^Update/, ''), value)
}

// ------------------------------------------------------------------ replies
async function onReply(r: ReplyEvent): Promise<void> {
  applyingReply++
  try {
    await handleReply(r)
  } finally {
    applyingReply--
  }
}

async function handleReply(r: ReplyEvent): Promise<void> {
  const d = Uint8Array.from(r.bytes)
  if (r.isAck) {
    // original HomeViewModel.HandelEnsureCommand
    const code = d[3]
    const msg = ACK_MESSAGES[code]
    if (msg && code !== 64) ctx.message(msg)
    if (code >= 65 && code <= 71) await dispatchEvent('UpdateTempAdjust', code)
    return
  }
  if (r.page === undefined || r.sub === undefined) return
  if (r.page === 0 && r.sub === 0) coin = applyStatusPage(coin, d)
  const key = `${r.page.toString(16).padStart(2, '0')}.${r.sub.toString(16).padStart(2, '0')}`
  // original HandelVideoPage: sub-pages 05..0f feed the algorithm debug windows
  applyAlgorithmReply(key, d)
  const rule = PAGE_EVENTS[key]
  if (!rule) return
  for (const [ev, v] of rule(d)) await dispatchEvent(ev, v)
}
window.thermal.onReply((r) => void onReply(r))

// ------------------------------------------------------------------ public API
export const QUERY_PAGES: [number, number][] = [
  [0x00, 0x00], // status first: decides the camera model
  ...Object.keys(PAGE_EVENTS)
    .filter((k) => k !== '00.00')
    .map((k) => k.split('.').map((x) => parseInt(x, 16)) as [number, number]),
]

export async function onConnected(kind: CameraKind): Promise<void> {
  connected = true
  coin = emptyCoin(kind === 'mars-usb' ? 'USB2' : 'USB3')
  hp.curConnectMode = coin.connect
  S.clear()
  disabled.clear()
  await refreshAll()
}

export function onDisconnected(): void {
  connected = false
}

/** Query every settings page the original reads. */
export async function refreshAll(): Promise<void> {
  for (const [p, s] of QUERY_PAGES) {
    if (!connected) return
    await window.thermal.query(p, s).catch(() => undefined)
  }
  S.set('__refreshed', Date.now())
}

/** Current value of a bound property. */
export const valueOf = (prop: string): any => S.get(prop)

/** User changed a control bound to `prop`. Runs the original setter when there is one. */
export async function userSet(prop: string, value: any): Promise<boolean> {
  const f = ALL_SETTERS[prop]
  if (!f) {
    S.set(prop, value)
    return false
  }
  try {
    await runSetter(prop, f, value)
  } catch (e) {
    log(`${prop}: ${String(e)}`)
  }
  if (S.get(prop) === undefined) S.set(prop, value)
  return true
}

export const hasSetter = (prop?: string): boolean => !!prop && prop in ALL_SETTERS
export const hasCommand = (cmd?: string): boolean => !!cmd && cmd in COMMANDS

/** User pressed a button bound to a DelegateCommand. */
export async function userCommand(cmd: string, arg: HandlerArg): Promise<boolean> {
  const f = (COMMANDS as Record<string, (c: HandlerCtx, a: HandlerArg) => Promise<void>>)[cmd]
  if (!f) return false
  try {
    await f(ctx, arg)
  } catch (e) {
    log(`${cmd}: ${String(e)}`)
  }
  return true
}

/** Evaluate a visibility / enabled flag the way the original getter does. */
export function flag(name: string): boolean | undefined {
  const base = name.split('.')[0]
  const g = (GETTERS as Record<string, (c: HandlerCtx) => any>)[base]
  if (g) {
    try {
      const v = g({ ...ctx, st: S.scratch() })
      return v === undefined ? undefined : !!v
    } catch {
      return undefined
    }
  }
  if (base in coin) return !!coin[base]
  const v = S.get(base)
  return v === undefined ? undefined : !!v
}

export const isDisabled = (name?: string): boolean => !!name && disabled.has(name)
export const getCoin = (): Coin => coin

export function onMessage(f: (text: string) => void): () => void {
  messageListeners.add(f)
  return () => messageListeners.delete(f)
}
