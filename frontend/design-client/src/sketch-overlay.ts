import type { Bounds, DesignDocument, DesignNode, Point } from './model'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

// Preserve the native timing codes via the equivalent named Back families.
// The Bézier curves approximate playback. The exact native response is private.
export const SKETCH_BACK_CURVES = {
  in: 'cubic-bezier(0.36, 0, 0.66, -0.56)',
  out: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  both: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
} as const

export type BackgroundInteraction = 0 | 1 | 2
const key = 'sketchOverlay'
export function sketchOverlay(doc: DesignDocument, layer: DesignNode | undefined): {
  interaction: BackgroundInteraction; settings?: Record<string, unknown>
} | undefined {
  if (layer?.kind !== 'frame') return
  const raw = readSketchNodeBinding(doc, layer, key)
  if (!raw) return
  try {
    const data = JSON.parse(raw)
    if ([0, 1, 2].includes(data?.interaction)) return data
  } catch { /* Unknown metadata is inert. */ }
}

export function setSketchOverlay(doc: DesignDocument, id: string, interaction?: BackgroundInteraction) {
  const node = doc.nodes[id]
  if (node?.kind !== 'frame' || node.locked || node.instanceOrigin) return
  if (interaction === undefined) deleteSketchNodeBinding(doc, node, key)
  else setSketchNodeBinding(doc, node, key, JSON.stringify({ ...sketchOverlay(doc, node), interaction }))
}

export type SketchOverlayAlignment = {
  layer: boolean
  source: Point
  overlay: Point
  offset: Point
}

const center = { x: 0.5, y: 0.5 }
function readPoint(raw: unknown, fallback: Point, min: number, max: number): Point {
  if (typeof raw !== 'string' || raw.length > 128) return fallback
  const match = /^\{\s*([-+\d.e]+)\s*,\s*([-+\d.e]+)\s*\}$/i.exec(raw)
  if (!match) return fallback
  const x = Number(match[1]), y = Number(match[2])
  return x >= min && y >= min && x <= max && y <= max ? { x, y } : fallback
}

export function overlayAlignment(settings?: Record<string, unknown>): SketchOverlayAlignment {
  return {
    layer: settings?.overlayType === 1,
    source: readPoint(settings?.sourceAnchor, center, 0, 1),
    overlay: readPoint(settings?.overlayAnchor, center, 0, 1),
    offset: readPoint(settings?.offset, { x: 0, y: 0 }, -1e6, 1e6),
  }
}

export function layoutSketchOverlay(alignment: SketchOverlayAlignment, viewport: Pick<Bounds, 'width' | 'height'>,
  size: Pick<Bounds, 'width' | 'height'>, trigger?: Bounds): Point {
  const { layer, source, overlay, offset } = alignment
  const anchor = layer && trigger ? trigger : { ...viewport, x: 0, y: 0 }
  return {
    x: anchor.x + source.x * anchor.width - overlay.x * size.width + offset.x,
    y: anchor.y + source.y * anchor.height - overlay.y * size.height + offset.y,
  }
}
