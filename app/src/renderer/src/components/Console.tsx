import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getLines, push, subscribe } from '../logStore'

/** Protocol log plus raw send / page query, for reverse-engineering and debugging. */
export function Console({ connected }: { connected: boolean }): React.JSX.Element {
  const lines = useSyncExternalStore(subscribe, () => getLines().length)
  const [raw, setRaw] = useState('55 aa 07 02 01 80 00 00 00 00 00 f0')
  const [page, setPage] = useState('02')
  const [sub, setSub] = useState('01')
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [lines])

  return (
    <div className="console">
      <div className="console-log">
        {getLines().map((l, i) => (
          <div key={i} className={l.includes('<<') ? 'rx' : l.includes('>>') ? 'tx' : ''}>
            {l}
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="console-row">
        <input className="input" value={raw} onChange={(e) => setRaw(e.target.value)} spellCheck={false} />
        <button
          disabled={!connected}
          title="Checksum (byte n-2) is recomputed automatically"
          onClick={() => {
            const bytes = raw.trim().split(/[\s,]+/).map((h) => parseInt(h, 16))
            if (bytes.some(Number.isNaN)) return push('invalid hex')
            window.thermal.sendRaw(bytes).catch((e) => push(String(e)))
          }}
        >
          Send raw
        </button>
      </div>
      <div className="console-row">
        <span>Query page</span>
        <input className="input short" value={page} onChange={(e) => setPage(e.target.value)} />
        <input className="input short" value={sub} onChange={(e) => setSub(e.target.value)} />
        <button
          disabled={!connected}
          onClick={() =>
            window.thermal
              .query(parseInt(page, 16), parseInt(sub, 16))
              .then((r) => push(`reply ${r.hex}`))
              .catch((e) => push(String(e)))
          }
        >
          Query
        </button>
      </div>
    </div>
  )
}
