import type { DesignDocument, DesignNode, Point } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

const key = 'sketchPrototypeViewport'
export type SketchViewport = { name: string; width: number; height: number }
export const validViewportDimension = (size: number) => Number.isFinite(size) && size >= 1 && size <= 100000
const clampViewportDimension = (size: number) => Math.max(1, Math.min(100000, Math.round(size)))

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

/** The visible viewport of an active scroll area, falling back to the frame
 * bounds until the user authors a custom presentation size. */
export function sketchScrollViewportSize(doc: DesignDocument, layer: DesignNode | undefined): Pick<SketchViewport, 'width' | 'height'> | undefined {
  if (!layer || layer.kind !== 'frame' || !layer.prototypeOverflow || layer.prototypeOverflow === 'none') return
  const viewport = sketchViewport(doc, layer)
  return viewport ? { width: viewport.width, height: viewport.height } : { width: layer.width, height: layer.height }
}

export type SketchScrollViewportHandle = 'width' | 'height' | 'corner'

/** Apply a canvas handle drag in the frame's local space. */
export function resizeSketchViewport(
  start: Pick<SketchViewport, 'width' | 'height'>, handle: SketchScrollViewportHandle, delta: Point,
) {
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return { width: start.width, height: start.height }
  return {
    width: handle === 'height' ? start.width : clampViewportDimension(start.width + delta.x),
    height: handle === 'width' ? start.height : clampViewportDimension(start.height + delta.y),
  }
}

const pagingKey = 'sketchPrototypePaging'

/** Local playback setting, independent of custom versus frame-sized geometry. */
export function sketchPaging(doc: DesignDocument, layer: DesignNode | undefined) {
  return layer?.kind === 'frame' && !!layer.prototypeOverflow && layer.prototypeOverflow !== 'none' &&
    readSketchNodeBinding(doc, layer, pagingKey) === 'true'
}

export function writeSketchPaging(doc: DesignDocument, id: string, enabled: boolean) {
  const layer = doc.nodes[id]
  if (layer?.kind !== 'frame' || layer.locked || layer.instanceOrigin || layer.componentSet ||
      !layer.prototypeOverflow || layer.prototypeOverflow === 'none') return
  if (enabled) setSketchNodeBinding(doc, layer, pagingKey, 'true')
  else deleteSketchNodeBinding(doc, layer, pagingKey)
}
