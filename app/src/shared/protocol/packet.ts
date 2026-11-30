import { COMMANDS, type CommandId } from './commands.generated'
import type { CommandDef, Reply } from './types'

export const HEADER = [0x55, 0xaa] as const
export const TRAILER = 0xf0
/** Byte 5 value that turns a page command into a query of that page. */
export const QUERY_CMD = 0x80

/**
 * Apply the protocol checksum in place: XOR of bytes [2 .. n-3] stored at n-2.
 * (Same as SendCommandHelper.SendCommandByCmd in the original app.)
 */
export function applyChecksum(pkt: Uint8Array): Uint8Array {
  const n = pkt.length
  let x = 0
  for (let i = 2; i < n - 2; i++) x ^= pkt[i]
  pkt[n - 2] = x
  return pkt
}

/** Build a packet from a command definition and named parameter values. */
export function buildFromDef(def: CommandDef, values: Record<string, number> = {}): Uint8Array {
  if (!def.bytes) throw new Error(`command template ${def.template} has no bytes`)
  const pkt = Uint8Array.from(def.bytes)
  for (const p of def.params) {
    const v = values[p.name]
    if (v === undefined) continue
    for (const b of p.bytes) pkt[b.index] = (v >> b.shift) & 0xff
  }
  pkt[pkt.length - 2] = 0
  return applyChecksum(pkt)
}

/**
 * Build a command by id. Commands with a single parameter also accept a plain number.
 * e.g. `buildCommand('CMOSContent', 8)` -> `55 AA 07 02 01 03 00 00 00 08 0F F0`.
 */
export function buildCommand(id: CommandId, values: number | Record<string, number> = {}): Uint8Array {
  const def = COMMANDS[id] as CommandDef
  if (typeof values === 'number') {
    if (def.params.length !== 1) throw new Error(`${id} takes ${def.params.length} params; pass an object`)
    values = { [def.params[0].name]: values }
  }
  return buildFromDef(def, values)
}

/** Build a raw 12-byte page command (or query with cmd = QUERY_CMD). */
export function buildRaw(page: number, sub: number, cmd: number, value = 0): Uint8Array {
  return applyChecksum(
    Uint8Array.from([0x55, 0xaa, 0x07, page, sub, cmd, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff, 0, TRAILER]),
  )
}

export const buildQuery = (page: number, sub: number): Uint8Array => buildRaw(page, sub, QUERY_CMD)

/**
 * Incremental parser for the camera's reply byte stream. Feed it whatever the
 * transport delivers; it yields complete frames and resynchronises on garbage.
 */
export class ReplyParser {
  private buf = new Uint8Array(0)

  push(chunk: Uint8Array): Reply[] {
    const merged = new Uint8Array(this.buf.length + chunk.length)
    merged.set(this.buf)
    merged.set(chunk, this.buf.length)
    this.buf = merged

    const out: Reply[] = []
    let i = 0
    while (i + 4 <= this.buf.length) {
      if (this.buf[i] !== 0x55 || this.buf[i + 1] !== 0xaa) {
        i++
        continue
      }
      const len = this.buf[i + 2]
      const total = len + 5 // 55 AA len <len bytes> xor F0
      if (i + total > this.buf.length) break
      const frame = this.buf.slice(i, i + total)
      if (frame[total - 1] !== TRAILER) {
        i++
        continue
      }
      const isAck = len === 1
      out.push({ raw: frame, isAck, page: isAck ? undefined : frame[3], sub: isAck ? undefined : frame[4] })
      i += total
    }
    this.buf = this.buf.slice(i)
    return out
  }
}

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ')
