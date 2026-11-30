import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { itemWired, type Action, type Item, type Screen } from './model'
import { extra, translate, useLang } from '../i18n'
import { useCameraState } from '../state/cameraState'
import { flag, isDisabled, userCommand, userSet, valueOf } from '../state/runtime'

interface Props {
  screen: Screen
  connected: boolean
  onLog: (line: string) => void
}

/** Visible unless an original visibility getter says otherwise. */
const visible = (flags?: string[]): boolean => !flags || flags.every((f) => flag(f) !== false)

async function press(action: Action | undefined, name: string | undefined, onLog: (l: string) => void): Promise<void> {
  if (!action) return
  if (action.kind === 'send') {
    onLog(`${action.command} → ${await window.thermal.sendCommand(action.command)}`)
  } else if (action.kind === 'handler') {
    const ok = await userCommand(action.command, { name, param: action.param })
    if (!ok) onLog(`not ported yet: ${action.command}`)
  }
}

const pct = (v: number, min: number, max: number): string => `${((v - min) / Math.max(max - min, 1e-9)) * 100}%`

/** Renders one of the original app's screens with modern controls, running its original logic. */
export function ScreenView({ screen, connected, onLog }: Props): React.JSX.Element {
  const lang = useLang()
  useCameraState()
  const [open, setOpen] = useState<Record<number, boolean>>({ 0: true })

  const sections = screen.sections
    .map((s, i) => ({ ...s, index: i, items: s.items.filter((it) => visible(it.visibleIf)) }))
    .filter((s) => s.items.length > 0)

  if (sections.length === 0) return <p className="muted" style={{ padding: 6 }}>{extra(lang, 'noControls')}</p>

  return (
    <>
      {sections.map((s) => {
        const isOpen = open[s.index] ?? false
        return (
          <div key={s.index} className={`section ${isOpen ? 'open' : ''}`}>
            <header onClick={() => setOpen((o) => ({ ...o, [s.index]: !isOpen }))}>
              <ChevronRight size={14} />
              {translate(lang, s.title)}
              <span className="count">{s.items.length}</span>
            </header>
            {isOpen && (
              <div className="rows">
                {s.items.map((it, i) => (
                  <Control key={i} item={it} connected={connected} onLog={onLog} />
                ))}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

function Control({ item, connected, onLog }: { item: Item; connected: boolean; onLog: (l: string) => void }): React.JSX.Element | null {
  const lang = useLang()
  const [draft, setDraft] = useState<number | null>(null)
  const label = translate(lang, item.label)
  const wired = itemWired(item)
  const enabled = connected && (!item.enabledIf || flag(item.enabledIf) !== false) && !isDisabled(item.name)
  const cls = `row ${wired ? '' : 'unwired'} ${enabled || item.type === 'readout' ? '' : 'disabled'}`
  const v = item.bind ? valueOf(item.bind) : undefined
  const set = (value: unknown): void => {
    if (!item.bind) return
    void userSet(item.bind, value).catch((e) => onLog(String(e)))
  }

  switch (item.type) {
    case 'switch':
      return (
        <label className={`${cls} inline`}>
          <span className="lbl">{label}</span>
          <span className="switch">
            <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} />
            <span />
          </span>
        </label>
      )
    case 'select': {
      const opts = item.options ?? []
      const cur = Number(v ?? 0)
      return (
        <div className={cls}>
          <span className="lbl">{label}</span>
          {opts.length > 0 && opts.length <= 3 ? (
            <div className="segmented">
              {opts.map((o, i) => (
                <button key={i} className={cur === i ? 'active' : ''} onClick={() => set(i)}>
                  {translate(lang, o)}
                </button>
              ))}
            </div>
          ) : (
            <select className="select" value={cur} onChange={(e) => set(Number(e.target.value))}>
              {opts.length === 0 && <option value={0}>{item.optionsFrom ?? '—'}</option>}
              {opts.map((o, i) => (
                <option key={i} value={i}>
                  {translate(lang, o)}
                </option>
              ))}
            </select>
          )}
        </div>
      )
    }
    case 'radio': {
      const sel = item.options.findIndex((o) => o.bind && valueOf(o.bind))
      return (
        <div className={cls}>
          {label && <span className="lbl">{label}</span>}
          <div className="segmented">
            {item.options.map((o, i) => (
              <button
                key={i}
                className={sel === i ? 'active' : ''}
                onClick={() => {
                  if (o.action?.kind === 'handler' || o.action?.kind === 'send') void press(o.action, undefined, onLog)
                  else if (o.bind) void userSet(o.bind, true)
                }}
              >
                {translate(lang, o.label)}
              </button>
            ))}
          </div>
        </div>
      )
    }
    case 'slider': {
      const cur = draft ?? Number(v ?? item.min)
      const commit = (n: number): void => {
        setDraft(null)
        if (!Number.isNaN(n)) set(n)
      }
      return (
        <div className={cls}>
          <span className="lbl">{label}</span>
          <div className="slider">
            <input
              type="range"
              min={item.min}
              max={item.max}
              step={item.step || 1}
              value={cur}
              style={{ '--pct': pct(cur, item.min, item.max) } as React.CSSProperties}
              onChange={(e) => setDraft(Number(e.target.value))}
              onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
              onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
            />
            <input
              className="input val num"
              type="number"
              value={cur}
              min={item.min}
              max={item.max}
              onChange={(e) => setDraft(Number(e.target.value))}
              onBlur={(e) => commit(Number(e.target.value))}
              onKeyDown={(e) => e.key === 'Enter' && commit(Number((e.target as HTMLInputElement).value))}
            />
          </div>
        </div>
      )
    }
    case 'number':
      return (
        <label className={`${cls} inline`}>
          <span className="lbl">{label}</span>
          <input
            className="input num"
            style={{ width: 110 }}
            type="number"
            value={draft ?? (v === undefined ? '' : Number(v))}
            onChange={(e) => setDraft(Number(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && draft !== null) {
                set(draft)
                setDraft(null)
              }
            }}
            onBlur={() => {
              if (draft !== null) set(draft)
              setDraft(null)
            }}
          />
        </label>
      )
    case 'button':
      return (
        <div className={cls}>
          <button className="btn" disabled={!enabled} onClick={() => void press(item.action, item.name, onLog).catch((e) => onLog(String(e)))}>
            {translate(lang, item.label)}
          </button>
        </div>
      )
    case 'readout':
      return (
        <div className="row">
          {label && <span className="lbl">{label}</span>}
          <div className="readout">{v === undefined ? '—' : String(v)}</div>
        </div>
      )
    default:
      return null
  }
}
