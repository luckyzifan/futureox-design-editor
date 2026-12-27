import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Editor } from './engine'
import { offsetVisualScale } from './floating-panel-position'
import { useInterfacePreferences } from './interface-preference'
import { editableOwnsKeyboard, isCompositionKey, useModalOwnership, wrapModalTabFocus } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { VariablesPanel } from './VariablesPanel'

type ResizeAxis = 'width' | 'height' | 'both'
type Place = { x: number; y: number; width: number; height: number }

type ActiveGesture =
  | {
      kind: 'resize'
      pointer: number | undefined
      target: HTMLElement
      x: number
      y: number
      width: number
      height: number
      scale: number
      origin: Place
      detach: () => void
    }
  | {
      kind: 'move'
      pointer: number | undefined
      target: HTMLElement
      x: number
      y: number
      left: number
      top: number
      scale: number
      origin: Place
      detach: () => void
    }

function pointerMatches(active: number | undefined, incoming: number | undefined) {
  return active === undefined || incoming === undefined || active === incoming
}

function floatingBounds(scale: number): { minLeft: number; maxRight: number; minTop: number; maxBottom: number; canvasLeft?: number } {
  const roomWidth = window.innerWidth / scale
  const roomHeight = window.innerHeight / scale
  const margin = 8 / scale
  const headerRect = typeof document === 'undefined' ? undefined : document.querySelector('.editor-header')?.getBoundingClientRect()
  const rawHeaderBottom = headerRect && headerRect.height > 0 && headerRect.bottom < window.innerHeight / 2 ? headerRect.bottom : 0
  const headerBottom = Number.isFinite(rawHeaderBottom) && rawHeaderBottom > 0 ? rawHeaderBottom / scale : 0
  const minTop = Math.max(margin, Math.ceil(headerBottom))
  const maxBottom = Math.max(minTop + 240, roomHeight - margin)
  let maxRight = Math.max(320 + margin, roomWidth - margin)
  let canvasLeft: number | undefined
  if (typeof document !== 'undefined') {
    const workspace = document.querySelector('.editor-workspace')
    const inspector = document.querySelector('.properties-workspace')
    if (inspector && !workspace?.classList.contains('hide-inspector')) {
      const rect = inspector.getBoundingClientRect()
      const left = rect.left / scale
      const right = rect.right / scale
      const width = rect.width / scale
      if (width > 0 && width < roomWidth && right >= roomWidth - 16 / scale && left >= 340) {
        maxRight = Math.min(maxRight, Math.floor(left) - margin)
      }
    }
    const canvas = document.querySelector('.canvas-workspace')
    if (canvas) {
      const rect = canvas.getBoundingClientRect()
      const left = rect.left / scale
      const right = rect.right / scale
      const width = rect.width / scale
      if (width > 0 && left >= 0 && right <= maxRight + 16 / scale) {
        canvasLeft = Math.max(margin, Math.ceil(left) + margin)
      }
    }
  }
  return { minLeft: margin, maxRight, minTop, maxBottom, canvasLeft }
}

function clampPlace(place: Place, rawScale = 1, respectInspector = false): Place {
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1
  const roomWidth = window.innerWidth / scale
  const margin = 8 / scale
  const bounds = floatingBounds(scale)
  const rightEdge = respectInspector ? bounds.maxRight : Math.max(margin + 1, roomWidth - margin)
  const leftEdge = respectInspector && bounds.canvasLeft !== undefined && rightEdge - bounds.canvasLeft >= 320
    ? bounds.canvasLeft
    : bounds.minLeft
  const availWidth = Math.max(1, rightEdge - leftEdge)
  const availHeight = Math.max(1, bounds.maxBottom - bounds.minTop)
  const minWidth = Math.min(320, availWidth)
  const minHeight = Math.min(240, availHeight)
  const width = Math.min(Math.max(minWidth, place.width), availWidth)
  const height = Math.min(Math.max(minHeight, place.height), availHeight)
  return {
    width,
    height,
    x: Math.max(leftEdge, Math.min(place.x, Math.max(leftEdge, rightEdge - width))),
    y: Math.max(bounds.minTop, Math.min(place.y, Math.max(bounds.minTop, bounds.maxBottom - height))),
  }
}

