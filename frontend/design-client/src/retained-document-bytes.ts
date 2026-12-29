import { documentNodeValues, projectedNodeCount } from './immutable-document'
import type { DesignDocument, Paint } from './model'

const HISTORY_BYTES_PER_NODE = 1500

/** A delta save or edit can leave no current JSON to measure. Charge authored
 * media wherever it is stored, without serializing the document or resolving
 * fd-raster references into a second copy of the table. An early return is
 * only a lower bound for this caller's limit. */
export function estimateRetainedDocumentBytes(doc: DesignDocument, owner: 'workspace' | 'history', stopAbove = Infinity) {
  const count = projectedNodeCount(doc)
  const workspace = owner === 'workspace'
  let bytes = workspace ? Math.max(1024, count * 512) : count * HISTORY_BYTES_PER_NODE
  if (bytes > stopAbove) return bytes

  function charge(paint?: Paint) {
    const image = paint?.image
    if (typeof image === 'string' && (workspace || (paint?.kind === 'image' && image.startsWith('data:')))) bytes += image.length
    if (typeof paint?.video === 'string') bytes += paint.video.length
  }
  function paints(fills: unknown, strokes: unknown) {
    if (Array.isArray(fills)) for (const fill of fills) {
      charge(fill)
      if (bytes > stopAbove) return
    }
    if (Array.isArray(strokes)) for (const stroke of strokes) {
      charge(stroke?.paint)
      if (bytes > stopAbove) return
    }
  }

  const system = doc.designSystem
  if (system?.rasterAssets) for (const uri of Object.values(system.rasterAssets)) {
    if (typeof uri === 'string') bytes += uri.length
    if (bytes > stopAbove) return bytes
  }
  if (doc.fonts) for (const font of Object.values(doc.fonts)) {
    if (typeof font?.data === 'string') bytes += font.data.length
    if (bytes > stopAbove) return bytes
  }
  if (system?.styles) for (const style of Object.values(system.styles)) {
    if (style?.kind === 'paint') paints(style.value, style.strokes)
    if (bytes > stopAbove) return bytes
  }
  for (const node of documentNodeValues(doc)) {
    paints(node.fills, node.strokes)
    if (bytes > stopAbove) return bytes
    if (node.instance?.overrides) for (const fields of Object.values(node.instance.overrides)) {
      paints(fields?.fills, fields?.strokes)
      if (bytes > stopAbove) return bytes
    }
  }
  for (const clip of doc.animations ?? []) for (const track of clip.tracks) {
    for (const frames of [track.keyframes, track.authoredKeyframes]) {
      if (frames) for (const frame of frames) {
        paints(frame.value.fills, frame.value.strokes)
        if (bytes > stopAbove) return bytes
      }
    }
    for (const frame of track.properties?.fills ?? []) {
      paints(frame.value, undefined)
      if (bytes > stopAbove) return bytes
    }
    for (const frame of track.properties?.strokes ?? []) {
      paints(undefined, frame.value)
      if (bytes > stopAbove) return bytes
    }
  }
  return bytes
}
