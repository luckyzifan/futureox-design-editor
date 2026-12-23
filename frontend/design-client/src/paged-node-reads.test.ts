import { expect, test } from 'vitest'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { documentTransitionNodeIds, produceDocumentDraft, shareDocument } from './document-patch'
import {
  documentNodeValues,
  freezeOwnedDocument,
  immutableDocument,
  projectedIds,
  projectedNode,
  projectionShape,
  publishImmutableRows,
} from './immutable-document'
import { documentForSchema } from './page-edit-scope'
import { hasSchema43Features } from './schema-features'
import { PoseTopology } from './kernel/translation-preview'

function pagedScene(count = 600, schemaVersion: 2 | 43 = 43) {
  const doc = blank('paged reads')
  doc.schemaVersion = schemaVersion
  for (let index = 0; index < count; index++) {
    const item = node('rectangle', index % 20 * 20, Math.floor(index / 20) * 20, 10, 10)
    doc.nodes[item.id] = item
    doc.pages[0].children.push(item.id)
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const registered = publishImmutableRows(doc, doc, []) as DesignDocument
  const target = doc.pages[0].children[42]
  const paged = produceDocumentDraft(registered, draft => { draft.nodes[target].name = 'paged' })
  expect(immutableDocument(paged)).toBe(true)
  expect(projectionShape(paged, registered)?.materialized).toBe(false)
  return { doc, registered, paged, ids: doc.pages[0].children, target }
}

const materialized = (paged: DesignDocument, base: DesignDocument) =>
  projectionShape(paged, base)?.materialized

test('node reads and schema validation do not materialize a paged node table', () => {
  const { registered, paged, ids } = pagedScene()
  expect(documentNodeValues(paged).map(n => n.id)).toEqual(projectedIds(paged))
  expect(documentNodeValues(paged)).toHaveLength(ids.length)
  expect(materialized(paged, registered)).toBe(false)

  expect(hasSchema43Features(paged)).toBe(false)
  expect(materialized(paged, registered)).toBe(false)

  expect(validateDocument(paged).id).toBe(paged.id)
  expect(materialized(paged, registered)).toBe(false)
  const target = ids[42]
  expect(validateDocument(paged, { pageId: paged.pages[0].id, ids: [target] }).id).toBe(paged.id)
  expect(materialized(paged, registered)).toBe(false)

  const subset = documentForSchema(paged, [target])
  expect(Object.keys(subset.nodes)).toEqual([target])
  expect(subset.nodes[target]).toBe(projectedNode(paged, target))
  expect(materialized(paged, registered)).toBe(false)

  expect(new PoseTopology(paged).get(target)).toBe(paged.pages[0].id)
  expect(materialized(paged, registered)).toBe(false)
})

test('schema 43 detection reads a paged table without materializing it', () => {
  const { registered, paged, target } = pagedScene()
  const feature = produceDocumentDraft(paged, draft => {
    draft.nodes[target].textRuns = [{ baselineOffset: 1 } as never]
  })
  expect(hasSchema43Features(feature)).toBe(true)
  expect(materialized(feature, registered)).toBe(false)
})

test('shareDocument keeps paged candidates paged across root and equal-record edits', () => {
  const { registered, paged, ids, target } = pagedScene()
  const renamed = produceDocumentDraft(paged, draft => { draft.name = 'renamed root' })
  const shared = shareDocument(paged, renamed)
  expect(shared.name).toBe('renamed root')
  expect(materialized(shared, paged)).toBe(false)
  expect(validateDocument(shared).name).toBe('renamed root')

  const equalRow = produceDocumentDraft(paged, draft => {
    draft.name = 'renamed with restored row'
    draft.nodes[target] = { ...draft.nodes[target] }
  })
  const restored = shareDocument(paged, equalRow)
  expect(restored.name).toBe('renamed with restored row')
  expect(projectedNode(restored, target)).toBe(projectedNode(paged, target))
  expect(materialized(restored, paged)).toBe(false)
  expect(projectedIds(restored)).toEqual(ids)
})

test('cached transition witnesses stay exact across repeated reads', () => {
  const { paged, registered, target, ids } = pagedScene()
  expect(paged).not.toBe(registered)
  const previous = projectedNode(paged, target)
  const next = produceDocumentDraft(paged, draft => { draft.nodes[target].name = 'again' })
  const first = shareDocument(paged, next)
  expect(projectedNode(first, target).name).toBe('again')
  expect(projectedNode(first, target)).not.toBe(previous)
  expect(validateDocument(first).id).toBe(first.id)
  expect(materialized(first, paged)).toBe(false)
  const other = ids[77]
  const one = produceDocumentDraft(paged, draft => { draft.nodes[target].name = 'first' })
  const two = produceDocumentDraft(one, draft => { draft.nodes[other].name = 'second' })
  expect(documentTransitionNodeIds(paged, two)).toEqual(new Set([target, other]))
})
