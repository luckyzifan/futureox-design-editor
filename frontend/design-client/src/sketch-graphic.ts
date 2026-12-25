import type { DesignDocument } from './model'

/** Sketch inserts SVG artwork as a Graphic container rather than a generic
 * group or frame. The imported SVG root may already be a frame; file drops use
 * the append wrapper group. Both become non-painting Graphic frames. */
export function markSketchSvgGraphic(doc: DesignDocument, ids: readonly string[]) {
  let changed = false
  for (const id of ids) {
    const layer = doc.nodes[id]
    if (!layer || (layer.kind !== 'frame' && layer.kind !== 'group')) continue
    layer.kind = 'frame'
    layer.graphic = true
    layer.clip = true
    delete layer.sketchTemplate
    changed = true
  }
  if (changed && doc.schemaVersion < 23) doc.schemaVersion = 23
}
