import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

export type FloatingPanelOffset = { x: number; y: number }

const MAX_OFFSET = 4000

function boundedOffset(value: unknown): FloatingPanelOffset {
  if (!value || typeof value !== 'object') return { x: 0, y: 0 }
  const record = value as Record<string, unknown>
  const axis = (raw: unknown) => typeof raw === 'number' && Number.isFinite(raw)
    ? Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, Math.round(raw))) : 0
  return { x: axis(record.x), y: axis(record.y) }
}

export function readFloatingPanelOffset(key: string): FloatingPanelOffset {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    return raw ? boundedOffset(JSON.parse(raw)) : { x: 0, y: 0 }
  } catch {
    return { x: 0, y: 0 }
  }
}

export function saveFloatingPanelOffset(key: string, offset: FloatingPanelOffset) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(offset))
  } catch {
    return
  }
}

/**
 * Shared pointer-drag position for dockable Sketch panels. Dragging starts on
 * the panel's header background (interactive controls keep their own clicks)
 * and the offset survives reopening across selections.
 */
export function useFloatingPanelOffset(key: string) {
  const [offset, setOffset] = useState<FloatingPanelOffset>(() => readFloatingPanelOffset(key))
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const drag = useRef<{ pointer: number; x: number; y: number; origin: FloatingPanelOffset; stop: () => void } | null>(null)
  useEffect(() => () => { drag.current?.stop(); drag.current = null }, [])
  const dragHandleProps = {
    'data-panel-drag-handle': '',
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || event.isPrimary === false) return
      const target = event.target as Element | null
      if (target && target !== event.currentTarget &&
          target.closest('button, input, select, textarea, a, summary, [data-panel-drag-ignore]')) return
      event.preventDefault()
      event.stopPropagation()
      const pointer = event.pointerId
      const host = event.currentTarget
      const stop = () => {
        if (typeof window === 'undefined') return
        window.removeEventListener('pointermove', move, true)
        window.removeEventListener('pointerup', up, true)
        window.removeEventListener('pointercancel', cancel, true)
      }
      const move = (raw: Event) => {
        const current = drag.current
        if (!current || current.pointer !== pointer) return
        const pointerEvent = raw as PointerEvent
        pointerEvent.preventDefault()
        const next = boundedOffset({
          x: current.origin.x + pointerEvent.clientX - current.x,
          y: current.origin.y + pointerEvent.clientY - current.y,
        })
        offsetRef.current = next
        setOffset(next)
      }
      const finish = () => {
        stop()
        drag.current = null
        host.removeAttribute('data-dragging')
        saveFloatingPanelOffset(key, offsetRef.current)
      }
      const up = (raw: Event) => {
        if ((raw as PointerEvent).pointerId !== pointer) return
        finish()
      }
      const cancel = (raw: Event) => {
        if ((raw as PointerEvent).pointerId !== pointer) return
        finish()
      }
      drag.current = { pointer, x: event.clientX, y: event.clientY, origin: offsetRef.current, stop }
      host.setAttribute('data-dragging', 'true')
      host.setPointerCapture?.(pointer)
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', move, true)
        window.addEventListener('pointerup', up, true)
        window.addEventListener('pointercancel', cancel, true)
      }
    },
  }
  return { offset, dragHandleProps }
}
