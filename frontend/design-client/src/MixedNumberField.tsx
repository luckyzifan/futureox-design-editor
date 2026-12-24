import { useRef } from 'react'
import { usePropertyText } from './property-interface-messages'
import { InputFamily } from './input-diagnostics'
import { isRelativeNumericExpression, propertyExpression, propertyUnit, type NumericUnit } from './numeric-expression'
import { DraftInput } from './DraftInput'
import { fieldStepDelta, NumberField } from './fields'

/** Mixed values are intentionally blank. A new value is an explicit batch edit. */
export function MixedNumberField({ label, value, onChange, min = -1e6, max = 1e6, step = 1, clampMinimum = false, clampRelative = false, bases, onExpression, resolveExpression, unit = propertyUnit(label), unitSuffix, unitDescription, diagnosticFamily, historyLabel = label, formatValue, caption }: {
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
  clampMinimum?: boolean
  clampRelative?: boolean
  bases?: number[]
  onExpression?: (expression: string) => void
  resolveExpression?: (text: string, base: number, index: number) => number | undefined
}) {
  const { tr } = usePropertyText()
  const resetDraft = useRef<(() => void) | null>(null)
  if (value !== undefined) return <NumberField resolveInput={resolveExpression && onExpression ? (text, original) => {
    const result = resolveExpression(text, original, 0)
    if (result === undefined) return
    // A shared displayed value can represent different parent dimensions.
    // Validate every target before submitting the expression once.
    for (const [i, base] of (bases ?? [original]).entries()) {
      const v = resolveExpression(text, base, i)
      if (v === undefined || !Number.isFinite(v) || v < min || v > max) throw Error('输入值超出范围')
    }
    return { value: result, unitChanged: true, commit: () => onExpression(text) }
  } : undefined} unitDescription={unitDescription} historyLabel={historyLabel} unit={unit} unitSuffix={unitSuffix} diagnosticFamily={diagnosticFamily} label={label} caption={caption} formatValue={formatValue} value={value} min={min} max={max} step={step} clampMinimum={clampMinimum} clampRelative={clampRelative} onChange={onChange} />
  const parsed = (text: string, base = 0, index = 0) => { try { return resolveExpression?.(text, base, index) ?? propertyExpression(text, base, unit) } catch { return NaN } }
  const valid = (text: string) => {
    if (!onExpression && (isRelativeNumericExpression(text) || unit !== 'percent' && text.includes('%'))) return false
    const clamp = clampRelative && isRelativeNumericExpression(text)
    return (bases || [0]).every((base, i) => {
      const val = parsed(text, base, i)
      return Number.isFinite(val) && (clamp || ((clampMinimum || val >= min) && val <= max))
    })
  }
  const stepDelta = (shiftKey: boolean, altKey: boolean) => fieldStepDelta(unit, step, shiftKey, altKey)
  const shownCaption = caption === undefined ? label : tr(caption)
  const resolvedSuffix = unitSuffix ?? (unit === 'percent' ? '%' : unit === 'angle' ? '°' : undefined)
  return <label className="number-field mixed-field"><span title={label}>{shownCaption}{unitDescription && <small title={unitDescription}>＊</small>}</span><DraftInput key="mixed" diagnosticFamily={InputFamily.mixed} resetRef={resetDraft} forwardHistoryKeys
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
      // Mixed values have no shared base to step from without a relative
      // expression; inventing 0 would collapse e.g. 24px/36px text to 1px.
      if (!current) return
      if (onExpression && (isRelativeNumericExpression(current) || (unit !== 'percent' && current.includes('%')))) {
        const explicit = current.match(/^([+\-*/])=(.*)$/s)
        let expr: string
        if (explicit) {
          const [, op, rhs] = explicit
          expr = op === '-'
            ? `-=(${rhs})${sign === '+' ? '-' : '+'}${delta}`
            : `${op}(${rhs})${sign}${delta}`
        } else if (/^[+*/]/.test(current)) {
          expr = `${current}${sign}${delta}`
        } else {
          expr = `(${current})${sign}${delta}`
        }
        if (valid(expr)) {
          onExpression(expr)
          resetDraft.current?.()
        }
        return
      }
      const base = parsed(current, 0)
      if (!Number.isFinite(base)) return
      const next = Math.max(min, Math.min(max, base + (event.key === 'ArrowUp' ? delta : -delta)))
      onChange(next)
      resetDraft.current?.()
    }}
    onCommit={(text) => {
      if (text.trim()) {
        if (onExpression) onExpression(text)
        else {
          const v = parsed(text)
          onChange(clampMinimum ? Math.max(min, v) : v)
        }
      }
    }}
  />{resolvedSuffix && <span className="number-unit" aria-hidden="true">{resolvedSuffix}</span>}</label>
}
