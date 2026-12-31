import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import { isCompositionKey } from './modal-keyboard'
import type { Bounds, DesignDocument, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { observeInteractionActive, observeReadOnly } from './read-only-observers'
import { TransparentOverlay } from './TransparentOverlay'

type Press = { pointer: number; element: HTMLDivElement; session: number; revision: number; x: number; y: number }

/** Both modes paint the target with its own page bounds. Only the temporary
 * screen transform moves until the owning pointer releases. */
export function CanvasOverlayPreview({ editor, source, target, pageId, box, position, offset, limit, view, locale, mode, editable, write }: {
  editor: Editor; source: string; target: string; pageId: string; box: Bounds; position: Point; offset: Point
  limit: number; view: CanvasCamera; locale: string; mode: 'sketch' | 'figma'
  editable: () => boolean; write: (draft: DesignDocument, offset: Point) => void
}) {
  const press = useRef<Press | undefined>(undefined)
  const [delta, setDelta] = useState<Point>()
  const { doc, page, version } = editor.state
  const session = editor.sessionGeneration
  const release = () => {
    const active = press.current
    if (!active) return
    press.current = undefined
    setDelta(undefined)
    try {
      if (active.element.hasPointerCapture?.(active.pointer)) active.element.releasePointerCapture(active.pointer)
    } catch (error) { void error }
    if (editor.interactionActive && editor.sessionGeneration === active.session) editor.cancel()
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
    // An external cancel must detach the old pointer before another edit begins.
    const stopInteraction = observeInteractionActive(editor, () => { if (!editor.interactionActive) releaseRef.current() })
    const stopAccess = observeReadOnly(editor, () => { if (editor.readOnly) releaseRef.current() })
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', onBlur)
    return () => {
      stopInteraction()
      stopAccess()
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', onBlur)
      releaseRef.current()
    }
  }, [editor])
  useEffect(() => releaseRef.current(), [session, page, version, source, target, view.x, view.y, view.zoom])
  const origin = worldToScreen(view, position)
  const current = () => editor.sessionGeneration === session && editor.state.page === page &&
    editor.state.version === version && editor.state.doc === doc && !editor.readOnly && !editor.state.busy &&
    editor.state.selection.length === 1 && editor.state.selection[0] === source
  const available = () => {
    if (!current() || editor.interactionActive || editor.propertyPreviewActive || !editable() || isProtectedPage(doc, page)) return false
    const scope = createProtectedNodeScope(doc, editor.parentMap(doc))
    return protectedNodeReason(doc, source, scope) === null && protectedNodeReason(doc, target, scope) === null
  }
  const step = (event: PointerEvent, start: Press) => ({
    x: Math.round((event.clientX - start.x) / view.zoom), y: Math.round((event.clientY - start.y) / view.zoom),
  })
  const title = locale === 'en' ? 'Drag to position overlay' : '拖动调整覆盖层位置'
  const cancelPointer = (event: PointerEvent) => { if (press.current?.pointer === event.pointerId) release() }
  return <div className="prototype-overlay-preview" data-testid={mode + '-overlay-preview'} title={title}
    style={{
      left: 0, top: 0, transform: `translate3d(${origin.x + (delta?.x ?? 0) * view.zoom}px, ${origin.y + (delta?.y ?? 0) * view.zoom}px, 0)`,
      width: box.width * view.zoom, height: box.height * view.zoom,
    }}
    onPointerDown={event => {
      event.stopPropagation()
      if (event.button !== 0 || event.isPrimary === false || press.current || !commitPendingEdits(editor) || !available()) return
      event.preventDefault()
      if (!editor.begin('移动覆盖层位置')) return
      press.current = { pointer: event.pointerId, element: event.currentTarget, session, revision: version, x: event.clientX, y: event.clientY }
      try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { release() }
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
      const valid = current() && start.revision === version && start.session === session && editor.interactionActive
      release()
      if (!valid || !available()) return
      const d = step(event, start)
      if (!d.x && !d.y) return
      const next = { x: offset.x + d.x, y: offset.y + d.y }
      if (!(Math.max(Math.abs(next.x), Math.abs(next.y)) <= limit)) return
      editor.change('移动覆盖层位置', draft => write(draft, next))
    }}
    onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer} onDoubleClick={event => event.stopPropagation()}>
    <TransparentOverlay doc={doc} pageId={pageId} id={target} box={box} zoom={view.zoom} />
  </div>
}
