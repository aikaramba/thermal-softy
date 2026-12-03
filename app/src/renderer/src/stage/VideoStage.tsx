import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Circle, Crosshair, Minus, Square, Trash2, X } from 'lucide-react'
import type { Frame } from '@shared/protocol/video'
import { PALETTES } from '../render/palettes.generated'
import { colorize, stats, valueAt, type Stats } from '../render/colorize'
import { hitTest, shapeStats, type Shape, type Tool } from './analysis'
import { extra, useLang } from '../i18n'

export interface StageHandle {
  snapshot(): string | null
  startRecording(): void
  stopRecording(): Promise<Blob | null>
  lastFrame(): Frame | null
}

interface Props {
  palette: string
  zoom: number
  frozen: boolean
  lockedRange: [number, number] | null
  hasDevice: boolean
  /** Connection error to show in place of the video. */
  error?: string
  recording: boolean
  /** 'filtered': temporal noise reduction + steady colour range; 'raw': every frame as received. */
  processing: 'raw' | 'filtered'
  /** Output frame rate for display and MP4 recording; 0 = camera rate. */
  maxFps: number
  onFps?: (fps: number) => void
}

/** Robust display range (0.5 / 99.5 percentiles) from a pixel sample, in display units. */
function percentileRange(f: Frame): [number, number] {
  const d = f.data
  const step = Math.max(1, Math.floor(d.length / 4096))
  const sample: number[] = []
  for (let i = 0; i < d.length; i += step) sample.push(d[i])
  sample.sort((a, b) => a - b)
  const k = f.kind === 'tmp' ? 0.1 : 1
  return [sample[Math.floor(sample.length * 0.005)] * k, sample[Math.floor(sample.length * 0.995)] * k]
}

const fmt = (v: number, kind: Frame['kind']): string => (kind === 'tmp' ? `${v.toFixed(1)}°C` : `${Math.round(v)}`)

