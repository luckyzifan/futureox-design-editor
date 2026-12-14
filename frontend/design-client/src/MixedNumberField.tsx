import { usePropertyText } from './property-interface-messages'
import { InputFamily } from './input-diagnostics'
import { isRelativeNumericExpression, propertyExpression, propertyUnit, type NumericUnit } from './numeric-expression'
import { nudgePreference } from './nudge-preference'
import { DraftInput } from './DraftInput'
import { NumberField } from './fields'

/** Mixed values are intentionally blank. A new value is an explicit batch edit. */
export function MixedNumberField({ label, value, onChange, min = -1e6, max = 1e6, step = 1, clampRelative = false, bases, onExpression, unit = propertyUnit(label), unitSuffix, unitDescription, diagnosticFamily, historyLabel = label, formatValue, caption }: {
  unitDescription?: string
  unit?: NumericUnit
  unitSuffix?: string
  historyLabel?: string
  diagnosticFamily?: number
  formatValue?: (value: number) => string
  caption?: string
  label: string
  value: number | undefined
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  clampRelative?: boolean
  bases?: number[]
  onExpression?: (expression: string) => void
}) {
  const { tr } = usePropertyText()
  if (value !== undefined) return <NumberField unitDescription={unitDescription} historyLabel={historyLabel} unit={unit} unitSuffix={unitSuffix} diagnosticFamily={diagnosticFamily} label={label} caption={caption} formatValue={formatValue} value={value} min={min} max={max} step={step} clampRelative={clampRelative} onChange={onChange} />
  const parsed = (text: string, base = 0) => { try { return propertyExpression(text, base, unit) } catch { return NaN } }
  const valid = (text: string) => {
    if (!onExpression && (isRelativeNumericExpression(text) || unit !== 'percent' && text.includes('%'))) return false
    const clamp = clampRelative && isRelativeNumericExpression(text)
    return (bases || [0]).every(base => { const value = parsed(text, base); return Number.isFinite(value) && (clamp || (value >= min && value <= max)) })
  }
  const stepDelta = (shiftKey: boolean, altKey: boolean) => {
    if (unit === 'angle') return step * (shiftKey ? 15 : altKey ? 0.1 : 1)
    if (altKey) return step * 0.1
    const nudge = nudgePreference.getSnapshot()
    if (shiftKey) return step === 1 ? nudge.big : step * nudge.big
    return step === 1 ? nudge.small : step
  }
  const shownCaption = caption === undefined ? label : tr(caption)
  const resolvedSuffix = unitSuffix ?? (unit === 'percent' ? '%' : unit === 'angle' ? '°' : undefined)
  return <label className="number-field mixed-field"><span title={label}>{shownCaption}{unitDescription && <small title={unitDescription}>＊</small>}</span><DraftInput key={bases?.join(',') ?? 'mixed'} diagnosticFamily={InputFamily.mixed}
    aria-label={label} aria-description={[tr("所选图层的数值不同；输入数值可同时修改"), unitDescription].filter(Boolean).join("；")} title={unitDescription} value="" placeholder={tr("混合")}
    inputMode="decimal" normalize={(text) => text.trim()} validate={(text) => text === '' || valid(text)}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      event.preventDefault()
      const delta = stepDelta(event.shiftKey, event.altKey)
      const sign = event.key === 'ArrowUp' ? '+' : '-'
      const current = event.currentTarget.value.trim()
      if (!current && onExpression) {
        const expr = `${sign}=${delta}`
        if (valid(expr)) onExpression(expr)
        return
      }
      const base = current ? parsed(current, 0) : 0
      if (!Number.isFinite(base)) return
      const next = Math.max(min, Math.min(max, base + (event.key === 'ArrowUp' ? delta : -delta)))
      onChange(next)
    }}
    onCommit={(text) => { if (text.trim()) { if (onExpression) onExpression(text); else onChange(parsed(text)) } }}
  />{resolvedSuffix && <span className="number-unit" aria-hidden="true">{resolvedSuffix}</span>}</label>
}
