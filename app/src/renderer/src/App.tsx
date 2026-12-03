import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronsLeft, RefreshCw, ScrollText } from 'lucide-react'
import type { CameraStatus, DeviceInfo } from '@shared/ipc'
import { LangContext, str, extra, type Lang } from './i18n'
import { NAV, PaletteStrip, TitleBar, ToolRail } from './shell/Shell'
import { CameraPanel, type PanelSettings } from './screens/CameraPanel'
import { stats } from './render/colorize'
import { VideoStage, type StageHandle } from './stage/VideoStage'
import { ScreenView } from './screens/ScreenView'
import { AlgorithmView } from './screens/AlgorithmView'
import { screenById } from './screens/model'
import { onConnected, onDisconnected, onMessage, refreshAll } from './state/runtime'
import { CommandBrowser } from './components/CommandBrowser'
import { Console } from './components/Console'

const dataUrlBytes = (url: string): Uint8Array => Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0))
const loadSettings = (): PanelSettings => {
  try {
    const saved = JSON.parse(localStorage.getItem('panel') ?? '{}') as Partial<PanelSettings>
    return { processing: 'filtered', maxFps: 0, recordFormat: 'mp4', ...saved, lockRange: false }
  } catch {
    return { processing: 'filtered', maxFps: 0, recordFormat: 'mp4', lockRange: false }
  }
}
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

export function App(): React.JSX.Element {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('lang') === 'uk' ? 'uk' : 'en'))
  useEffect(() => localStorage.setItem('lang', lang), [lang])
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  const [selected, setSelected] = useState('')
  const [status, setStatus] = useState<CameraStatus>({ device: null, state: 'closed' })
  const [screen, setScreen] = useState('image')
  const [settings, setSettings] = useState<PanelSettings>(loadSettings)
  useEffect(() => localStorage.setItem('panel', JSON.stringify(settings)), [settings])
  const [cameraFps, setCameraFps] = useState(0)
  const [locked, setLocked] = useState<[number, number] | null>(null)
  const [palette, setPalette] = useState('IronRed')
  const [zoom, setZoom] = useState(1)
  const [frozen, setFrozen] = useState(false)
  const [recording, setRecording] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const [dev, setDev] = useState<null | 'commands' | 'console' | 'original'>(null)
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
          onContent={(c) => run(() => window.thermal.setVideoContent(c))}
          onConnect={() => run(() => (connected || status.state === 'error' ? window.thermal.close() : window.thermal.open(selected)))}
          lang={lang}
          onLang={setLang}
          onDev={() => setDev(dev ? null : 'commands')}
        />

        <section className="panel">
          <div className="panel-head">
            <h2>{lang === 'uk' ? 'Камера' : 'Camera'}</h2>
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
            <CameraPanel
              status={status}
              settings={settings}
              cameraFps={cameraFps}
              onLog={log}
              onSettings={(n) => {
                if (n.lockRange !== settings.lockRange) {
                  const f = stage.current?.lastFrame()
                  if (n.lockRange && f) {
                    const st = stats(f)
                    setLocked([st.min, st.max])
                  } else setLocked(null)
                }
                setSettings(n)
              }}
            />
          </div>
        </section>

        <main className="stage">
          <VideoStage
            ref={stage}
            palette={palette}
            zoom={zoom}
            frozen={frozen}
            lockedRange={locked}
            hasDevice={devices.length > 0}
            error={status.state === 'error' ? status.error : undefined}
            recording={recording}
            processing={settings.processing}
            maxFps={settings.maxFps}
            onFps={setCameraFps}
          />
          <PaletteStrip
            value={palette}
            onChange={(name, index) => {
              setPalette(name)
              // Palettes are applied by the app (works in every format); the camera's own palette is left alone.
              void index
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
          onRecord={() => {
            if (!recording) {
              if (settings.recordFormat === 'raw') {
                run(async () => {
                  const path = await window.thermal.startRawRecording(settings.maxFps)
                  if (path) setRecording(true)
                })
              } else {
                stage.current?.startRecording()
                setRecording(true)
              }
            } else {
              setRecording(false)
              if (settings.recordFormat === 'raw') {
                run(async () => {
                  const r = await window.thermal.stopRawRecording()
                  if (r) setLastLog(`saved ${r.frames} frames to ${r.path}`)
                })
              } else {
                run(async () => {
                  const b = await stage.current?.stopRecording()
                  if (!b) return
                  const bytes = new Uint8Array(await b.arrayBuffer())
                  const name = `thermal_${stamp()}.mp4`
                  const path = b.type.startsWith('video/mp4')
                    ? await window.thermal.saveFile(bytes, name, 'MP4 video', ['mp4'])
                    : await window.thermal.saveWebmAsMp4(bytes, name)
                  if (path) setLastLog(`saved ${path}`)
                })
              }
            }
          }}
          onSnapshot={() => {
            const url = stage.current?.snapshot()
            if (url) run(async () => {
              const path = await window.thermal.saveFile(dataUrlBytes(url), `thermal_${stamp()}.png`, 'PNG image', ['png'])
              if (path) setLastLog(`saved ${path}`)
            })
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
                <button className={dev === 'original' ? 'active' : ''} onClick={() => setDev('original')}>
                  {lang === 'uk' ? 'Екрани оригіналу' : 'Original screens'}
                </button>
                <button className="close btn ghost sm" onClick={() => setDev(null)}>
                  ✕
                </button>
              </div>
              <div className="body">
                {dev === 'commands' && <CommandBrowser connected={connected} />}
                {dev === 'console' && <Console connected={connected} />}
                {dev === 'original' && (
                  <div className="original-screens">
                    <p className="hint warn-box">
                      {lang === 'uk'
                        ? 'Усі екрани оригінальної програми, перенесені як є. Не перевірені на обладнанні: частина функцій не діє на цих камерах.'
                        : 'All screens of the original app, ported as-is. Not verified on hardware: some functions have no effect on these cameras.'}
                    </p>
                    <select className="select" value={screen} onChange={(e) => setScreen(e.target.value)}>
                      {NAV.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.key ? str(lang, n.key) : n.label}
                        </option>
                      ))}
                    </select>
                    {screen === 'algorithm' ? (
                      <AlgorithmView connected={connected} onLog={log} />
                    ) : (
                      current && <ScreenView key={current.id} screen={current} connected={connected} onLog={log} />
                    )}
                  </div>
                )}
              </div>
            </aside>
          </>
        )}
      </div>
    </LangContext.Provider>
  )
}
