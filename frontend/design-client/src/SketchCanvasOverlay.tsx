import { CanvasOverlayPreview } from './CanvasOverlayPreview'
import type { CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import type { SceneEntry } from './geometry'
import { effectiveSketchOverlay, layoutSketchOverlay, overlayAlignment, writeSketchAlignment } from './sketch-overlay'
import { sketchOverlayTarget } from './sketch-overlay-target'
import { sketchWireSources } from './sketch-prototype-actions'
import { sketchViewport } from './sketch-prototype-viewport'

/** A temporary preview of the linked frame. Moving it writes one link
 * override on release. The frame and its default position stay untouched. */
export function SketchCanvasOverlay({ editor, source, frame, target, view, locale }: {
  editor: Editor; source: SceneEntry; frame: SceneEntry; target: string; view: CanvasCamera; locale: string
}) {
  const { doc } = editor.state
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
  return <CanvasOverlayPreview mode="sketch" editor={editor} source={source.id} target={target}
    pageId={pageId} box={box} view={view} locale={locale} offset={align.offset} limit={1e6}
    position={{ x: frame.bounds.x + placement.x, y: frame.bounds.y + placement.y }}
    editable={() => sketchWireSources(editor).includes(source.id)}
    write={(draft, offset) => writeSketchAlignment(draft, draft.nodes[target], draft.nodes[source.id], { ...align, offset })} />
}
