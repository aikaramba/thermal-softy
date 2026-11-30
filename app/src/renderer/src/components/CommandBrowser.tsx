import { useMemo, useState } from 'react'
import { COMMANDS } from '@shared/protocol/commands.generated'
import type { CommandDef } from '@shared/protocol/types'
import { buildFromDef, toHex } from '@shared/protocol/packet'

const ALL = Object.entries(COMMANDS as Record<string, CommandDef>)

/**
 * Every command from the original app, searchable and sendable. This keeps all
 * camera functions reachable while the dedicated screens are being ported.
 */
export function CommandBrowser({ connected }: { connected: boolean }): React.JSX.Element {
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, number>>({})
  const [result, setResult] = useState<string>('')

  const list = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return f ? ALL.filter(([id, d]) => id.toLowerCase().includes(f) || toHex(Uint8Array.from(d.bytes ?? [])).includes(f)) : ALL
  }, [filter])

  const def = selected ? (COMMANDS as Record<string, CommandDef>)[selected] : null
  const preview = def ? toHex(buildFromDef(def, values)) : ''

  return (
    <div className="cmd-browser">
      <input
        className="input search"
        placeholder={`Search ${ALL.length} commands by name or bytes…`}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="cmd-list">
        {list.map(([id, d]) => (
          <button
            key={id}
            className={`cmd-item ${id === selected ? 'active' : ''}`}
            onClick={() => {
              setSelected(id)
              setValues({})
              setResult('')
            }}
          >
            <span className="cmd-name">{id}</span>
            <span className="cmd-page">{d.bytes ? toHex(Uint8Array.from(d.bytes.slice(3, 6))) : '?'}</span>
          </button>
        ))}
      </div>
      {def && selected && (
        <div className="cmd-detail">
          <h4>{selected}</h4>
          {def.complex && <p className="warn">The original builds this command with extra logic. Check the bytes before sending.</p>}
          {def.params.map((p) => (
            <label key={p.name} className="field">
              <span>
                {p.name} <small>(bytes {p.bytes.map((b) => b.index).join(', ')})</small>
              </span>
              <input
                type="number"
                value={values[p.name] ?? ''}
                onChange={(e) => setValues({ ...values, [p.name]: Number(e.target.value) })}
              />
            </label>
          ))}
          <code className="preview">{preview}</code>
          <button
            disabled={!connected}
            onClick={async () => {
              try {
                setResult(`sent ${await window.thermal.sendCommand(selected, values)}`)
              } catch (e) {
                setResult(String(e))
              }
            }}
          >
            Send
          </button>
          {result && <p className="result">{result}</p>}
        </div>
      )}
    </div>
  )
}
