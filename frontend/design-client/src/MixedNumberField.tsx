import { useContext, useEffect, useRef } from 'react'
import { PendingEditContext } from './pending-edit-context'
import type { Editor } from './engine'
import { modalOwnsKeyboard } from './modal-keyboard'
import { usePropertyText } from './property-interface-messages'
import { InputFamily } from './input-diagnostics'
import { isRelativeNumericExpression, propertyExpression, propertyUnit, type NumericUnit, type NumericVariables } from './numeric-expression'
import { DraftInput } from './DraftInput'
import { fieldStepDelta, NumberField } from './fields'

/** Mixed values are intentionally blank. A new value is an explicit batch edit. */
export function MixedNumberField({ label, value, onChange, disabled = false, min = -1e6, max = 1e6, step = 1, clampMinimum = false, clampRelative = false, bases, variables, onExpression, onList, resolveExpression, unit = propertyUnit(label), unitSuffix, unitDescription, diagnosticFamily, historyLabel = label, formatValue, caption, displayText }: {
  disabled?: boolean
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
  variables?: NumericVariables | readonly (NumericVariables | undefined)[]
  onExpression?: (expression: string) => void
  /** Four semicolon-separated corner values (for example `10;20;30;40`). */
  onList?: (values: number[]) => void
  resolveExpression?: (text: string, base: number, index: number) => number | undefined
}) {
  const { tr, locale } = usePropertyText()
  const resetDraft = useRef<(() => void) | null>(null)
  const editor = useContext(PendingEditContext)
  const scrub = useRef<{ pointer: number; x: number; accumulated: number; applied: number; base: number; session?: number; editor: Editor | null; doc?: string; page?: string; selection?: string; target: HTMLElement; cleanup: () => void } | null>(null)
  const finishScrub = (cancel: boolean, restoreStandalone = true) => {
    const owner = scrub.current
    if (!owner) return
    scrub.current = null
    owner.cleanup()
    try {
      if (owner.target.hasPointerCapture?.(owner.pointer)) owner.target.releasePointerCapture(owner.pointer)
    } catch (error) { void error }
    if (owner.editor && owner.editor.sessionGeneration === owner.session && owner.editor.interactionActive) {
      if (cancel) owner.editor.cancel()
      else owner.editor.commit()
    } else if (!owner.editor && cancel && restoreStandalone && owner.applied) {
      if (onExpression) onExpression(`${owner.applied > 0 ? '-' : '+'}=${Math.abs(owner.applied)}`)
      else onChange(owner.base)
    }
    resetDraft.current?.()
  }
  const finishScrubRef = useRef(finishScrub)
  finishScrubRef.current = finishScrub
  useEffect(() => () => finishScrubRef.current(true, false), [editor])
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
  const isVarsList = (v: typeof variables): v is readonly (NumericVariables | undefined)[] => Array.isArray(v)
  const varsAt = (index: number): NumericVariables | undefined => isVarsList(variables) ? variables[index] : variables
  const hasVariableReference = (text: string): boolean => {
    if (!variables) return false
    const sample = isVarsList(variables) ? variables.find(Boolean) : variables
    if (!sample) return false
    const matches = text.match(/[a-z]+/gi)
    return !!matches && matches.some(token => Object.prototype.hasOwnProperty.call(sample, token.toLowerCase()))
  }
  if (value !== undefined && !scrub.current) return <NumberField resolveInput={(resolveExpression && onExpression) || (variables && onExpression) || onList ? (text, original) => {
    const list = listValues(text, original)
    if (list) return { value: list[0], unitChanged: true, commit: () => onList?.(list) }
    if (!onExpression) return undefined
    const resolvedFirst = resolveExpression?.(text, original, 0)
    const useVars = resolvedFirst === undefined && hasVariableReference(text)
    if (resolvedFirst === undefined && !useVars) return undefined
    // A shared displayed value can represent different parent dimensions or
    // per-layer variables (for example `h*2`). Validate every target before
    // submitting the expression once.
    let firstResult: number | undefined
    for (const [i, base] of (bases ?? [original]).entries()) {
      const v = resolveExpression?.(text, base, i) ?? (useVars ? propertyExpression(text, base, unit, varsAt(i)) : undefined)
      if (v === undefined || !Number.isFinite(v) || (!clampMinimum && v < min) || v > max) throw Error('输入值超出范围')
      if (i === 0) firstResult = clampMinimum ? Math.max(min, v) : v
    }
    if (firstResult === undefined) return undefined
    return { value: firstResult, unitChanged: true, commit: () => onExpression(text) }
  } : undefined} disabled={disabled} unitDescription={unitDescription} historyLabel={historyLabel} unit={unit} unitSuffix={unitSuffix} diagnosticFamily={diagnosticFamily} label={label} caption={caption} formatValue={formatValue} displayText={displayText} value={value} min={min} max={max} step={step} clampMinimum={clampMinimum} clampRelative={clampRelative} onChange={onChange} />
  const parsed = (text: string, base = 0, index = 0) => {
    try { return resolveExpression?.(text, base, index) ?? propertyExpression(text, base, unit, varsAt(index)) }
    catch { return NaN }
  }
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
    if (editor !== owner.editor || editor && (editor.sessionGeneration !== owner.session || !editor.interactionActive || editor.state.doc.id !== owner.doc || editor.state.page !== owner.page || JSON.stringify(editor.state.selection) !== owner.selection)) {
      finishScrub(true, false)
      return
    }
    const dx = event.clientX - owner.x
    if (!dx) return
    owner.x = event.clientX
    const delta = dx * stepDelta(event.shiftKey, event.altKey)
    if (!Number.isFinite(delta)) return
    owner.accumulated += delta
    const rounded = Math.round(owner.accumulated * 10000) / 10000
    if (rounded === owner.applied) return
    if (onExpression) {
      if (editor) {
        const before = editor.state.doc
        if (rounded === 0) editor.previewFromTransactionBase()
        else editor.previewFromTransactionBase(() => onExpression(`${rounded > 0 ? '+' : '-'}=${Math.abs(rounded)}`))
        if (editor.state.doc !== before || editor.lastChangeOutcome === 'unchanged' || rounded === 0) owner.applied = rounded
      } else {
        const increment = Math.round((rounded - owner.applied) * 10000) / 10000
        if (!increment) return
        onExpression(`${increment > 0 ? '+' : '-'}=${Math.abs(increment)}`)
        owner.applied = rounded
      }
    } else {
      const before = editor?.state.doc
      onChange(Math.max(min, Math.min(max, owner.base + rounded)))
      if (!editor || editor.state.doc !== before || editor.lastChangeOutcome === 'unchanged') owner.applied = rounded
    }
    resetDraft.current?.()
  }
  const scrubProps = {
    onPointerDown: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (disabled || event.button !== 0 || event.isPrimary === false || scrub.current || editor?.interactionActive || editor?.state.busy || editor?.readOnly) return
      // Mixed values have no shared numeric origin without either relative
      // expression support or explicit per-target bases; fail closed instead
      // of inventing 0 and collapsing mixed values to 1 on drag.
      if (!onExpression && !(bases && bases.length)) return
      event.preventDefault(); event.stopPropagation()
      const baseList = bases && bases.length ? bases : [0]
      const target = event.currentTarget
      const cancel = (key: KeyboardEvent) => {
        if (key.key !== 'Escape' || key.defaultPrevented || key.isComposing || key.keyCode === 229 ||
            key.ctrlKey || key.metaKey || key.altKey || key.shiftKey || modalOwnsKeyboard(key.target)) return
        key.preventDefault(); key.stopPropagation(); finishScrubRef.current(true)
      }
      const blur = () => finishScrubRef.current(true)
      const cleanup = () => { document.removeEventListener('keydown', cancel, true); window.removeEventListener('blur', blur) }
      editor?.begin(`调整 ${historyLabel}`)
      if (editor && !editor.interactionActive) return
      scrub.current = { pointer: event.pointerId, x: event.clientX, accumulated: 0, applied: 0, base: baseList.reduce((sum, value) => sum + value, 0) / baseList.length, session: editor?.sessionGeneration, editor, doc: editor?.state.doc.id, page: editor?.state.page, selection: editor ? JSON.stringify(editor.state.selection) : undefined, target, cleanup }
      document.addEventListener('keydown', cancel, true)
      window.addEventListener('blur', blur)
      try { target.setPointerCapture?.(event.pointerId) } catch (error) { void error }
    },
    onPointerMove: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (!scrub.current || scrub.current.pointer !== event.pointerId) return
      event.preventDefault()
      applyScrub(event)
    },
    onPointerUp: (event: React.PointerEvent<HTMLSpanElement>) => {
      if (!scrub.current || scrub.current.pointer !== event.pointerId) return
      finishScrub(false)
    },
    onPointerCancel: (event: React.PointerEvent<HTMLSpanElement>) => { if (scrub.current && scrub.current.pointer === event.pointerId) finishScrub(true) },
    onLostPointerCapture: (event: React.PointerEvent<HTMLSpanElement>) => { if (scrub.current && scrub.current.pointer === event.pointerId) finishScrub(true) },
  }
  return <label className="number-field mixed-field"><span className="number-scrub" title={`${label}: ${tr('拖动调整数值')}`} aria-label={{ 'zh-CN': `拖动调整 ${label}`, en: `Drag to adjust ${label}` }[locale]} {...scrubProps}>{shownCaption}{unitDescription && <small title={unitDescription}>＊</small>}</span><DraftInput key="mixed" disabled={disabled} diagnosticFamily={InputFamily.mixed} resetRef={resetDraft} forwardHistoryKeys revertOnBlur
    aria-label={label} aria-description={[tr("所选图层的数值不同；输入数值可同时修改"), unitDescription].filter(Boolean).join("；")} title={unitDescription} value="" placeholder={tr("混合")}
    inputMode="decimal" normalize={(text) => text.trim()} validate={(text) => text === '' || valid(text)}
    onKeyDown={(event) => {
      if (disabled || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
          event.metaKey || event.ctrlKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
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
            // Preserve explicit addition. Multiplication and division use
            // shorthand so the nudge applies after scaling each base.
            : `${op === '+' ? '+=' : op}(${rhs})${sign}${delta}`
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
