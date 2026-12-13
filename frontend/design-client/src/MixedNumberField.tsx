import { usePropertyText } from './property-interface-messages'
import { InputFamily } from './input-diagnostics'
import { isRelativeNumericExpression, propertyExpression, propertyUnit, type NumericUnit } from './numeric-expression'
import { DraftInput } from './DraftInput'
import { NumberField } from './fields'

/** Mixed values are intentionally blank. A new value is an explicit batch edit. */
export function MixedNumberField({ label, value, onChange, min = -1e6, max = 1e6, clampRelative = false, bases, onExpression, unit = propertyUnit(label), unitDescription, diagnosticFamily, historyLabel = label, formatValue, caption }: {
  unitDescription?: string
  unit?: NumericUnit
  historyLabel?: string
  diagnosticFamily?: number
  formatValue?: (value: number) => string
  caption?: string
  label: string
  value: number | undefined
  onChange: (value: number) => void
  min?: number
  max?: number
  clampRelative?: boolean
  bases?: number[]
  onExpression?: (expression: string) => void
}) {
  const { tr } = usePropertyText()
  if (value !== undefined) return <NumberField unitDescription={unitDescription} historyLabel={historyLabel} unit={unit} diagnosticFamily={diagnosticFamily} label={label} caption={caption} formatValue={formatValue} value={value} min={min} max={max} clampRelative={clampRelative} onChange={onChange} />
  const parsed = (text: string, base = 0) => { try { return propertyExpression(text, base, unit) } catch { return NaN } }
  const valid = (text: string) => {
    if (!onExpression && (isRelativeNumericExpression(text) || unit !== 'percent' && text.includes('%'))) return false
    const clamp = clampRelative && isRelativeNumericExpression(text)
    return (bases || [0]).every(base => { const value = parsed(text, base); return Number.isFinite(value) && (clamp || (value >= min && value <= max)) })
  }
  const shownCaption = caption === undefined ? label : tr(caption)
  return <label className="number-field mixed-field"><span title={label}>{shownCaption}{unitDescription && <small title={unitDescription}>＊</small>}</span><DraftInput diagnosticFamily={InputFamily.mixed}
    aria-label={label} aria-description={[tr("所选图层的数值不同；输入数值可同时修改"), unitDescription].filter(Boolean).join("；")} title={unitDescription} value="" placeholder={tr("混合")}
    inputMode="decimal" normalize={(text) => text.trim()} validate={(text) => text === '' || valid(text)}
    onCommit={(text) => { if (text.trim()) { if (onExpression) onExpression(text); else onChange(parsed(text)) } }}
  /></label>
}
