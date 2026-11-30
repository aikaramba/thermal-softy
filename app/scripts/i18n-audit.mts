/** Lists visible texts that stay untranslated in Ukrainian (excluding technical identifiers). */
import screens from '../src/shared/screens.generated.json' with { type: 'json' }
import fixes from '../src/renderer/src/locales/en-fixes.json' with { type: 'json' }
import uk from '../src/renderer/src/locales/uk.json' with { type: 'json' }
const texts = new Set<string>(Object.values(screens.strings.en))
const walk = (o: unknown): void => {
  if (Array.isArray(o)) return o.forEach(walk)
  if (o && typeof o === 'object')
    for (const [k, v] of Object.entries(o)) {
      if ((k === 'label' || k === 'title') && typeof v === 'string') texts.add(v)
      else if (k === 'options' && Array.isArray(v)) v.forEach((x) => (typeof x === 'string' ? texts.add(x) : walk(x)))
      else walk(v)
    }
}
walk(screens.screens)
// identifiers: no spaces and contains digits/underscores/caps runs, or known acronyms/formats
const ident = (t: string): boolean =>
  /^[\s]*[A-Za-z0-9_\-\[\].:@+/()%~]+[\s]*$/.test(t) && (/[0-9_\[\]]/.test(t) || /^[A-Z0-9+\-/()]+$/.test(t.trim()) || /^[a-z]+[A-Z]/.test(t.trim()) || /^[A-Z][a-z]+[A-Z]/.test(t.trim()))
const missing = [...texts].filter((t) => {
  const en = (fixes as Record<string, string>)[t] ?? t
  if ((uk as Record<string, string>)[en] || (uk as Record<string, string>)[en.trim()]) return false
  if (/[一-鿿]/.test(en)) return true
  return !ident(en) && /[a-z]{3}/i.test(en)
})
console.log(missing.length, 'untranslated:')
console.log(missing.sort().join('\n'))
