import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { interfacePreference } from './interface-preference'

export type FloatingPanelOffset = { x: number; y: number }

const MAX_OFFSET = 4000
const VIEWPORT_MARGIN = 8

function viewportLimit(axis: 'x' | 'y') {
  if (typeof window === 'undefined') return MAX_OFFSET
  const size = axis === 'x' ? window.innerWidth : window.innerHeight
  return Number.isFinite(size) && size > 0 ? size : MAX_OFFSET
}

function finiteOffset(value: unknown): FloatingPanelOffset {
  if (!value || typeof value !== 'object') return { x: 0, y: 0 }
  const record = value as Record<string, unknown>
  const axis = (raw: unknown) => typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
  return { x: axis(record.x), y: axis(record.y) }
}

function sameOffset(a: FloatingPanelOffset, b: FloatingPanelOffset) {
  return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6
}

function boundedOffset(value: unknown): FloatingPanelOffset {
  const offset = finiteOffset(value)
  return {
    x: Math.max(-viewportLimit('x'), Math.min(viewportLimit('x'), offset.x)),
    y: Math.max(-viewportLimit('y'), Math.min(viewportLimit('y'), offset.y)),
  }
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
    globalThis.localStorage?.setItem(key, JSON.stringify(boundedOffset(offset)))
  } catch {
    return
  }
}

function persistedOffsetMatches(key: string, offset: FloatingPanelOffset) {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    if (!raw) return true
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    return !!parsed && parsed.x === offset.x && parsed.y === offset.y
  } catch {
    return false
  }
}

/** Offset units are CSS pixels in the consumer's positioning coordinate space.
 * Panels inside the zoomed editor shell scale those pixels visually by the
 * interface scale; body-portaled panels position in viewport pixels even when
 * their own box is CSS-scaled. */
export function offsetVisualScale(panel: HTMLElement | null) {
  if (!panel || typeof document === 'undefined') return 1
  const shell = panel.closest<HTMLElement>('.editor-shell')
  if (!shell) return 1
  const root = document.documentElement
  const declared = root?.getAttribute('data-interface-scale')
  const raw = root?.style.getPropertyValue('--workspace-ui-scale') || declared
  const parsed = Number(raw)
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  if (typeof getComputedStyle === 'function') {
    const zoom = Number.parseFloat(getComputedStyle(shell).zoom)
    if (Number.isFinite(zoom) && zoom > 0) return zoom
  }
  if (shell) {
    const inlineZoom = Number.parseFloat(shell.style.zoom)
    if (Number.isFinite(inlineZoom) && inlineZoom > 0) return inlineZoom
  }
  const preferenceScale = interfacePreference.getSnapshot().interfaceScale
  if (Number.isFinite(preferenceScale) && preferenceScale > 0) return preferenceScale
  return 1
}

function resolvePanel(handle: HTMLElement | null) {
  if (!handle) return null
  return handle.closest<HTMLElement>(
    '[data-floating-panel], .property-color-popover, .sketch-prototype-popup, .sketch-fade-popup, .rotate-copies-floating-hud, [role="dialog"], aside, section',
  ) ?? handle.parentElement
}

type FloatingPanelGeometry = {
  left: number
  top: number
  width: number
  height: number
  headerHeight: number
  scale: number
}

function panelGeometry(panel: HTMLElement, offset: FloatingPanelOffset): FloatingPanelGeometry | null {
  if (typeof window === 'undefined') return null
  const rect = panel.getBoundingClientRect()
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.width) || !Number.isFinite(rect.height) ||
      rect.width <= 0 || rect.height <= 0) return null
  const scale = offsetVisualScale(panel)
  const headerRect = panel.querySelector<HTMLElement>('header')?.getBoundingClientRect()
  const headerHeight = headerRect && Number.isFinite(headerRect.height) && headerRect.height > 0
    ? headerRect.height
    : Math.min(rect.height, 44)
  return {
    left: rect.left - offset.x * scale,
    top: rect.top - offset.y * scale,
    width: rect.width,
    height: rect.height,
    headerHeight,
    scale,
  }
}

