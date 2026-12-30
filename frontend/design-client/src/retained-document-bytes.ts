import { utf8Bytes } from './document-capacity'
import { documentNodeValues, projectedNodeCount } from './immutable-document'
import type { DesignDocument, Paint } from './model'

const HISTORY_BYTES_PER_NODE = 1500

// A new table can keep most entries from the active document or an older
// snapshot. Compare only versions of the same key, without hashing whole
// data URIs or base64 faces. The caller shares one counter across both stacks.
function additionalTableBytes<T>(active: Record<string, T> | undefined, payload: (entry: T) => string | undefined) {
  const tables = new Set<object>()
  const versions = new Map<string, string[]>()
  return (table: Record<string, T> | undefined, stopAbove: number) => {
    if (!table || table === active || tables.has(table)) return 0
    tables.add(table)
    let bytes = 0
    for (const key in table) {
      if (!Object.hasOwn(table, key)) continue
      const data = payload(table[key])
      if (typeof data !== 'string' || !data.length ||
          (active && Object.hasOwn(active, key) && payload(active[key]) === data)) continue
      const known = versions.get(key)
      if (known?.includes(data)) continue
      bytes += data.length
      if (bytes > stopAbove) return bytes
      if (known) known.push(data)
      else versions.set(key, [data])
    }
    return bytes
  }
}

export function historyResourceCounter(current: DesignDocument) {
  const fonts = additionalTableBytes(current.fonts, face => face?.data)
  const rasters = additionalTableBytes(current.designSystem?.rasterAssets, uri => uri)
  let sketch: Set<object> | undefined
  return (root: Pick<DesignDocument, 'fonts' | 'designSystem'>, stopAbove: number) => {
    let bytes = fonts(root.fonts, stopAbove)
    const system = root.designSystem
    if (bytes > stopAbove || !system || system === current.designSystem) return bytes
    bytes += rasters(system.rasterAssets, stopAbove - bytes)
    if (bytes > stopAbove) return bytes
    sketch ??= currentSketchStores(current.designSystem)
    return bytes + retainedSketchBytes(system, stopAbove - bytes, sketch)
  }
}

// Seed the history scan with the active stores, without reading their
// contents again. A catalog edit can share arrays with an older version.
export function currentSketchStores(system: DesignDocument['designSystem']) {
  const seen = new Set<object>()
  const images = system?.sketchContainers?.sketchAssetImageBytes
  if (images && typeof images === 'object') seen.add(images)
  const catalog = system?.sketchDatasets
  if (catalog) {
    seen.add(catalog)
    for (const dataset of Object.values(catalog)) {
      seen.add(dataset.items)
      if (dataset.fields) seen.add(dataset.fields)
      if (dataset.records) seen.add(dataset.records)
    }
  }
  return seen
}

// Archive members and Sketch Data catalogs survive independently of the
// visible paints. Measure them without stringifying or decoding their data.
// During a tab switch, snapshots can share the same table or dataset arrays.
export function retainedSketchBytes(
  system: DesignDocument['designSystem'], stopAbove: number, seen?: Set<object>,
) {
  let bytes = 0
  function first(store: object) {
    if (!seen) return true
    if (seen.has(store)) return false
    seen.add(store)
    return true
  }
  const images = system?.sketchContainers?.sketchAssetImageBytes
  if (images && typeof images === 'object' && !Array.isArray(images) && first(images)) {
    const members = images as Record<string, unknown>
    for (const key in members) {
      if (!Object.hasOwn(members, key)) continue
      const value = members[key]
      if (typeof value === 'string') bytes += value.length
      if (bytes > stopAbove) return bytes
    }
  }
  // Archive data and image items are ASCII. Text and JSON can contain
  // multibyte values, so use the bounded UTF-8 counter while still in budget.
  function textBytes(value: string) {
    return value.length > stopAbove - bytes ? value.length : utf8Bytes(value)
  }
  const catalog = system?.sketchDatasets
  if (catalog && first(catalog)) for (const dataset of Object.values(catalog)) {
    for (const list of [dataset.items, dataset.fields]) {
      if (list && first(list)) for (const item of list) {
        bytes += dataset.kind === 'images' && list === dataset.items ? item.length : textBytes(item)
        if (bytes > stopAbove) return bytes
      }
    }
    if (dataset.records && first(dataset.records)) for (const record of dataset.records) {
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue
        bytes += textBytes(key)
        if (bytes > stopAbove) return bytes
        bytes += textBytes(record[key])
        if (bytes > stopAbove) return bytes
      }
    }
  }
  return bytes
}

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
  bytes += retainedSketchBytes(system, stopAbove - bytes)
  if (bytes > stopAbove) return bytes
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
