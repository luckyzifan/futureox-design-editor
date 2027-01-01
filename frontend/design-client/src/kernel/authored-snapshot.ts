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
  const system = document.designSystem
  if (images && system) {
    const styles = system.styles
    for (const key in styles) if (Object.hasOwn(styles, key)) images.reuseStyle(styles[key])
    images.reuseTable(system.rasterAssets)
    images.reuseTable(system.sketchContainers?.sketchAssetImageBytes)
  }
  rememberDocumentNodeCount(nodes, count)
  return document
}

/** The native serializer can omit canonical defaults on replacement nodes.
 * Pose-only envelopes are expanded separately from their exact predecessor. */
export function readAuthoredPatch(json: string): DocumentPatch {
  return parseDocumentJson<DocumentPatch>(json)
}