function clampGeometry(geometry: FloatingPanelGeometry, offset: FloatingPanelOffset): FloatingPanelOffset {
  if (typeof window === 'undefined') return boundedOffset(offset)
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    return boundedOffset(offset)
  }
  const margin = Math.min(VIEWPORT_MARGIN, Math.max(0, Math.min(viewportWidth, viewportHeight) / 4))
  const { left, top, width, height, headerHeight, scale } = geometry
  const visualLeft = left + offset.x * scale
  const visualTop = top + offset.y * scale

  let minLeft: number
  let maxLeft: number
  if (width <= viewportWidth - 2 * margin) {
    minLeft = margin
    maxLeft = viewportWidth - margin - width
  } else {
    const visible = Math.min(width, Math.max(48, margin * 6))
    minLeft = visible - width
    maxLeft = viewportWidth - visible
  }

  let minTop: number
  let maxTop: number
  if (height <= viewportHeight - 2 * margin) {
    minTop = margin
    maxTop = viewportHeight - margin - height
  } else {
    // The panel is taller than the viewport: keep its header reachable.
    const visibleHeader = Math.min(Math.max(headerHeight, 1), Math.max(1, viewportHeight - 2 * margin))
    minTop = margin
    maxTop = Math.max(minTop, viewportHeight - margin - visibleHeader)
  }

  const clampedLeft = Math.min(maxLeft, Math.max(minLeft, visualLeft))
  const clampedTop = Math.min(maxTop, Math.max(minTop, visualTop))
  return finiteOffset({
    x: (clampedLeft - left) / scale,
    y: (clampedTop - top) / scale,
  })
}

function clampPanelOffset(panel: HTMLElement, offset: FloatingPanelOffset) {
  const geometry = panelGeometry(panel, offset)
  return geometry ? clampGeometry(geometry, offset) : boundedOffset(offset)
}

const DRAG_IGNORE_SELECTOR =
  'button, input, select, textarea, a, summary, label, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="tab"], [role="switch"], [role="slider"], [role="combobox"], [role="menuitem"], [data-panel-drag-ignore]'

type ActiveDrag = {
  pointer: number
  x: number
  y: number
  origin: FloatingPanelOffset
  current: FloatingPanelOffset
  scale: number
  geometry: FloatingPanelGeometry | null
  stop: () => void
  cancel: () => void
}

/**
 * Shared pointer-drag position for dockable Sketch panels. Dragging starts on
 * the panel's header background (interactive controls keep their own clicks)
 * and the offset survives reopening across selections. The offset is clamped
 * to the current viewport during drags, reads and resizes so the panel header
 * never becomes unreachable.
 */
