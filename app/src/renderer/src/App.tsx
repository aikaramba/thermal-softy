import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronsLeft, RefreshCw, ScrollText } from 'lucide-react'
import type { CameraStatus, DeviceInfo } from '@shared/ipc'
import type { VideoContent } from '@shared/protocol/video'
import { LangContext, str, extra, type Lang } from './i18n'
import { NAV, NavRail, PaletteStrip, TitleBar, ToolRail } from './shell/Shell'
import { VideoStage, type StageHandle } from './stage/VideoStage'
import { ScreenView } from './screens/ScreenView'
import { AlgorithmView } from './screens/AlgorithmView'
import { screenById } from './screens/model'
import { onConnected, onDisconnected, onMessage, refreshAll } from './state/runtime'
import { CommandBrowser } from './components/CommandBrowser'
import { Console } from './components/Console'

const save = (url: string, name: string): void => {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
}
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

export function App(): React.JSX.Element {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('lang') === 'uk' ? 'uk' : 'en'))
  useEffect(() => localStorage.setItem('lang', lang), [lang])
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  const [selected, setSelected] = useState('')
  const [status, setStatus] = useState<CameraStatus>({ device: null, state: 'closed' })
  const [screen, setScreen] = useState('image')
  const [palette, setPalette] = useState('IronRed')
  const [zoom, setZoom] = useState(1)
  const [frozen, setFrozen] = useState(false)
  const [recording, setRecording] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const [dev, setDev] = useState<null | 'commands' | 'console'>(null)
  const [lastLog, setLastLog] = useState('')
  const stage = useRef<StageHandle>(null)

  useEffect(() => {
    void window.thermal.listDevices().then(setDevices)
    const offs = [
      window.thermal.onDevices(setDevices),
      window.thermal.onStatus(setStatus),
      window.thermal.onLog((l) => setLastLog(l)),
    ]
    return () => offs.forEach((o) => o())
  }, [])
  useEffect(() => {
    if (!devices.some((d) => d.id === selected)) setSelected(devices[0]?.id ?? '')
  }, [devices, selected])

  const connected = status.state === 'open'
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([])
  const [syncing, setSyncing] = useState(false)
  useEffect(
    () =>
      onMessage((text) => {
        const id = Date.now() + Math.random()
        setToasts((t) => [...t.slice(-3), { id, text }])
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000)
      }),
    [],
  )
  // Read all settings from the camera once it is open (original: page queries on connect).
  const openKind = status.state === 'open' ? status.device?.kind : undefined
  useEffect(() => {
    if (!openKind) {
      onDisconnected()
      return
    }
    setSyncing(true)
    void onConnected(openKind).finally(() => setSyncing(false))
  }, [openKind])
  const log = useCallback((l: string) => setLastLog(l), [])
  const current = screenById(screen)
  const nav = NAV.find((n) => n.id === screen)

  const run = (fn: () => Promise<unknown>): void => {
    fn().catch((e) => setLastLog(`error: ${String(e)}`))
  }

  return (
    <LangContext.Provider value={lang}>
      <div
        className={`shell ${enlarged ? 'panel-collapsed' : ''}`}
        style={{ '--not-wired': `"${extra(lang, 'notWired')}"` } as React.CSSProperties}
      >
        <TitleBar
          devices={devices}
          status={status}
          selected={selected}
          onSelect={setSelected}
          onConnect={() => run(() => (connected || status.state === 'error' ? window.thermal.close() : window.thermal.open(selected)))}
          onContent={(c: VideoContent) => run(() => window.thermal.setVideoContent(c))}
          lang={lang}
          onLang={setLang}
          onDev={() => setDev(dev ? null : 'commands')}
        />

        <NavRail
          active={screen}
          onSelect={(id) => {
            setScreen(id)
            setEnlarged(false)
          }}
        />

        <section className="panel">
          <div className="panel-head">
            <h2>{nav?.key ? str(lang, nav.key) : nav?.label}</h2>
            <button
              className={`icon-btn ${syncing ? 'spin' : ''}`}
              title={extra(lang, 'refresh')}
              disabled={!connected || syncing}
              onClick={() => {
                setSyncing(true)
                void refreshAll().finally(() => setSyncing(false))
              }}
            >
              <RefreshCw size={15} />
            </button>
            <button className="icon-btn" title="Collapse" onClick={() => setEnlarged(true)}>
              <ChevronsLeft size={16} />
            </button>
          </div>
          <div className="panel-body">
            {screen === 'algorithm' ? (
              <AlgorithmView connected={connected} onLog={log} />
            ) : (
              current && <ScreenView key={current.id} screen={current} connected={connected} onLog={log} />
            )}
          </div>
        </section>

        <main className="stage">
          <VideoStage
            ref={stage}
            palette={palette}
            zoom={zoom}
            frozen={frozen}
            lockedRange={null}
            hasDevice={devices.length > 0}
            recording={recording}
          />
          <PaletteStrip
            value={palette}
            onChange={(name, index) => {
              setPalette(name)
              if (connected) run(() => window.thermal.sendCommand('Palette', { PaletteType: index }))
            }}
          />
          <div className="statusline">
            <span className="log">{lastLog}</span>
            <button onClick={() => setDev('console')}>
              <ScrollText size={13} /> {extra(lang, 'console')}
            </button>
          </div>
        </main>

        <ToolRail
          status={status}
          recording={recording}
          frozen={frozen}
          zoom={zoom}
          enlarged={enlarged}
          onShutter={() => run(() => window.thermal.sendCommand('Shutter'))}
          onFieldShutter={() => run(() => window.thermal.sendCommand('FieldShutter'))}
          onRecord={() => {
            if (!recording) {
              stage.current?.startRecording()
              setRecording(true)
            } else {
              setRecording(false)
              void stage.current?.stopRecording().then((b) => b && save(URL.createObjectURL(b), `thermal_${stamp()}.webm`))
            }
          }}
          onSnapshot={() => {
            const url = stage.current?.snapshot()
            if (url) save(url, `thermal_${stamp()}.png`)
          }}
          onFreeze={() => setFrozen(!frozen)}
          onZoom={setZoom}
          onEnlarge={() => setEnlarged(!enlarged)}
        />

        <div className="toasts">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {str(lang, t.text)}
            </div>
          ))}
        </div>

        {dev && (
          <>
            <div className="drawer-backdrop" onClick={() => setDev(null)} />
            <aside className="drawer">
              <div className="tabs">
                <button className={dev === 'commands' ? 'active' : ''} onClick={() => setDev('commands')}>
                  {extra(lang, 'commands')}
                </button>
                <button className={dev === 'console' ? 'active' : ''} onClick={() => setDev('console')}>
                  {extra(lang, 'console')}
                </button>
                <button className="close btn ghost sm" onClick={() => setDev(null)}>
                  ✕
                </button>
              </div>
              <div className="body">{dev === 'commands' ? <CommandBrowser connected={connected} /> : <Console connected={connected} />}</div>
            </aside>
          </>
        )}
      </div>
    </LangContext.Provider>
  )
}
