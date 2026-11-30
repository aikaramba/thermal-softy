import {
  ALGO_EXPORT_LAYOUT,
  ALGO_EXPORT_QUERIES,
  ALGO_IMPORT_ACTIONS,
  ALGO_IMPORT_PACK,
  ALGO_IMPORT_TAGS,
  ALGO_PACK,
  ALGO_READBACK,
} from '@shared/algorithm.generated'
import { COMMANDS } from '@shared/protocol/commands.generated'
import type { CommandDef } from '@shared/protocol/types'
import * as S from '../state/cameraState'

/**
 * Behaviour of the original "ASIC2.0 algorithm debug" windows: per-field writes,
 * grouped/packed Set buttons, tab queries, and parameter file import/export in
 * the original's text format (so files are interchangeable with the Windows app).
 */
const DEFS = COMMANDS as Record<string, CommandDef>
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
export const key = (field: string): string => `alg.${field}`
export const value = (field: string): number | boolean | undefined => S.get(key(field))
export const setLocal = (field: string, v: number | boolean): void => S.set(key(field), v)

/** Send one algorithm field: its command carries the value in its only parameter. */
export async function sendField(command: string, v: number): Promise<string> {
  const def = DEFS[command]
  if (!def) throw new Error(`no command ${command}`)
  const param = def.params[0]?.name
  return window.thermal.sendCommand(command, param ? { [param]: Math.trunc(v) >>> 0 } : {})
}

/** Original Click1 / VM *Excute: send fields one after another, 200 ms apart. */
export async function sendGroup(fields: string[]): Promise<void> {
  for (const [i, f] of fields.entries()) {
    const v = Number(value(f))
    if (Number.isNaN(v)) throw new Error(`${f}: not a number`)
    if (i) await sleep(200)
    await sendField(f, v)
  }
}

/** Original Btn_*_Mult*: pack byte fields into one 32-bit value. */
export async function sendPack(command: string, fields: string[]): Promise<void> {
  const v: Record<string, number> = {}
  for (const f of fields) v[f] = Number(value(f)) & 0xff
  await sendField(command, ALGO_PACK[command](v))
}

/** Reply page.sub for a query command (e.g. LWDR -> "02.05"). */
export function replyKey(command: string): string | null {
  const b = DEFS[command]?.bytes
  return b ? `${b[3].toString(16).padStart(2, '0')}.${b[4].toString(16).padStart(2, '0')}` : null
}

/** Apply an algorithm reply (original RefreshUi). Returns true if handled. */
export function applyAlgorithmReply(pageSub: string, d: Uint8Array): boolean {
  const f = ALGO_READBACK[pageSub]
  if (!f) return false
  for (const [field, v] of Object.entries(f(d))) S.set(key(field), v)
  return true
}

/** Original SaveAsicParamToFile + WriteFile: query every block, then write `N: key = <value>` lines. */
export async function exportParams(): Promise<string> {
  for (const q of ALGO_EXPORT_QUERIES) {
    await window.thermal.sendCommand(q)
    await sleep(200)
  }
  await sleep(600)
  const lines: string[] = []
  for (const q of ALGO_EXPORT_QUERIES) {
    const k = replyKey(q)
    let n = 0
    for (const [fileKey, field] of (k && ALGO_EXPORT_LAYOUT[k]) || []) {
      if (field === null) {
        lines.push('')
        n = 0
        continue
      }
      const v = value(field)
      lines.push(`${n}: ${fileKey} = <${typeof v === 'boolean' ? (v ? 1 : 0) : (v ?? '')}>`)
      n++
    }
  }
  return lines.join('\r\n') + '\r\n'
}

/** Original importParam_Click + DealImportData + CommonImport. */
export async function importParams(text: string, onProgress: (p: number) => void): Promise<number> {
  const values: [string, number][] = []
  let n = 0
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue
    const a = line.lastIndexOf('<')
    const b = line.lastIndexOf('>')
    if (a !== -1 && b !== -1 && n < ALGO_IMPORT_TAGS.length) {
      const v = parseInt(line.slice(a + 1, b), 10)
      values.push([ALGO_IMPORT_TAGS[n], Number.isNaN(v) ? 0 : v])
    }
    n++
  }
  const dic = Object.fromEntries(values)
  for (const [tag, v] of values) setLocal(tag, v)
  for (const [i, [tag, v]] of values.entries()) {
    const act = ALGO_IMPORT_ACTIONS[tag]
    if (act && act !== 'skip') {
      if ('send' in act) await sendField(act.send, v)
      else await sendField(act.pack, ALGO_IMPORT_PACK[tag](dic))
      await sleep(100)
    }
    onProgress((i + 1) / values.length)
  }
  return values.length
}
