import { useEffect, useRef } from 'react'
import { isPlainKey } from './modal-keyboard'
import type { FocusEvent, KeyboardEvent, PointerEvent } from 'react'

// Delay playback until release so holding Space can pan without playing a frame.
export function useTimelinePan() {
  const held = useRef<HTMLDivElement | null>(null)
  const pan = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null)
  const dragged = useRef(false)
  function reset() {
    const el = held.current
    const start = pan.current
    held.current = pan.current = null
    if (!el) return
    delete el.dataset.panning
    if (start && el.hasPointerCapture(start.id)) el.releasePointerCapture(start.id)
  }
  useEffect(() => {
    if (typeof window === 'undefined') return
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('blur', reset)
      reset()
    }
  }, [])

  return {
    onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
      const target = event.target as HTMLElement
      if (!isPlainKey(event) || target.isContentEditable) return
      // Clicking a keyframe leaves its button focused. Space still belongs
      // to timeline playback/pan there, while Enter activates the button.
      const keyframeSpace = event.code === 'Space' && target.matches('button.animation-keyframe')
      if (!keyframeSpace && target.closest('input,select,textarea,button,a,[role=button],[role=slider],[role=menuitem],[contenteditable]:not([contenteditable=false]),.animation-track-expand,.animation-subtrack-add')) return
      const el = event.currentTarget
      if (event.key === 'Escape' && held.current) {
        reset()
      } else if (event.code === 'Space') {
        if (!event.repeat) {
          held.current = el
          dragged.current = false
          el.dataset.panning = 'ready'
        }
      } else if (event.key.startsWith('Arrow')) {
        if (event.key === 'ArrowLeft') el.scrollLeft -= 40
        if (event.key === 'ArrowRight') el.scrollLeft += 40
        if (event.key === 'ArrowUp') el.scrollTop -= 40
        if (event.key === 'ArrowDown') el.scrollTop += 40
      } else return
      event.preventDefault()
      event.stopPropagation()
    },
    onKeyUpCapture(event: KeyboardEvent<HTMLDivElement>) {
      if (!held.current || event.code !== 'Space') return
      event.preventDefault()
      event.stopPropagation()
      reset()
      if (!dragged.current) {
        event.currentTarget.closest('.animation-panel')?.querySelector<HTMLButtonElement>('[data-testid=timeline-inline-play]')?.click()
      }
    },
    onBlur(event: FocusEvent<HTMLDivElement>) {
      if (!event.currentTarget.contains(event.relatedTarget)) reset()
    },
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      const el = held.current
      if (!el || !event.isPrimary || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      el.setPointerCapture(event.pointerId)
      el.dataset.panning = 'drag'
      dragged.current = true
      pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop }
    },
    onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) {
      const start = pan.current
      if (!start || start.id !== event.pointerId) return
      event.stopPropagation()
      event.currentTarget.scrollLeft = start.left + start.x - event.clientX
      event.currentTarget.scrollTop = start.top + start.y - event.clientY
    },
    onPointerUpCapture(event: PointerEvent<HTMLDivElement>) {
      if (!pan.current || pan.current.id !== event.pointerId) return
      event.stopPropagation()
      pan.current = null
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      event.currentTarget.dataset.panning = 'ready'
    },
    onPointerCancelCapture() { if (pan.current) reset() },
  }
}
