import type { DesignSystem } from './design-system'
import { DIRECT_IMAGE_UNITS, IMAGE_COLLECTION_FLOOR } from './document-text-transfer'
import { isEmbeddedRasterUri } from './embedded-raster'
import {
  captureImmutable, immutableDocument, pagedDocument, projectedIds, projectedNode, projectionRoot, publishImmutableRows,
} from './immutable-document'
import type { DesignDocument, DesignNode, Paint } from './model'
import { isRasterReference, RASTER_REF } from './raster-assets'

// Sketch retains original archive members for writing another .sketch file.
// PNG renders use paint URIs and rasterAssets, not the archive table.
function withoutLargeArchive(system: DesignSystem): DesignSystem {
  const containers = system.sketchContainers
  const images = containers?.sketchAssetImageBytes
  if (!containers || !images || typeof images !== 'object' || Array.isArray(images)) return system
  let size = 0
  for (const key in images) {
    const value = (images as Record<string, unknown>)[key]
    if (!Object.hasOwn(images, key) || !key.startsWith('images/') || typeof value !== 'string') return system
    size += value.length
  }
  if (size <= DIRECT_IMAGE_UNITS) return system
  const sketchContainers = { ...containers }
  delete sketchContainers.sketchAssetImageBytes
  return { ...system, sketchContainers }
}

function rasterKeys(table: Record<string, string>) {
  const byUri = new Map<string, string>()
  for (const key in table) {
    const uri = table[key]
    if (Object.hasOwn(table, key) && key.startsWith(RASTER_REF) && isRasterReference(key) &&
        typeof uri === 'string' && uri.length > IMAGE_COLLECTION_FLOOR && isEmbeddedRasterUri(uri)) byUri.set(uri, key)
  }
  return byUri
}

// A mixed FD can share the same string in memory but serialize it once per
// paint. Reuse only existing, byte-identical stills in the PNG worker input.
// Video posters must remain inline. No new keys or changes to the saved FD.
function sharedRasterPaints(document: DesignDocument, system: DesignSystem) {
  const table = system.rasterAssets
  const updates: [string, DesignNode][] = []
  if (!table) return { updates, designSystem: system }
  // Raster-only documents do not need to hash their embedded payloads.
  let byUri: Map<string, string> | undefined
  let saved = 0
  const shared = (paint: Paint | undefined) => {
    if (paint?.kind !== 'image' || paint.video !== undefined || !paint.image || paint.image.length <= IMAGE_COLLECTION_FLOOR) return
    byUri ??= rasterKeys(table)
    const key = byUri.get(paint.image)
    if (!key) return
    saved += paint.image.length - key.length
    return { ...paint, image: key }
  }
  const shareFills = (values: unknown) => {
    if (!Array.isArray(values)) return
    let fills: DesignNode['fills'] | undefined
    for (let i = 0; i < values.length; i++) {
      const paint = shared(values[i])
      if (paint) (fills ??= values.slice())[i] = paint
    }
    return fills
  }
  const shareStrokes = (values: unknown) => {
    if (!Array.isArray(values)) return
    let strokes: DesignNode['strokes'] | undefined
    for (let i = 0; i < values.length; i++) {
      const paint = shared(values[i]?.paint)
      if (paint) (strokes ??= values.slice())[i] = { ...values[i], paint }
    }
    return strokes
  }
  const shareInstance = (instance: DesignNode['instance']) => {
    if (!instance?.overrides) return
    let overrides: typeof instance.overrides | undefined
    for (const key of Object.keys(instance.overrides)) {
      const fields = instance.overrides[key]
      const fills = shareFills(fields?.fills), strokes = shareStrokes(fields?.strokes)
      if (!fills && !strokes) continue
      overrides ??= { ...instance.overrides }
      overrides[key] = { ...fields, ...(fills && { fills }), ...(strokes && { strokes }) }
    }
    if (overrides) return { ...instance, overrides }
  }
  for (const id of projectedIds(document)) {
    const row = projectedNode(document, id)
    const fills = shareFills(row.fills), strokes = shareStrokes(row.strokes), instance = shareInstance(row.instance)
    if (fills || strokes || instance) {
      updates.push([id, { ...row, ...(fills && { fills }), ...(strokes && { strokes }), ...(instance && { instance }) }])
    }
  }
  let styles: DesignSystem['styles'] | undefined
  for (const key in system.styles) {
    if (!Object.hasOwn(system.styles, key)) continue
    const style = system.styles[key]
    if (style?.kind !== 'paint') continue
    const value = shareFills(style.value), strokes = shareStrokes(style.strokes)
    if (!value && !strokes) continue
    styles ??= { ...system.styles }
    styles[key] = { ...style, ...(value && { value }), ...(strokes && { strokes }) }
  }
  // Count exact matches across all three locations before publishing any changes.
  if (saved <= DIRECT_IMAGE_UNITS) return { updates: [], designSystem: system }
  return { updates, designSystem: styles ? { ...system, styles } : system }
}

export function pngRenderDocument(document: DesignDocument): DesignDocument {
  const system = document.designSystem
  if (!system || !immutableDocument(document)) return document
  const { updates, designSystem } = sharedRasterPaints(document, withoutLargeArchive(system))
  if (system === designSystem && !updates.length) return document
  if (pagedDocument(document)) {
    const root = projectionRoot(document)
    root.designSystem = designSystem
    return publishImmutableRows(document, root, updates) ?? document
  }
  const nodes = updates.length ? { ...document.nodes, ...Object.fromEntries(updates) } : document.nodes
  return captureImmutable({ ...document, designSystem, nodes }) ?? document
}
