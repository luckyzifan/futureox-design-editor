import { usePropertyText } from './property-interface-messages'
import { createInputDiagnostics, dimensionExpectation, numericInputFamily, InputPhase } from './input-diagnostics'
import { isRelativeNumericExpression, propertyExpression, propertyUnit, type NumericUnit, type NumericVariables } from './numeric-expression'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { PendingEditContext } from './pending-edit-context'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { modalOwnsKeyboard } from './modal-keyboard'
import { nudgePreference } from './nudge-preference'
import { shortcutPlatform } from './shortcut-profiles'

const selectionKeyCache = new WeakMap<readonly string[], string>()
function selectionKey(selection: readonly string[]): string {
  let key = selectionKeyCache.get(selection)
  if (key === undefined) {
    key = JSON.stringify(selection)
    selectionKeyCache.set(selection, key)
  }
  return key
}
/** Injective target key for doc/page/selection without re-stringifying per render. */
function transformTargetKey(editor: { state: { doc: { id: string }; page: string; selection: readonly string[] } }): string {
  const { doc, page, selection } = editor.state
  return `${doc.id.length}:${doc.id}${page.length}:${page}${selectionKey(selection)}`
}
// A single window pair tracks the Option/Alt scrub cursor for every field; the
// attribute ships the intent to CSS without per-input key listeners.
let altScrubUsers = 0
const syncAltScrub = (event: KeyboardEvent) => {
  if (typeof document !== 'undefined') document.documentElement?.toggleAttribute?.('data-alt-scrub', event.altKey)
}
const clearAltScrub = () => {
  if (typeof document !== 'undefined') document.documentElement?.removeAttribute?.('data-alt-scrub')
}
function retainAltScrub() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {}
  if (altScrubUsers++ === 0) {
    window.addEventListener('keydown', syncAltScrub, true)
    window.addEventListener('keyup', syncAltScrub, true)
    window.addEventListener('blur', clearAltScrub)
  }
  return () => {
    if (--altScrubUsers === 0) {
      window.removeEventListener('keydown', syncAltScrub, true)
      window.removeEventListener('keyup', syncAltScrub, true)
      window.removeEventListener('blur', clearAltScrub)
      clearAltScrub()
    }
  }
}
// Chromium/Electron report pointer-lock refusal as a rejected Promise instead
// of a synchronous throw; handle both shapes so the already-captured pointer
// stays the scrub mechanism without an unhandled rejection.
function requestPointerLockQuietly(element: EventTarget | null) {
  const lockable = element as HTMLElement & { requestPointerLock?: () => unknown }
  try { return Promise.resolve(lockable.requestPointerLock?.()).catch(() => undefined) } catch { return undefined }
}
export function CalculatedDimension({ label, value }: { label: 'W' | 'H'; value: number | undefined }) {
  const { tr } = usePropertyText()
  return <label className="number-field calculated-dimension"><span>{label}</span>
    <input type="text" role="spinbutton" aria-label={label} disabled
      value={value === undefined ? '' : Number(value.toFixed(2))} placeholder={tr('混合')} />
  </label>
}

export function sliderDisplayValue(value: number, scale: number) {
  return scale === 1 ? value : Number((value * scale).toPrecision(12))
}
export function sliderEditedValue(value: number, scale: number) {
  return scale === 1 ? value : Number((value / scale).toPrecision(12))
}
/** Arrow-key step for a numeric field. Custom keyboard nudges are spatial
 * (length) preferences; counts, weights and percentages keep their own step. */
export function fieldStepDelta(unit: NumericUnit, step: number, shiftKey: boolean, fine: boolean) {
  if (unit === 'angle') return step * (shiftKey ? 15 : fine ? 0.1 : 1)
  if (fine) return step * 0.1
  if (unit === 'length') {
    const nudge = nudgePreference.getSnapshot()
    if (shiftKey) return step === 1 ? nudge.big : step * nudge.big
    return step === 1 ? nudge.small : step
  }
  return shiftKey ? step * 10 : step
}
// A state object is immutable per publication, so every mounted field shares
// one target serialization for it instead of re-running JSON.stringify on render.
const fieldTargets = new WeakMap<object, string>()
function fieldTarget(editor: { state: { doc: { id: string }; page: string; selection: readonly string[] } }) {
  const state = editor.state
  let target = fieldTargets.get(state)
  if (target === undefined) {
    target = transformTargetKey(editor)
    fieldTargets.set(state, target)
  }
  return target
}

