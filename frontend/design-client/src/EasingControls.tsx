import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { AppSelect } from './AppSelect'
import {
  CUBIC_BEZIER_PRESETS,
  SPRING_PRESETS,
  easeInOut,
  sampleEasingCurvePoints,
  spring,
  type Easing,
  type NamedEasing,
} from './animation'
import { useEditorInteractionActive, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { isCompositionKey } from './modal-keyboard'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { useInterfacePreferences } from './interface-preference'

const CUBIC_Y_MIN = -10
const CUBIC_Y_MAX = 10

const CUBIC_PRESET_LABELS: Readonly<Record<string, string>> = {
  'ease-in-out': '缓入缓出',
  'ease-out': '缓出',
  'ease-in': '缓入',
  snappy: '利落',
  overshoot: '过冲',
}

const SPRING_PRESET_LABELS: Readonly<Record<string, string>> = {
  gentle: '柔和',
  bouncy: '弹性',
  snappy: '利落',
}

function clampRange(value: number, min: number, max: number, fallback: number): number {
  const n = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
  return Object.is(n, -0) ? 0 : n
}

/** Clamp cubic/spring easing parameters to the kernel-validated bounds. */
export function clampEasing(easing: Easing): Easing {
  if (easing.kind === 'cubic') {
    return {
      kind: 'cubic',
      x1: clampRange(easing.x1, 0, 1, 0.42),
      y1: clampRange(easing.y1, CUBIC_Y_MIN, CUBIC_Y_MAX, 0),
      x2: clampRange(easing.x2, 0, 1, 0.58),
      y2: clampRange(easing.y2, CUBIC_Y_MIN, CUBIC_Y_MAX, 1),
    }
  }
  if (easing.kind === 'spring') {
    return {
      kind: 'spring',
      mass: clampRange(easing.mass, 0.0001, 1000, 1),
      stiffness: clampRange(easing.stiffness, 0.01, 1e6, 200),
      damping: clampRange(easing.damping, 0, 1e5, 20),
      velocity: clampRange(easing.velocity, -10000, 10000, 0),
    }
  }
  return easing
}

const CURVE_W = 180
const CURVE_H = 120
const CURVE_PAD_X = 20
const CURVE_PAD_Y = 24
const PLOT_W = CURVE_W - CURVE_PAD_X * 2
const PLOT_H = CURVE_H - CURVE_PAD_Y * 2

type DragState = {
  handle: 'p1' | 'p2'
  pointerId: number | undefined
  target: SVGCircleElement
  yMin: number
  yMax: number
  start: Easing
  value: Easing
}

function isCubic(easing: Easing): easing is Extract<Easing, { kind: 'cubic' }> {
  return easing.kind === 'cubic'
}

function EasingNumberInput({
  label,
  value,
  min,
  max,
  disabled,
  editor,
  en,
  onCommit,
  onAlert,
}: {
  label: string
  value: number
  min: number
  max: number
  disabled?: boolean
  editor?: Editor | null
  en: boolean
  onCommit: (next: number) => void
  onAlert: (message: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const draftRef = useRef<string | null>(null)
  const valueRef = useRef(value)
  valueRef.current = value
  const composingRef = useRef(false)
  const committingRef = useRef(false)
  const displayed = draft ?? String(value)
  const trimmedDraft = draft !== null ? draft.trim() : ''
  const parsedDraft = draft !== null && trimmedDraft !== '' ? Number(trimmedDraft) : Number.NaN
  const invalid = draft !== null && (!Number.isFinite(parsedDraft) || parsedDraft < min || parsedDraft > max)
  const isDirty = useCallback(
    () => !disabled && (composingRef.current || (draftRef.current !== null && draftRef.current !== String(valueRef.current))),
    [disabled],
  )

  const prevValueRef = useRef(value)
  useEffect(() => {
    if (Object.is(prevValueRef.current, value)) return
    prevValueRef.current = value
    if (draftRef.current !== null || composingRef.current) {
      draftRef.current = null
      composingRef.current = false
      setDraft(null)
      if (editor) pendingEditsChanged(editor)
    }
  }, [value, editor])

  useEffect(() => {
    if (disabled && draftRef.current !== null) {
      draftRef.current = null
      composingRef.current = false
      setDraft(null)
      if (editor) pendingEditsChanged(editor)
    }
  }, [disabled, editor])

  const commit = (raw: string): boolean => {
    if (disabled) {
      draftRef.current = null
      setDraft(null)
      if (editor) pendingEditsChanged(editor)
      return true
    }
    if (composingRef.current) return false
    const trimmed = raw.trim()
    draftRef.current = null
    setDraft(null)
    if (editor) pendingEditsChanged(editor)
    if (!trimmed) {
      onAlert('')
      return true
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      onAlert(en ? `${label} must be a valid number between ${min} and ${max}.` : `${label}必须是 ${min} 至 ${max} 之间的有效数值。`)
      return true
    }
    const clamped = clampRange(parsed, min, max, value)
    if (parsed < min || parsed > max) {
      onAlert(en
        ? `${label} must be between ${min} and ${max}; clamped to ${clamped}.`
        : `${label}超出范围（${min} 至 ${max}），已调整为 ${clamped}。`)
    } else {
      onAlert('')
    }
    if (clamped !== value) {
      committingRef.current = true
      try {
        onCommit(clamped)
      } finally {
        committingRef.current = false
      }
    }
    return true
  }
  const commitRef = useRef(() => (draftRef.current === null ? true : commit(draftRef.current)))
  commitRef.current = () => (draftRef.current === null ? true : commit(draftRef.current))

  useEffect(() => editor ? registerPendingEdit(editor, {
    dirty: () => !committingRef.current && isDirty(),
    ownsTarget: target => target === inputRef.current,
    revertOnBlur: true,
    commit: () => commitRef.current(),
  }) : undefined, [editor, isDirty])

  return (
    <label>
      {label}
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        aria-label={label}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        value={displayed}
        onChange={(e) => {
          if (disabled) return
          const next = e.currentTarget.value
          draftRef.current = next
          setDraft(next)
          const trimmed = next.trim()
          if (trimmed && trimmed !== '-' && trimmed !== '.' && trimmed !== '-.') {
            const parsed = Number(trimmed)
            if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
              onAlert(en ? `${label} must be between ${min} and ${max}.` : `${label}需在 ${min} 至 ${max} 之间。`)
            } else {
              onAlert('')
            }
          } else {
            onAlert('')
          }
          if (editor) pendingEditsChanged(editor)
        }}
        onCompositionStart={() => {
          composingRef.current = true
          if (editor) pendingEditsChanged(editor)
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false
          draftRef.current = e.currentTarget.value
          setDraft(e.currentTarget.value)
          if (editor) pendingEditsChanged(editor)
        }}
        onBlur={(e) => {
          if (draftRef.current !== null) void commit(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (composingRef.current || isCompositionKey(e.nativeEvent)) return
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit(e.currentTarget.value)
          } else if (e.key === 'Escape') {
            if (draftRef.current === null) return
            e.preventDefault()
            e.stopPropagation()
            draftRef.current = null
            setDraft(null)
            onAlert('')
            if (editor) pendingEditsChanged(editor)
          }
        }}
      />
    </label>
  )
}

export function EasingControls({
  value,
  onChange,
  durationMs = 1000,
  disabled = false,
  readOnly = false,
  editor: explicitEditor,
}: {
  value: Easing
  onChange: (value: Easing) => void
  durationMs?: number
  disabled?: boolean
  readOnly?: boolean
  editor?: Editor
}) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const inheritedEditor = useContext(PendingEditContext)
  const editor = explicitEditor ?? inheritedEditor
  const editorReadOnly = useEditorReadOnly(editor)
  const editorInteractionActive = useEditorInteractionActive(editor)
  const subscribeEditorBusy = useCallback(
    (listener: () => void) => (editor && typeof editor.subscribe === 'function' ? editor.subscribe(listener) : () => {}),
    [editor],
  )
  const editorBusy = useSyncExternalStore(
    subscribeEditorBusy,
    () => Boolean(editor?.state?.busy),
    () => Boolean(editor?.state?.busy),
  )
  const en = locale === 'en'
  const isDisabled = Boolean(disabled || readOnly || editorReadOnly || editor?.readOnly || editorBusy || editorInteractionActive)
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [preview, setPreview] = useState<Easing | null>(null)
  const [validationAlert, setValidationAlert] = useState('')
  const safeValue = useMemo(() => clampEasing(value), [value])
  const safeDurationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000
  const active = preview ?? safeValue

  const curvePoints = useMemo(
    () => sampleEasingCurvePoints(active, active.kind === 'spring' ? 64 : 48, safeDurationMs),
    [active, safeDurationMs],
  )

  const computedRange = useMemo(() => {
    let min = 0
    let max = 1
    for (const pt of curvePoints) {
      if (!Number.isFinite(pt.y)) continue
      if (pt.y < min) min = pt.y
      if (pt.y > max) max = pt.y
    }
    if (active.kind === 'cubic') {
      min = Math.min(min, active.y1, active.y2)
      max = Math.max(max, active.y1, active.y2)
    }
    const lo = Math.min(-0.2, Math.floor(min * 5) / 5)
    const hi = Math.max(1.2, Math.ceil(max * 5) / 5)
    return { yMin: lo, yMax: hi }
  }, [curvePoints, active])

  // Lock the vertical plot coordinate space while dragging so moving a handle
  // above yMax never feeds back into fromClientPoint and spirals to the limit.
  const yMin = dragRef.current ? dragRef.current.yMin : computedRange.yMin
  const yMax = dragRef.current ? dragRef.current.yMax : computedRange.yMax

  const toSvgX = (t: number) => CURVE_PAD_X + t * PLOT_W
  const toSvgY = (y: number) => {
    const span = Math.max(0.001, yMax - yMin)
    return CURVE_PAD_Y + ((yMax - y) / span) * PLOT_H
  }
  const fromClientPoint = (clientX: number, clientY: number, rangeMin = yMin, rangeMax = yMax) => {
    const rect = svgRef.current?.getBoundingClientRect()
    const width = rect && rect.width > 0 ? rect.width : CURVE_W
    const height = rect && rect.height > 0 ? rect.height : CURVE_H
    const left = rect ? rect.left : 0
    const top = rect ? rect.top : 0
    const localX = ((clientX - left) / width) * CURVE_W
    const localY = ((clientY - top) / height) * CURVE_H
    const x = Math.round(Math.min(1, Math.max(0, (localX - CURVE_PAD_X) / PLOT_W)) * 100) / 100
    const span = Math.max(0.001, rangeMax - rangeMin)
    const rawY = rangeMax - ((localY - CURVE_PAD_Y) / PLOT_H) * span
    const y = Math.round(Math.min(CUBIC_Y_MAX, Math.max(CUBIC_Y_MIN, rawY)) * 100) / 100
    return { x, y }
  }

  const updateHandle = (handle: 'p1' | 'p2', x: number, y: number) => {
    if (isDisabled || !isCubic(active)) return
    const nextX = Object.is(x, -0) ? 0 : x
    const nextY = Object.is(y, -0) ? 0 : y
    if (handle === 'p1' ? (active.x1 === nextX && active.y1 === nextY) : (active.x2 === nextX && active.y2 === nextY)) {
      return
    }
    if (editor && !commitPendingEdits(editor)) return
    setValidationAlert('')
    if (handle === 'p1') onChange({ ...active, x1: nextX, y1: nextY })
    else onChange({ ...active, x2: nextX, y2: nextY })
  }

  const endDrag = (commit: boolean, e?: ReactPointerEvent<SVGElement>) => {
    const drag = dragRef.current
    if (!drag) return
    if (e && drag.pointerId !== undefined && e.pointerId !== undefined && drag.pointerId !== e.pointerId) return
    e?.stopPropagation?.()
    dragRef.current = null
    if (drag.pointerId !== undefined) {
      try { drag.target.releasePointerCapture?.(drag.pointerId) } catch (error) { void error }
    }
    setPreview(null)
    if (!commit || isDisabled || !isCubic(drag.start) || !isCubic(drag.value)) return
    const start = drag.start
    const final = drag.value
    if (start.x1 === final.x1 && start.y1 === final.y1 && start.x2 === final.x2 && start.y2 === final.y2) return
    setValidationAlert('')
    onChange(final)
  }
  const endDragRef = useRef(endDrag)
  endDragRef.current = endDrag

  const beginDrag = (handle: 'p1' | 'p2', e: ReactPointerEvent<SVGCircleElement>) => {
    if (isDisabled || !isCubic(safeValue)) return
    if ((e.button !== undefined && e.button !== 0) || e.isPrimary === false) return
    if (editor && !commitPendingEdits(editor)) return
    if (dragRef.current) endDrag(false)
    e.preventDefault?.()
    e.stopPropagation?.()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const start: Easing = { ...safeValue }
    dragRef.current = {
      handle,
      pointerId: e.pointerId,
      target: e.currentTarget,
      yMin: computedRange.yMin,
      yMax: computedRange.yMax,
      start,
      value: start,
    }
    setPreview(start)
  }

  const moveDrag = (clientX: number, clientY: number, pointerId?: number) => {
    const drag = dragRef.current
    if (!drag || !isCubic(drag.value)) return
    if (drag.pointerId !== undefined && pointerId !== undefined && drag.pointerId !== pointerId) return
    const { x, y } = fromClientPoint(clientX, clientY, drag.yMin, drag.yMax)
    const next: Easing =
      drag.handle === 'p1'
        ? { ...drag.value, x1: x, y1: y }
        : { ...drag.value, x2: x, y2: y }
    drag.value = next
    setPreview(next)
  }

  const dragging = preview !== null
  useEffect(() => {
    if (!dragging || typeof window === 'undefined') return
    const onBlur = () => endDragRef.current(false)
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.defaultPrevented || ev.repeat || isCompositionKey(ev)) return
      ev.preventDefault()
      ev.stopPropagation()
      ev.stopImmediatePropagation?.()
      endDragRef.current(false)
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [dragging])

  useEffect(() => {
    if ((!isCubic(value) || isDisabled) && dragRef.current) endDragRef.current(false)
  }, [value.kind, isDisabled])

  useEffect(() => {
    setValidationAlert('')
  }, [value.kind])

  useEffect(() => () => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.pointerId !== undefined) {
      try { drag.target.releasePointerCapture?.(drag.pointerId) } catch (error) { void error }
    }
  }, [])

  const pathD = useMemo(() => {
    if (isCubic(active)) {
      return `M ${toSvgX(0).toFixed(2)} ${toSvgY(0).toFixed(2)} C ${toSvgX(active.x1).toFixed(2)} ${toSvgY(active.y1).toFixed(2)}, ${toSvgX(active.x2).toFixed(2)} ${toSvgY(active.y2).toFixed(2)}, ${toSvgX(1).toFixed(2)} ${toSvgY(1).toFixed(2)}`
    }
    return curvePoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toSvgX(pt.t).toFixed(2)} ${toSvgY(pt.y).toFixed(2)}`)
      .join(' ')
  }, [curvePoints, active, yMin, yMax])

  const field = (key: string, label: string, v: number, min: number, max: number) => (
    <EasingNumberInput
      key={`${active.kind}:${key}`}
      label={label}
      value={v}
      min={min}
      max={max}
      disabled={isDisabled}
      editor={editor}
      en={en}
      onAlert={setValidationAlert}
      onCommit={(next) => {
        if (isDisabled) return
        onChange(clampEasing({ ...active, [key]: next } as Easing))
      }}
    />
  )

  return (
    <div className="animation-easing animation-easing-editor" data-disabled={isDisabled || undefined}>
      <div className="animation-curve-card">
        <svg
          ref={svgRef}
          className="animation-curve-svg"
          data-testid="easing-curve-svg"
          viewBox={`0 0 ${CURVE_W} ${CURVE_H}`}
          role="img"
          aria-label={active.kind === 'spring' ? tr('弹簧曲线模拟') : tr('缓动曲线')}
          onPointerMove={(e) => {
            if (!dragRef.current) return
            moveDrag(e.clientX, e.clientY, e.pointerId)
          }}
          onPointerUp={(e) => endDrag(true, e)}
          onPointerCancel={(e) => endDrag(false, e)}
          onLostPointerCapture={(e) => endDrag(false, e)}
        >
          {/* Plot box [0..1] x [0..1] */}
          <rect
            x={toSvgX(0)}
            y={toSvgY(1)}
            width={PLOT_W}
            height={toSvgY(0) - toSvgY(1)}
            className="animation-curve-frame"
            strokeWidth="1"
          />
          <line
            x1={toSvgX(0)}
            y1={toSvgY(0)}
            x2={toSvgX(1)}
            y2={toSvgY(1)}
            className="animation-curve-diagonal"
            strokeDasharray="3 3"
            strokeWidth="1"
          />
          <line
            x1={toSvgX(0)}
            y1={toSvgY(1)}
            x2={toSvgX(1)}
            y2={toSvgY(1)}
            className="animation-curve-baseline"
            strokeDasharray="2 2"
            strokeWidth="1"
          />
          {isCubic(active) && (
            <>
              <line
                x1={toSvgX(0)}
                y1={toSvgY(0)}
                x2={toSvgX(active.x1)}
                y2={toSvgY(active.y1)}
                className="animation-curve-handle-line"
                strokeWidth="1.25"
              />
              <line
                x1={toSvgX(1)}
                y1={toSvgY(1)}
                x2={toSvgX(active.x2)}
                y2={toSvgY(active.y2)}
                className="animation-curve-handle-line"
                strokeWidth="1.25"
              />
            </>
          )}
          <path
            d={pathD}
            className="animation-curve-path"
            strokeWidth="2"
            data-testid="easing-curve-path"
          />
          <circle cx={toSvgX(0)} cy={toSvgY(0)} r="3" className="animation-curve-anchor" />
          <circle cx={toSvgX(1)} cy={toSvgY(1)} r="3" className="animation-curve-anchor" />
          {isCubic(active) && (
            <>
              <circle
                cx={toSvgX(active.x1)}
                cy={toSvgY(active.y1)}
                r="5.5"
                strokeWidth="2"
                className="animation-curve-handle animation-curve-knob"
                data-testid="easing-handle-p1"
                role="slider"
                tabIndex={isDisabled ? -1 : 0}
                aria-disabled={isDisabled || undefined}
                aria-label={tr('控制点 P1')}
                aria-valuetext={`${active.x1}, ${active.y1}`}
                onPointerDown={(e) => beginDrag('p1', e)}
                onPointerMove={(e) => {
                  e.stopPropagation?.()
                  moveDrag(e.clientX, e.clientY, e.pointerId)
                }}
                onPointerUp={(e) => endDrag(true, e)}
                onPointerCancel={(e) => endDrag(false, e)}
                onLostPointerCapture={(e) => endDrag(false, e)}
                onKeyDown={(e) => {
                  if (isDisabled || isCompositionKey(e.nativeEvent)) return
                  const step = e.shiftKey ? 0.01 : 0.05
                  if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); updateHandle('p1', Math.max(0, Math.round((active.x1 - step) * 100) / 100), active.y1) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); updateHandle('p1', Math.min(1, Math.round((active.x1 + step) * 100) / 100), active.y1) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); updateHandle('p1', active.x1, Math.min(CUBIC_Y_MAX, Math.round((active.y1 + step) * 100) / 100)) }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); updateHandle('p1', active.x1, Math.max(CUBIC_Y_MIN, Math.round((active.y1 - step) * 100) / 100)) }
                }}
              />
              <circle
                cx={toSvgX(active.x2)}
                cy={toSvgY(active.y2)}
                r="5.5"
                strokeWidth="2"
                className="animation-curve-handle animation-curve-knob-secondary"
                data-testid="easing-handle-p2"
                role="slider"
                tabIndex={isDisabled ? -1 : 0}
                aria-disabled={isDisabled || undefined}
                aria-label={tr('控制点 P2')}
                aria-valuetext={`${active.x2}, ${active.y2}`}
                onPointerDown={(e) => beginDrag('p2', e)}
                onPointerMove={(e) => {
                  e.stopPropagation?.()
                  moveDrag(e.clientX, e.clientY, e.pointerId)
                }}
                onPointerUp={(e) => endDrag(true, e)}
                onPointerCancel={(e) => endDrag(false, e)}
                onLostPointerCapture={(e) => endDrag(false, e)}
                onKeyDown={(e) => {
                  if (isDisabled || isCompositionKey(e.nativeEvent)) return
                  const step = e.shiftKey ? 0.01 : 0.05
                  if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); updateHandle('p2', Math.max(0, Math.round((active.x2 - step) * 100) / 100), active.y2) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); updateHandle('p2', Math.min(1, Math.round((active.x2 + step) * 100) / 100), active.y2) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); updateHandle('p2', active.x2, Math.min(CUBIC_Y_MAX, Math.round((active.y2 + step) * 100) / 100)) }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); updateHandle('p2', active.x2, Math.max(CUBIC_Y_MIN, Math.round((active.y2 - step) * 100) / 100)) }
                }}
              />
            </>
          )}
        </svg>
        {isCubic(active) && (
          <div className="animation-curve-presets" data-testid="cubic-presets">
            {CUBIC_BEZIER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={isDisabled}
                onClick={() => {
                  if (isDisabled) return
                  if (editor && !commitPendingEdits(editor)) return
                  setValidationAlert('')
                  onChange({
                    kind: 'cubic',
                    x1: preset.x1,
                    y1: preset.y1,
                    x2: preset.x2,
                    y2: preset.y2,
                  })
                }}
              >
                {tr(CUBIC_PRESET_LABELS[preset.id] ?? preset.label)}
              </button>
            ))}
          </div>
        )}
        {active.kind === 'spring' && (
          <div className="animation-curve-presets" data-testid="spring-presets">
            {SPRING_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={isDisabled}
                onClick={() => {
                  if (isDisabled) return
                  if (editor && !commitPendingEdits(editor)) return
                  setValidationAlert('')
                  onChange({
                    kind: 'spring',
                    mass: preset.mass,
                    stiffness: preset.stiffness,
                    damping: preset.damping,
                    velocity: preset.velocity,
                  })
                }}
              >
                {tr(SPRING_PRESET_LABELS[preset.id] ?? preset.label)}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="animation-easing-fields">
        <label>
          {tr('缓动')}
          <AppSelect
            ariaLabel={tr('动画缓动')}
            disabled={isDisabled}
            value={active.kind === 'named' ? `named:${active.name}` : active.kind}
            options={[
              { value: 'linear', label: tr('线性') },
              { value: 'cubic', label: tr('贝塞尔') },
              { value: 'spring', label: tr('弹簧') },
              { value: 'hold', label: tr('保持到下一帧') },
              ...[
                ['named:ease-in-sine', 'Sine 入'],
                ['named:ease-out-sine', 'Sine 出'],
                ['named:ease-in-out-sine', 'Sine 入出'],
                ['named:ease-in-quad', 'Quad 入'],
                ['named:ease-out-quad', 'Quad 出'],
                ['named:ease-in-out-quad', 'Quad 入出'],
                ['named:ease-in-cubic', 'Cubic 入'],
                ['named:ease-out-cubic', 'Cubic 出'],
                ['named:ease-in-out-cubic', 'Cubic 入出'],
                ['named:ease-in-quart', 'Quart 入'],
                ['named:ease-out-quart', 'Quart 出'],
                ['named:ease-in-out-quart', 'Quart 入出'],
                ['named:ease-in-quint', 'Quint 入'],
                ['named:ease-out-quint', 'Quint 出'],
                ['named:ease-in-out-quint', 'Quint 入出'],
                ['named:ease-in-expo', 'Expo 入'],
                ['named:ease-out-expo', 'Expo 出'],
                ['named:ease-in-out-expo', 'Expo 入出'],
                ['named:ease-in-circ', 'Circ 入'],
                ['named:ease-out-circ', 'Circ 出'],
                ['named:ease-in-out-circ', 'Circ 入出'],
              ].map(([value, label]) => ({ value, label: tr(label), group: uiMode === 'sketch' ? tr('缓动预设') : tr('Figma 缓动预设') })),
            ]}
            onChange={(v) => {
              if (isDisabled) return
              if (editor && !commitPendingEdits(editor)) return
              setValidationAlert('')
              if (v.startsWith('named:')) {
                onChange({ kind: 'named', name: v.slice(6) as NamedEasing })
              } else if (v === 'cubic') {
                onChange(structuredClone(easeInOut))
              } else if (v === 'spring') {
                onChange(structuredClone(spring))
              } else {
                onChange({ kind: v as 'linear' | 'hold' })
              }
            }}
          />
        </label>
        {active.kind === 'cubic' && (
          <>
            {field('x1', tr('控制点 X1'), active.x1, 0, 1)}
            {field('y1', tr('控制点 Y1'), active.y1, CUBIC_Y_MIN, CUBIC_Y_MAX)}
            {field('x2', tr('控制点 X2'), active.x2, 0, 1)}
            {field('y2', tr('控制点 Y2'), active.y2, CUBIC_Y_MIN, CUBIC_Y_MAX)}
          </>
        )}
        {active.kind === 'spring' && (
          <>
            {field('mass', tr('质量'), active.mass, 0.0001, 1000)}
            {field('stiffness', tr('刚度'), active.stiffness, 0.01, 1e6)}
            {field('damping', tr('阻尼'), active.damping, 0, 1e5)}
            {field('velocity', tr('初速度'), active.velocity, -10000, 10000)}
          </>
        )}
        {validationAlert && (
          <p role="alert" className="animation-easing-alert" data-testid="easing-validation-alert">
            {validationAlert}
          </p>
        )}
      </div>
    </div>
  )
}
