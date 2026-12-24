import type { DesignDocument, DesignNode } from './model'
import { kernelLayout } from './kernel/picking'
import { inlineTextPreviewSchema } from './text'

/** The live text draft is a presentation target, not an authored edit. */
export function createTextPresentationDocument(doc: DesignDocument, editingId: string | null, draft: { node: DesignNode; fonts?: DesignDocument['fonts'] } | null): DesignDocument | null {
  if (!editingId || draft?.node.id !== editingId || !doc.nodes[editingId]) return null
  const { node, fonts } = draft
  return kernelLayout({ ...doc, schemaVersion: inlineTextPreviewSchema(doc.schemaVersion, node),
    fonts: fonts ?? doc.fonts, nodes: { ...doc.nodes, [node.id]: node } })
}
