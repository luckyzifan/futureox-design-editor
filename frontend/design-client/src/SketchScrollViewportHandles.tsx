import { isProtectedPage } from './fig-document'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { worldToScreen, type CanvasCamera, type CanvasSize } from './canvas-camera'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { apply, inverse, worldMatrix } from './geometry'
import type { Matrix, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { SKETCH_SELECTION } from './selection-blue'
import {
  resizeSketchViewport, sketchScrollViewportSize, sketchViewport, writeSketchViewport,
  type SketchScrollViewportHandle, type SketchViewport,
} from './sketch-prototype-viewport'

type CaptureElement = Element & {
  setPointerCapture?: (id: number) => void
  releasePointerCapture?: (id: number) => void
}

type Press = {
  pointer: number; session: number; page: string; revision: number; frameId: string
  handle: SketchScrollViewportHandle; startX: number; startY: number; startSize: Pick<SketchViewport, 'width' | 'height'>
  inverse: Matrix; view: CanvasCamera; captureTarget?: CaptureElement
}

/** Canvas-side viewport resize knobs for a Sketch scroll area. Dragging only
 * changes the presentation viewport binding, never the frame or its content. */
export function SketchScrollViewportHandles({ editor, view, size, visible, uiMode = 'sketch' }: {
  editor: Editor; view: CanvasCamera; size: CanvasSize; visible: boolean; uiMode?: 'figma' | 'sketch'
}) {
  const { tr } = useProfessionalDialogText()
  const readOnly = useEditorReadOnly(editor)
  const panel = useEditorPanelSlice(editor, state => ({
    doc: state.doc, page: state.page, selection: state.selection, tool: state.tool, readOnly:editor.readOnly,
  }))
  const press = useRef<Press | undefined>(undefined)
  const container = useRef<HTMLDivElement>(null)
  const globalListeners = useRef<{ type: string; fn: EventListener }[]>([])
  const [draft, setDraft] = useState<Pick<SketchViewport, 'width' | 'height'>>()
  const session = editor.sessionGeneration
  const detachGlobal = () => {
    for (const { type, fn } of globalListeners.current) window.removeEventListener(type, fn, true)
    globalListeners.current = []
  }
  const releaseCapture = (active?: Press) => {
    const target = active?.captureTarget
    if (!active || !target) return
    active.captureTarget = undefined
    try {
      target.releasePointerCapture?.(active.pointer)
    } catch (error) {
      void error
    }
  }
  const clear = () => {
    const active = press.current
    press.current = undefined
    detachGlobal()
    releaseCapture(active)
    setDraft(undefined)
  }
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (
        !press.current ||
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) return
      event.preventDefault(); event.stopPropagation()
      clear()
    }
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', clear)
      const active = press.current
      press.current = undefined
      detachGlobal()
      releaseCapture(active)
    }
  }, [])
  useEffect(clear, [session, visible, uiMode, readOnly, panel.readOnly, panel.page, panel.doc, panel.selection, panel.tool, view.x, view.y, view.zoom])

  const id = panel.selection.length === 1 ? panel.selection[0] : undefined
  const frame = id ? panel.doc.nodes[id] : undefined
  const custom = frame ? sketchViewport(panel.doc, frame) : undefined
  const scrollSize = frame ? sketchScrollViewportSize(panel.doc, frame) : undefined
  if (readOnly || panel.readOnly || editor.readOnly || isProtectedPage(panel.doc,panel.page) || !visible || uiMode !== 'sketch' || panel.tool !== 'select' || !frame || frame.locked || frame.instanceOrigin || !scrollSize) return null
  const parents = editor.parentMap(panel.doc)
  for (let parent = parents.get(frame.id); parent; parent = parents.get(parent)) {
    if (panel.doc.nodes[parent]?.locked) return null
  }
  const matrix = worldMatrix(panel.doc, frame.id, parents)
  let inverseMatrix: Matrix
  try {
    inverseMatrix = inverse(matrix)
  } catch {
    return null
  }
  const shown = draft ?? scrollSize
  const screen = (point: Point) => worldToScreen(view, apply(matrix, point))
  const available = () => !editor.readOnly && !isProtectedPage(editor.state.doc,editor.state.page) && !editor.interactionActive && !editor.propertyPreviewActive && !editor.state.busy &&
    editor.state.doc === panel.doc && editor.sessionGeneration === session && editor.state.page === panel.page &&
    editor.state.selection.length === 1 && editor.state.selection[0] === frame.id && editor.state.tool === 'select'
  const localDelta = (active: Press, event: ReactPointerEvent): Point => {
    const dx = (event.clientX - active.startX) / active.view.zoom
    const dy = (event.clientY - active.startY) / active.view.zoom
    const origin = apply(active.inverse, { x: 0, y: 0 })
    const local = apply(active.inverse, { x: dx, y: dy })
    return { x: local.x - origin.x, y: local.y - origin.y }
  }
  const resizeAt = (active: Press, event: ReactPointerEvent) =>
    ({ ...active.startSize, ...resizeSketchViewport(active.startSize, active.handle, localDelta(active, event)) })
  const start = (event: ReactPointerEvent, handle: SketchScrollViewportHandle) => {
    event.stopPropagation()
    if (press.current || event.button !== 0 || event.isPrimary === false || !commitPendingEdits(editor) || !available()) return
    event.preventDefault()
    const target = event.currentTarget as CaptureElement
    const active: Press = {
      pointer: event.pointerId, session, page: panel.page, revision: editor.state.version, frameId: frame.id,
      handle, startX: event.clientX, startY: event.clientY, startSize: { ...scrollSize },
      inverse: inverseMatrix, view: { ...view },
    }
    press.current = active
    setDraft({ ...scrollSize })
    try {
      if (typeof target.setPointerCapture === 'function') {
        target.setPointerCapture(event.pointerId)
        active.captureTarget = target
      }
    } catch (error) {
      void error
    }
    const outside = (event: Event) => !(event.target instanceof Node && container.current?.contains(event.target))
    const onMove: EventListener = event => { if (outside(event)) move(event as unknown as ReactPointerEvent) }
    const onUp: EventListener = event => { if (outside(event)) end(event as unknown as ReactPointerEvent) }
    const onCancel: EventListener = event => { if (outside(event)) cancel(event as unknown as ReactPointerEvent) }
    const attach: [string, EventListener][] = [['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onCancel]]
    if (typeof window !== 'undefined') {
      for (const [type, fn] of attach) window.addEventListener(type, fn, true)
      globalListeners.current = attach.map(([type, fn]) => ({ type, fn }))
    }
  }
  const move = (event: ReactPointerEvent) => {
    const active = press.current
    if (!active || active.pointer !== event.pointerId) return
    event.stopPropagation()
    if (active.session !== editor.sessionGeneration || active.page !== editor.state.page || active.revision !== editor.state.version) return
    setDraft(resizeAt(active, event))
  }
  const end = (event: ReactPointerEvent) => {
    const active = press.current
    if (!active || active.pointer !== event.pointerId) return
    event.stopPropagation()
    const next = resizeAt(active, event)
    clear()
    if (!available() || active.revision !== editor.state.version || active.session !== editor.sessionGeneration) return
    if (next.width === active.startSize.width && next.height === active.startSize.height) return
    editor.change('调整滚动视口', draftDoc =>
      writeSketchViewport(draftDoc, active.frameId, { name: tr('自定义'), width: next.width, height: next.height }))
  }
  const cancel = (event: ReactPointerEvent) => {
    if (!press.current || press.current.pointer !== event.pointerId) return
    event.stopPropagation()
    clear()
  }
  const handles: { handle: SketchScrollViewportHandle; at: Point; label: string; cursor: string }[] = [
    { handle: 'width', at: { x: shown.width, y: shown.height / 2 },
      label: tr('调整滚动视口宽度'), cursor: 'ew-resize' },
    { handle: 'height', at: { x: shown.width / 2, y: shown.height },
      label: tr('调整滚动视口高度'), cursor: 'ns-resize' },
    { handle: 'corner', at: { x: shown.width, y: shown.height },
      label: tr('调整滚动视口尺寸'), cursor: 'nwse-resize' },
  ]
  const corners = [
    { x: 0, y: 0 }, { x: shown.width, y: 0 }, { x: shown.width, y: shown.height }, { x: 0, y: shown.height },
  ].map(point => screen(point))
  return <div ref={container} className="sketch-scroll-viewport-handles" data-testid="sketch-scroll-viewport-handles"
    data-node-id={frame.id} data-custom-viewport={custom ? 'true' : undefined}
    onPointerDown={event => event.stopPropagation()}
    onPointerMove={move} onPointerUp={end} onPointerCancel={cancel}
    onLostPointerCaptureCapture={event => { if (press.current && press.current.pointer === event.pointerId) cancel(event) }}>
    <svg width={size.width} height={size.height} aria-hidden="true">
      {draft && <polygon data-testid="sketch-scroll-viewport-preview"
        points={corners.map(point => `${point.x},${point.y}`).join(' ')}
        fill="none" stroke={SKETCH_SELECTION} strokeWidth={1.5} strokeDasharray="5 4" pointerEvents="none" />}
    </svg>
    {draft && (() => {
      const anchor = screen({ x: shown.width, y: shown.height })
      const hudLeft = Math.max(8, Math.min(Math.max(8, size.width - 104), anchor.x + 12))
      const hudTop = Math.max(8, Math.min(Math.max(8, size.height - 32), anchor.y + 12))
      return (
        <div
          className="sketch-scroll-viewport-hud"
          data-testid="sketch-scroll-viewport-hud"
          role="status"
          aria-live="polite"
          style={{
            position: 'absolute',
            left: hudLeft,
            top: hudTop,
            padding: '2px 6px',
            borderRadius: 4,
            background: 'rgba(20, 21, 25, 0.88)',
            color: '#ffffff',
            fontSize: 11,
            fontWeight: 500,
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            zIndex: 4,
          }}
        >
          {`${Math.round(draft.width)} × ${Math.round(draft.height)}`}
        </div>
      )
    })()}
    {handles.map(({ handle, at, label, cursor }) => {
      const point = screen(at)
      return <button key={handle} type="button"
        className={`sketch-scroll-viewport-handle sketch-scroll-viewport-handle-${handle}`}
        data-testid={`sketch-scroll-viewport-handle-${handle}`} data-handle={handle}
        aria-label={label} title={label}
        style={{ left: 0, top: 0, transform: `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -50%)`, cursor }}
        onPointerDown={event => start(event, handle)}
        onKeyDown={event => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
              event.metaKey || event.ctrlKey || event.altKey || press.current || !available()) return
          const step = event.shiftKey ? 10 : 1
          const x = handle === 'height' ? 0 : step * (Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft'))
          const y = handle === 'width' ? 0 : step * (Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp'))
          if (!x && !y) return
          event.preventDefault(); event.stopPropagation()
          if (!commitPendingEdits(editor) || !available()) return
          const next = resizeSketchViewport(scrollSize, handle, {x,y})
          if (next.width !== scrollSize.width || next.height !== scrollSize.height)
            editor.change('调整滚动视口', d => writeSketchViewport(d, frame.id, {name:tr('自定义'), ...next}))
        }}
        onDoubleClick={event => event.stopPropagation()} />
    })}
  </div>
}
