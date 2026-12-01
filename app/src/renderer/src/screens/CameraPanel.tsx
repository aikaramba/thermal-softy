import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { VideoContent } from '@shared/protocol/video'
import type { CameraStatus } from '@shared/ipc'
import { useLang, type Lang } from '../i18n'
import { useCameraState, set as setState } from '../state/cameraState'
import { getCoin, userSet, valueOf } from '../state/runtime'

/**
 * The curated control panel. Only controls verified on hardware are here
 * (app/scripts/verify-controls.mts, Dec 2026):
 *
 *   control              GSTIR model 46   model 68 (Mars / UVC, ASIC2)
 *   output format         yes              yes
 *   image mode (FPGA set) yes              yes
 *   AGC                   weak             yes
 *   brightness            yes              yes
 *   contrast              yes              weak
 *   spatial denoise       yes              yes
 *   orientation           no               yes  -> ASIC2 only
 *   tone                  no               yes  -> ASIC2 only
 *   detail enhance, temporal denoise: no effect on either -> not offered
 *   camera frame-rate commands: rejected by both (fixed by firmware) -> app-side output rate instead
 */

export type Processing = 'raw' | 'filtered'
export type RecordFormat = 'mp4' | 'raw'

export interface PanelSettings {
  processing: Processing
  maxFps: number
  recordFormat: RecordFormat
  lockRange: boolean
}

const T: Record<Lang, Record<string, string>> = {
  en: {
    output: 'Output',
    format: 'Format',
    fImage: 'Image',
    fRaw: 'Raw (Y16)',
    fTemp: 'Temperature',
    fHint: 'Image is processed by the camera (AGC, noise reduction). Raw and Temperature are unprocessed sensor data; Temperature gives °C per pixel.',
    orientation: 'Orientation',
    oNormal: 'Normal',
    oH: 'Mirror',
    oV: 'Flip',
    oHV: 'Rotate 180°',
    image: 'Camera image',
    imageHint: 'Affects the Image format only.',
    mode: 'Image mode',
    mSoft: 'Soft',
    mStd: 'Standard',
    mE1: 'Enhance 1',
    mE2: 'Enhance 2',
    agc: 'Gain control (AGC)',
    aLin: 'Linear',
    aHist: 'Histogram',
    aMix: 'Mixed',
    brightness: 'Brightness',
    contrast: 'Contrast',
    denoise: 'Noise reduction',
    tone: 'Tone',
    tWarm: 'Warm',
    tCool: 'Cool',
    tGreen: 'Green',
    display: 'Display',
    processing: 'Processing',
    pRaw: 'Raw',
    pFilt: 'Filtered',
    pHint: 'Filtered smooths noise over time and keeps the colour range steady. Raw shows every frame exactly as received. Measurements always use the unfiltered data.',
    lock: 'Lock colour range',
    rate: 'Frame rate',
    camRate: 'Camera',
    camRateHint: 'Fixed by the camera firmware; it does not accept frame-rate commands.',
    outRate: 'Output (display and recording)',
    full: 'Full',
    recording: 'Recording',
    recFormat: 'Format',
    rMp4: 'MP4 video',
    rRaw: 'Raw data',
    rHint: 'MP4 records what you see. Raw data records every camera frame unprocessed (16-bit / °C) as .thraw (reader: reverse/tools/read_thraw.py).',
    connectFirst: 'Connect a camera to change its settings.',
  },
  uk: {
    output: 'Вихід',
    format: 'Формат',
    fImage: 'Зображення',
    fRaw: 'Сирі дані (Y16)',
    fTemp: 'Температура',
    fHint: 'Зображення обробляє камера (AGC, шумозаглушення). Сирі дані й Температура — необроблені дані сенсора; Температура дає °C для кожного пікселя.',
    orientation: 'Орієнтація',
    oNormal: 'Звичайна',
    oH: 'Дзеркально',
    oV: 'Перевернути',
    oHV: 'Поворот 180°',
    image: 'Зображення камери',
    imageHint: 'Діє лише на формат «Зображення».',
    mode: 'Режим зображення',
    mSoft: "М'який",
    mStd: 'Стандартний',
    mE1: 'Підсилений 1',
    mE2: 'Підсилений 2',
    agc: 'Регулювання підсилення (AGC)',
    aLin: 'Лінійне',
    aHist: 'Гістограма',
    aMix: 'Змішане',
    brightness: 'Яскравість',
    contrast: 'Контраст',
    denoise: 'Шумозаглушення',
    tone: 'Тон',
    tWarm: 'Теплий',
    tCool: 'Холодний',
    tGreen: 'Зелений',
    display: 'Відображення',
    processing: 'Обробка',
    pRaw: 'Сирий',
    pFilt: 'Фільтрований',
    pHint: 'Фільтрований режим згладжує шум у часі й тримає діапазон кольорів стабільним. Сирий показує кожен кадр як є. Вимірювання завжди беруться з нефільтрованих даних.',
    lock: 'Зафіксувати діапазон кольорів',
    rate: 'Частота кадрів',
    camRate: 'Камера',
    camRateHint: 'Задана прошивкою камери; камера не приймає команди зміни частоти.',
    outRate: 'Вихід (показ і запис)',
    full: 'Повна',
    recording: 'Запис',
    recFormat: 'Формат',
    rMp4: 'Відео MP4',
    rRaw: 'Сирі дані',
    rHint: 'MP4 записує те, що на екрані. Сирі дані записують кожен кадр камери без обробки (16 біт / °C) у файл .thraw (читач: reverse/tools/read_thraw.py).',
    connectFirst: 'Підключіть камеру, щоб змінювати її налаштування.',
  },
}

