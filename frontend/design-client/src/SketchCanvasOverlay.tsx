import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import { scene, type SceneEntry } from './geometry'
import type { Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { layoutSketchOverlay, overlayAlignment, sketchFlowOverlay, sketchOverlay, writeSketchAlignment } from './sketch-overlay'
import { sketchWireSources } from './sketch-prototype-actions'
import { sketchViewport } from './sketch-prototype-viewport'
import { TransparentOverlay } from './TransparentOverlay'

type Press = { pointer: number; session: number; revision: number; x: number; y: number }

/** A temporary preview of the linked frame. Moving it writes one link
 * override on release. The frame and its default position stay untouched. */
export function SketchCanvasOverlay({ editor, source, frame, target, view, locale }: {
  editor: Editor; source: SceneEntry; frame: SceneEntry; target: string; view: CanvasCamera; locale: string
}) {
  const press = useRef<Press | undefined>(undefined)
  const [delta, setDelta] = useState<Point>()
  const { doc, page, version } = editor.state
  const session = editor.sessionGeneration
  const clear = () => { press.current = undefined; setDelta(undefined) }
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (!press.current || event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      clear()
    }
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', clear)
    }
  }, [])
  useEffect(clear, [session, page, version, view.x, view.y, view.zoom])
  const parents = editor.parentMap(doc)
  let pageId = target
  while (parents.has(pageId)) pageId = parents.get(pageId)!
  const box = scene(doc, pageId).find(e => e.id === target && !e.hidden)?.bounds
  if (!box) return null
  const host = doc.nodes[frame.id]
  const scrolling = host.prototypeOverflow && host.prototypeOverflow !== 'none'
  const screen = scrolling ? sketchViewport(doc, host) ?? frame.bounds : frame.bounds
  const align = overlayAlignment(sketchFlowOverlay(doc, doc.nodes[source.id])?.settings ?? sketchOverlay(doc, doc.nodes[target])?.settings)
  const trigger = { ...source.bounds, x: source.bounds.x - frame.bounds.x, y: source.bounds.y - frame.bounds.y }
  const placement = layoutSketchOverlay(align, screen, box, trigger)
  const origin = worldToScreen(view, { x: frame.bounds.x + placement.x, y: frame.bounds.y + placement.y })
  const available = () => !editor.interactionActive && !editor.propertyPreviewActive && !editor.state.busy && editor.state.doc === doc &&
    editor.sessionGeneration === session && editor.state.page === page && editor.state.selection.length === 1 &&
    sketchWireSources(editor).includes(source.id)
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
      if (event.button !== 0 || !commitPendingEdits(editor) || !available()) return
      event.preventDefault()
      press.current = { pointer: event.pointerId, session, revision: version, x: event.clientX, y: event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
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
      clear()
      if (!available() || start.revision !== version || start.session !== session) return
      const d = step(event, start)
      if (!d.x && !d.y) return
      const offset = { x: align.offset.x + d.x, y: align.offset.y + d.y }
      if (Math.max(Math.abs(offset.x), Math.abs(offset.y)) > 1e6) return
      editor.change('移动覆盖层位置', draft =>
        writeSketchAlignment(draft, draft.nodes[target], draft.nodes[source.id], { ...align, offset }))
    }}
    onPointerCancel={clear} onLostPointerCapture={clear} onDoubleClick={event => event.stopPropagation()}>
    <TransparentOverlay doc={doc} pageId={pageId} id={target} box={box} zoom={view.zoom} />
  </div>
}
