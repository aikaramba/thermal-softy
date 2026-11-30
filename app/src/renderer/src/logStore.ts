/** App-wide protocol log, collected from startup so the console keeps history while closed. */
const MAX = 1000
const lines: string[] = []
const listeners = new Set<() => void>()

window.thermal.onLog((l) => push(l))

export function push(l: string): void {
  lines.push(`${new Date().toLocaleTimeString()}  ${l}`)
  if (lines.length > MAX) lines.splice(0, lines.length - MAX)
  listeners.forEach((f) => f())
}
export const getLines = (): readonly string[] => lines
export function subscribe(f: () => void): () => void {
  listeners.add(f)
  return () => listeners.delete(f)
}