export function useFloatingPanelOffset(key: string, anchorOrAutoDocked?: boolean | { left: number; top: number }) {
  const autoDocked = anchorOrAutoDocked === true
  const anchor = typeof anchorOrAutoDocked === 'object' && anchorOrAutoDocked !== null ? anchorOrAutoDocked : undefined
  const [state, setState] = useState<{ key: string; offset: FloatingPanelOffset }>(() => ({
    key,
    offset: readFloatingPanelOffset(key),
  }))
  const keyChanged = state.key !== key
  const offset = keyChanged ? readFloatingPanelOffset(key) : state.offset
  const [resizeGeneration, setResizeGeneration] = useState(0)
  const keyRef = useRef(key)
  keyRef.current = key
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const hasAnchorRef = useRef(anchor !== undefined)
  hasAnchorRef.current = anchor !== undefined
  const [panelElement, setPanelElement] = useState<HTMLElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  panelRef.current = panelElement
  const handleRef = useRef<HTMLElement | null>(null)
  const drag = useRef<ActiveDrag | null>(null)
  const lastMeasured = useRef<{
    panel: HTMLElement
    offset: FloatingPanelOffset
    left: number
    top: number
    width: number
    height: number
  } | null>(null)

  const handleRefCallback = useCallback((node: HTMLElement | null) => {
    if (handleRef.current === node) return
    handleRef.current = node
    const panel = resolvePanel(node)
    setPanelElement(current => current === panel ? current : panel)
  }, [])

  const commitClamped = useCallback((panel: HTMLElement, geometry: FloatingPanelGeometry | null, persist: boolean) => {
    const current = offsetRef.current
    // The dock computes its own viewport-safe base. Never pin a zero/manual-free
    // offset to the previous base when resize and dock placement race.
    if ((autoDocked || !geometry) && !drag.current && sameOffset(current, { x: 0, y: 0 })) return
    const next = geometry ? clampGeometry(geometry, current) : clampPanelOffset(panel, current)
    if (sameOffset(next, current)) return
    offsetRef.current = next
    setState({ key, offset: next })
    if (persist) saveFloatingPanelOffset(key, next)
  }, [key, autoDocked])

  // Stop any active drag before switching to a different storage key or unmounting
  // so the outgoing drag commits to its own key without overwriting the next key.
  useLayoutEffect(() => () => { drag.current?.stop(); drag.current = null }, [key])

  // Keep the initial persisted offset inside the viewport once the panel DOM
  // (and its real size) is available, and re-verify after layout changes such
  // as a resize or a consumer repositioning its own base anchor. An undragged
  // ({0, 0}) docked panel stays owned by its consumer anchor and never invents
  // a synthetic drag offset during viewport resizes.
  useLayoutEffect(() => {
    if (keyChanged) {
      lastMeasured.current = null
      const loaded = offset
      if (!panelElement) {
        offsetRef.current = loaded
        setState({ key, offset: loaded })
        return
      }
      if (sameOffset(loaded, { x: 0, y: 0 })) {
        offsetRef.current = loaded
        setState({ key, offset: loaded })
        return
      }
      const geometry = panelGeometry(panelElement, loaded)
      const next = geometry ? clampGeometry(geometry, loaded) : loaded
      if (geometry) {
        lastMeasured.current = {
          panel: panelElement,
          offset: next,
          left: geometry.left + next.x * geometry.scale,
          top: geometry.top + next.y * geometry.scale,
          width: geometry.width,
          height: geometry.height,
        }
      }
      offsetRef.current = next
      setState({ key, offset: next })
      if (!sameOffset(next, loaded) || !persistedOffsetMatches(key, next)) {
        saveFloatingPanelOffset(key, next)
      }
      return
    }
    if (!panelElement || drag.current) return
    const current = offsetRef.current
    if (sameOffset(current, { x: 0, y: 0 })) {
      if (!autoDocked && !persistedOffsetMatches(key, current)) saveFloatingPanelOffset(key, current)
      return
    }
    const geometry = panelGeometry(panelElement, current)
    if (!geometry) {
      if (!persistedOffsetMatches(key, current)) saveFloatingPanelOffset(key, current)
      return
    }
    const measuredLeft = geometry.left + current.x * geometry.scale
    const measuredTop = geometry.top + current.y * geometry.scale
    const previous = lastMeasured.current
    const near = (a: number, b: number) => Math.abs(a - b) < 0.01
    lastMeasured.current = {
      panel: panelElement, offset: current, left: measuredLeft, top: measuredTop,
      width: geometry.width, height: geometry.height,
    }
    // If the offset changed but the DOM rect stayed fixed, layout is not
    // reflecting the applied offset (e.g. an unpositioned test double or a
    // paused transition); do not feed that stale rect back into a loop.
    if (previous && previous.panel === panelElement && !sameOffset(previous.offset, current) &&
        near(previous.left, measuredLeft) && near(previous.top, measuredTop) &&
        near(previous.width, geometry.width) && near(previous.height, geometry.height)) return
    const next = clampGeometry(geometry, current)
    if (!sameOffset(next, current)) {
      offsetRef.current = next
      setState({ key, offset: next })
      saveFloatingPanelOffset(key, next)
    } else if (!persistedOffsetMatches(key, next)) {
      saveFloatingPanelOffset(key, next)
    }
  }, [panelElement, key, keyChanged, offset.x, offset.y, autoDocked, anchor?.left, anchor?.top, resizeGeneration])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => {
      const active = drag.current
      if (!active && sameOffset(offsetRef.current, { x: 0, y: 0 })) return
      if (!active && hasAnchorRef.current) {
        // Defer clamping until React commits the consumer's updated dock anchor.
        setResizeGeneration(generation => generation + 1)
        return
      }
      const panel = panelRef.current ?? resolvePanel(handleRef.current)
      if (!panel) return
      if (active) {
        const fresh = panelGeometry(panel, active.current)
        if (fresh) {
          active.geometry = fresh
          active.scale = fresh.scale
        }
        const next = fresh ? clampGeometry(fresh, active.current) : clampPanelOffset(panel, active.current)
        if (!sameOffset(next, active.current)) {
          active.current = next
          offsetRef.current = next
          setState({ key, offset: next })
        }
        return
      }
      commitClamped(panel, null, true)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [commitClamped, key])

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const active = drag.current
      if (!active) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      active.cancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const dragHandleProps = {
    ref: handleRefCallback,
    'data-panel-drag-handle': '',
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || event.isPrimary === false) return
      const target = event.target instanceof Element
        ? event.target
        : (event.target as Node | null)?.parentElement ?? null
      const ignored = target && target !== event.currentTarget ? target.closest(DRAG_IGNORE_SELECTOR) : null
      if (ignored && event.currentTarget.contains(ignored) && ignored !== event.currentTarget) return
      drag.current?.stop()
      event.preventDefault()
      event.stopPropagation()
      const pointer = event.pointerId
      const host = event.currentTarget
      const panel = panelElement ?? resolvePanel(host)
      const origin = { ...offsetRef.current }
      const initialScale = offsetVisualScale(panel)
      const initialGeometry = panel ? panelGeometry(panel, origin) : null
      const startX = event.clientX
      const startY = event.clientY
      let record: ActiveDrag | null = null

      const matchesPointer = (raw: Event) => {
        const id = (raw as PointerEvent).pointerId
        return id === undefined || id === pointer
      }
      const release = () => {
        try { host.releasePointerCapture?.(pointer) } catch (error) { void error }
      }
      const detach = () => {
        if (typeof window === 'undefined') return
        window.removeEventListener('pointermove', move, true)
        window.removeEventListener('pointerup', up, true)
        window.removeEventListener('pointercancel', cancelPointer, true)
        window.removeEventListener('blur', onBlur, true)
        window.removeEventListener('lostpointercapture', onLost, true)
        host.removeEventListener('lostpointercapture', onLost, true)
        host.removeAttribute('data-dragging')
      }
      const move = (raw: Event) => {
        if (!record || drag.current !== record || !matchesPointer(raw)) return
        const pointerEvent = raw as PointerEvent
        pointerEvent.preventDefault()
        const activeScale = record.scale
        const next = {
          x: origin.x + (pointerEvent.clientX - startX) / activeScale,
          y: origin.y + (pointerEvent.clientY - startY) / activeScale,
        }
        const clamped = record.geometry ? clampGeometry(record.geometry, next) : boundedOffset(next)
        if (sameOffset(clamped, record.current)) return
        record.current = clamped
        offsetRef.current = clamped
        setState({ key, offset: clamped })
      }
      const stop = () => {
        detach()
        const finalOffset = record ? record.current : offsetRef.current
        if (record && drag.current === record) drag.current = null
        release()
        saveFloatingPanelOffset(key, finalOffset)
      }
      const cancelDrag = () => {
        detach()
        if (record && drag.current === record) drag.current = null
        release()
        if (keyRef.current === key) {
          offsetRef.current = origin
          setState({ key, offset: origin })
        }
        saveFloatingPanelOffset(key, origin)
      }
      const up = (raw: Event) => {
        if (!record || drag.current !== record || !matchesPointer(raw)) return
        record.stop()
      }
      const cancelPointer = (raw: Event) => {
        if (!record || drag.current !== record || !matchesPointer(raw)) return
        record.cancel()
      }
      const onBlur = () => {
        if (!record || drag.current !== record) return
        record.stop()
      }
      const onLost = (raw: Event) => {
        if (!record || drag.current !== record || !matchesPointer(raw)) return
        record.stop()
      }
      record = {
        pointer,
        x: startX,
        y: startY,
        origin,
        current: { ...origin },
        scale: initialScale,
        geometry: initialGeometry,
        stop,
        cancel: cancelDrag,
      }
      drag.current = record
      host.setAttribute('data-dragging', 'true')
      host.setPointerCapture?.(pointer)
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', move, true)
        window.addEventListener('pointerup', up, true)
        window.addEventListener('pointercancel', cancelPointer, true)
        window.addEventListener('blur', onBlur, true)
        window.addEventListener('lostpointercapture', onLost, true)
        host.addEventListener('lostpointercapture', onLost, true)
      }
    },
  }
  return { offset, dragHandleProps }
}
