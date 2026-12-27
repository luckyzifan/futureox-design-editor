import { utilityAction, CanvasAction, ActionReason, ActionSource, type UtilityAction } from './canvas-utility-action'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from './engine'
import type { SceneEntry } from './geometry'
import { unionBounds } from './geometry'
import type { CanvasCamera, CanvasSize } from './canvas-camera'
import { canvasScrollAxis, scrollbarCamera } from './canvas-scrollbars'
import { isCompositionKey } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'

function releaseCapture(element: HTMLElement | null | undefined, pointerId: number) {
  if (!element) return
  try {
    if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture?.(pointerId)
  } catch (error) { void error }
}

function focusCanvas(element: HTMLElement) {
  const canvas = element.closest('.editor-shell')?.querySelector<HTMLElement>('[data-testid="canvas"]')
    ?? document.querySelector<HTMLElement>('[data-testid="canvas"]')
  canvas?.focus({ preventScroll: true })
}

function CanvasScrollbarsImpl({ editor, entries, view, size, onPanGestureChange, contentBounds }: { editor: Editor; entries: readonly SceneEntry[]; view: CanvasCamera; size: CanvasSize; onPanGestureChange?: (active: boolean) => void;contentBounds?:import('./model').Bounds }) {
  const { tr } = useProfessionalDialogText()
  const bounds = useMemo(() => contentBounds??unionBounds(entries.filter(e => e.depth === 0).map(e => e.bounds)), [entries,contentBounds])
  const drag = useRef<{ action: UtilityAction; pointer: number; element: HTMLDivElement; key: 'x' | 'y'; start: number; axis: ReturnType<typeof canvasScrollAxis>; view: CanvasCamera; session: number; page: string } | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const [held, setHeld] = useState(false)
  const callback = useRef(onPanGestureChange)
  callback.current = onPanGestureChange
  const cancelDrag = (reason?: Parameters<UtilityAction['cancel']>[0]) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    d.action.cancel(reason)
    editor.flushPendingView()
    setHeld(false)
    callback.current?.(false)
    releaseCapture(d.element, d.pointer)
    if (container.current && typeof document !== 'undefined' && container.current.contains(document.activeElement)) focusCanvas(container.current)
  }
  const cancelDragRef = useRef(cancelDrag)
  cancelDragRef.current = cancelDrag
  useEffect(() => {
    const onBlur = () => cancelDragRef.current(ActionReason.lostCapture)
    const onEscape = (event: KeyboardEvent) => {
      if (!drag.current || event.defaultPrevented || isCompositionKey(event) || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelDragRef.current()
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onEscape, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onEscape, true)
    }
  }, [])
  useEffect(() => () => {
    cancelDragRef.current(ActionReason.lostCapture)
  }, [editor, editor.sessionGeneration, editor.state.page])
  const axes = {
    x: canvasScrollAxis(bounds.x, bounds.width, view.x, view.zoom, size.width),
    y: canvasScrollAxis(bounds.y, bounds.height, view.y, view.zoom, size.height),
  }
  const move = (event: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.pointer !== event.pointerId || d.session !== editor.sessionGeneration || d.page !== editor.state.page) return
    d.action.sample()
    const delta = (d.key === 'x' ? event.clientX : event.clientY) - d.start
    editor.setViewCoalesced({ ...d.view, [d.key]: scrollbarCamera(d.axis, d.axis.offset + delta, d.view.zoom) })
  }
  return <div ref={container} className="canvas-scrollbars" onPointerDown={e => e.stopPropagation()} onPointerMove={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
    {(['x', 'y'] as const).map(key => {
      const d = held ? drag.current : null
      const frozen = d?.key === key ? d.axis : undefined
      const fraction = frozen?.range ? Math.max(0, Math.min(1, (-view[key] / view.zoom - frozen.minimum) / frozen.range)) : 0
      const axis = frozen ? { ...frozen, fraction, offset: fraction * frozen.travel } : axes[key], horizontal = key === 'x'
      // The thumb is a 1px base scaled to its pixel length; neither size nor
      // position touches layout during a pan/zoom camera write.
      const thumbTransform = horizontal
        ? `translate3d(${axis.offset}px, 0, 0) scaleX(${axis.thumb})`
        : `translate3d(0, ${axis.offset}px, 0) scaleY(${axis.thumb})`
      return <div key={key} className={`canvas-scrollbar ${horizontal ? 'horizontal' : 'vertical'}`}
        data-scrollable={String(axis.scrollable)}
        role="scrollbar" aria-label={tr(horizontal ? '水平画布滚动条' : '垂直画布滚动条')} aria-orientation={horizontal ? 'horizontal' : 'vertical'}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(axis.fraction * 100)} aria-controls="design-canvas-view" tabIndex={0}
        onPointerDown={e => {
          e.stopPropagation()
          const action = utilityAction(editor, CanvasAction.scrollbar)
          if (e.button !== 0 || e.isPrimary === false || drag.current || editor.interactionActive) { action.block(ActionReason.busy); return }
          e.preventDefault(); e.currentTarget.focus({ preventScroll: true }); editor.hoverLayer(null, 'canvas')
          const camera = editor.flushPendingView()
          const axis = canvasScrollAxis(horizontal ? bounds.x : bounds.y, horizontal ? bounds.width : bounds.height, camera[key], camera.zoom, horizontal ? size.width : size.height)
          if (!axis.scrollable) { action.block(ActionReason.notReady); focusCanvas(e.currentTarget); return }
          if (!(e.target as Element).closest('.canvas-scrollbar-thumb')) {
            const r = e.currentTarget.getBoundingClientRect(), at = horizontal ? e.clientX - r.left : e.clientY - r.top
            const direction = at < axis.offset ? 1 : -1
            editor.set({ view: { ...camera, [key]: camera[key] + direction * (horizontal ? size.width : size.height) * .9 } })
            action.finish(editor.state.view[key] !== camera[key], { motionObserved: editor.state.view[key] !== camera[key] })
            focusCanvas(e.currentTarget)
            return
          }
          const nextDrag = { action, pointer: e.pointerId, element: e.currentTarget, key, start: horizontal ? e.clientX : e.clientY, axis, view: camera, session: editor.sessionGeneration, page: editor.state.page }
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId)
          } catch (error) {
            void error
            action.cancel(ActionReason.lostCapture)
            return
          }
          drag.current = nextDrag
          setHeld(true); callback.current?.(true)
        }}
        onPointerMove={e => { e.stopPropagation(); move(e) }}
        onPointerUp={e => {
          e.stopPropagation(); const d = drag.current
          if (!d || d.pointer !== e.pointerId) return
          move(e); drag.current = null; editor.flushPendingView(); setHeld(false); callback.current?.(false)
          d.action.finish(editor.state.view[d.key] !== d.view[d.key], { motionObserved: editor.state.view[d.key] !== d.view[d.key] })
          releaseCapture(e.currentTarget, e.pointerId)
          focusCanvas(e.currentTarget)
        }}
        onPointerCancel={e => {
          if (drag.current?.pointer !== e.pointerId) return
          cancelDrag()
        }} onLostPointerCapture={e => {
          if (drag.current?.pointer !== e.pointerId) return
          cancelDrag(ActionReason.lostCapture)
        }}
        onKeyDown={e => {
          if (e.defaultPrevented || isCompositionKey(e.nativeEvent) || e.metaKey || e.ctrlKey || e.altKey) return
          if (editor.interactionActive) return
          if (!axis.scrollable) return
          const negative = horizontal ? 'ArrowLeft' : 'ArrowUp', positive = horizontal ? 'ArrowRight' : 'ArrowDown'
          if (![negative, positive, 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return
          const action = utilityAction(editor, CanvasAction.scrollbar, ActionSource.keyboard)
          e.stopPropagation(); e.preventDefault(); const camera = editor.flushPendingView()
          const step = e.key.startsWith('Page') ? (horizontal ? size.width : size.height) * .9 : 40
          const value = e.key === 'Home' ? scrollbarCamera(axis, 0, camera.zoom) : e.key === 'End' ? scrollbarCamera(axis, axis.travel, camera.zoom)
            : camera[key] + (e.key === negative || e.key === 'PageUp' ? step : -step)
          editor.set({ view: { ...camera, [key]: value } })
          action.finish(value !== camera[key], { motionObserved: value !== camera[key] })
        }}>
        <div className="canvas-scrollbar-thumb" style={{ transform: thumbTransform }}>
          <span className="canvas-scrollbar-thumb-fill" style={horizontal
            ? { width: `${axis.thumb}px`, transform: `scaleX(${1 / axis.thumb})` }
            : { height: `${axis.thumb}px`, transform: `scaleY(${1 / axis.thumb})` }} />
        </div>
      </div>
    })}
  </div>
}
export const CanvasScrollbars = memo(CanvasScrollbarsImpl, (prev, next) =>
  prev.editor === next.editor &&
  prev.entries === next.entries &&
  prev.contentBounds === next.contentBounds &&
  prev.onPanGestureChange === next.onPanGestureChange &&
  prev.view.x === next.view.x &&
  prev.view.y === next.view.y &&
  prev.view.zoom === next.view.zoom &&
  prev.size.width === next.size.width &&
  prev.size.height === next.size.height
)