function Section({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }): React.JSX.Element {
  const [open, setOpen] = useState(true)
  return (
    <div className={`section ${open ? 'open' : ''}`}>
      <header onClick={() => setOpen(!open)}>
        <ChevronRight size={14} />
        {title}
      </header>
      {open && (
        <div className="rows">
          {children}
          {hint && <p className="hint">{hint}</p>}
        </div>
      )}
    </div>
  )
}

function Segmented<V extends string | number>(props: { value: V | undefined; options: [V, string][]; onChange: (v: V) => void; disabled?: boolean }): React.JSX.Element {
  return (
    <div className={`segmented ${props.disabled ? 'disabled' : ''}`}>
      {props.options.map(([v, label]) => (
        <button key={String(v)} className={props.value === v ? 'active' : ''} disabled={props.disabled} onClick={() => props.onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  )
}

function Slider(props: { label: string; value: number | undefined; min: number; max: number; disabled?: boolean; onCommit: (v: number) => void }): React.JSX.Element {
  const [draft, setDraft] = useState<number | null>(null)
  const v = draft ?? props.value ?? props.min
  const commit = (n: number): void => {
    setDraft(null)
    if (!Number.isNaN(n)) props.onCommit(Math.min(props.max, Math.max(props.min, Math.round(n))))
  }
  return (
    <div className={`row ${props.disabled ? 'disabled' : ''}`}>
      <span className="lbl">{props.label}</span>
      <div className="slider">
        <input
          type="range"
          min={props.min}
          max={props.max}
          value={v}
          style={{ '--pct': `${((v - props.min) / Math.max(props.max - props.min, 1)) * 100}%` } as React.CSSProperties}
          onChange={(e) => setDraft(Number(e.target.value))}
          onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
        />
        <input
          className="input val num"
          type="number"
          value={v}
          onChange={(e) => setDraft(Number(e.target.value))}
          onBlur={(e) => commit(Number(e.target.value))}
          onKeyDown={(e) => e.key === 'Enter' && commit(Number((e.target as HTMLInputElement).value))}
        />
      </div>
    </div>
  )
}

export function CameraPanel(props: {
  status: CameraStatus
  settings: PanelSettings
  onSettings: (s: PanelSettings) => void
  cameraFps: number
  onLog: (l: string) => void
}): React.JSX.Element {
  const lang = useLang()
  const t = T[lang]
  useCameraState()
  const connected = props.status.state === 'open'
  const coin = getCoin()
  const asic2 = !!coin.IsASIC2
  const num = (k: string): number | undefined => {
    const v = valueOf(k)
    return v === undefined ? undefined : Number(v)
  }
  const set = (prop: string, v: unknown): void => {
    userSet(prop, v).catch((e) => props.onLog(`${prop}: ${String(e)}`))
  }
  const s = props.settings
  const upd = (p: Partial<PanelSettings>): void => props.onSettings({ ...s, ...p })
  // Original value ranges (HomeViewModel.HandelStatusPage): ASIC2 0-100/0-100, others 0-100/0-255.
  const maxContrast = asic2 ? 100 : 255
  const content = props.status.videoContent
  const fmt = content === undefined ? undefined : content >= VideoContent.TMP ? VideoContent.TMP : content >= VideoContent.Y16 ? VideoContent.Y16 : VideoContent.YUV
  const tone = valueOf('IsCoolTone') ? 'cool' : valueOf('IsMidTone') ? 'green' : valueOf('IsWarmTone') ? 'warm' : undefined

  return (
    <div className="camera-panel">
      {!connected && <p className="hint">{t.connectFirst}</p>}

      <Section title={t.output} hint={t.fHint}>
        <div className="row">
          <span className="lbl">{t.format}</span>
          <Segmented
            disabled={!connected}
            value={fmt}
            options={[
              [VideoContent.YUV, t.fImage],
              [VideoContent.Y16, t.fRaw],
              [VideoContent.TMP, t.fTemp],
            ]}
            onChange={(c) => window.thermal.setVideoContent(c).catch((e) => props.onLog(String(e)))}
          />
        </div>
        {asic2 && (
          <div className={`row ${connected ? '' : 'disabled'}`}>
            <span className="lbl">{t.orientation}</span>
            <select className="select" value={num('ImageFlipMode') ?? 0} onChange={(e) => set('ImageFlipMode', Number(e.target.value))}>
              <option value={0}>{t.oNormal}</option>
              <option value={1}>{t.oH}</option>
              <option value={2}>{t.oV}</option>
              <option value={3}>{t.oHV}</option>
            </select>
          </div>
        )}
      </Section>

      <Section title={t.image} hint={t.imageHint}>
        <div className={`row ${connected ? '' : 'disabled'}`}>
          <span className="lbl">{t.mode}</span>
          <select className="select" value={num('ImageMode_FPGA') ?? ''} onChange={(e) => set('ImageMode_FPGA', Number(e.target.value))}>
            {num('ImageMode_FPGA') === undefined && <option value="">—</option>}
            <option value={0}>{t.mSoft}</option>
            <option value={1}>{t.mStd}</option>
            <option value={2}>{t.mE1}</option>
            <option value={3}>{t.mE2}</option>
          </select>
        </div>
        <div className="row">
          <span className="lbl">{t.agc}</span>
          <Segmented
            disabled={!connected}
            value={num('Dimming')}
            options={[
              [0, t.aLin],
              [1, t.aHist],
              [2, t.aMix],
            ]}
            onChange={(v) => set('Dimming', v)}
          />
        </div>
        <Slider label={t.brightness} value={num('Brightness')} min={0} max={100} disabled={!connected} onCommit={(v) => set('Brightness', v)} />
        <Slider label={t.contrast} value={num('Contrast')} min={0} max={maxContrast} disabled={!connected} onCommit={(v) => set('Contrast', v)} />
        <Slider label={t.denoise} value={num('Denoise2D')} min={0} max={8} disabled={!connected} onCommit={(v) => set('Denoise2D', v)} />
        {asic2 && (
          <div className="row">
            <span className="lbl">{t.tone}</span>
            <Segmented
              disabled={!connected}
              value={tone}
              options={[
                ['warm', t.tWarm],
                ['cool', t.tCool],
                ['green', t.tGreen],
              ]}
              onChange={(v) => {
                const cmd = v === 'cool' ? 'CoolTone' : v === 'green' ? 'MidTone' : 'WarmTone'
                window.thermal
                  .sendCommand(cmd)
                  .then(() => setState(v === 'cool' ? 'IsCoolTone' : v === 'green' ? 'IsMidTone' : 'IsWarmTone', true))
                  .catch((e) => props.onLog(String(e)))
              }}
            />
          </div>
        )}
      </Section>

      <Section title={t.display} hint={t.pHint}>
        <div className="row">
          <span className="lbl">{t.processing}</span>
          <Segmented
            value={s.processing}
            options={[
              ['filtered', t.pFilt],
              ['raw', t.pRaw],
            ]}
            onChange={(v) => upd({ processing: v })}
          />
        </div>
        <label className="row inline">
          <span className="lbl">{t.lock}</span>
          <span className="switch">
            <input type="checkbox" checked={s.lockRange} onChange={(e) => upd({ lockRange: e.target.checked })} />
            <span />
          </span>
        </label>
      </Section>

      <Section title={t.rate} hint={t.camRateHint}>
        <div className="row inline">
          <span className="lbl">{t.camRate}</span>
          <span className="readout num">{props.cameraFps ? `${props.cameraFps} fps` : '—'}</span>
        </div>
        <div className="row">
          <span className="lbl">{t.outRate}</span>
          <Segmented
            value={s.maxFps}
            options={[
              [0, t.full],
              [25, '25'],
              [15, '15'],
              [10, '10'],
              [5, '5'],
            ]}
            onChange={(v) => upd({ maxFps: v })}
          />
        </div>
      </Section>

      <Section title={t.recording} hint={t.rHint}>
        <div className="row">
          <span className="lbl">{t.recFormat}</span>
          <Segmented
            value={s.recordFormat}
            options={[
              ['mp4', t.rMp4],
              ['raw', t.rRaw],
            ]}
            onChange={(v) => upd({ recordFormat: v })}
          />
        </div>
      </Section>
    </div>
  )
}
