import { DIRECT_IMAGE_UNITS } from '../document-text-transfer'
import { paintImageReader } from '../paint-image-reuse'
import type { DesignDocument } from '../model'
import { parseDocumentJson } from '../document-compact-json'
import { nodeFromKernel, type DocumentPatch } from '../document-patch'
import { rememberDocumentNodeCount } from '../document-node-count'

export type AuthoredSnapshot = { json: string; document: DesignDocument }
/** Only successful full synchronizations create these certificates. Reusing
 * the immutable JS records also makes release-time equality skip untouched
 * nodes; it never substitutes a document ID or a hash for complete equality. */
export function readAuthoredSnapshot(json: string, source?: AuthoredSnapshot): DesignDocument {
  if (typeof json === 'string' && json.length > 0 && source?.json === json) return source.document
  const document = parseDocumentJson(json) as DesignDocument
  // Parsing owns the complete fresh table. Normalize rows in place instead
  // of cloning and reassigning a second complete dictionary on cold load.
  // Parsing the wire recreates independent image strings even when the
  // editor shared them. Only coalesce exact strings on these fresh rows,
  // never mutate a previous snapshot or retain the lookup across frames.
  const images = json.length > DIRECT_IMAGE_UNITS ? paintImageReader() : undefined
  const nodes = document.nodes
  let count = 0
  for (const id of Object.keys(nodes)) {
    const row = nodes[id]
    if (!row) { delete nodes[id]; continue }
    const normalized = nodeFromKernel(row)
    if (row !== normalized) nodes[id] = normalized
    images?.reuse(normalized)
    count++
  }
  if (images) reuseSystemImages(images, document.designSystem)
  rememberDocumentNodeCount(nodes, count)
  return document
}

function reuseSystemImages(images: ReturnType<typeof paintImageReader>, system: DesignDocument['designSystem']) {
  if (!system) return
  const styles = system.styles
  if (styles && typeof styles === 'object') {
    for (const key in styles) if (Object.hasOwn(styles, key)) images.reuseStyle(styles[key])
  }
  images.reuseTable(system.rasterAssets, 'raster')
  images.reuseTable(system.sketchContainers?.sketchAssetImageBytes, 'sketch')
}

/** The native serializer can omit canonical defaults on replacement nodes.
 * Pose-only envelopes are expanded separately from their exact predecessor. */
export function readAuthoredPatch(json: string): DocumentPatch {
  const patch = parseDocumentJson<DocumentPatch>(json)
  // A design-system replacement after an edit can bring the entire image
  // table back. Only touch the fresh patch, never the preceding document.
  if (json.length > DIRECT_IMAGE_UNITS && patch?.nodes && typeof patch.nodes === 'object' && patch.fields) {
    const images = paintImageReader()
    for (const id in patch.nodes) {
      if (!Object.hasOwn(patch.nodes, id)) continue
      const node = patch.nodes[id]
      if (node) images.reuse(node)
    }
    reuseSystemImages(images, patch.fields.designSystem as DesignDocument['designSystem'])
  }
  return patch
}
