import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CH, type ThermalApi } from '../shared/ipc'

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const h = (_e: IpcRendererEvent, v: T): void => cb(v)
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.removeListener(channel, h)
}

const api: ThermalApi = {
  listDevices: () => ipcRenderer.invoke(CH.listDevices),
  open: (id) => ipcRenderer.invoke(CH.open, id),
  close: () => ipcRenderer.invoke(CH.close),
  sendCommand: (id, values) => ipcRenderer.invoke(CH.sendCommand, id, values),
  sendRaw: (bytes) => ipcRenderer.invoke(CH.sendRaw, bytes),
  query: (page, sub) => ipcRenderer.invoke(CH.query, page, sub),
  setVideoContent: (content) => ipcRenderer.invoke(CH.setVideoContent, content),
  onDevices: (cb) => subscribe(CH.devices, cb),
  onFrame: (cb) => subscribe(CH.frame, cb),
  onReply: (cb) => subscribe(CH.reply, cb),
  onLog: (cb) => subscribe(CH.log, cb),
  onStatus: (cb) => subscribe(CH.status, cb),
  saveFile: (data, name, filterName, ext) => ipcRenderer.invoke(CH.saveFile, data, name, filterName, ext),
  startRawRecording: (maxFps) => ipcRenderer.invoke(CH.rawStart, maxFps),
  stopRawRecording: () => ipcRenderer.invoke(CH.rawStop),
  saveWebmAsMp4: (webm, name) => ipcRenderer.invoke(CH.webmToMp4, webm, name),
}

contextBridge.exposeInMainWorld('thermal', api)
