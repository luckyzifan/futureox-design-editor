import { DIRECT_IMAGE_UNITS } from './document-text-transfer'
import { captureImmutable, immutableDocument, pagedDocument, projectionRoot, publishImmutableRows } from './immutable-document'
import type { DesignDocument } from './model'

// Sketch retains original archive members for writing another .sketch file.
// PNG renders use paint URIs and rasterAssets. Leave the editor, its prepared
// encoding and all layout/font metadata intact, and omit only the archive
// table from the menu's private PNG session when it exceeds the direct limit.
export function pngRenderDocument(document: DesignDocument): DesignDocument {
  const system = document.designSystem
  const containers = system?.sketchContainers
  const images = containers?.sketchAssetImageBytes
  if (!system || !containers || !images || typeof images !== 'object' || Array.isArray(images) ||
      !immutableDocument(document)) return document
  let size = 0
  for (const key in images) {
    const value = (images as Record<string, unknown>)[key]
    if (!Object.hasOwn(images, key) || !key.startsWith('images/') || typeof value !== 'string') return document
    size += value.length
  }
  if (size <= DIRECT_IMAGE_UNITS) return document
  const sketchContainers = { ...containers }
  delete sketchContainers.sketchAssetImageBytes
  const designSystem = { ...system, sketchContainers }
  if (pagedDocument(document)) {
    const root = projectionRoot(document)
    root.designSystem = designSystem
    return publishImmutableRows(document, root, []) ?? document
  }
  return captureImmutable({ ...document, designSystem }) ?? document
}
