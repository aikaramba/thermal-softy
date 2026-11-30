import data from '@shared/screens.generated.json'
import { hasCommand, hasSetter } from '../state/runtime'

/** What a control does, as extracted from the original layout + view-model. */
export type Action =
  | { kind: 'send'; command: string }
  | { kind: 'map'; map: Record<string, string>; default?: string }
  | { kind: 'toggle'; on: string; off: string }
  | { kind: 'param'; command: string; param: string }
  | { kind: 'multi'; commands: string[] }
  | { kind: 'handler'; command: string; param?: string }
  | { kind: 'named'; name: string }
  | { kind: 'local' }
  | { kind: 'app'; event: string }

interface Base {
  label?: string
  bind?: string
  name?: string
  visibleIf?: string[]
  enabledIf?: string
  action?: Action
}
export type Item =
  | (Base & { type: 'switch' })
  | (Base & { type: 'select'; options?: string[]; optionsFrom?: string })
  | (Base & { type: 'slider'; min: number; max: number; step: number })
  | (Base & { type: 'number' })
  | (Base & { type: 'button' })
  | (Base & { type: 'readout' })
  | (Base & { type: 'progress' })
  | (Base & { type: 'radio'; options: { label?: string; bind?: string; action?: Action }[] })

export interface Section {
  title: string
  items: Item[]
}
export interface Screen {
  id: string
  title: string
  sections: Section[]
}

export const SCREENS = data.screens as unknown as Screen[]
export const screenById = (id: string): Screen | undefined => SCREENS.find((s) => s.id === id)

/**
 * A control is "wired" when it runs the original's own logic: a translated
 * setter / command handler, a plain original command send, or a value that the
 * original only stores locally.
 */
export function actionWired(bind: string | undefined, a: Action | undefined): boolean {
  if (hasSetter(bind)) return true
  if (!a) return false
  if (a.kind === 'local' || a.kind === 'send') return true
  if (a.kind === 'handler') return hasCommand(a.command)
  return false
}

export function itemWired(it: Item): boolean {
  if (it.type === 'readout' || it.type === 'progress') return true
  if (it.type === 'radio') return it.options.some((o) => actionWired(o.bind, o.action))
  return actionWired(it.bind, it.action)
}
