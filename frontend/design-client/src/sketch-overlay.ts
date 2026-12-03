import type { DesignDocument, DesignNode } from './model'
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
