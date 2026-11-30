import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Download, RefreshCw, Upload } from 'lucide-react'
import { ALGO_SCREENS, type AlgRow } from '@shared/algorithm.generated'
import { extra, translate, useLang } from '../i18n'
import { useCameraState } from '../state/cameraState'
import { exportParams, importParams, sendField, sendGroup, sendPack, setLocal, value } from './algorithm'

const WINDOWS = [
  { id: 'algorithm', label: 'ASIC2' },
  { id: 'algorithm-uncooled', label: 'Uncooled ASIC2' },
] as const

/** The original's algorithm debug windows (ASIC2 + uncooled), with modern controls. */
export function AlgorithmView({ connected, onLog }: { connected: boolean; onLog: (l: string) => void }): React.JSX.Element {
  const lang = useLang()
  useCameraState()
  const [win, setWin] = useState<(typeof WINDOWS)[number]['id']>('algorithm')
  const [tab, setTab] = useState(0)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [progress, setProgress] = useState<number | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const screen = ALGO_SCREENS[win]
  const current = screen.tabs[Math.min(tab, screen.tabs.length - 1)]

  // Which row owns the Set button for grouped fields (original: Click1 on the first row).
  const groupOwner = useMemo(() => {
    const m: Record<string, string> = {}
    for (const t of screen.tabs) for (const s of t.sections) for (const r of s.rows) r.group?.forEach((f) => (m[f] = r.field))
    return m
  }, [screen])

  const run = (label: string, fn: () => Promise<unknown>): void => {
    fn()
      .then(() => onLog(label))
      .catch((e) => onLog(`${label}: ${String(e)}`))
  }
  const query = (): void => {
    if (connected && current.query) run(`query ${current.query}`, () => window.thermal.sendCommand(current.query!))
  }
  // original tabControl_SelectionChanged / window Loaded: read the block when shown
  useEffect(query, [win, tab, connected]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="algo">
      <div className="segmented" style={{ marginBottom: 8 }}>
        {WINDOWS.map((w) => (
          <button
            key={w.id}
            className={win === w.id ? 'active' : ''}
            onClick={() => {
              setWin(w.id)
              setTab(0)
            }}
          >
            {w.label}
          </button>
        ))}
      </div>
      {screen.tabs.length > 1 && (
        <div className="algo-tabs">
          {screen.tabs.map((t, i) => (
            <button key={t.title} className={i === tab ? 'active' : ''} onClick={() => setTab(i)}>
              {t.title}
            </button>
          ))}
        </div>
      )}
      <div className="btn-row" style={{ margin: '8px 0' }}>
        <button className="btn sm" disabled={!connected} onClick={query} title={extra(lang, 'refresh')}>
          <RefreshCw size={13} /> {translate(lang, 'Query')}
        </button>
        {win === 'algorithm' && (
          <>
            <button
              className="btn sm"
              disabled={!connected || progress !== null}
              onClick={() =>
                run('export', async () => {
                  const text = await exportParams()
                  const a = document.createElement('a')
                  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
                  a.download = `Asic2.0_algorithm_params_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.txt`
                  a.click()
                })
              }
            >
              <Download size={13} /> {translate(lang, 'Export')}
            </button>
            <button className="btn sm" disabled={!connected || progress !== null} onClick={() => file.current?.click()}>
              <Upload size={13} /> {translate(lang, 'Import')}
            </button>
            <input
              ref={file}
              type="file"
              accept=".txt"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (!f) return
                setProgress(0)
                run('import', async () => {
                  try {
                    const n = await importParams(await f.text(), setProgress)
                    onLog(`imported ${n} values`)
                  } finally {
                    setProgress(null)
                  }
                })
              }}
            />
          </>
        )}
      </div>
      {progress !== null && <progress className="algo-progress" value={progress} max={1} />}

      {current.sections.map((s) => {
        const k = `${win}.${tab}.${s.title}`
        const isOpen = open[k] ?? true
        return (
          <div key={k} className={`section ${isOpen ? 'open' : ''}`}>
            {current.sections.length > 1 && (
              <header onClick={() => setOpen((o) => ({ ...o, [k]: !isOpen }))}>
                <ChevronRight size={14} />
                {s.title}
                <span className="count">{s.rows.length}</span>
              </header>
            )}
            {isOpen && (
              <div className="rows">
                {s.rows.map((r) => (
                  <AlgRowView key={r.field} row={r} connected={connected} owner={groupOwner[r.field]} run={run} />
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function AlgRowView({
  row,
  connected,
  owner,
  run,
}: {
  row: AlgRow
  connected: boolean
  owner?: string
  run: (label: string, fn: () => Promise<unknown>) => void
}): React.JSX.Element {
  const lang = useLang()
  const v = value(row.field)
  const label = translate(lang, row.label)
  const dis = connected ? '' : 'disabled'

  if (row.kind === 'bool')
    return (
      <label className={`row inline ${dis}`}>
        <span className="lbl num-label">{label}</span>
        <span className="switch">
          <input
            type="checkbox"
            checked={!!v}
            onChange={(e) => {
              setLocal(row.field, e.target.checked)
              run(row.field, () => sendField(row.field, e.target.checked ? 1 : 0))
            }}
          />
          <span />
        </span>
      </label>
    )

  if (row.kind === 'enum')
    return (
      <div className={`row inline ${dis}`}>
        <span className="lbl num-label">{label}</span>
        <select
          className="select"
          style={{ width: 140 }}
          value={v === undefined ? '' : Number(v)}
          onChange={(e) => {
            const i = Number(e.target.value)
            setLocal(row.field, i)
            run(row.field, () => sendField(row.field, i))
          }}
        >
          {v === undefined && <option value="">—</option>}
          {(row.options ?? []).map((o, i) => (
            <option key={i} value={i}>
              {o}
            </option>
          ))}
        </select>
      </div>
    )

  // numeric field + whichever Set button the original had for it
  let action: { title: string; fn: () => Promise<unknown> } | null = null
  if (row.set === 'self') action = { title: translate(lang, 'Set'), fn: () => sendField(row.field, Number(v)) }
  else if (row.group) action = { title: `${translate(lang, 'Set')} ×${row.group.length}`, fn: () => sendGroup(row.group!) }
  else if (row.pack) action = { title: `${translate(lang, 'Set')} ×${row.pack.fields.length}`, fn: () => sendPack(row.pack!.command, row.pack!.fields) }
  const hint = row.inPack ? `→ ${row.inPack}` : owner && owner !== row.field ? `→ ${owner}` : ''

  return (
    <div className={`row inline ${dis}`}>
      <span className="lbl num-label" title={row.field}>
        {label}
        {hint && <small className="muted">{hint}</small>}
      </span>
      <div className="algo-input">
        <input
          className="input num"
          type="number"
          value={v === undefined ? '' : Number(v)}
          onChange={(e) => setLocal(row.field, Number(e.target.value))}
        />
        {action && (
          <button
            className="btn sm"
            title={row.group ? row.group.join(', ') : row.pack ? row.pack.fields.join(', ') : row.field}
            onClick={() => run(`${row.field} set`, action!.fn)}
          >
            {action.title}
          </button>
        )}
      </div>
    </div>
  )
}
