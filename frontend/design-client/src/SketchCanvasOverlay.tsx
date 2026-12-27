import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import type { SceneEntry } from './geometry'
import { isCompositionKey } from './modal-keyboard'
import type { Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { effectiveSketchOverlay, layoutSketchOverlay, overlayAlignment, writeSketchAlignment } from './sketch-overlay'
import { sketchOverlayTarget } from './sketch-overlay-target'
import { sketchWireSources } from './sketch-prototype-actions'
import { sketchViewport } from './sketch-prototype-viewport'
import { TransparentOverlay } from './TransparentOverlay'

type Press = { pointer: number; element: HTMLDivElement; session: number; revision: number; x: number; y: number; transaction: boolean }

/** A temporary preview of the linked frame. Moving it writes one link
 * override on release. The frame and its default position stay untouched. */
export function SketchCanvasOverlay({ editor, source, frame, target, view, locale }: {
  editor: Editor; source: SceneEntry; frame: SceneEntry; target: string; view: CanvasCamera; locale: string
}) {
  const press = useRef<Press | undefined>(undefined)
  const [delta, setDelta] = useState<Point>()
  const { doc, page, version } = editor.state
  const session = editor.sessionGeneration
  const release = () => {
    const active = press.current
    press.current = undefined
    setDelta(undefined)
    if (active) {
      try {
        if (active.element.hasPointerCapture?.(active.pointer)) {
          active.element.releasePointerCapture?.(active.pointer)
        }
      } catch (error) { void error }
    }
    if (active?.transaction) editor.cancel()
  }
  const releaseRef = useRef(release)
  releaseRef.current = release
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (!press.current || event.defaultPrevented || isCompositionKey(event) || event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      releaseRef.current()
    }
    const onBlur = () => releaseRef.current()
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', onBlur)
      releaseRef.current()
    }
  }, [])
  useEffect(() => releaseRef.current(), [session, page, version, view.x, view.y, view.zoom])
  const { pageId, bounds: rawBox } = sketchOverlayTarget(doc, target, editor.parentMap(doc))
  if (!rawBox) return null
  const targetNode = doc.nodes[target]
  const targetViewport = targetNode ? sketchViewport(doc, targetNode) : undefined
  const box = targetViewport ? { ...rawBox, width: targetViewport.width, height: targetViewport.height } : rawBox
  const host = doc.nodes[frame.id]
  const scrolling = host.prototypeOverflow && host.prototypeOverflow !== 'none'
  const screen = scrolling ? sketchViewport(doc, host) ?? frame.bounds : frame.bounds
  const align = overlayAlignment(effectiveSketchOverlay(doc, targetNode, doc.nodes[source.id])?.settings)
  const trigger = { ...source.bounds, x: source.bounds.x - frame.bounds.x, y: source.bounds.y - frame.bounds.y }
  const placement = layoutSketchOverlay(align, screen, box, trigger)
  const origin = worldToScreen(view, { x: frame.bounds.x + placement.x, y: frame.bounds.y + placement.y })
  const available = () => {
    if (editor.readOnly || editor.interactionActive || editor.propertyPreviewActive || editor.state.busy || editor.state.doc !== doc ||
        editor.sessionGeneration !== session || editor.state.page !== page || editor.state.selection.length !== 1 ||
        !sketchWireSources(editor).includes(source.id)) return false
    if (isProtectedPage(doc, page)) return false
    const scope = createProtectedNodeScope(doc, editor.parentMap(doc))
    if (protectedNodeReason(doc, source.id, scope) !== null || protectedNodeReason(doc, target, scope) !== null) return false
    return true
  }
  const step = (event: PointerEvent, start: Press) => ({
    x: Math.round((event.clientX - start.x) / view.zoom), y: Math.round((event.clientY - start.y) / view.zoom),
  })
  const title = locale === 'en' ? 'Drag to position overlay' : '拖动调整覆盖层位置'
  return <div className="sketch-canvas-overlay" data-testid="sketch-overlay-preview" title={title}
    style={{
      left: 0, top: 0, transform: `translate3d(${origin.x + (delta?.x ?? 0) * view.zoom}px, ${origin.y + (delta?.y ?? 0) * view.zoom}px, 0)`,
      width: box.width * view.zoom, height: box.height * view.zoom,
    }}
    onPointerDown={event => {
      event.stopPropagation()
      if (event.button !== 0 || event.isPrimary === false || press.current || !commitPendingEdits(editor) || !available()) return
      event.preventDefault()
      editor.begin('移动覆盖层位置')
      press.current = { pointer: event.pointerId, element: event.currentTarget, session, revision: version, x: event.clientX, y: event.clientY, transaction: editor.interactionActive }
      try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch (error) { void error }
    }}
    onPointerMove={event => {
      if (press.current?.pointer !== event.pointerId) return
      event.stopPropagation()
      setDelta(step(event, press.current))
    }}
    onPointerUp={event => {
      event.stopPropagation()
      const start = press.current
      if (start?.pointer !== event.pointerId) return
      release()
      if (!available() || start.revision !== version || start.session !== session) return
      const d = step(event, start)
      if (!d.x && !d.y) return
      const offset = { x: align.offset.x + d.x, y: align.offset.y + d.y }
      if (Math.max(Math.abs(offset.x), Math.abs(offset.y)) > 1e6) return
      if (isProtectedPage(editor.state.doc, editor.state.page)) return
      editor.change('移动覆盖层位置', draft =>
        writeSketchAlignment(draft, draft.nodes[target], draft.nodes[source.id], { ...align, offset }))
    }}
    onPointerCancel={release} onLostPointerCapture={release} onDoubleClick={event => event.stopPropagation()}>
    <TransparentOverlay doc={doc} pageId={pageId} id={target} box={box} zoom={view.zoom} />
  </div>
}
