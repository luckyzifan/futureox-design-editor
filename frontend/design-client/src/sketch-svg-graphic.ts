import type { DesignDocument } from './model'

/** Sketch imports pasted or dropped SVG artwork as a Graphic root container. */
export function markSvgRootAsSketchGraphic(document: DesignDocument): DesignDocument {
  let changed = false
  for (const id of document.pages[0]?.children ?? []) {
    const root = document.nodes[id]
    if (root?.kind !== 'frame') continue
    root.graphic = true
    root.clip = true
    delete root.layout
    changed = true
  }
  if (changed && document.schemaVersion < 23) {
    document.schemaVersion = 23
  }
  return document
}
