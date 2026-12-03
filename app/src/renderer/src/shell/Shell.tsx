import { useEffect, useRef } from 'react'
import {
  Aperture,
  Camera as CameraIcon,
  Circle as RecordIcon,
  Cpu,
  Expand,
  Film,
  Focus,
  Image as ImageIcon,
  Languages,
  Pause,
  RefreshCcw,
  Shrink,
  SlidersHorizontal,
  Square,
  Stethoscope,
  Terminal,
  Thermometer,
  Wrench,
  Zap,
} from 'lucide-react'
import type { CameraStatus, DeviceInfo } from '@shared/ipc'
import { PALETTES } from '../render/palettes.generated'
import { VIDEO_CONTENT_LABEL, type VideoContent } from '@shared/protocol/video'
import pkg from '../../../../package.json'
import appIcon from '../../../../build/icon.png'

const APP_VERSION = pkg.version
import { extra, LANGS, str, useLang, type Lang } from '../i18n'

// ------------------------------------------------------------------ title bar
export function TitleBar(props: {
  devices: DeviceInfo[]
  status: CameraStatus
  selected: string
  onSelect: (id: string) => void
  onContent: (c: VideoContent) => void
  onConnect: () => void
  lang: Lang
  onLang: (l: Lang) => void
  onDev: () => void
}): React.JSX.Element {
  const { devices, status, selected } = props
  const lang = useLang()
  const open = status.state === 'open' || status.state === 'switching'
  const busy = status.state === 'opening' || status.state === 'switching'
  const platform = navigator.userAgent.includes('Mac') ? 'mac' : 'win'
  return (
    <header className={`titlebar ${platform}`}>
      <div className="brand">
        <img className="app-icon" src={appIcon} alt="" />
        Thermal Studio
        <small>v{APP_VERSION}</small>
      </div>
      <div className="spacer" />
      <div className="device-picker no-drag">
        <select className="select" value={selected} onChange={(e) => props.onSelect(e.target.value)} disabled={open}>
          {devices.length === 0 && <option value="">{extra(lang, 'noCamera')}</option>}
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <button className={`btn sm ${open ? '' : 'primary'}`} disabled={!selected || busy} onClick={props.onConnect}>
          {open ? extra(lang, 'disconnect') : extra(lang, 'connect')}
        </button>
        <select
          className="select"
          style={{ minWidth: 0, width: 210 }}
          title={extra(lang, 'output')}
          disabled={status.state !== 'open'}
          value={status.videoContent ?? ''}
          onChange={(e) => props.onContent(Number(e.target.value) as VideoContent)}
        >
          {status.videoContent === undefined && <option value="">{extra(lang, 'output')}</option>}
          {Object.entries(VIDEO_CONTENT_LABEL).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>

      </div>
      <label className="lang-picker no-drag" title={extra(lang, 'language')}>
        <Languages size={15} />
        <select className="select" value={props.lang} onChange={(e) => props.onLang(e.target.value as Lang)}>
          {LANGS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      <button className="btn ghost sm" onClick={props.onDev} title={extra(lang, 'developer')}>
        <Terminal size={15} />
      </button>
    </header>
  )
}

// ------------------------------------------------------------------ navigation
export const NAV: { id: string; key: string | null; label?: string; icon: typeof ImageIcon }[] = [
  { id: 'image', key: 'menuBar_Image', icon: ImageIcon },
  { id: 'diagnosis', key: 'menuBar_Diagnosis', icon: Stethoscope },
  { id: 'media', key: 'menuBar_MediaSettings', icon: Film },
  { id: 'lens', key: 'menuBar_LensCalibration', icon: Aperture },
  { id: 'measure', key: 'menuBar_Temperature', icon: Thermometer },
  { id: 'advanced', key: 'menuBar_Application', icon: SlidersHorizontal },
  { id: 'expert', key: 'menuBar_Expert', icon: Wrench },
  { id: 'autofocus', key: null, label: 'Autofocus', icon: Focus },
  { id: 'algorithm', key: null, label: 'Algorithm', icon: Cpu },
]

export function NavRail({ active, onSelect }: { active: string; onSelect: (id: string) => void }): React.JSX.Element {
  const lang = useLang()
  return (
    <nav className="nav">
      {NAV.map((n, i) => (
        <div key={n.id} style={{ display: 'contents' }}>
          {i === 7 && <div className="tools-sep" />}
          <button className={active === n.id ? 'active' : ''} onClick={() => onSelect(n.id)}>
            <n.icon size={20} strokeWidth={1.75} />
            {n.key ? str(lang, n.key) : n.label}
          </button>
        </div>
      ))}
    </nav>
  )
}

// ------------------------------------------------------------------ tool rail
export function ToolRail(props: {
  status: CameraStatus
  recording: boolean
  frozen: boolean
  zoom: number
  enlarged: boolean
  onShutter: () => void
  onRecord: () => void
  onSnapshot: () => void
  onFreeze: () => void
  onZoom: (z: number) => void
  onEnlarge: () => void
}): React.JSX.Element {
  const lang = useLang()
  const connected = props.status.state === 'open'
  const led =
    props.status.state === 'open' ? 'open' : props.status.state === 'error' ? 'error' : props.status.state === 'closed' ? '' : 'busy'
  const stateText = {
    open: extra(lang, 'connected'),
    opening: extra(lang, 'connecting'),
    switching: extra(lang, 'switching'),
    error: extra(lang, 'error'),
    closed: extra(lang, 'disconnected'),
  }[props.status.state]
  return (
    <aside className="tools">
      <button className="tool" disabled={!connected} onClick={props.onShutter}>
        <RefreshCcw size={20} strokeWidth={1.75} />
        {str(lang, 'toolBar_Shutter')}
      </button>

      <div className="sep" />
      <button className={`tool ${props.recording ? 'recording' : ''}`} disabled={!connected && !props.recording} onClick={props.onRecord}>
        {props.recording ? <Square size={20} strokeWidth={1.75} /> : <RecordIcon size={20} strokeWidth={1.75} />}
        {props.recording ? extra(lang, 'stop') : str(lang, 'toolBar_Record')}
      </button>
      <button className="tool" disabled={!connected} onClick={props.onSnapshot}>
        <CameraIcon size={20} strokeWidth={1.75} />
        {str(lang, 'toolBar_Snapshot')}
      </button>
      <button className={`tool ${props.frozen ? 'on' : ''}`} disabled={!connected} onClick={props.onFreeze}>
        <Pause size={20} strokeWidth={1.75} />
        {str(lang, 'toolBar_ImageFreeze')}
      </button>
      <div className="sep" />
      <div className="zoom">
        <span className="muted" style={{ fontSize: 11 }}>
          {extra(lang, 'zoom')}
        </span>
        <input
          type="range"
          min={1}
          max={8}
          step={0.5}
          value={props.zoom}
          style={{ '--pct': `${((props.zoom - 1) / 7) * 100}%` } as React.CSSProperties}
          onChange={(e) => props.onZoom(Number(e.target.value))}
        />
        <span className="num">{props.zoom.toFixed(1)}×</span>
      </div>
      <button className={`tool ${props.enlarged ? 'on' : ''}`} onClick={props.onEnlarge}>
        {props.enlarged ? <Shrink size={20} strokeWidth={1.75} /> : <Expand size={20} strokeWidth={1.75} />}
        {str(lang, 'toolBar_EnLarge')}
      </button>
      <div className="grow" />
      <div className="conn" title={props.status.error ?? ''}>
        <span className={`led ${led}`} />
        {stateText}
      </div>
    </aside>
  )
}

// ------------------------------------------------------------------ palettes
/** Order and indices as in the original palette strip. */
const STRIP: { index: number; name: string; key: string }[] = [
  { index: 0, name: 'WhiteHot', key: 'color_WhiteHot' },
  { index: 9, name: 'BlackHot', key: 'color_BlackHot' },
  { index: 8, name: 'Tint', key: 'color_Tint' },
  { index: 1, name: 'Fulgurite', key: 'color_Fulgurite' },
  { index: 2, name: 'IronRed', key: 'color_IronRed' },
  { index: 3, name: 'HotIron', key: 'color_HotIron' },
  { index: 4, name: 'Medical', key: 'color_Medical' },
  { index: 5, name: 'Arctic', key: 'color_Arctic' },
  { index: 6, name: 'Rainbow1', key: 'color_Rainbow1' },
  { index: 7, name: 'Rainbow2', key: 'color_Rainbow2' },
]

function Swatch({ name }: { name: string }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current!
    cv.width = 256
    cv.height = 1
    const ctx = cv.getContext('2d')!
    const img = ctx.createImageData(256, 1)
    const lut = PALETTES[name]
    for (let i = 0; i < 256; i++) img.data.set([lut[i * 3], lut[i * 3 + 1], lut[i * 3 + 2], 255], i * 4)
    ctx.putImageData(img, 0, 0)
  }, [name])
  return <canvas ref={ref} />
}

export function PaletteStrip({ value, onChange }: { value: string; onChange: (name: string, index: number) => void }): React.JSX.Element {
  const lang = useLang()
  return (
    <div className="palettes">
      {STRIP.map((p) => (
        <button key={p.name} className={`palette ${value === p.name ? 'active' : ''}`} onClick={() => onChange(p.name, p.index)}>
          <Swatch name={p.name} />
          {str(lang, p.key)}
        </button>
      ))}
    </div>
  )
}
