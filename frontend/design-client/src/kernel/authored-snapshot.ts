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
  const nodes = document.nodes
  let count = 0
  for (const id of Object.keys(nodes)) {
    const row = nodes[id]
    if (!row) { delete nodes[id]; continue }
    const normalized = nodeFromKernel(row)
    if (row !== normalized) nodes[id] = normalized
    count++
  }
  rememberDocumentNodeCount(nodes, count)
  return document
}

/** The native serializer can omit canonical defaults on replacement nodes.
 * Pose-only envelopes are expanded separately from their exact predecessor. */
export function readAuthoredPatch(json: string): DocumentPatch {
  return parseDocumentJson<DocumentPatch>(json)
}