export function VariablesWorkspace({ editor, floating, onToggleFloating, onClose }: {
  editor: Editor
  floating: boolean
  onToggleFloating: () => void
  onClose: () => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const { interfaceScale } = useInterfacePreferences()
  const host = useRef<HTMLElement>(null)
  const initialFocus = useRef<HTMLElement>(null)
  useModalOwnership(host, initialFocus, undefined, !floating)
  const currentScale = () => offsetVisualScale(host.current)
  // Collections need 640px to keep mode configuration above a visible table;
  // an empty new document starts compact so the empty-state card fills the window.
  // clampPlace still bounds the window to the viewport and it stays resizable.
  const [place, setPlace] = useState<Place>(() => {
    const hasCollections = Object.keys(editor.state.doc.designSystem?.collections ?? {}).length > 0
    return clampPlace({ x: 280, y: 72, width: 720, height: hasCollections ? 640 : 340 }, 1, true)
  })
  const placeRef = useRef(place)
  placeRef.current = place
  const gesture = useRef<ActiveGesture | null>(null)

  const finishGesture = (revert: boolean) => {
    const active = gesture.current
    if (!active) return
    gesture.current = null
    active.detach()
    if (active.pointer !== undefined) {
      try { active.target.releasePointerCapture?.(active.pointer) } catch (error) { void error }
    }
    if (revert) {
      setPlace(clampPlace(active.origin, active.scale))
    }
  }
  const finishGestureRef = useRef(finishGesture)
  finishGestureRef.current = finishGesture

  useLayoutEffect(() => {
    if (!floating) {
      finishGestureRef.current(false)
      return
    }
    const clampCurrent = () => setPlace(prev => clampPlace(prev, offsetVisualScale(host.current), true))
    clampCurrent()
    window.addEventListener('resize', clampCurrent)
    return () => window.removeEventListener('resize', clampCurrent)
  }, [floating, interfaceScale])

  useEffect(() => () => { finishGestureRef.current(false) }, [])

  const resize = (width: number, height: number, scale = currentScale()) => {
    const current = placeRef.current
    setPlace(clampPlace({ ...current, width, height }, scale))
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.repeat || isCompositionKey(event)) return
      if (gesture.current) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        finishGestureRef.current(true)
        return
      }
      const otherModal = [...document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]')]
        .some(el => el !== host.current)
      if (
        otherModal ||
        document.querySelector('#variables-workspace .variables-removal, #variables-workspace .variables-details, .variables-context-menu') ||
        [...document.querySelectorAll('[role="menu"]')].some(el => !el.closest('details:not([open])'))
      ) return
      const target = event.target
      if (target instanceof Element && target.closest('#variables-workspace input, #variables-workspace textarea, #variables-workspace select, #variables-workspace button[role="combobox"], #variables-workspace [contenteditable="true"]')) return
      if (target instanceof Element && editableOwnsKeyboard(target) && !host.current?.contains(target)) return
      if (!commitPendingEdits(editor)) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editor, onClose])

  const attachGestureCleanup = (pointer: number | undefined) => {
    const onPointerUp = (raw: Event) => {
      const active = gesture.current
      if (!active || !pointerMatches(pointer, (raw as PointerEvent).pointerId)) return
      finishGestureRef.current(false)
    }
    const onPointerCancel = (raw: Event) => {
      const active = gesture.current
      if (!active || !pointerMatches(pointer, (raw as PointerEvent).pointerId)) return
      finishGestureRef.current(true)
    }
    const onBlur = () => {
      if (!gesture.current) return
      finishGestureRef.current(false)
    }
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    window.addEventListener('blur', onBlur, true)
    return () => {
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('blur', onBlur, true)
    }
  }

  const begin = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!floating || event.button !== 0 || event.isPrimary === false) return
    const bounds = host.current?.getBoundingClientRect()
    if (!bounds) return
    finishGesture(false)
    event.preventDefault()
    const scale = currentScale()
    const current = placeRef.current
    const startWidth = bounds.width > 0 ? bounds.width / scale : current.width
    const startHeight = bounds.height > 0 ? bounds.height / scale : current.height
    event.currentTarget.setPointerCapture?.(event.pointerId)
    gesture.current = {
      kind: 'resize',
      pointer: event.pointerId,
      target: event.currentTarget,
      x: event.clientX,
      y: event.clientY,
      width: startWidth,
      height: startHeight,
      scale,
      origin: { ...current },
      detach: attachGestureCleanup(event.pointerId),
    }
  }
  const beginMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (!floating || event.button !== 0 || event.isPrimary === false) return
    if ((event.target as Element).closest('button,input,textarea,select,a')) return
    finishGesture(false)
    event.preventDefault()
    const scale = currentScale()
    const current = placeRef.current
    event.currentTarget.setPointerCapture?.(event.pointerId)
    gesture.current = {
      kind: 'move',
      pointer: event.pointerId,
      target: event.currentTarget,
      x: event.clientX,
      y: event.clientY,
      left: current.x,
      top: current.y,
      scale,
      origin: { ...current },
      detach: attachGestureCleanup(event.pointerId),
    }
  }
  const moveWindow = (event: ReactPointerEvent<HTMLElement>) => {
    const start = gesture.current
    if (!start || start.kind !== 'move' || !pointerMatches(start.pointer, event.pointerId)) return
    setPlace(clampPlace({
      ...placeRef.current,
      x: start.left + (event.clientX - start.x) / start.scale,
      y: start.top + (event.clientY - start.y) / start.scale,
    }, start.scale))
  }
  const move = (event: ReactPointerEvent<HTMLButtonElement>, axis: ResizeAxis) => {
    const start = gesture.current
    if (!start || start.kind !== 'resize' || !pointerMatches(start.pointer, event.pointerId)) return
    resize(
      start.width + (axis === 'height' ? 0 : (event.clientX - start.x) / start.scale),
      start.height + (axis === 'width' ? 0 : (event.clientY - start.y) / start.scale),
      start.scale,
    )
  }
  const endGestureEvent = (event: ReactPointerEvent<HTMLElement>, revert: boolean) => {
    const start = gesture.current
    if (!start || !pointerMatches(start.pointer, event.pointerId)) return
    finishGesture(revert)
  }
  const resizeByKey = (event: ReactKeyboardEvent<HTMLButtonElement>, axis: ResizeAxis) => {
    const bounds = host.current?.getBoundingClientRect()
    if (!bounds) return
    const step = event.shiftKey ? 48 : 12
    const x = axis === 'height' ? 0 : event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const y = axis === 'width' ? 0 : event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    if (!x && !y) {
      if (event.key === 'Escape') {
        if (event.defaultPrevented || event.repeat || isCompositionKey(event.nativeEvent)) return
        event.preventDefault()
        event.stopPropagation()
        if (gesture.current) {
          finishGesture(true)
          return
        }
        if (commitPendingEdits(editor)) onClose()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const scale = currentScale()
    const startWidth = bounds.width > 0 ? bounds.width / scale : placeRef.current.width
    const startHeight = bounds.height > 0 ? bounds.height / scale : placeRef.current.height
    resize(startWidth + x, startHeight + y, scale)
  }
  const labels = locale === 'en'
    ? { width: 'Resize variables horizontally', height: 'Resize variables vertically', both: 'Resize variables window' }
    : { width: '调整变量浮窗宽度', height: '调整变量浮窗高度', both: '调整变量浮窗大小' }
  return <section ref={host} id="variables-workspace" className="variables-workspace" role="dialog"
    tabIndex={-1}
    aria-modal={!floating ? 'true' : undefined}
    data-floating={floating || undefined} aria-label={tr('本地变量')}
    style={floating ? { left: place.x, top: place.y, width: place.width, height: place.height } : undefined}
    onKeyDownCapture={!floating ? event => {
      if (event.key !== 'Tab' || event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
      const otherModal = [...document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]')]
        .some(el => el !== host.current)
      if (otherModal) return
      wrapModalTabFocus(event, host.current)
    } : undefined}>
    <div className="variables-workspace-scroll">
      <VariablesPanel editor={editor} onClose={onClose} onReturnToCanvas={floating ? undefined : onClose} floating={floating} toggleFloating={onToggleFloating}
        dragHandle={floating ? {
          onPointerDown: beginMove,
          onPointerMove: moveWindow,
          onPointerUp: event => endGestureEvent(event, false),
          onPointerCancel: event => endGestureEvent(event, true),
          onLostPointerCapture: event => endGestureEvent(event, false),
        } : undefined} />
    </div>
    {floating && (['width', 'height', 'both'] as const).map(axis =>
      <button type="button" key={axis} className="variables-resize" data-variable-resize={axis}
        aria-label={labels[axis]} onPointerDown={begin} onPointerMove={event => move(event, axis)}
        onPointerUp={event => endGestureEvent(event, false)}
        onPointerCancel={event => endGestureEvent(event, true)}
        onLostPointerCapture={event => endGestureEvent(event, false)}
        onKeyDown={event => resizeByKey(event, axis)} />)}
  </section>
}
