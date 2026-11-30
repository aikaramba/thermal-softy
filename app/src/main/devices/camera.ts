import { EventEmitter } from 'node:events'
import { ReplyParser, buildQuery, buildRaw, toHex } from '@shared/protocol/packet'
import type { Reply } from '@shared/protocol/types'
import { VideoContent, pixelKindOf, type Frame, type PixelKind } from '@shared/protocol/video'
import type { DeviceInfo } from '@shared/ipc'

export interface CameraEvents {
  frame: [Frame]
  reply: [Reply]
  log: [string]
  error: [Error]
  closed: []
}

/**
 * Transport-independent camera logic: command/reply plumbing, page queries and
 * video-content switching. Subclasses supply the byte transport and video source.
 */
export abstract class Camera extends EventEmitter<CameraEvents> {
  protected readonly parser = new ReplyParser()
  protected content: VideoContent = VideoContent.YUV
  readonly width = 256
  readonly height = 192

  constructor(readonly info: DeviceInfo) {
    super()
  }

  abstract open(): Promise<void>
  abstract close(): Promise<void>
  /** Write one command packet to the camera. */
  protected abstract write(pkt: Uint8Array): Promise<void>
  /** Called after the video content changed so the video source can adapt. */
  protected abstract onContentChanged(kind: PixelKind): Promise<void>

  get videoContent(): VideoContent {
    return this.content
  }

  /** Feed raw bytes received on the command channel. */
  protected handleCommandBytes(chunk: Uint8Array): void {
    for (const r of this.parser.push(chunk)) {
      this.emit('log', `<< ${toHex(r.raw)}`)
      this.emit('reply', r)
    }
  }

  async send(pkt: Uint8Array): Promise<void> {
    this.emit('log', `>> ${toHex(pkt)}`)
    await this.write(pkt)
  }

  /** Send a query and resolve with the matching page reply. */
  async query(page: number, sub: number, timeoutMs = 1500): Promise<Reply> {
    const wait = new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('reply', onReply)
        reject(new Error(`no reply to query ${page.toString(16)}.${sub.toString(16)}`))
      }, timeoutMs)
      const onReply = (r: Reply): void => {
        if (!r.isAck && r.page === page && r.sub === sub) {
          clearTimeout(timer)
          this.off('reply', onReply)
          resolve(r)
        }
      }
      this.on('reply', onReply)
    })
    try {
      await this.send(buildQuery(page, sub))
    } catch (e) {
      wait.catch(() => undefined) // the timeout rejection is superseded by this error
      throw e
    }
    return wait
  }

  /** Read the current video content from the camera (page 02 01, byte 7). */
  async readVideoContent(): Promise<VideoContent> {
    const r = await this.query(0x02, 0x01)
    this.content = r.raw[7] as VideoContent
    return this.content
  }

  /** Switch the camera's video output (not saved to flash). */
  async setVideoContent(content: VideoContent): Promise<VideoContent> {
    const now = await this.applyVideoContent(content)
    await this.onContentChanged(pixelKindOf(now))
    this.content = now
    return now
  }

  /** Transport-specific mode switch; returns the content read back from the camera. */
  protected async applyVideoContent(content: VideoContent): Promise<VideoContent> {
    await this.send(buildRaw(0x02, 0x01, 0x03, content))
    await new Promise((r) => setTimeout(r, 300))
    return this.readVideoContent().catch(() => content)
  }
}
