import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import type { Point } from './model'
import { reducedMotionRequested, startTransitionClock } from './prototype-motion'
import type { nestedPrototypeView } from './prototype-nested-scroll'
import { sketchPaging } from './sketch-prototype-viewport'

type Offsets = Record<string, Point>
type View = ReturnType<typeof nestedPrototypeView>

// The last page can be shorter than a viewport. Compare the two *visible*
// candidates so that this last stop is reachable in both directions.
export function pageStop(value: number, size: number, max: number) {
  if (![value, size, max].every(Number.isFinite) || size <= 0 || max <= 0) return 0
  const at = Math.max(0, Math.min(max, value))
  const lower = Math.floor(at / size) * size
  const upper = Math.min(max, lower + size)
  return at - lower < upper - at ? lower : upper
}

type Options = {
  host: RefObject<HTMLDivElement | null>
  view: View
  offsets: { current: Offsets }
  update: (offsets: Offsets) => void
  enabled: boolean
  overlay?: boolean
  epoch: string
}

/** Only direct input arms paging. Restoring history, changing zoom or
 * executing Scroll To must never round an authored scroll position. */
export function useSketchPaging({ host, view, offsets, update, enabled, overlay, epoch }: Options) {
  const latest = useRef(view)
  latest.current = view
  const moved = useRef<((id: string) => void) | undefined>(undefined)
  const { root } = view
  const native = enabled && !overlay && sketchPaging(view.doc, view.doc.nodes[root])
  const active = useMemo(() => {
    if (native) return true
    if (enabled) for (const id of view.ranges.keys()) {
      if (sketchPaging(view.doc, view.doc.nodes[id])) return true
    }
    return false
  }, [enabled, native, view])
  useLayoutEffect(() => {
    const element = host.current
    if (!active || !element) return
    const target = (overlay && element.closest<HTMLElement>('[data-prototype-overlay]')) || element
    let pointer: number | undefined
    let touching = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel: (() => void) | undefined
    let origin: Point | undefined
    const pending = new Set<string>()
    const interrupt = () => {
      clearTimeout(timer)
      cancel?.()
      cancel = undefined
    }
    const settle = () => {
      interrupt()
      const { doc, ranges } = latest.current
      const tracks: { id: string; start: Point; end: Point }[] = []
      for (const id of pending) {
        const range = ranges.get(id)
        const start = offsets.current[id]
        if (!range || !start || !sketchPaging(doc, doc.nodes[id])) continue
        const end = {
          x: pageStop(start.x, range.width, range.max.x),
          y: pageStop(start.y, range.height, range.max.y),
        }
        if (start.x !== end.x || start.y !== end.y) tracks.push({ id, start, end })
      }
      // A screen uses a native CSS scroll box. Overlays and their descendants
      // use the projected ranges above, in local design units.
      if (origin && native) {
        const mode = doc.nodes[root].prototypeOverflow
        const start = { x: element.scrollLeft, y: element.scrollTop }
        const end = {
          x: mode !== 'vertical' && origin.x !== start.x
            ? pageStop(start.x, element.clientWidth, element.scrollWidth - element.clientWidth) : start.x,
          y: mode !== 'horizontal' && origin.y !== start.y
            ? pageStop(start.y, element.clientHeight, element.scrollHeight - element.clientHeight) : start.y,
        }
        if (start.x !== end.x || start.y !== end.y) tracks.push({ id: root, start, end })
      }
      origin = undefined
      if (!tracks.length) { pending.clear(); return }
      cancel = startTransitionClock(reducedMotionRequested() || typeof requestAnimationFrame !== 'function' ? 0 : 160, t => {
        const p = 1 - (1 - t) ** 3
        let next: Offsets | undefined
        for (const { id, start, end } of tracks) {
          const point = t === 1 ? end : { x: start.x + (end.x - start.x) * p, y: start.y + (end.y - start.y) * p }
          if (native && id === root) element.scrollTo({ left: point.x, top: point.y, behavior: 'instant' })
          else {
            next ??= { ...offsets.current }
            next[id] = point
          }
        }
        if (next) { offsets.current = next; update(next) }
        if (t === 1) {
          pending.clear()
          cancel = undefined
        }
      })
    }
    const schedule = () => {
      clearTimeout(timer)
      if ((pending.size || origin) && !touching && pointer === undefined) timer = setTimeout(settle, 120)
    }
    const begin = () => {
      interrupt()
      if (native) origin ??= { x: element.scrollLeft, y: element.scrollTop }
    }
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.defaultPrevented) return
      begin()
      schedule()
    }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType === 'touch') return
      begin()
      pointer = event.pointerId
    }
    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return
      pointer = undefined
      schedule()
    }
    const touch = (event: TouchEvent) => {
      if (event.type !== 'touchstart' && !touching) return
      touching = event.touches.length > 0
      if (touching) begin()
      else schedule()
    }
    const blur = () => { pointer = undefined; touching = false; schedule() }
    moved.current = id => {
      if (sketchPaging(latest.current.doc, latest.current.doc.nodes[id])) {
        pending.add(id)
        schedule()
      }
    }
    target.addEventListener('wheel', wheel, true)
    target.addEventListener('pointerdown', down, true)
    target.addEventListener('lostpointercapture', up, true)
    target.addEventListener('touchstart', touch, true)
    for (const key of ['touchend', 'touchcancel'] as const) window.addEventListener(key, touch, true)
    for (const key of ['pointerup', 'pointercancel'] as const) window.addEventListener(key, up, true)
    window.addEventListener('blur', blur)
    if (native) element.addEventListener('scroll', scheduleNative)
    function scheduleNative() { if (origin) schedule() }
    return () => {
      moved.current = undefined
      interrupt()
      target.removeEventListener('wheel', wheel, true)
      target.removeEventListener('pointerdown', down, true)
      target.removeEventListener('lostpointercapture', up, true)
      target.removeEventListener('touchstart', touch, true)
      for (const key of ['touchend', 'touchcancel'] as const) window.removeEventListener(key, touch, true)
      for (const key of ['pointerup', 'pointercancel'] as const) window.removeEventListener(key, up, true)
      window.removeEventListener('blur', blur)
      element.removeEventListener('scroll', scheduleNative)
    }
  }, [active, epoch, host, native, offsets, overlay, root, update])
  return useCallback((id: string) => moved.current?.(id), [])
}
