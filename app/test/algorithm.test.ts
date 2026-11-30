import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COMMANDS } from '@shared/protocol/commands.generated'
import { buildFromDef, toHex } from '@shared/protocol/packet'
import type { CommandDef } from '@shared/protocol/types'
import { ALGO_IMPORT_TAGS, ALGO_SCREENS } from '@shared/algorithm.generated'

// algorithm.ts talks to window.thermal; record what it would send instead.
const sent: string[] = []
vi.stubGlobal('window', {
  thermal: {
    sendCommand: async (id: string, values: Record<string, number> = {}) => {
      const hex = toHex(buildFromDef((COMMANDS as Record<string, CommandDef>)[id], values))
      sent.push(`${id} ${hex}`)
      return hex
    },
  },
})
const A = await import('../src/renderer/src/screens/algorithm')

describe('algorithm debug windows (original AlgorithmASIC2)', () => {
  beforeEach(() => {
    sent.length = 0
  })

  it('has every original tab', () => {
    expect(ALGO_SCREENS.algorithm.tabs.map((t) => t.title)).toEqual(['LWDR', 'NR3DY', 'NR3DRAW', 'DRC', 'EE', 'FPNC', 'RFC', 'DNS', 'BACA', 'LBT'])
    expect(ALGO_SCREENS.algorithm.tabs.map((t) => t.query)).toEqual(['LWDR', 'NR3DY', 'NR3DRAW', 'DRC', 'EE', 'FPNC', 'RFC', 'DNS', 'BACA', 'LBT'])
  })

  it('checkbox / field writes put the value in the command parameter', async () => {
    await A.sendField('bLwdrEn', 1)
    await A.sendField('DNS0_TH0', 0x1234) // 16-bit field: bytes 8-9
    expect(sent).toEqual(['bLwdrEn 55 aa 07 02 03 01 00 00 00 01 06 f0', 'DNS0_TH0 55 aa 07 02 0a 02 00 00 12 34 2b f0'])
  })

  it('Mult buttons pack byte fields into a 32-bit value (original Btn_*_Mult*)', async () => {
    for (const [f, v] of [['u8RatioT0', 1], ['u8RatioT1', 2], ['u8RatioT2', 3], ['u8RatioT3', 4]] as const) A.setLocal(f, v)
    await A.sendPack('u8RatioT0', ['u8RatioT0', 'u8RatioT1', 'u8RatioT2', 'u8RatioT3'])
    expect(sent[0]).toMatch(/^u8RatioT0 55 aa 07 02 0b 04 01 02 03 04 \w\w f0$/)
  })

  it('LWDR group Set sends its fields in the original order', async () => {
    const row = ALGO_SCREENS.algorithm.tabs[0].sections[0].rows.find((r) => r.group)!
    expect(row.group).toEqual(['u8ScaleRatio', 'u8GLuma', 'u8GContrast', 'u16NoiseLevel', 'u16FusDelta', 'u16FusThrhd', 'u8AlphaFusCofe'])
  })

  it('reads LWDR reply bytes into fields (original RefreshUi)', () => {
    const d = new Uint8Array(35)
    d.set([0x55, 0xaa, 0x1e, 0x02, 0x05, 1, 7, 8, 9, 0x01, 0x2c])
    expect(A.applyAlgorithmReply('02.05', d)).toBe(true)
    expect(A.value('bLwdrEn')).toBe(true)
    expect(A.value('u8ScaleRatio')).toBe(7)
    expect(A.value('u16NoiseLevel')).toBe(300)
  })

  it('import -> export round-trips in the original text format', async () => {
    const lines = ALGO_IMPORT_TAGS.map((t, i) => `${i}: X.${t} = <${i % 200}>`)
    const n = await A.importParams(lines.join('\r\n'), () => undefined)
    expect(n).toBe(ALGO_IMPORT_TAGS.length)
    expect(sent.length).toBeGreaterThan(100)
    expect(A.value('u8ScaleRatio')).toBe(1)
    sent.length = 0
    const text = await A.exportParams()
    expect(sent.map((s) => s.split(' ')[0])).toEqual(['LWDR', 'NR3DY', 'NR3DRAW', 'DRC', 'EE', 'FPNC', 'RFC', 'DNS', 'BACA', 'LBT'])
    expect(text).toContain('1: LWDR.u8ScaleRatio = <1>')
  }, 60_000)
})
