import { describe, expect, it } from 'vitest'
import { COMMANDS, EVENTS, GETTERS, METHODS, SETTERS } from '@shared/handlers.generated'
const G = GETTERS as Record<string, (c: HandlerCtx) => unknown>
import type { HandlerCtx } from '@shared/handlerCtx'
import { COMMANDS as DEFS } from '@shared/protocol/commands.generated'
import { buildFromDef, toHex } from '@shared/protocol/packet'
import type { CommandDef } from '@shared/protocol/types'

/** Mock runtime that records the packets the translated logic would send. */
function mockCtx(coin: Record<string, unknown> = {}) {
  const state = new Map<string, unknown>()
  const sent: string[] = []
  const hp: Record<string, number> = {}
  const active = new Set<string>()
  const ctx: HandlerCtx = {
    st: { get: (k) => state.get(k), set: (k, v) => void state.set(k, v) },
    coin: { CoinFunc: 'Normal', ...coin },
    hp,
    async send(cmd) {
      const def = (DEFS as Record<string, CommandDef>)[cmd]
      if (!def) throw new Error(`unknown command ${cmd}`)
      const values: Record<string, number> = {}
      for (const p of def.params) if (hp[p.name] !== undefined) values[p.name] = Math.trunc(Number(hp[p.name]))
      sent.push(`${cmd} ${toHex(buildFromDef(def, values))}`)
    },
    sleep: async () => undefined,
    emit: async (ev, v) => {
      const f = (EVENTS as Record<string, (c: HandlerCtx, v: unknown) => Promise<void>>)[ev]
      if (f) await f(ctx, v)
    },
    request: () => ({}),
    getProp: (name) => (G[name] ? G[name](ctx) : state.get(name)),
    async setProp(name, v) {
      const f = (SETTERS as Record<string, (c: HandlerCtx, v: unknown) => Promise<void>>)[name]
      if (f && !active.has(name)) {
        active.add(name)
        try {
          await f(ctx, v)
        } finally {
          active.delete(name)
        }
      } else state.set(name, v)
    },
    async call(name, arg) {
      const f = (METHODS as Record<string, (c: HandlerCtx, a: unknown) => Promise<unknown>>)[name]
      return f ? f(ctx, arg ?? {}) : undefined
    },
    message: () => undefined,
    enable: () => undefined,
  }
  return { ctx, sent, state }
}

describe('translated original logic', () => {
  it('a setter that re-assigns its own property does not loop (ImageFlipMode)', async () => {
    const { ctx, sent } = mockCtx({ IsASIC2: false })
    await ctx.setProp('ImageFlipMode', 2)
    expect(sent.map((s) => s.split(' ')[0])).toEqual(['FlipY'])
  })

  it('Distance setter scales x10 and splits into two bytes (original SetDistance)', async () => {
    const { ctx, sent } = mockCtx()
    await SETTERS.Distance(ctx, 2.5)
    expect(sent).toHaveLength(1)
    // 2.5 m -> 25 -> H=0x00 L=0x19
    expect(sent[0]).toMatch(/^SetDistance 55 aa 07 04 00 \w\w 00 00 00 19 \w\w f0$/)
  })

  it('black-body capture sends SetLBBT(temp*10) then CollectLBBT', async () => {
    const { ctx, sent, state } = mockCtx()
    state.set('LowBlackBodyTemp', 30)
    await COMMANDS.TempBtnCmd(ctx, { name: 'btnCollectLBBT' })
    expect(sent.map((s) => s.split(' ')[0])).toEqual(['SetLBBT', 'CollectLBBT'])
    expect(sent[0]).toContain('00 00 01 2c') // 300 = 0x012c
  })

  it('two-point correction refuses until both black bodies are captured', async () => {
    const { ctx, sent } = mockCtx()
    await COMMANDS.TempBtnCmd(ctx, { name: 'btnTwoPointCorrection' })
    expect(sent).toHaveLength(0)
    const t = mockCtx()
    await EVENTS.UpdateTempAdjust(t.ctx, 71)
    await EVENTS.UpdateTempAdjust(t.ctx, 65)
    await COMMANDS.TempBtnCmd(t.ctx, { name: 'btnTwoPointCorrection' })
    expect(t.sent.map((s) => s.split(' ')[0])).toEqual(['TwoPointCorrection'])
  })

  // Every translated handler must at least run without throwing for typical inputs.
  for (const coin of [{ IsASIC2: true, CoinFunc: 'Normal' }, { IsASIC2: false, CoinFunc: 'Enhance' }]) {
    const tag = coin.IsASIC2 ? 'ASIC2' : 'FPGA'
    it(`all ${Object.keys(SETTERS).length} setters run (${tag})`, async () => {
      const failures: string[] = []
      for (const [name, f] of Object.entries(SETTERS)) {
        for (const v of [0, 1, true]) {
          const { ctx } = mockCtx(coin)
          try {
            await f(ctx, v)
          } catch (e) {
            failures.push(`${name}(${v}): ${(e as Error).message}`)
            break
          }
        }
      }
      expect(failures).toEqual([])
    })
    it(`all ${Object.keys(COMMANDS).length} commands, events and getters run (${tag})`, async () => {
      const failures: string[] = []
      for (const [name, f] of Object.entries(COMMANDS)) {
        const { ctx } = mockCtx(coin)
        try {
          await f(ctx, { name: 'x', param: 'x' })
        } catch (e) {
          // commands that forward their CommandParameter need a real one; the dummy is not a command
          if (!/unknown command x/.test((e as Error).message)) failures.push(`cmd ${name}: ${(e as Error).message}`)
        }
      }
      for (const [name, f] of Object.entries(EVENTS)) {
        const { ctx } = mockCtx(coin)
        try {
          await f(ctx, 1)
        } catch (e) {
          failures.push(`event ${name}: ${(e as Error).message}`)
        }
      }
      for (const [name, f] of Object.entries(GETTERS)) {
        const { ctx } = mockCtx(coin)
        try {
          f(ctx)
        } catch (e) {
          failures.push(`getter ${name}: ${(e as Error).message}`)
        }
      }
      expect(failures).toEqual([])
    })
  }
})