export function NumberField({ label, value, onChange, onScrubChange = onChange, resolveInput, variables, liveDimensionSteps = false, disabled = false, autoFocus = false, commitEqualValue = false, min = -1e6, max = 1e6, clampMinimum = false, clampMaximum = false, clampRelative = false, rejectInvalidOnSubmit = false, step = 1, unit = propertyUnit(label), unitSuffix, hideUnitSuffix = false, unitDescription, diagnosticFamily, historyLabel = label, formatValue, caption, sliderLabel, sliderStep = step, sliderScale = 1, sliderResetValue, sliderMarks, placeholder, displayText, testId, onSubmit, onCancel }: {
  label: string
  value: number
  onChange: (v: number) => void
  /** Only a scrub that has already acquired its editor transaction uses this callback. */
  onScrubChange?: (v: number) => void
  liveDimensionSteps?: boolean
  disabled?: boolean
  autoFocus?: boolean
  commitEqualValue?: boolean
  resolveInput?: (text: string, original: number) => { value: number; unitChanged?: boolean; commit?: (value: number) => void } | undefined
  variables?: NumericVariables
  min?: number
  max?: number
  clampMinimum?: boolean
  clampMaximum?: boolean
  clampRelative?: boolean
  /** Keep an invalid draft and report validity on Enter instead of rolling it
   * back; menu fields use this so rejected input shows a prompt and stays open. */
  rejectInvalidOnSubmit?: boolean
  step?: number
  unitDescription?: string
  /** Stable semantic label for history; independent from localized presentation. */
  historyLabel?: string
  diagnosticFamily?: number
  unit?: NumericUnit
  unitSuffix?: string
  /** The surrounding unit select owns the visible suffix; keep parsing/aria semantics. */
  hideUnitSuffix?: boolean
  /** Display-only. The committed number stays full precision until the field edits it. */
  formatValue?: (value: number) => string
  /** Short mark shown in the field. `label` remains the accessible name. */
  caption?: string
  sliderLabel?: string
  sliderStep?: number | 'any'
  /** Display-only multiplier for the range track. The authored number and its
   * spinbutton keep full precision; only the slider's visible scale changes. */
  sliderScale?: number
  /** Double-click reset in the displayed slider's units. */
  sliderResetValue?: number
  /** Optional authored detents displayed along the slider (display units). */
  sliderMarks?: readonly number[]
  placeholder?: string
  /** Presentation text shown while the authored numeric value is unchanged (e.g. Auto). */
  displayText?: string
  testId?: string
  /** Enter committed a valid value; hosts use this to close menus and refocus. */
  onSubmit?: () => void
  /** Escape reverted the draft; hosts use this to close menus and restore trigger focus. */
  onCancel?: () => void
}) {
  const { locale, tr } = usePropertyText()
  const marksBaseId = useId()
  const editor = useContext(PendingEditContext)
  const family = diagnosticFamily ?? numericInputFamily(label)
  const diagnostic = useMemo(() => createInputDiagnostics(editor, family), [editor, family])
  useEffect(() => () => diagnostic.dispose(), [diagnostic])
  const input = useRef<HTMLInputElement>(null), dirty = useRef(false), composing = useRef(false)
  const validationMessage = useRef('')
  const setValidity = (message: string) => {
    validationMessage.current = message
    input.current?.setCustomValidity(message ? tr(message) : '')
  }
  useEffect(() => {
    if (validationMessage.current) input.current?.setCustomValidity(tr(validationMessage.current))
  }, [tr])
  const draft = useRef(String(value)), original = useRef(value), session = useRef(editor?.sessionGeneration)
  // A retained field belongs to the target at first input, not its mount session.
  // Locale changes do not alter this identity; equal values on another target do.
  const target = () => editor ? fieldTarget(editor) : ''
  const renderedSession = editor?.sessionGeneration, renderedTarget = target()
  const draftRevision = useRef(0), committingValue = useRef<number | null>(null)
  const initialDisplay = useRef('')
  const draftTarget = useRef(renderedTarget)
  const ownsDraft = () => !editor || (editor.sessionGeneration === session.current && target() === draftTarget.current)
  const startDraft = () => {
    if (dirty.current || composing.current) return
    // Bind the callback's rendered target, never a newer live selection.
    session.current = renderedSession
    draftTarget.current = renderedTarget
    original.current = committingValue.current ?? value
    initialDisplay.current = displayText ?? shown(original.current)
    draft.current = String(original.current)
  }
  const changed = () => { if (editor) pendingEditsChanged(editor) }
  const revertDraft = () => {
    original.current = value
    draft.current = String(value)
    dirty.current = false
    if (input.current) input.current.value = displayText ?? shown(value)
    setValidity('')
    changed()
  }
  const finish = (revertInvalid = false, keepResolverError = false) => {
    if (!dirty.current && !composing.current) return true
    if (composing.current) return false
    diagnostic.start()
    let v: number
    let resolved: ReturnType<NonNullable<typeof resolveInput>>, reason = ''
    try {
      resolved = resolveInput?.(draft.current, original.current)
      v = resolved?.value ?? propertyExpression(draft.current, original.current, unit, variables)
    } catch (error) {
      v = NaN
      if (resolveInput && error instanceof Error) reason = error.message
    }
    const finite = Number.isFinite(v)
    if (finite) {
      if (clampMinimum && v < min) v = min
      if (clampMaximum && v > max) v = max
      if (clampRelative && isRelativeNumericExpression(draft.current)) v = Math.max(min, Math.min(max, v))
    }
    const stale = editor && (!ownsDraft() || value !== original.current)
    // A resolver may explicitly own the empty draft (for example clearing a
    // line-height field to restore Auto); otherwise empty stays invalid.
    const emptyOwned = !draft.current.trim() && !!resolved?.commit && !!resolved.unitChanged
    if ((!draft.current.trim() && !emptyOwned) || !finite || !Number.isFinite(v) || v < min || v > max || stale) {
      diagnostic.valid(false)
      if (revertInvalid && !(keepResolverError && !stale && reason)) {
        diagnostic.cancel()
        revertDraft()
        return true
      }
      setValidity(!stale && reason ? reason : '请输入有效数值；若属性已变化，请按 Esc 取消后重试')
      input.current?.reportValidity()
      return false
    }
    diagnostic.valid(true)
    // Backspacing back to the exact initial rounded display string (e.g.
    // "100.13" for underlying 100.125) must not overwrite subpixel precision.
    const revertedToInitialDisplay = !commitEqualValue && !resolved?.unitChanged &&
      draft.current.trim() === initialDisplay.current.trim()
    const changedValue = !revertedToInitialDisplay && (commitEqualValue || v !== original.current || !!resolved?.unitChanged)
    if (revertedToInitialDisplay) {
      dirty.current = false
      draft.current = String(original.current)
      if (input.current) input.current.value = initialDisplay.current
      setValidity('')
      changed()
      diagnostic.finish(false, true)
      return true
    }
    const compare = dimensionExpectation(editor, family, v)
    const revision = draftRevision.current, previousOriginal = original.current
    const previousDraft = draft.current, ownerSession = session.current, ownerTarget = draftTarget.current
    // Retire this draft before onChange publishes synchronously. A subscriber
    // may type another draft into this same DOM input while the commit returns.
    original.current = v; dirty.current = false
    if (changedValue) {
      const before = editor?.state.doc
      if (editor) editor.lastChangeOutcome = 'idle'
      committingValue.current = v
      try { (resolved?.commit ?? onChange)(v) } finally { committingValue.current = null }
      if (editor && editor.state.doc === before) {
        if (editor.lastChangeOutcome === 'unchanged') {
          if (draftRevision.current === revision) {
            original.current = value
            draft.current = String(value)
            dirty.current = false
            if (input.current) input.current.value = displayText ?? shown(value)
            setValidity('')
            changed()
          }
          diagnostic.finish(false, true)
          return draftRevision.current === revision && !dirty.current && !composing.current &&
            editor.sessionGeneration === ownerSession && target() === ownerTarget
        }
        if (draftRevision.current === revision) {
          original.current = previousOriginal; draft.current = previousDraft; dirty.current = true
        }
        diagnostic.finish(false, false); return false
      }
    }
    diagnostic.finish(changedValue, !!editor || !changedValue, compare())
    if (draftRevision.current !== revision || (editor &&
      (editor.sessionGeneration !== ownerSession || target() !== ownerTarget))) return false
    draft.current = String(v)
    if (input.current) input.current.value = shown(v)
    setValidity('')
    committingValue.current = v
    try { changed() } finally { committingValue.current = null }
    // Pending-edit listeners are synchronous too; they may own a fresh draft
    // after the commit. Do not let this old Enter blur or submit that input.
    return draftRevision.current === revision && !dirty.current && !composing.current &&
      (!editor || (editor.sessionGeneration === ownerSession && target() === ownerTarget))
  }
  const formatRef = useRef(formatValue)
  formatRef.current = formatValue
  const scrub = useRef<{
    pointer: number
    x: number
    lastX: number
    base: number
    accumulated: number
    session?: number
    moved?: boolean
    last?: number
    locked?: boolean
    raf?: number
  } | null>(null)
  const range = useRef<{ pointer: number; base: number; session?: number; last?: number } | null>(null)
  const cancelledRange = useRef<{ pointer: number; base: number } | null>(null)
  const rangeInput = useRef<HTMLInputElement>(null)
  const stepDelta = (shiftKey: boolean, fine: boolean) => fieldStepDelta(unit, step, shiftKey, fine)
  useEffect(() => retainAltScrub(), [])
  const flushScrub = () => {
    const owner = scrub.current
    if (!owner) return
    if (owner.raf !== undefined) {
      cancelAnimationFrame(owner.raf)
      owner.raf = undefined
    }
    if (!owner.moved || (editor && editor.sessionGeneration !== owner.session)) return
    const next = Math.min(max, Math.max(min, owner.base + owner.accumulated))
    owner.last = next
    if (editor) onScrubChange(next)
    else onChange(next)
    if (input.current) input.current.value = shown(next)
  }
  const flushScrubRef = useRef(flushScrub)
  flushScrubRef.current = flushScrub
  const applyScrub = (event: { pointerId: number; clientX: number; movementX?: number; target?: EventTarget | null }, immediate = false) => {
    const owner = scrub.current
    if (!owner || owner.pointer !== event.pointerId || (editor && editor.sessionGeneration !== owner.session)) return
    const lockTarget = typeof document !== 'undefined' ? document.pointerLockElement : null
    owner.locked = !!lockTarget && lockTarget === event.target
    // Pointer lock keeps reporting movementX after the system cursor hits the
    // display edge, so right-edge inspectors scrub without a physical wall.
    // Integrate weighted per-step deltas so toggling Alt/Shift mid-scrub never
    // multiplies prior travel and causes value teleportation (#4970).
    const stepDx = owner.locked ? (event.movementX ?? 0) : (event.clientX - owner.lastX)
    owner.lastX = event.clientX
    if (stepDx !== 0) {
      owner.accumulated = Math.min(max - owner.base, Math.max(min - owner.base,
        owner.accumulated + stepDx * stepDelta(scrubModifiers.current.shiftKey, scrubModifiers.current.altKey)))
      owner.moved = true
    }
    if (!owner.moved) return
    if (immediate || typeof requestAnimationFrame !== 'function') {
      flushScrubRef.current()
      return
    }
    if (owner.raf === undefined) {
      owner.raf = requestAnimationFrame(() => {
        if (scrub.current === owner) owner.raf = undefined
        flushScrubRef.current()
      })
    }
  }
  // Pointer-move events under pointer lock may not carry modifier state on the
  // element; track the last observed modifiers from the originating gesture.
  const scrubModifiers = useRef({ altKey: false, shiftKey: false })
  const trackScrubModifiers = (event: { altKey: boolean; shiftKey: boolean }) => {
    scrubModifiers.current = { altKey: event.altKey, shiftKey: event.shiftKey }
  }
  const finishScrub = (cancel: boolean, restoreStandalone = true) => {
    const owner = scrub.current
    if (owner?.raf !== undefined) {
      cancelAnimationFrame(owner.raf)
      owner.raf = undefined
    }
    scrub.current = null
    if (typeof document !== 'undefined' && document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      try { document.exitPointerLock() } catch { /* Hosts without pointer lock fall back to capture. */ }
    }
    if (!owner) { if (!range.current) releaseGestureListeners(); return }
    if (owner.session !== undefined && editor && editor.sessionGeneration !== owner.session) {
      if (!range.current) releaseGestureListeners()
      return
    }
    if (cancel) {
      if (editor && editor.sessionGeneration === owner.session) editor.cancel()
      // Standalone controls own no Editor transaction. Revert only a value
      // that reached onChange, like the range gesture below.
      else if (restoreStandalone && owner.last !== undefined && owner.last !== owner.base) onChange(owner.base)
      draft.current = String(owner.base); dirty.current = false
      if (input.current) input.current.value = shown(owner.base)
    } else if (editor && editor.sessionGeneration === owner.session) editor.commit()
    if (!range.current) releaseGestureListeners()
  }
  const startScrub = (event: { button: number; isPrimary: boolean; pointerId: number; clientX: number; altKey: boolean; shiftKey: boolean; currentTarget: HTMLElement; preventDefault(): void; stopPropagation(): void }) => {
    if (disabled || event.button !== 0 || !event.isPrimary || composing.current || !finish() || editor?.interactionActive || editor?.readOnly) return false
    event.preventDefault(); event.stopPropagation()
    if (editor && !editor.begin(`调整 ${historyLabel}`)) return false
    trackScrubModifiers(event)
    scrub.current = { pointer: event.pointerId, x: event.clientX, lastX: event.clientX, base: original.current, accumulated: 0, session: editor?.sessionGeneration }
    ensureGestureListeners()
    diagnostic.event(InputPhase.scrub)
    const target = event.currentTarget
    target.setPointerCapture?.(event.pointerId)
    requestPointerLockQuietly(target)
    return true
  }
  const stopScrub = (cancel: boolean, restoreStandalone = true) => finishScrub(cancel, restoreStandalone)
  const finishRange = (cancel: boolean, suppressRemaining = false) => {
    const owner = range.current
    range.current = null
    if (!owner) { if (!scrub.current && !cancelledRange.current) releaseGestureListeners(); return }
    if (cancel && suppressRemaining) {
      cancelledRange.current = { pointer: owner.pointer, base: owner.base }
      const target = rangeInput.current
      if (target) {
        try { if (target.hasPointerCapture?.(owner.pointer)) target.releasePointerCapture(owner.pointer) } catch (error) { void error }
        target.value = String(sliderDisplayValue(owner.base, sliderScale))
      }
    } else if (cancelledRange.current?.pointer === owner.pointer) {
      cancelledRange.current = null
    }
    if (owner.session !== undefined && editor && editor.sessionGeneration !== owner.session) {
      if (!scrub.current && !cancelledRange.current) releaseGestureListeners()
      return
    }
    if (cancel) {
      if (editor && editor.sessionGeneration === owner.session) editor.cancel()
      else if (owner.last !== undefined && owner.last !== owner.base) onChange(owner.base)
      if (input.current) input.current.value = shown(owner.base)
    } else {
      const target = rangeInput.current
      if (target && !dirty.current) {
        const next = Number(target.value)
        if (Number.isFinite(next)) {
          const edited = authoredValue(next)
          if (edited !== (owner.last ?? owner.base)) { owner.last = edited; onChange(edited) }
        }
      }
      if (editor && editor.sessionGeneration === owner.session) editor.commit()
    }
    if (!scrub.current && !cancelledRange.current) releaseGestureListeners()
  }
  const applyScrubRef = useRef(applyScrub)
  applyScrubRef.current = applyScrub
  const stopScrubRef = useRef(stopScrub)
  stopScrubRef.current = stopScrub
  const stopRangeRef = useRef(finishRange)
  stopRangeRef.current = finishRange
  // Global capture listeners exist only while a scrub or range drag is live;
  // an idle field (the common case in a wide inspector) owns none.
  const gestureListeners = useRef<(() => void) | null>(null)
  const ensureGestureListeners = () => {
    if (gestureListeners.current) return
    if (typeof window === 'undefined' || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (!scrub.current && !range.current)) return
      event.preventDefault(); event.stopPropagation()
      if (scrub.current) stopScrubRef.current(true)
      if (range.current) stopRangeRef.current(true, true)
    }
    const move = (event: PointerEvent) => {
      const owner = scrub.current
      if (!owner || owner.pointer !== event.pointerId) return
      // Pointer lock keeps delivering movementX; modifiers ride along on moves.
      scrubModifiers.current = { altKey: event.altKey, shiftKey: event.shiftKey }
      applyScrubRef.current({ pointerId: event.pointerId, clientX: event.clientX, movementX: event.movementX, target: event.target })
    }
    const up = (event: PointerEvent) => {
      const owner = scrub.current
      if (!owner || owner.pointer !== event.pointerId) return
      scrubModifiers.current = { altKey: event.altKey, shiftKey: event.shiftKey }
      applyScrubRef.current({ pointerId: event.pointerId, clientX: event.clientX, movementX: event.movementX, target: event.target }, true)
      stopScrubRef.current(false)
    }
    const cancelMove = (event: PointerEvent) => {
      const owner = scrub.current
      if (!owner || owner.pointer !== event.pointerId) return
      stopScrubRef.current(true)
    }
    const rangeUp = (event: PointerEvent) => {
      if (cancelledRange.current?.pointer === event.pointerId) {
        cancelledRange.current = null
        releaseGestureListeners()
        return
      }
      const owner = range.current
      if (!owner || owner.pointer !== event.pointerId) return
      stopRangeRef.current(false)
    }
    const rangeCancel = (event: PointerEvent) => {
      if (cancelledRange.current?.pointer === event.pointerId) {
        cancelledRange.current = null
        releaseGestureListeners()
        return
      }
      const owner = range.current
      if (!owner || owner.pointer !== event.pointerId) return
      stopRangeRef.current(true)
    }
    const lockChange = () => {
      // Esc exits pointer lock before the platform delivers a keydown; losing
      // the lock mid-gesture is the cancel signal.
      if (scrub.current && !document.pointerLockElement) stopScrubRef.current(true)
    }
    const onBlur = () => {
      if (scrub.current) stopScrubRef.current(true)
      if (range.current) stopRangeRef.current(true, true)
    }
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', onBlur)
    document.addEventListener('pointermove', move, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', cancelMove, true)
    document.addEventListener('pointerlockchange', lockChange)
    window.addEventListener('pointerup', rangeUp, true)
    window.addEventListener('pointercancel', rangeCancel, true)
    document.addEventListener('pointerup', rangeUp, true)
    document.addEventListener('pointercancel', rangeCancel, true)
    gestureListeners.current = () => {
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('pointermove', move, true)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', cancelMove, true)
      document.removeEventListener('pointerlockchange', lockChange)
      window.removeEventListener('pointerup', rangeUp, true)
      window.removeEventListener('pointercancel', rangeCancel, true)
      document.removeEventListener('pointerup', rangeUp, true)
      document.removeEventListener('pointercancel', rangeCancel, true)
      gestureListeners.current = null
    }
  }
  const releaseGestureListeners = (force = false) => {
    if (!force && (scrub.current || range.current || cancelledRange.current)) return
    gestureListeners.current?.()
  }
  // On teardown the surrounding standalone panel owns cleanup of its own
  // preview. Calling onChange here could reopen a just-cancelled transaction.
  useEffect(() => () => { cancelledRange.current = null; stopScrub(true, false); stopRangeRef.current(true); releaseGestureListeners(true) }, [editor])
  const commit = useRef(finish); commit.current = finish
  useEffect(() => editor ? registerPendingEdit(editor, {
    dirty: () => dirty.current || composing.current,
    ownsTarget: target => target === input.current,
    revertOnBlur: true,
    commit: () => commit.current(),
  }) : undefined, [editor])
  const shown = (next: number) => formatRef.current
    ? formatRef.current(next)
    : String(Number(next.toFixed(2)))
  useLayoutEffect(() => {
    if (!autoFocus || !input.current) return
    input.current.focus({ preventScroll: true })
    input.current.select()
  }, [autoFocus])
  useEffect(() => {
    if (!dirty.current && !composing.current) {
      original.current = value; draft.current = String(value)
      if (input.current) input.current.value = displayText ?? shown(value)
    }
  }, [value, displayText])
  const shownLabel = tr(label)
  const resolvedUnitSuffix = unitSuffix ?? (unit === 'percent' ? '%' : unit === 'angle' ? '°' : undefined)
  const rawCaption = caption === undefined ? shownLabel : tr(caption)
  const shownCaption = caption === undefined && resolvedUnitSuffix
    ? rawCaption.replace(
        resolvedUnitSuffix === '%'
          ? /\s*(?:\(%\)|（%）|%)\s*$/
          : resolvedUnitSuffix === '°'
            ? /\s*(?:\(°\)|（°）|°)\s*$/
            : /$^/,
        '',
      ) || rawCaption
    : rawCaption
  // Linux and Windows have no Option key; their fine-adjust scrub modifier is Alt.
  const scrubHelp = shortcutPlatform() === 'mac'
    ? tr("拖动调整数值；Shift 加速，Option 精细调整")
    : tr("拖动调整数值；Shift 加速，Alt 精细调整")
  const shownUnit = unitDescription ? tr(unitDescription) : undefined
  const field = <label className="number-field">
    {/* Pointer-only scrub handle. Keeping it out of the tab order prevents a
        focused label from letting canvas digits/Backspace edit or delete the
        selected layer; the input owns keyboard spinbutton semantics. */}
    <span className="number-scrub" title={`${shownLabel}: ${scrubHelp}`} aria-disabled={disabled || undefined} aria-label={locale === 'en' ? `Adjust ${shownLabel} by dragging` : `拖动调整 ${shownLabel}`} aria-description={shownUnit ? `${scrubHelp}${locale === 'en' ? '; ' : '；'}${shownUnit}` : undefined}
      onPointerDown={event => {
        if (startScrub(event)) {
          input.current?.focus({ preventScroll: true })
          input.current?.select()
        }
      }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); stopScrub(true) } }}
    >{shownCaption}{shownUnit && <small title={shownUnit}>＊</small>}</span>
    <input ref={input} data-document-number={editor ? '' : undefined} data-testid={testId} disabled={disabled} placeholder={placeholder} aria-label={shownLabel} aria-description={shownUnit} type="text" inputMode={resolveInput ? 'text' : 'decimal'} role="spinbutton" aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} title={shownUnit ? `${value}${locale === 'en' ? '; ' : '；'}${shownUnit}` : String(value)} defaultValue={displayText ?? shown(value)}
      onFocus={(e) => { diagnostic.event(InputPhase.focus); if (!dirty.current) e.currentTarget.select() }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        // Option/Alt over the input body scrubs like the caption handle; a plain
        // click still focuses and edits text (Figma UI3 muscle memory).
        if (!(event.altKey || event.getModifierState?.('Alt'))) return
        startScrub(event)
      }}
      onChange={(e) => { startDraft(); draftRevision.current++; diagnostic.start(); draft.current = e.currentTarget.value; dirty.current = true; setValidity(''); changed() }}
      onCompositionStart={() => { startDraft(); draftRevision.current++; diagnostic.start(); diagnostic.event(InputPhase.compositionStart); composing.current = true; changed() }}
      onCompositionEnd={(e) => { if (!composing.current) return; draftRevision.current++; diagnostic.event(InputPhase.compositionEnd); composing.current = false; draft.current = e.currentTarget.value; dirty.current = true; changed() }}
      onBlur={() => { diagnostic.event(InputPhase.blur); finish(true) }}
      onKeyDown={(e) => {
        if (composing.current || e.nativeEvent.isComposing) return
        if (editor && !dirty.current && !e.altKey && e.ctrlKey !== e.metaKey && e.key.toLowerCase() === 'z' &&
            !modalOwnsKeyboard(e.currentTarget) && !editor.interactionActive && !editor.state.busy) {
          e.preventDefault()
          e.stopPropagation()
          if (e.shiftKey) editor.redo()
          else editor.undo()
          return
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          const publishStep = !dirty.current
          startDraft()
          draftRevision.current++
          try {
            const fineStep = e.altKey
            const base = draft.current.trim() ? propertyExpression(draft.current, original.current, unit, variables) : original.current
            const next = Math.min(max, Math.max(min, base + (e.key === 'ArrowUp' ? 1 : -1) * stepDelta(e.shiftKey, fineStep)))
            draft.current = String(next); dirty.current = true; e.currentTarget.value = shown(next); changed()
            if (publishStep) finish()
          } catch { setValidity('请先修正数值表达式') }
        }
        if (e.key === 'Escape') {
          e.preventDefault(); e.stopPropagation(); diagnostic.cancel(); original.current = value; draft.current = String(value); dirty.current = false
          e.currentTarget.value = displayText ?? shown(value); setValidity(''); changed()
          if (onCancel) {
            onCancel()
            return
          }
          const inDialog = !!e.currentTarget.closest('[role="dialog"],[popover],.layout-handle-input,.guide-properties')
          e.currentTarget.blur()
          if (liveDimensionSteps || !inDialog) {
            document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
          }
        }
        if (e.key === 'Enter' && finish(!rejectInvalidOnSubmit, true)) {
          const inDialog = !!e.currentTarget.closest('[role="dialog"],[popover],.layout-handle-input,.guide-properties')
          onSubmit?.()
          e.currentTarget.blur()
          if (!onSubmit && (liveDimensionSteps || !inDialog)) {
            document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
          }
        }
      }}
    />
    {resolvedUnitSuffix && !hideUnitSuffix && (
      <span className="number-unit" aria-hidden="true">{resolvedUnitSuffix}</span>
    )}
  </label>
  if (!sliderLabel) return field
  // The slider may present a friendlier 0–100 scale while the authored value
  // keeps its original units. Conversion is exact only on actual edits.
  const sliderValue = (v: number) => sliderDisplayValue(v, sliderScale)
  const authoredValue = (v: number) => sliderEditedValue(v, sliderScale)
  const sliderStepValue = typeof sliderStep === 'number' && sliderScale !== 1
    ? Number((sliderStep * sliderScale).toPrecision(12))
    : sliderStep
  const marksId = sliderMarks?.length ? `${marksBaseId}-marks` : undefined
  return <div className="number-field-with-slider">
    <input ref={rangeInput} type="range" disabled={disabled} aria-label={tr(sliderLabel)} min={sliderValue(min)} max={sliderValue(max)} step={sliderStepValue} value={sliderValue(value)} list={marksId}
      onPointerDown={event => {
        if (disabled || event.button !== 0 || !event.isPrimary || editor?.interactionActive || editor?.state.busy || editor?.readOnly || !finish()) { event.preventDefault(); return }
        event.stopPropagation()
        cancelledRange.current = null
        if (editor && !editor.begin(`调整 ${historyLabel}`)) { event.preventDefault(); return }
        range.current = { pointer: event.pointerId, base: value, session: editor?.sessionGeneration, last: value }
        ensureGestureListeners()
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onChange={event => {
        if (cancelledRange.current) {
          event.currentTarget.value = String(sliderValue(cancelledRange.current.base))
          return
        }
        if (editor?.interactionActive && range.current?.session !== editor.sessionGeneration) return
        const next = Number(event.target.value)
        if (!dirty.current && Number.isFinite(next)) {
          const edited = authoredValue(next)
          if (range.current) range.current.last = edited
          onChange(edited)
        }
      }}
      onPointerUp={event => {
        if (cancelledRange.current?.pointer === event.pointerId) {
          cancelledRange.current = null
          releaseGestureListeners()
          return
        }
        if (range.current?.pointer === event.pointerId) finishRange(false)
      }}
      onPointerCancel={event => {
        if (cancelledRange.current?.pointer === event.pointerId) {
          cancelledRange.current = null
          releaseGestureListeners()
          return
        }
        if (range.current?.pointer === event.pointerId) finishRange(true)
      }}
      onLostPointerCapture={event => { if (range.current?.pointer === event.pointerId) finishRange(true, true) }}
      onDoubleClick={sliderResetValue === undefined ? undefined : () => {
        if (editor?.interactionActive || editor?.state.busy || !finish()) return
        if (value !== sliderResetValue) onChange(sliderResetValue)
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && range.current) { event.preventDefault(); event.stopPropagation(); finishRange(true, true); return }
        if (cancelledRange.current && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
          cancelledRange.current = null
          releaseGestureListeners()
        }
      }}
    />
    {sliderMarks?.length ? <datalist id={marksId}>{sliderMarks.map(mark => <option key={mark} value={sliderValue(mark)} />)}</datalist> : null}
    {sliderMarks?.length ? <span className="number-slider-ticks" aria-hidden="true">
      {sliderMarks.map(mark => {
        const at = ((sliderValue(mark) - sliderValue(min)) / Math.max(1e-9, sliderValue(max) - sliderValue(min))) * 100
        return <span key={mark} data-mark={String(mark)} style={{ left: `${Math.max(0, Math.min(100, at))}%` }} />
      })}
    </span> : null}
    {field}
  </div>
}
