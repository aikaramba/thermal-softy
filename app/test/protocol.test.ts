import { describe, expect, it } from 'vitest'
import { buildCommand, buildQuery, buildRaw, ReplyParser, toHex } from '@shared/protocol/packet'
import { COMMANDS } from '@shared/protocol/commands.generated'
import { FrameAssembler } from '@shared/frameSync'
import type { CommandDef } from '@shared/protocol/types'

describe('packets (bytes verified against both real cameras)', () => {
  it('builds the video-content command', () => {
    expect(toHex(buildCommand('CMOSContent', 8))).toBe('55 aa 07 02 01 03 00 00 00 08 0f f0')
  })
  it('builds page queries', () => {
    expect(toHex(buildQuery(0x02, 0x01))).toBe('55 aa 07 02 01 80 00 00 00 00 84 f0')
    expect(toHex(buildQuery(0x01, 0x00))).toBe('55 aa 07 01 00 80 00 00 00 00 86 f0')
  })
  it('matches raw builder for the same page command', () => {
    expect(buildRaw(0x02, 0x01, 0x03, 8)).toEqual(buildCommand('CMOSContent', 8))
  })
  it('encodes multi-byte params big-endian', () => {
    const id = Object.entries(COMMANDS).find(([, d]) => d.params.length === 1 && d.params[0].bytes.length === 2)![0]
    const pkt = buildCommand(id as keyof typeof COMMANDS, 0x1234)
    const [hi, lo] = (COMMANDS as Record<string, CommandDef>)[id].params[0].bytes
    expect(pkt[hi.shift ? hi.index : lo.index]).toBe(0x12)
    expect(pkt[hi.shift ? lo.index : hi.index]).toBe(0x34)
  })
  it('table holds all 711 commands from the original app', () => {
    expect(Object.keys(COMMANDS)).toHaveLength(711)
  })
})

describe('ReplyParser', () => {
  // Real bytes received from the Mars camera: ack followed by a page 02 01 reply.
  const real = Uint8Array.from(
    '55 aa 01 00 01 f0 55 aa 13 02 01 00 01 08 02 03 00 01 00 00 00 00 00 00 00 00 00 00 19 f0'
      .split(' ')
      .map((h) => parseInt(h, 16)),
  )
  it('splits ack and page reply', () => {
    const r = new ReplyParser().push(real)
    expect(r).toHaveLength(2)
    expect(r[0].isAck).toBe(true)
    expect(r[1]).toMatchObject({ isAck: false, page: 2, sub: 1 })
    expect(r[1].raw[7]).toBe(8) // video content = TMP
  })
  it('handles fragmented input and leading garbage', () => {
    const p = new ReplyParser()
    expect(p.push(Uint8Array.from([0x00, 0x13, ...real.slice(0, 10)]))).toHaveLength(1)
    expect(p.push(real.slice(10))).toHaveLength(1)
  })
})

describe('FrameAssembler', () => {
  const W = 256
  const H = 192
  // Synthetic tmp frames: vertical gradient so the frame boundary is the biggest row jump.
  const frameBytes = (n: number): Uint8Array => {
    const b = new Uint8Array(W * H * 2)
    const dv = new DataView(b.buffer)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) dv.setInt16((y * W + x) * 2, 200 + y * 2 + n, true)
    return b
  }
  it('finds alignment in a stream that starts mid-frame', () => {
    const stream = new Uint8Array(W * H * 2 * 4)
    for (let i = 0; i < 4; i++) stream.set(frameBytes(i), i * W * H * 2)
    const offsetRows = 73
    const a = new FrameAssembler(W, H, 'tmp')
    const frames = a.push(stream.subarray(offsetRows * W * 2))
    expect(frames.length).toBeGreaterThan(0)
    // First complete frame must start at row 0 (value 200 + n).
    expect((frames[0].data as Int16Array)[0]).toBe(201)
    expect((frames[0].data as Int16Array)[(H - 1) * W]).toBe(201 + (H - 1) * 2)
  })
})
