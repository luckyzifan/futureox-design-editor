import { useRef } from 'react'
import { usePropertyText } from './property-interface-messages'
import { InputFamily } from './input-diagnostics'
import { isRelativeNumericExpression, propertyExpression, propertyUnit, type NumericUnit } from './numeric-expression'
import { DraftInput } from './DraftInput'
import { fieldStepDelta, NumberField } from './fields'

/** Mixed values are intentionally blank. A new value is an explicit batch edit. */
export function MixedNumberField({ label, value, onChange, min = -1e6, max = 1e6, step = 1, clampMinimum = false, clampRelative = false, bases, onExpression, onList, resolveExpression, unit = propertyUnit(label), unitSuffix, unitDescription, diagnosticFamily, historyLabel = label, formatValue, caption, displayText }: {
  unitDescription?: string
  unit?: NumericUnit
  unitSuffix?: string
  historyLabel?: string
  diagnosticFamily?: number
  formatValue?: (value: number) => string
  caption?: string
  /** Presentation text shown for a uniform non-numeric state, such as Auto. */
  displayText?: string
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
  /** Four semicolon-separated corner values (for example `10;20;30;40`). */
  onList?: (values: number[]) => void
  resolveExpression?: (text: string, base: number, index: number) => number | undefined
}) {
  const { tr, locale } = usePropertyText()
  const resetDraft = useRef<(() => void) | null>(null)
  const scrub = useRef<{ pointer: number; x: number; accumulated: number; emitted: number; originBase: number } | null>(null)
  const listValues = (text: string, fallback = 0): number[] | undefined => {
    if (!onList || !/[;；]/.test(text)) return undefined
    const parts = text.split(/[;；]/).map(part => part.trim())
    if (parts.length !== 4) return undefined
    const values = parts.map((part, index) => {
      try {
        return propertyExpression(part, (bases?.[index] ?? fallback), unit)
      } catch (error) { void error; return NaN }
    })
    if (!values.every(v => Number.isFinite(v) && v >= min && v <= max)) return undefined
    return values
  }
  if (value !== undefined) return <NumberField resolveInput={(resolveExpression && onExpression) || onList ? (text, original) => {
    const list = listValues(text, original)
    if (list) return { value: list[0], unitChanged: true, commit: () => onList?.(list) }
    if (!(resolveExpression && onExpression)) return undefined
    const result = resolveExpression(text, original, 0)
    if (result === undefined) return
    // A shared displayed value can represent different parent dimensions.
    // Validate every target before submitting the expression once.
    for (const [i, base] of (bases ?? [original]).entries()) {
      const v = resolveExpression(text, base, i)
      if (v === undefined || !Number.isFinite(v) || v < min || v > max) throw Error('输入值超出范围')
    }
    return { value: result, unitChanged: true, commit: () => onExpression(text) }
  } : undefined} unitDescription={unitDescription} historyLabel={historyLabel} unit={unit} unitSuffix={unitSuffix} diagnosticFamily={diagnosticFamily} label={label} caption={caption} formatValue={formatValue} displayText={displayText} value={value} min={min} max={max} step={step} clampMinimum={clampMinimum} clampRelative={clampRelative} onChange={onChange} />
  const parsed = (text: string, base = 0, index = 0) => { try { return resolveExpression?.(text, base, index) ?? propertyExpression(text, base, unit) } catch { return NaN } }
  const valid = (text: string) => {
    if (onList && /[;；]/.test(text)) return listValues(text, bases?.[0] ?? 0) !== undefined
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
  const applyScrub = (event: { pointerId: number; clientX: number; shiftKey: boolean; altKey: boolean }) => {
    const owner = scrub.current
    if (!owner || owner.pointer !== event.pointerId) return
    const dx = event.clientX - owner.x
    if (!dx) return
    owner.x = event.clientX
    const delta = dx * stepDelta(event.shiftKey, event.altKey)
    if (!Number.isFinite(delta)) return
    owner.accumulated += delta
    const rounded = Math.round(owner.accumulated * 10000) / 10000
    if (!rounded) return
    if (onExpression) {
      const relative = Math.round((rounded - owner.emitted) * 10000) / 10000
      if (!relative) return
      owner.emitted = rounded
      onExpression(`${relative > 0 ? '+' : '-'}=${Math.abs(relative)}`)
      resetDraft.current?.()
      return
    }
    const next = Math.max(min, Math.min(max, owner.originBase + rounded))
    onChange(next)
    resetDraft.current?.()
  }
  const scrubProps = {
    onPointerDown: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (event.button !== 0 || event.isPrimary === false) return
      event.preventDefault(); event.stopPropagation()
      const basesList = bases && bases.length ? bases : [0]
      const originBase = basesList.reduce((sum, item) => sum + item, 0) / basesList.length
      scrub.current = { pointer: event.pointerId, x: event.clientX, accumulated: 0, emitted: 0, originBase }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    onPointerMove: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (scrub.current?.pointer !== event.pointerId) return
      event.preventDefault()
      applyScrub(event)
    },
    onPointerUp: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (scrub.current?.pointer !== event.pointerId) return
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      scrub.current = null
    },
    onPointerCancel: () => { scrub.current = null },
    onLostPointerCapture: () => { scrub.current = null },
  }
  return <label className="number-field mixed-field"><span className="number-scrub" title={`${label}: ${tr('拖动调整数值')}`} aria-label={{ 'zh-CN': `拖动调整 ${label}`, en: `Drag to adjust ${label}` }[locale]} {...scrubProps}>{shownCaption}{unitDescription && <small title={unitDescription}>＊</small>}</span><DraftInput key="mixed" diagnosticFamily={InputFamily.mixed} resetRef={resetDraft} forwardHistoryKeys revertOnBlur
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
        const list = listValues(text, bases?.[0] ?? 0)
        if (list) onList?.(list)
        else if (onExpression) onExpression(text)
        else {
          const v = parsed(text)
          onChange(clampMinimum ? Math.max(min, v) : v)
        }
      }
    }}
  />{resolvedSuffix && <span className="number-unit" aria-hidden="true">{resolvedSuffix}</span>}</label>
}
