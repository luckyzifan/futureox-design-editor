import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react'
import type { Editor } from './engine'
import { editableOwnsKeyboard } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { VariablesPanel } from './VariablesPanel'

type ResizeAxis = 'width' | 'height' | 'both'
type Place = { x: number; y: number; width: number; height: number }

function floatingBounds(): { minLeft: number; maxRight: number; minTop: number; maxBottom: number; canvasLeft?: number } {
  const roomWidth = window.innerWidth
  const roomHeight = window.innerHeight
  const headerRect = typeof document === 'undefined' ? undefined : document.querySelector('.editor-header')?.getBoundingClientRect()
  const headerBottom = headerRect && headerRect.height > 0 && headerRect.bottom < roomHeight / 2 ? headerRect.bottom : 0
  const minTop = Math.max(8, Math.ceil(headerBottom))
  const maxBottom = Math.max(minTop + 240, roomHeight - 8)
  let maxRight = Math.max(328, roomWidth - 8)
  let canvasLeft: number | undefined
  if (typeof document !== 'undefined') {
    const workspace = document.querySelector('.editor-workspace')
    const inspector = document.querySelector('.properties-workspace')
    if (inspector && !workspace?.classList.contains('hide-inspector')) {
      const rect = inspector.getBoundingClientRect()
      if (rect.width > 0 && rect.width < roomWidth && rect.right >= roomWidth - 16 && rect.left >= 340) {
        maxRight = Math.min(maxRight, Math.floor(rect.left) - 8)
      }
    }
    const canvas = document.querySelector('.canvas-workspace')
    if (canvas) {
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.left >= 0 && rect.right <= maxRight + 16) {
        canvasLeft = Math.max(8, Math.ceil(rect.left) + 8)
      }
    }
  }
  return { minLeft: 8, maxRight, minTop, maxBottom, canvasLeft }
}

function clampPlace(place: Place, respectInspector = false): Place {
  const roomWidth = window.innerWidth
  const bounds = floatingBounds()
  const rightEdge = respectInspector ? bounds.maxRight : Math.max(328, roomWidth - 8)
  const leftEdge = respectInspector && bounds.canvasLeft !== undefined && rightEdge - bounds.canvasLeft >= 320
    ? bounds.canvasLeft
    : bounds.minLeft
  const maxWidth = Math.max(320, rightEdge - leftEdge)
  const maxHeight = Math.max(240, bounds.maxBottom - bounds.minTop)
  const width = Math.min(Math.max(320, place.width), maxWidth)
  const height = Math.min(Math.max(240, place.height), maxHeight)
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
  const host = useRef<HTMLElement>(null)
  // Collections need 640px to keep mode configuration above a visible table;
  // an empty new document starts compact so the empty-state card fills the window.
  // clampPlace still bounds the window to the viewport and it stays resizable.
  const [place, setPlace] = useState<Place>(() => {
    const hasCollections = Object.keys(editor.state.doc.designSystem?.collections ?? {}).length > 0
    return clampPlace({ x: 280, y: 72, width: 720, height: hasCollections ? 640 : 340 }, true)
  })
  const placeRef = useRef(place)
  placeRef.current = place
  useEffect(() => {
    if (!floating) return
    const onResize = () => setPlace(prev => clampPlace(prev, true))
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [floating])
  const drag = useRef<{ pointer: number; x: number; y: number; width: number; height: number } | null>(null)
  const moveDrag = useRef<{ pointer: number; x: number; y: number; left: number; top: number } | null>(null)
  const resize = (width: number, height: number) => {
    const current = placeRef.current
    setPlace(clampPlace({ ...current, width, height }))
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.keyCode === 229) return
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
  const begin = (event: PointerEvent<HTMLButtonElement>) => {
    const bounds = host.current?.getBoundingClientRect()
    if (event.button !== 0 || !bounds) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, width: bounds.width, height: bounds.height }
  }
  const beginMove = (event: PointerEvent<HTMLElement>) => {
    if (!floating || event.button !== 0) return
    if ((event.target as Element).closest('button,input,textarea,select,a')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const current = placeRef.current
    moveDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: current.x, top: current.y }
  }
  const moveWindow = (event: PointerEvent<HTMLElement>) => {
    const start = moveDrag.current
    if (!start || start.pointer !== event.pointerId) return
    setPlace(clampPlace({
      ...placeRef.current,
      x: start.left + event.clientX - start.x,
      y: start.top + event.clientY - start.y,
    }))
  }
  const move = (event: PointerEvent<HTMLButtonElement>, axis: ResizeAxis) => {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    resize(start.width + (axis === 'height' ? 0 : event.clientX - start.x),
      start.height + (axis === 'width' ? 0 : event.clientY - start.y))
  }
  const resizeByKey = (event: ReactKeyboardEvent<HTMLButtonElement>, axis: ResizeAxis) => {
    const bounds = host.current?.getBoundingClientRect()
    if (!bounds) return
    const step = event.shiftKey ? 48 : 12
    const x = axis === 'height' ? 0 : event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const y = axis === 'width' ? 0 : event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    if (!x && !y) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (commitPendingEdits(editor)) onClose()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    resize(bounds.width + x, bounds.height + y)
  }
  const labels = locale === 'en'
    ? { width: 'Resize variables horizontally', height: 'Resize variables vertically', both: 'Resize variables window' }
    : { width: '调整变量浮窗宽度', height: '调整变量浮窗高度', both: '调整变量浮窗大小' }
  return <section ref={host} id="variables-workspace" className="variables-workspace" role="dialog"
    aria-modal={!floating ? 'true' : undefined}
    data-floating={floating || undefined} aria-label={tr('本地变量')}
    style={floating ? { left: place.x, top: place.y, width: place.width, height: place.height } : undefined}>
    <div className="variables-workspace-scroll">
      <VariablesPanel editor={editor} onReturnToCanvas={onClose} floating={floating} toggleFloating={onToggleFloating}
        dragHandle={floating ? { onPointerDown: beginMove, onPointerMove: moveWindow, onLostPointerCapture: () => { moveDrag.current = null } } : undefined} />
    </div>
    {floating && (['width', 'height', 'both'] as const).map(axis =>
      <button type="button" key={axis} className="variables-resize" data-variable-resize={axis}
        aria-label={labels[axis]} onPointerDown={begin} onPointerMove={event => move(event, axis)}
        onLostPointerCapture={() => { drag.current = null }} onKeyDown={event => resizeByKey(event, axis)} />)}
  </section>
}
