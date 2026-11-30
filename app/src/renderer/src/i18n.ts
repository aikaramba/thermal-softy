import { createContext, useContext } from 'react'
import screens from '@shared/screens.generated.json'
import enFixes from './locales/en-fixes.json'
import uk from './locales/uk.json'

/**
 * UI languages: English and Ukrainian only.
 *
 * Text comes from the original app's English string table (and literals in its
 * layouts). `en-fixes.json` replaces leftovers that the original showed in
 * Chinese or as raw resource keys; `uk.json` maps English text to Ukrainian.
 * Technical identifiers (register names, formats) are intentionally untranslated.
 */
export type Lang = 'en' | 'uk'
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'uk', label: 'Українська' },
]

const EN = screens.strings.en as Record<string, string>
const FIX = enFixes as Record<string, string>
const UK = uk as Record<string, string>

/** Strings our app adds on top of the original's. */
const EXTRA = {
  noCamera: { en: 'No camera connected', uk: 'Камеру не підключено' },
  plugIn: { en: 'Plug in a supported thermal camera and pick it above.', uk: 'Підключіть тепловізійну камеру та виберіть її вгорі.' },
  connect: { en: 'Connect', uk: 'Підключити' },
  disconnect: { en: 'Disconnect', uk: 'Відключити' },
  connected: { en: 'Connected', uk: 'Підключено' },
  connecting: { en: 'Connecting…', uk: 'Підключення…' },
  switching: { en: 'Switching mode…', uk: 'Зміна режиму…' },
  disconnected: { en: 'Not connected', uk: 'Не підключено' },
  error: { en: 'Error', uk: 'Помилка' },
  developer: { en: 'Developer', uk: 'Розробник' },
  commands: { en: 'Commands', uk: 'Команди' },
  console: { en: 'Protocol log', uk: 'Журнал протоколу' },
  zoom: { en: 'Zoom', uk: 'Зум' },
  freeze: { en: 'Freeze', uk: 'Заморожено' },
  stop: { en: 'Stop', uk: 'Стоп' },
  output: { en: 'Video output', uk: 'Вихід відео' },
  language: { en: 'Language', uk: 'Мова' },
  spot: { en: 'Spot', uk: 'Точка' },
  line: { en: 'Line', uk: 'Лінія' },
  rect: { en: 'Rectangle', uk: 'Прямокутник' },
  circle: { en: 'Circle', uk: 'Коло' },
  deleteSel: { en: 'Delete selected', uk: 'Видалити вибране' },
  clear: { en: 'Clear all', uk: 'Очистити все' },
  notWired: { en: 'not wired', uk: 'не підключено' },
  refresh: { en: 'Read settings from camera', uk: 'Зчитати налаштування з камери' },
  noControls: { en: 'Nothing on this screen applies to the connected camera.', uk: 'На цьому екрані немає налаштувань для підключеної камери.' },
} satisfies Record<string, Record<Lang, string>>

/** Translate a text that appears in the original UI. */
export function translate(lang: Lang, text: string | undefined | null): string {
  if (!text) return ''
  const english = FIX[text] ?? FIX[text.trim()] ?? text
  if (lang === 'en') return english
  return UK[english] ?? UK[english.trim()] ?? UK[text] ?? ukPattern(english) ?? english
}

/** Camera acknowledgement messages follow a few fixed English patterns. */
const UK_PATTERNS: [RegExp, (x: string) => string][] = [
  [/^Upload (.+?) successfully!$/, (x) => `${x}: вивантажено успішно`],
  [/^Update (.+?) successfully!$/, (x) => `${x}: оновлено успішно`],
  [/^Save (.+?) successfully!$/, (x) => `${x}: збережено успішно`],
  [/^Calculate (.+?) successfully!$/, (x) => `${x}: обчислено успішно`],
  [/^Load (.+?) successfully!$/, (x) => `${x}: завантажено успішно`],
  [/^Reset (.+?) successfully!$/, (x) => `${x}: скинуто успішно`],
  [/^Add (.+?) successfully!$/, (x) => `${x}: додано успішно`],
  [/^Delete (.+?) successfully!$/, (x) => `${x}: видалено успішно`],
  [/^Send (.+?) successfully!$/, (x) => `${x}: надіслано успішно`],
  [/^(.+?) collection (?:successfully|completed)!?$/, (x) => `${x}: збір завершено`],
]
function ukPattern(text: string): string | undefined {
  for (const [re, f] of UK_PATTERNS) {
    const m = re.exec(text.trim())
    if (m) return f(UK[m[1]] ?? m[1])
  }
  return undefined
}

export function extra(lang: Lang, key: keyof typeof EXTRA): string {
  return EXTRA[key][lang]
}

/** Original string by resource key (e.g. 'toolBar_Shutter'). */
export function str(lang: Lang, key: string): string {
  return translate(lang, EN[key] ?? key)
}

export const LangContext = createContext<Lang>('en')
export const useLang = (): Lang => useContext(LangContext)
