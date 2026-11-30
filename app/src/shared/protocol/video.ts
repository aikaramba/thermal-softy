/**
 * Video output content ("CMOS content"), page 02 01 cmd 03, as in the original
 * app's ProtocolMap.CmosContentMap. The camera reports the current value at
 * byte 7 of the page 02 01 query reply.
 */
export enum VideoContent {
  YUV = 0,
  YUV_PARAM = 1,
  Y16 = 2,
  Y16_PARAM = 3,
  Y16_YUV = 4,
  Y16_PARAM_YUV = 5,
  X16 = 6,
  X16_PARAM = 7,
  TMP = 8,
  TMP_PARAM = 9,
  TMP_YUV = 10,
  TMP_PARAM_YUV = 11,
}

export const VIDEO_CONTENT_LABEL: Record<VideoContent, string> = {
  [VideoContent.YUV]: 'YUV (display image)',
  [VideoContent.YUV_PARAM]: 'YUV + param line',
  [VideoContent.Y16]: 'Y16 (raw sensor counts)',
  [VideoContent.Y16_PARAM]: 'Y16 + param line',
  [VideoContent.Y16_YUV]: 'Y16 + YUV',
  [VideoContent.Y16_PARAM_YUV]: 'Y16 + param + YUV',
  [VideoContent.X16]: 'X16',
  [VideoContent.X16_PARAM]: 'X16 + param line',
  [VideoContent.TMP]: 'Temperature (0.1 °C)',
  [VideoContent.TMP_PARAM]: 'Temperature + param line',
  [VideoContent.TMP_YUV]: 'Temperature + YUV',
  [VideoContent.TMP_PARAM_YUV]: 'Temperature + param + YUV',
}

/** How the renderer should interpret a frame's pixels. */
export type PixelKind = 'y8' | 'y16' | 'tmp'

export function pixelKindOf(content: VideoContent): PixelKind {
  if (content >= VideoContent.TMP) return 'tmp'
  if (content >= VideoContent.Y16) return 'y16'
  return 'y8'
}

/** A decoded frame sent from the main process to the renderer. */
export interface Frame {
  readonly width: number
  readonly height: number
  readonly kind: PixelKind
  /** y8: one byte per pixel; y16/tmp: Int16 per pixel (tmp in 0.1 °C). */
  readonly data: Uint8Array | Int16Array
  readonly seq: number
  readonly timestamp: number
}
