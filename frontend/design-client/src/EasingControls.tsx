import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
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
import { useProfessionalDialogText } from './professional-dialog-messages'
import { useInterfacePreferences } from './interface-preference'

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
      y1: clampRange(easing.y1, -10, 10, 0),
      x2: clampRange(easing.x2, 0, 1, 0.58),
      y2: clampRange(easing.y2, -10, 10, 1),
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
  onCommit,
}: {
  label: string
  value: number
  min: number
  max: number
  onCommit: (next: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const displayed = draft ?? String(value)
  const parsedDraft = draft !== null && draft.trim() !== '' ? Number(draft) : Number.NaN
  const invalid = draft !== null && (!Number.isFinite(parsedDraft) || parsedDraft < min || parsedDraft > max)

  const commit = (raw: string) => {
    const trimmed = raw.trim()
    setDraft(null)
    if (!trimmed) return
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return
    const clamped = clampRange(parsed, min, max, value)
    if (clamped !== value) onCommit(clamped)
  }

  return (
    <label>
      {label}
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={displayed}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={(e) => {
          if (draft !== null) commit(e.currentTarget.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit(e.currentTarget.value)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setDraft(null)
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
}: {
  value: Easing
  onChange: (value: Easing) => void
  durationMs?: number
}) {
  const { tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [preview, setPreview] = useState<Easing | null>(null)
  const active = preview ?? value

  const curvePoints = useMemo(
    () => sampleEasingCurvePoints(active, active.kind === 'spring' ? 64 : 48, durationMs),
    [active, durationMs],
  )

  const computedRange = useMemo(() => {
    let min = 0
    let max = 1
    for (const pt of curvePoints) {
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
    const y = Math.round(Math.min(3, Math.max(-2, rawY)) * 100) / 100
    return { x, y }
  }

  const updateHandle = (handle: 'p1' | 'p2', x: number, y: number) => {
    if (!isCubic(active)) return
    if (handle === 'p1') onChange({ ...active, x1: x, y1: y })
    else onChange({ ...active, x2: x, y2: y })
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
    if (!commit || !isCubic(drag.start) || !isCubic(drag.value)) return
    const start = drag.start
    const final = drag.value
    if (start.x1 === final.x1 && start.y1 === final.y1 && start.x2 === final.x2 && start.y2 === final.y2) return
    onChange(final)
  }
  const endDragRef = useRef(endDrag)
  endDragRef.current = endDrag

  const beginDrag = (handle: 'p1' | 'p2', e: ReactPointerEvent<SVGCircleElement>) => {
    if (!isCubic(value)) return
    if ((e.button !== undefined && e.button !== 0) || e.isPrimary === false) return
    if (dragRef.current) endDrag(false)
    e.preventDefault?.()
    e.stopPropagation?.()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const start: Easing = { ...value }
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
      if (ev.key !== 'Escape') return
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
    if (!isCubic(value) && dragRef.current) endDragRef.current(false)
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
      onCommit={(next) => onChange(clampEasing({ ...active, [key]: next } as Easing))}
    />
  )

  return (
    <div className="animation-easing animation-easing-editor">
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
                tabIndex={0}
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
                  const step = e.shiftKey ? 0.01 : 0.05
                  if (e.key === 'ArrowLeft') { e.preventDefault(); updateHandle('p1', Math.max(0, Math.round((active.x1 - step) * 100) / 100), active.y1) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); updateHandle('p1', Math.min(1, Math.round((active.x1 + step) * 100) / 100), active.y1) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); updateHandle('p1', active.x1, Math.min(3, Math.round((active.y1 + step) * 100) / 100)) }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); updateHandle('p1', active.x1, Math.max(-2, Math.round((active.y1 - step) * 100) / 100)) }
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
                tabIndex={0}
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
                  const step = e.shiftKey ? 0.01 : 0.05
                  if (e.key === 'ArrowLeft') { e.preventDefault(); updateHandle('p2', Math.max(0, Math.round((active.x2 - step) * 100) / 100), active.y2) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); updateHandle('p2', Math.min(1, Math.round((active.x2 + step) * 100) / 100), active.y2) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); updateHandle('p2', active.x2, Math.min(3, Math.round((active.y2 + step) * 100) / 100)) }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); updateHandle('p2', active.x2, Math.max(-2, Math.round((active.y2 - step) * 100) / 100)) }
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
                onClick={() =>
                  onChange({
                    kind: 'cubic',
                    x1: preset.x1,
                    y1: preset.y1,
                    x2: preset.x2,
                    y2: preset.y2,
                  })
                }
              >
                {preset.label}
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
                onClick={() =>
                  onChange({
                    kind: 'spring',
                    mass: preset.mass,
                    stiffness: preset.stiffness,
                    damping: preset.damping,
                    velocity: preset.velocity,
                  })
                }
              >
                {preset.label}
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
            {field('y1', tr('控制点 Y1'), active.y1, -10, 10)}
            {field('x2', tr('控制点 X2'), active.x2, 0, 1)}
            {field('y2', tr('控制点 Y2'), active.y2, -10, 10)}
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
      </div>
    </div>
  )
}
