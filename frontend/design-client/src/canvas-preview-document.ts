import type { DesignDocument, DesignNode } from './model'
import { previewSchemaVersion } from './schema-features'
import { hasProjectedNode, immutableDocument, pagedDocument, projectedNode, projectedNodeCount, projectionRoot, publishImmutableRows } from './immutable-document'
import { assertDocumentStructure } from './document-capacity'
import { ordinaryShape } from './page-shape-edit'
import { editIndex } from './scene-dependencies'
import { rememberDocumentTransition, type DocumentPatch } from './document-patch'

// A drag changes one row. Keep the directory and the appended page record
// stable across pointer samples without retaining a second full document.
const latest = new WeakMap<DesignDocument, { pageId: string; id: string; preview: WeakRef<DesignDocument> }>()
const previews = new WeakMap<DesignDocument, { source: WeakRef<DesignDocument>; pageId: string; id: string }>()

function previewShape(document: DesignDocument, pageId: string, node: DesignNode, version: DesignDocument['schemaVersion']) {
  if ((node.kind !== 'rectangle' && node.kind !== 'ellipse') || !pagedDocument(document) ||
      !immutableDocument(document) || hasProjectedNode(document, node.id) ||
      !document.pages.some(page => page.id === pageId)) return
  const old = latest.get(document)
  const previous = old?.id === node.id && old.pageId === pageId ? old.preview.deref() : undefined
  const base = previous ?? document
  const root = { ...projectionRoot(base), schemaVersion: version, pages: previous?.pages ?? appendedPages(document, pageId, node.id) }
  const preview = publishImmutableRows(base, root, [[node.id, node]], previous ? undefined : { added: [node.id], removed: [] })
  if (!preview) return
  // Always describe the edit relative to the authored snapshot. A long
  // gesture must not depend on a chain of intervening previews surviving GC.
  rememberDocumentTransition(document, preview, [node.id])
  latest.set(document, { pageId, id: node.id, preview: new WeakRef(preview) })
  previews.set(preview, { source: new WeakRef(document), pageId, id: node.id })
  return preview
}

/** Only the private producer can certify an uncommitted shape. The caller
 * must already own an admitted flat, repeat-free source. Validate the new
 * row in Rust and charge more than its complete UTF-8 contribution. */
export function flatPreviewProbe(before: DesignDocument, preview: DesignDocument, headroom: number) {
  const receipt = previews.get(preview)
  if (!receipt || receipt.source.deref() !== before || preview.schemaVersion !== before.schemaVersion ||
      before.animations?.length || before.colorManagement || !Number.isSafeInteger(headroom)) return
  const { id, pageId } = receipt
  const node = projectedNode(preview, id)
  if (!ordinaryShape(node) || node.id !== id || before.pages.some(page => page.id === id)) return
  const index = editIndex(before)
  if (index.hasPoseDisqualifiers || index.externalRefs.has(id) || index.translationReferences) return
  const wire = JSON.stringify({ id: before.id, name: 'Preview', schemaVersion: before.schemaVersion,
    rasterProfile: before.rasterProfile, pages: [{ id: pageId, name: 'Preview', background: '#ffffff', children: [id] }],
    nodes: { [id]: node } })
  const remaining = headroom - wire.length * 3 - 256
  if (remaining < 0) return
  assertDocumentStructure(projectedNodeCount(preview), preview.pages.length)
  return { wire, remaining }
}

function appendedPages(document: DesignDocument, pageId: string, id: string) {
  return document.pages.map(page =>
    page.id === pageId ? { ...page, children: [...page.children, id] } : page)
}

/** A release may allocate the same pages a second time. Do not classify a
 * final geometry change as structural unless membership or metadata changed.
 * Never infer authored authority from the temporary document. */
export function omitUnchangedPreviewPages(before: DesignDocument, next: DesignDocument, patch: DocumentPatch) {
  if (!previews.has(before) || !immutableDocument(next) || patch.fields.pages !== next.pages ||
      before.pages.length !== next.pages.length || Object.keys(patch.nodes).length !== 1) return
  for (let i = 0; i < before.pages.length; i++) {
    const a = before.pages[i], b = next.pages[i]
    if (a === b) continue
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length || keys.some(k =>
      !Object.hasOwn(b, k) || k !== 'children' && !Object.is(Reflect.get(a, k), Reflect.get(b, k))) ||
      a.children.length !== b.children.length || a.children.some((child, j) => child !== b.children[j])) return
  }
  delete patch.fields.pages
}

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
  const schemaVersion = previewSchemaVersion(document, [node], minimum)
  return previewShape(document, pageId, node, schemaVersion) ?? {
    ...document,
    schemaVersion,
    nodes: { ...document.nodes, [node.id]: node },
    pages: appendedPages(document, pageId, node.id),
  }
}
