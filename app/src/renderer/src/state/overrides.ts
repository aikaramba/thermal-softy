import type { HandlerCtx } from '@shared/handlerCtx'
import type { VideoContent } from '@shared/protocol/video'

/**
 * Hand-ported setters that replace the generated translation, used where the
 * original's behaviour depends on our transport layer. Each entry cites the
 * original it ports.
 */
export const SETTER_OVERRIDES: Record<string, (ctx: HandlerCtx, value: any) => Promise<void>> = {
  /**
   * ImageViewModel.CMOSContent (USB branch): send CMOSContent, then re-query the
   * video page. The Mars camera reboots if its video endpoint is busy during the
   * switch, so this goes through the main process, which pauses video around it.
   */
  CMOSContent: async (ctx, value) => {
    const now = await window.thermal.setVideoContent(Number(value) as VideoContent)
    ctx.st.set('CMOSContent', now)
    ctx.hp.cmosContentSelectIndex = now
    await ctx.emit('UpdateCmosContentOfHome', now)
  },
}
