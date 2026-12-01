import type { Frame } from './protocol/video'
import type { VideoContent } from './protocol/video'

export type CameraKind = 'uvc-serial' | 'mars-usb'

export interface DeviceInfo {
  /** Stable id for this session (bus/port based). */
  readonly id: string
  readonly kind: CameraKind
  readonly name: string
  readonly vendorId: number
  readonly productId: number
  /** Serial port of the command channel (uvc-serial only). */
  readonly serialPath?: string
}

export interface ReplyEvent {
  readonly hex: string
  readonly isAck: boolean
  readonly page?: number
  readonly sub?: number
  readonly bytes: number[]
}

export interface CameraStatus {
  readonly device: DeviceInfo | null
  readonly state: 'closed' | 'opening' | 'open' | 'switching' | 'error'
  readonly error?: string
  readonly videoContent?: VideoContent
}

/** API exposed to the renderer as `window.thermal`. */
export interface ThermalApi {
  listDevices(): Promise<DeviceInfo[]>
  open(id: string): Promise<CameraStatus>
  close(): Promise<void>
  /** Send a command from the generated table, e.g. ('CMOSContent', { cmosContentSelectIndex: 8 }). */
  sendCommand(id: string, values?: Record<string, number>): Promise<string>
  sendRaw(bytes: number[]): Promise<string>
  query(page: number, sub: number): Promise<ReplyEvent>
  setVideoContent(content: VideoContent): Promise<VideoContent>
  onDevices(cb: (devices: DeviceInfo[]) => void): () => void
  onFrame(cb: (frame: Frame) => void): () => void
  onReply(cb: (reply: ReplyEvent) => void): () => void
  onLog(cb: (line: string) => void): () => void
  onStatus(cb: (status: CameraStatus) => void): () => void
  /** Ask where to save, then write the bytes. Resolves with the path, or null if cancelled. */
  saveFile(data: Uint8Array, defaultName: string, filterName: string, extensions: string[]): Promise<string | null>
  /** Start recording raw camera frames (.thraw). Resolves with the path, or null if cancelled. */
  startRawRecording(maxFps?: number): Promise<string | null>
  /** Stop raw recording; resolves with frames written. */
  stopRawRecording(): Promise<{ path: string; frames: number } | null>
  /** Convert a WebM recording to MP4 (H.264) and save it; fallback when MediaRecorder cannot write MP4. */
  saveWebmAsMp4(webm: Uint8Array, defaultName: string): Promise<string | null>
}

export const CH = {
  listDevices: 'devices:list',
  devices: 'devices:changed',
  open: 'camera:open',
  close: 'camera:close',
  sendCommand: 'camera:send-command',
  sendRaw: 'camera:send-raw',
  query: 'camera:query',
  setVideoContent: 'camera:set-video-content',
  frame: 'camera:frame',
  reply: 'camera:reply',
  log: 'camera:log',
  status: 'camera:status',
  saveFile: 'file:save',
  rawStart: 'record:raw-start',
  rawStop: 'record:raw-stop',
  webmToMp4: 'record:webm-to-mp4',
} as const
