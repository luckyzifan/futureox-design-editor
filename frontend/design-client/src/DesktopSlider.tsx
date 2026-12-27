import { useCallback, useEffect, useRef, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function snapToStep(value: number, min: number, max: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return clamp(value, min, max)
  const steps = Math.round((value - min) / step)
  const snapped = Number((min + steps * step).toFixed(8))
  return clamp(snapped, min, max)
}

export type DesktopSliderProps = {
  value: number
  min: number
  max: number
  step?: number
  disabled?: boolean
  className?: string
  style?: CSSProperties
  'aria-label': string
  'data-testid'?: string
  onChange: (value: number) => void
  /** Return false to abort starting a scrub gesture (e.g. pending edit rejection or busy state). */
  onScrubStart?: (startValue: number) => boolean | void
  /** Called when an active pointer scrub finishes (`cancelled = false`) or aborts (`cancelled = true`). */
  onScrubEnd?: (cancelled: boolean, startValue: number) => void
  /** If true, cancelling a scrub automatically calls `onChange(startValue)`. Defaults to true. */
  restoreOnCancel?: boolean
}

/**
 * Unified desktop slider (`role="slider"`) replacing browser-native `<input type="range">`.
 * Supports pointer capture drag, Escape cancellation (with IME guard and post-Escape
 * move suppression), window/element blur & unmount cleanup, and full ARIA keyboard navigation.
 */
export function DesktopSlider({
  value,
  min,
  max,
  step = 1,
  disabled = false,
  className,
  style,
  'aria-label': ariaLabel,
  'data-testid': dataTestId,
  onChange,
  onScrubStart,
  onScrubEnd,
  restoreOnCancel = true,
}: DesktopSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; startValue: number; target: HTMLDivElement } | null>(null)
  const cancelledPointerRef = useRef<number | null>(null)
  const callbacksRef = useRef({ onChange, onScrubStart, onScrubEnd, restoreOnCancel })
  callbacksRef.current = { onChange, onScrubStart, onScrubEnd, restoreOnCancel }
  const boundsRef = useRef({ min, max, step })
  boundsRef.current = { min, max, step }

  const finishDrag = useCallback((cancel: boolean, suppressRemaining = false) => {
    const active = dragRef.current
    if (!active) return
    dragRef.current = null
    if (cancel && suppressRemaining) cancelledPointerRef.current = active.pointerId
    else if (cancelledPointerRef.current === active.pointerId) cancelledPointerRef.current = null
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId)
      }
    } catch (error) {
      void error
    }
    const { onScrubEnd: end, onChange: emit, restoreOnCancel: restore } = callbacksRef.current
    if (end) end(cancel, active.startValue)
    else if (cancel && restore) emit(active.startValue)
  }, [])

  const valueFromClientX = useCallback((element: HTMLDivElement, clientX: number): number | null => {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0) return null
    const { min: lo, max: hi, step: st } = boundsRef.current
    if (hi <= lo) return lo
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
    return snapToStep(lo + (hi - lo) * ratio, lo, hi, st)
  }, [])

  useEffect(() => {
    if (disabled && dragRef.current) finishDrag(true, true)
  }, [disabled, finishDrag])

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const active = dragRef.current
      if (!active || active.pointerId !== event.pointerId) return
      if (cancelledPointerRef.current === event.pointerId) return
      const next = valueFromClientX(active.target, event.clientX)
      if (next !== null) callbacksRef.current.onChange(next)
    }
    const onPointerUp = (event: PointerEvent) => {
      if (cancelledPointerRef.current === event.pointerId) {
        cancelledPointerRef.current = null
        return
      }
      if (dragRef.current?.pointerId === event.pointerId) finishDrag(false, false)
    }
    const onPointerCancel = (event: PointerEvent) => {
      if (cancelledPointerRef.current === event.pointerId) {
        cancelledPointerRef.current = null
        return
      }
      if (dragRef.current?.pointerId === event.pointerId) finishDrag(true, false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!dragRef.current) return
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finishDrag(true, true)
    }
    const onBlur = () => {
      if (dragRef.current) finishDrag(true, true)
    }
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
      cancelledPointerRef.current = null
      finishDrag(true, false)
    }
  }, [finishDrag, valueFromClientX])

  const span = max - min
  const clampedValue = clamp(Number.isFinite(value) ? value : min, min, max)
  const percent = span > 0 ? clamp(((clampedValue - min) / span) * 100, 0, 100) : 0

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || dragRef.current || event.button !== 0) return
    event.stopPropagation()
    cancelledPointerRef.current = null
    const started = onScrubStart?.(clampedValue)
    if (started === false) return
    const target = event.currentTarget
    target.focus({ preventScroll: true })
    try {
      target.setPointerCapture?.(event.pointerId)
    } catch (error) {
      void error
    }
    dragRef.current = { pointerId: event.pointerId, startValue: clampedValue, target }
    const next = valueFromClientX(target, event.clientX)
    if (next !== null && next !== clampedValue) onChange(next)
  }

  const handleLostPointerCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      finishDrag(true, true)
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const delta = step * (event.shiftKey ? 10 : 1)
    let targetValue: number | undefined
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        targetValue = clampedValue - delta
        break
      case 'ArrowRight':
      case 'ArrowUp':
        targetValue = clampedValue + delta
        break
      case 'PageDown':
        targetValue = clampedValue - step * 10
        break
      case 'PageUp':
        targetValue = clampedValue + step * 10
        break
      case 'Home':
        targetValue = min
        break
      case 'End':
        targetValue = max
        break
      default:
        return
    }
    cancelledPointerRef.current = null
    event.preventDefault()
    event.stopPropagation()
    const next = snapToStep(targetValue, min, max, step)
    if (next !== clampedValue) onChange(next)
  }

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={clampedValue}
      aria-disabled={disabled || undefined}
      data-testid={dataTestId}
      data-value={String(clampedValue)}
      data-disabled={disabled || undefined}
      className={`desktop-slider${className ? ` ${className}` : ''}`}
      style={style}
      onPointerDown={handlePointerDown}
      onLostPointerCapture={handleLostPointerCapture}
      onLostPointerCaptureCapture={handleLostPointerCapture}
      onBlur={() => { if (dragRef.current) finishDrag(true, true) }}
      onKeyDown={handleKeyDown}
    >
      <span className="desktop-slider-track" aria-hidden="true">
        <span className="desktop-slider-fill" style={{ width: `${percent}%` }} />
      </span>
      <span className="desktop-slider-thumb" aria-hidden="true" style={{ left: `${percent}%` }} />
    </div>
  )
}
