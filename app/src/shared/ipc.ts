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
} as const
