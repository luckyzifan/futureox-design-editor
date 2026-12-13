import type { Bounds, DesignDocument } from './model'

/** Same rounding as the kernel `region_plan`: snap only arithmetic error at an
 * integer, otherwise extend the edge outward. Positive lengths only. */
export function exportPixelExtent(length: number, scale: number): number {
  if (!Number.isFinite(length) || !Number.isFinite(scale) || length <= 0 || scale <= 0) return 0
  const value = length * scale
  const integer = Math.round(value)
  if (integer >= 1 && Math.abs(value - integer) <= 8 * Number.EPSILON * Math.max(Math.abs(value), 1)) return integer
  return Math.ceil(value)
}

export function exportPixelSize(bounds: Bounds, scale: number) {
  return { width: exportPixelExtent(bounds.width, scale), height: exportPixelExtent(bounds.height, scale) }
}

/** Longest edge of a live thumbnail. The labeled pixel size stays at `scale`. */
export function previewRasterScale(bounds: Bounds, maxEdge = 192) {
  const edge = Math.max(bounds.width, bounds.height, 1)
  const fitted = maxEdge / edge
  return fitted >= 0.001 ? Math.min(2, fitted) : undefined
}

export type SketchExportArtboard = { id: string; name: string; width: number; height: number }

/** Top-level frames and sections on the current page. Sketch's export sheet
 * lists these as the artboards a person can check. */
export function sketchExportArtboards(doc: DesignDocument, pageId: string): SketchExportArtboard[] {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  return page.children.flatMap(id => {
    const node = doc.nodes[id]
    if (!node || node.visible === false || node.instanceOrigin) return []
    if (node.kind !== 'frame' && node.kind !== 'section') return []
    return [{ id: node.id, name: node.name || id, width: node.width, height: node.height }]
  })
}
