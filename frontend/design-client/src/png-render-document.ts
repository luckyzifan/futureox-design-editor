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
function sharedRasterRows(document: DesignDocument, table: DesignSystem['rasterAssets']) {
  const updates: [string, DesignNode][] = []
  if (!table) return updates
  // Raster-only documents do not need to hash their embedded payloads.
  let byUri: Map<string, string> | undefined
  let saved = 0
  const shared = (paint: Paint) => {
    if (paint.kind !== 'image' || paint.video !== undefined || !paint.image || paint.image.length <= IMAGE_COLLECTION_FLOOR) return
    byUri ??= rasterKeys(table)
    const key = byUri.get(paint.image)
    if (!key) return
    saved += paint.image.length - key.length
    return { ...paint, image: key }
  }
  for (const id of projectedIds(document)) {
    const row = projectedNode(document, id)
    let fills: DesignNode['fills'] | undefined, strokes: DesignNode['strokes'] | undefined
    for (let i = 0; i < row.fills.length; i++) {
      const paint = shared(row.fills[i])
      if (paint) (fills ??= row.fills.slice())[i] = paint
    }
    for (let i = 0; i < row.strokes.length; i++) {
      const paint = shared(row.strokes[i].paint)
      if (paint) (strokes ??= row.strokes.slice())[i] = { ...row.strokes[i], paint }
    }
    if (fills || strokes) updates.push([id, { ...row, fills: fills ?? row.fills, strokes: strokes ?? row.strokes }])
  }
  return saved > DIRECT_IMAGE_UNITS ? updates : []
}

export function pngRenderDocument(document: DesignDocument): DesignDocument {
  const system = document.designSystem
  if (!system || !immutableDocument(document)) return document
  const designSystem = withoutLargeArchive(system)
  const updates = sharedRasterRows(document, system.rasterAssets)
  if (system === designSystem && !updates.length) return document
  if (pagedDocument(document)) {
    const root = projectionRoot(document)
    root.designSystem = designSystem
    return publishImmutableRows(document, root, updates) ?? document
  }
  const nodes = updates.length ? { ...document.nodes, ...Object.fromEntries(updates) } : document.nodes
  return captureImmutable({ ...document, designSystem, nodes }) ?? document
}