/** Live thermal image with HUD, colour bar and measurement tools (original: imageFunc area). */
export const VideoStage = forwardRef<StageHandle, Props>(function VideoStage(
  { palette, zoom, frozen, lockedRange, hasDevice, error, recording, processing, maxFps, onFps },
  ref,
) {
  const lang = useLang()
  const canvas = useRef<HTMLCanvasElement>(null)
  const bar = useRef<HTMLCanvasElement>(null)
  const off = useRef<HTMLCanvasElement>(document.createElement('canvas'))
  const frameRef = useRef<Frame | null>(null)
  const statsRef = useRef<Stats | null>(null)
  const recorder = useRef<{ rec: MediaRecorder; chunks: Blob[] } | null>(null)
  const props = useRef({ palette, zoom, frozen, lockedRange, processing, maxFps, onFps })
  props.current = { palette, zoom, frozen, lockedRange, processing, maxFps, onFps }
  // Filtered mode state: recursive temporal average and a slowly-moving colour range.
  const filt = useRef<{ acc: Float32Array | null; key: string; range: [number, number] | null }>({ acc: null, key: '', range: null })

  const [tool, setTool] = useState<Tool>(null)
  const [shapes, setShapes] = useState<Shape[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const shapesRef = useRef(shapes)
  shapesRef.current = shapes
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const draft = useRef<Shape | null>(null)
  const hover = useRef<[number, number] | null>(null)
  const [, force] = useState(0)
  const [fps, setFps] = useState(0)
  const fpsRef = useRef(0)
  fpsRef.current = fps
  const [hasFrame, setHasFrame] = useState(false)

  /** Visible source rectangle (sensor px) for the current zoom, centred. */
  const viewRect = (f: Frame): { sx: number; sy: number; sw: number; sh: number } => {
    const z = Math.max(1, props.current.zoom)
    const sw = f.width / z
    const sh = f.height / z
    return { sx: (f.width - sw) / 2, sy: (f.height - sh) / 2, sw, sh }
  }

  const toSensor = (e: React.PointerEvent): [number, number] | null => {
    const f = frameRef.current
    const cv = canvas.current
    if (!f || !cv) return null
    const r = cv.getBoundingClientRect()
    const v = viewRect(f)
    const x = v.sx + ((e.clientX - r.left) / r.width) * v.sw
    const y = v.sy + ((e.clientY - r.top) / r.height) * v.sh
    return [Math.min(f.width - 1, Math.max(0, Math.floor(x))), Math.min(f.height - 1, Math.max(0, Math.floor(y)))]
  }

  // ---------------------------------------------------------------- drawing
  const draw = (): void => {
    const f = frameRef.current
    const cv = canvas.current
    if (!f || !cv) return
    const dpr = window.devicePixelRatio || 1
    const W = Math.round(cv.clientWidth * dpr)
    const H = Math.round(cv.clientHeight * dpr)
    if (cv.width !== W || cv.height !== H) {
      cv.width = W
      cv.height = H
    }
    const ctx = cv.getContext('2d')!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    const v = viewRect(f)
    ctx.drawImage(off.current, v.sx, v.sy, v.sw, v.sh, 0, 0, W, H)

    const sx = W / v.sw
    const sy = H / v.sh
    const P = (x: number, y: number): [number, number] => [(x + 0.5 - v.sx) * sx, (y + 0.5 - v.sy) * sy]
    const label = (text: string, x: number, y: number, color: string): void => {
      ctx.font = `${11 * dpr}px "IBM Plex Mono"`
      const w = ctx.measureText(text).width + 8 * dpr
      const lx = Math.min(x + 8 * dpr, W - w - 2)
      const ly = Math.max(y - 20 * dpr, 2)
      ctx.fillStyle = 'rgba(12,13,15,0.78)'
      ctx.beginPath()
      ctx.roundRect(lx, ly, w, 17 * dpr, 4 * dpr)
      ctx.fill()
      ctx.fillStyle = color
      ctx.fillText(text, lx + 4 * dpr, ly + 12.5 * dpr)
    }
    const cross = (x: number, y: number, color: string): void => {
      const [px, py] = P(x, y)
      ctx.strokeStyle = color
      ctx.lineWidth = 2 * dpr
      ctx.beginPath()
      ctx.moveTo(px - 7 * dpr, py)
      ctx.lineTo(px + 7 * dpr, py)
      ctx.moveTo(px, py - 7 * dpr)
      ctx.lineTo(px, py + 7 * dpr)
      ctx.stroke()
    }

    // global hot/cold markers
    const s = statsRef.current
    if (s) {
      const hot: [number, number] = [s.maxIdx % f.width, Math.floor(s.maxIdx / f.width)]
      const cold: [number, number] = [s.minIdx % f.width, Math.floor(s.minIdx / f.width)]
      cross(...hot, '#ff4d3d')
      label(fmt(s.max, f.kind), ...P(...hot), '#ff9b90')
      cross(...cold, '#3da5ff')
      label(fmt(s.min, f.kind), ...P(...cold), '#9fd2ff')
    }

    // measurement shapes
    const all = draft.current ? [...shapesRef.current, draft.current] : shapesRef.current
    all.forEach((sh, i) => {
      const sel = sh.id === selectedRef.current
      ctx.strokeStyle = sel ? '#ffb400' : '#ffffff'
      ctx.lineWidth = (sel ? 2 : 1.5) * dpr
      ctx.setLineDash(sh === draft.current ? [4 * dpr, 3 * dpr] : [])
      ctx.beginPath()
      let anchor: [number, number]
      if (sh.kind === 'spot') {
        const [px, py] = P(sh.x, sh.y)
        ctx.arc(px, py, 6 * dpr, 0, Math.PI * 2)
        anchor = [px, py]
      } else if (sh.kind === 'line') {
        ctx.moveTo(...P(sh.x1, sh.y1))
        ctx.lineTo(...P(sh.x2, sh.y2))
        anchor = P(sh.x2, sh.y2)
      } else if (sh.kind === 'rect') {
        const [ax, ay] = P(Math.min(sh.x1, sh.x2), Math.min(sh.y1, sh.y2))
        const [bx, by] = P(Math.max(sh.x1, sh.x2), Math.max(sh.y1, sh.y2))
        ctx.rect(ax, ay, bx - ax, by - ay)
        anchor = [bx, ay]
      } else {
        const [cx, cy] = P(sh.cx, sh.cy)
        ctx.ellipse(cx, cy, sh.r * sx, sh.r * sy, 0, 0, Math.PI * 2)
        anchor = [cx + sh.r * sx * 0.7, cy - sh.r * sy * 0.7]
      }
      ctx.stroke()
      ctx.setLineDash([])
      const st = shapeStats(sh, f)
      if (st) {
        const name = `${sh.kind[0].toUpperCase()}${i + 1}`
        const text = sh.kind === 'spot' ? `${name} ${fmt(st.avg, f.kind)}` : `${name} ▲${fmt(st.max, f.kind)} ▼${fmt(st.min, f.kind)} ⌀${fmt(st.avg, f.kind)}`
        label(text, anchor[0], anchor[1], sel ? '#ffd166' : '#ffffff')
      }
    })

    // cursor readout
    const h = hover.current
    if (h) label(`${fmt(valueAt(f, h[1] * f.width + h[0]), f.kind)}`, ...P(h[0], h[1]), '#ffffff')
  }

  // ---------------------------------------------------------------- frames
  useEffect(() => {
    let image: ImageData | null = null
    let count = 0
    let t0 = performance.now()
    let raf = 0
    let pending: Frame | null = null

    const render = (): void => {
      raf = 0
      const f = pending
      pending = null
      if (!f) return
      const o = off.current
      if (o.width !== f.width || o.height !== f.height) {
        o.width = f.width
        o.height = f.height
        image = null
      }
      const octx = o.getContext('2d')!
      image ??= octx.createImageData(f.width, f.height)
      const s = stats(f)
      let shown: Frame = f
      let range: [number, number] | undefined = props.current.lockedRange ?? undefined
      if (props.current.processing === 'filtered') {
        // Temporal noise reduction: recursive average (resets when size/format changes).
        const st = filt.current
        const key = `${f.width}x${f.height}:${f.kind}`
        if (st.key !== key || !st.acc) {
          st.acc = Float32Array.from(f.data)
          st.key = key
          st.range = null
        } else {
          const a = 0.35
          for (let i = 0; i < f.data.length; i++) st.acc[i] += a * (f.data[i] - st.acc[i])
        }
        shown = { ...f, data: st.acc as unknown as Int16Array }
        if (!range) {
          // Steady colour range: percentiles, eased over time so the picture does not pump.
          const r = percentileRange(shown)
          st.range = st.range ? [st.range[0] + 0.15 * (r[0] - st.range[0]), st.range[1] + 0.15 * (r[1] - st.range[1])] : r
          range = st.range
        }
      } else filt.current.key = ''
      colorize(shown, PALETTES[props.current.palette] ?? PALETTES.WhiteHot, image.data, range, s)
      octx.putImageData(image, 0, 0)
      frameRef.current = f
      statsRef.current = s
      draw()
      force((n) => (n + 1) % 1e6)
    }

    let lastShown = 0
    const unsub = window.thermal.onFrame((f) => {
      count++
      const now = performance.now()
      if (now - t0 >= 1000) {
        const v = Math.round((count * 1000) / (now - t0))
        setFps(v)
        props.current.onFps?.(v)
        count = 0
        t0 = now
      }
      setHasFrame(true)
      if (props.current.frozen) return
      const max = props.current.maxFps
      if (max > 0 && now - lastShown < 1000 / max - 2) return
      lastShown = now
      pending = f
      if (!raf) raf = requestAnimationFrame(render)
    })
    const onResize = (): void => draw()
    window.addEventListener('resize', onResize)
    return () => {
      unsub()
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  // redraw on palette / zoom / shape changes while frozen
  useEffect(() => {
    const f = frameRef.current
    if (!f) return
    const o = off.current
    const octx = o.getContext('2d')!
    const img = octx.createImageData(f.width, f.height)
    colorize(f, PALETTES[palette] ?? PALETTES.WhiteHot, img.data, lockedRange ?? undefined, statsRef.current ?? undefined)
    octx.putImageData(img, 0, 0)
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, zoom, lockedRange, shapes, selected])

  // colour bar
  useEffect(() => {
    const cv = bar.current
    if (!cv) return
    cv.width = 1
    cv.height = 256
    const ctx = cv.getContext('2d')!
    const img = ctx.createImageData(1, 256)
    const lut = PALETTES[palette] ?? PALETTES.WhiteHot
    for (let i = 0; i < 256; i++) {
      const p = (255 - i) * 3
      img.data.set([lut[p], lut[p + 1], lut[p + 2], 255], i * 4)
    }
    ctx.putImageData(img, 0, 0)
  }, [palette, hasFrame])

  useImperativeHandle(ref, () => ({
    snapshot: () => canvas.current?.toDataURL('image/png') ?? null,
    lastFrame: () => frameRef.current,
    startRecording: () => {
      const cv = canvas.current
      if (!cv || recorder.current) return
      // Prefer native MP4 (H.264); otherwise WebM, converted to MP4 by ffmpeg on save.
      const mime = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm;codecs=vp9'
      const rate = props.current.maxFps > 0 ? props.current.maxFps : Math.max(fpsRef.current, 25)
      const rec = new MediaRecorder(cv.captureStream(rate), { mimeType: mime, videoBitsPerSecond: 12e6 })
      const chunks: Blob[] = []
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      rec.start(500)
      recorder.current = { rec, chunks }
    },
    stopRecording: () =>
      new Promise((resolve) => {
        const r = recorder.current
        recorder.current = null
        if (!r) return resolve(null)
        r.rec.onstop = () => resolve(new Blob(r.chunks, { type: r.rec.mimeType }))
        r.rec.stop()
      }),
  }))

  // ---------------------------------------------------------------- pointer
  const nextId = useRef(1)
  const onDown = (e: React.PointerEvent): void => {
    const p = toSensor(e)
    if (!p) return
    if (!tool) {
      const hit = [...shapesRef.current].reverse().find((s) => hitTest(s, p[0], p[1], 3))
      setSelected(hit ? hit.id : null)
      return
    }
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    const id = nextId.current++
    draft.current =
      tool === 'spot'
        ? { id, kind: 'spot', x: p[0], y: p[1] }
        : tool === 'circle'
          ? { id, kind: 'circle', cx: p[0], cy: p[1], r: 1 }
          : { id, kind: tool, x1: p[0], y1: p[1], x2: p[0], y2: p[1] }
    draw()
  }
  const onMove = (e: React.PointerEvent): void => {
    const p = toSensor(e)
    hover.current = p
    const d = draft.current
    if (d && p) {
      if (d.kind === 'line' || d.kind === 'rect') {
        d.x2 = p[0]
        d.y2 = p[1]
      } else if (d.kind === 'circle') d.r = Math.hypot(p[0] - d.cx, p[1] - d.cy)
      else if (d.kind === 'spot') {
        d.x = p[0]
        d.y = p[1]
      }
    }
    if (props.current.frozen || d) draw()
  }
  const onUp = (): void => {
    const d = draft.current
    draft.current = null
    if (d) {
      setShapes((s) => [...s, d])
      setSelected(d.id)
    }
  }

  const f = frameRef.current
  const s = statsRef.current
  const cur = f && hover.current ? valueAt(f, hover.current[1] * f.width + hover.current[0]) : null

  return (
    <div className="stage-video">
      <div className="video-frame" style={{ aspectRatio: f ? `${f.width} / ${f.height}` : '4 / 3' }}>
        <canvas
          ref={canvas}
          className="overlay"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={() => {
            hover.current = null
            draw()
          }}
        />
        {!hasFrame && (
          <div className="video-empty">
            <div>
              <strong>{extra(lang, 'noCamera')}</strong>
              {error ? <span className="video-error">{error}</span> : hasDevice ? '' : extra(lang, 'plugIn')}
            </div>
          </div>
        )}
        {hasFrame && f && s && (
          <>
            <div className="hud">
              <span className="chip">
                FPS <b>{fps}</b>
              </span>
              {cur !== null && (
                <span className="chip">
                  Cur <b>{fmt(cur, f.kind)}</b>
                </span>
              )}
              <span className="chip hot">
                Max <b>{fmt(s.max, f.kind)}</b>
              </span>
              <span className="chip cold">
                Min <b>{fmt(s.min, f.kind)}</b>
              </span>
              <span className="chip">
                Avg <b>{fmt(s.mean, f.kind)}</b>
              </span>
              {frozen && <span className="chip">❚❚ {extra(lang, 'freeze')}</span>}
              {recording && <span className="chip rec">REC</span>}
            </div>
            <div className="colorbar">
              <span>{fmt(lockedRange ? lockedRange[1] : s.max, f.kind)}</span>
              <canvas ref={bar} />
              <span>{fmt(lockedRange ? lockedRange[0] : s.min, f.kind)}</span>
            </div>
            <div className="analysis-tools">
              {(
                [
                  ['spot', Crosshair, extra(lang, 'spot')],
                  ['line', Minus, extra(lang, 'line')],
                  ['rect', Square, extra(lang, 'rect')],
                  ['circle', Circle, extra(lang, 'circle')],
                ] as const
              ).map(([k, Icon, title]) => (
                <button key={k} className={`icon-btn ${tool === k ? 'active' : ''}`} title={title} onClick={() => setTool(tool === k ? null : k)}>
                  <Icon size={16} />
                </button>
              ))}
              <div className="tools-sep" />
              <button
                className="icon-btn"
                title={extra(lang, 'deleteSel')}
                disabled={selected === null}
                onClick={() => {
                  setShapes((s) => s.filter((x) => x.id !== selected))
                  setSelected(null)
                }}
              >
                <X size={16} />
              </button>
              <button className="icon-btn" title={extra(lang, 'clear')} disabled={!shapes.length} onClick={() => setShapes([])}>
                <Trash2 size={16} />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
})
