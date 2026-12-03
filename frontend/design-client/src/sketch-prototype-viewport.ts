import type { DesignDocument, DesignNode } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

const key = 'sketchPrototypeViewport'
export type SketchViewport = { name: string; width: number; height: number }
export const validViewportDimension = (size: number) => Number.isFinite(size) && size >= 1 && size <= 100000

/** This is presentation geometry only. Resizing the viewport never changes
 * the frame's dimensions, descendant layout, or scroll direction. */
export function sketchViewport(doc: DesignDocument, layer: DesignNode): SketchViewport | undefined {
  const raw = readSketchNodeBinding(doc, layer, key)
  if (raw === undefined || layer.kind !== 'frame') return
  try {
    const value = JSON.parse(raw)
    if (typeof value?.name === 'string' && validViewportDimension(value.width) && validViewportDimension(value.height))
      return { name: value.name, width: value.width, height: value.height }
  } catch { /* Unknown input is left intact and does not control the player. */ }
}

export function writeSketchViewport(doc: DesignDocument, id: string, viewport?: SketchViewport) {
  const layer = doc.nodes[id]
  if (layer?.kind !== 'frame' || layer.locked || layer.instanceOrigin) return
  if (!viewport) { deleteSketchNodeBinding(doc, layer, key); return }
  if (!validViewportDimension(viewport.width) || !validViewportDimension(viewport.height)) throw new Error('无效的滚动视口尺寸')
  setSketchNodeBinding(doc, layer, key, JSON.stringify(viewport))
}
