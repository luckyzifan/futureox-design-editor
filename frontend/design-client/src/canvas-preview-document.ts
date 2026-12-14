import type { DesignDocument, DesignNode } from './model'
import { previewSchemaVersion } from './schema-features'

/** Submit an uncommitted canvas preview beside the authored document. The
 * injected node is admitted at the same schema level its commit would use, so
 * a new (schema 2) document can show a live vector-brush stroke instead of
 * failing kernel admission with "Vector brushes and component slots require
 * schema 15". `minimum` keeps feature-specific preview floors (for example
 * schema 10 for slices). */
export function withPreviewNode(
  document: DesignDocument,
  pageId: string,
  node: DesignNode,
  minimum = 2,
): DesignDocument {
  return {
    ...document,
    schemaVersion: previewSchemaVersion(document, [node], minimum),
    nodes: { ...document.nodes, [node.id]: node },
    pages: document.pages.map(page =>
      page.id === pageId ? { ...page, children: [...page.children, node.id] } : page),
  }
}
