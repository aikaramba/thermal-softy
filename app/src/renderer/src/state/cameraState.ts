import { useSyncExternalStore } from 'react'
import { DERIVED } from '@shared/readback.generated'

/**
 * View-model state as the UI sees it, keyed by the original property / field
 * names. Shared by all screens like the original's NotifyCenter-linked VMs.
 */
export type Value = any
const state = new Map<string, Value>()
const listeners = new Set<() => void>()
let version = 0
let pending = false

function emit(): void {
  version++
  // batch notifications from bursts of replies into one render
  if (pending) return
  pending = true
  queueMicrotask(() => {
    pending = false
    listeners.forEach((f) => f())
  })
}

export function get(key: string): Value | undefined {
  const d = DERIVED[key]
  if (d) {
    const base = state.get(d.key)
    return base === undefined ? undefined : Number(base) === d.eq
  }
  return state.get(key)
}

export function set(key: string, value: Value): void {
  const d = DERIVED[key]
  if (d) {
    if (value) state.set(d.key, d.eq)
  } else state.set(key, value)
  emit()
}

/** A throwaway view of the state for getters that write while computing. */
export function scratch(): { get: (k: string) => Value; set: (k: string, v: Value) => void } {
  const local = new Map<string, Value>()
  return { get: (k) => (local.has(k) ? local.get(k) : get(k)), set: (k, v) => local.set(k, v) }
}

export function clear(): void {
  state.clear()
  emit()
}

const subscribe = (f: () => void): (() => void) => {
  listeners.add(f)
  return () => listeners.delete(f)
}
/** Re-render when any camera setting changes. */
export function useCameraState(): number {
  return useSyncExternalStore(subscribe, () => version)
}
