import { expect, test } from 'vitest'
import { flatPreviewProbe, omitUnchangedPreviewPages, withPreviewNode } from './canvas-preview-document'
import { documentPatch, produceDocumentDraft } from './document-patch'
import { freezeOwnedDocument, hasSharedRoster, indexPreparedRows, projectedNode } from './immutable-document'
import { createGraphHistory } from './kernel/graph-history'
import { kernelSpatialDocument } from './kernel/picking'
import { blank, node, validateDocument, type DesignDocument, type DesignNode } from './model'
import { pageShapeEdit } from './page-shape-edit'

function fixture() {
  const doc = blank()
  doc.schemaVersion = 28
  for (let i = 0; i < 520; i++) {
    const n = node('rectangle', i, i, 12, 10)
    doc.pages[0].children.push(n.id)
    doc.nodes[n.id] = n
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  indexPreparedRows(doc)
  return doc
}

function append(d: DesignDocument, n: DesignNode) {
  return produceDocumentDraft(d, draft => {
    draft.nodes[n.id] = n
    draft.pages[0].children.push(n.id)
  })
}

function remove(d: DesignDocument, n: DesignNode) {
  return produceDocumentDraft(d, draft => {
    delete draft.nodes[n.id]
    draft.pages[0].children.pop()
  })
}

test.each(['rectangle', 'ellipse'] as const)('only a committed %s inverse restores the previous publication', kind => {
  const doc = fixture(), shape = node(kind)
  const next = append(doc, shape)
  expect(pageShapeEdit(doc, next)?.ids).toEqual([shape.id])
  expect(pageShapeEdit(next, remove(next, shape))).toBeUndefined()
  const history = createGraphHistory(doc)
  try {
    const current = history.apply(0, next).document
    const deletion = pageShapeEdit(current, remove(current, shape))
    expect(deletion?.document).toBe(doc)
    expect(deletion?.ids).toEqual([])
    const edited = produceDocumentDraft(current, d => { d.nodes[d.pages[0].children[2]].width += 1 })
    expect(pageShapeEdit(edited, remove(edited, shape))).toBeUndefined()
    const mixed = produceDocumentDraft(current, d => {
      d.name += ' changed'
      delete d.nodes[shape.id]
      d.pages[0].children.pop()
    })
    expect(pageShapeEdit(current, mixed)).toBeUndefined()
  } finally { history.free() }
})

test('masked leaves, dependencies, bad geometry and concurrent changes cannot bypass validation', () => {
  const d = fixture(), n = node('rectangle')
  for (const shape of [{ ...n, locked: true }, { ...n, mask: true }, { ...n, guides: [] }, node('frame')]) {
    expect(pageShapeEdit(d, append(d, shape))).toBeUndefined()
  }
  const bad = append(d, { ...n, width: -2 })
  const scope = pageShapeEdit(d, bad)
  expect(() => validateDocument(bad, scope)).toThrow()
  const mixed = produceDocumentDraft(d, doc => {
    doc.nodes[n.id] = n
    doc.pages[0].children.push(n.id)
    doc.nodes[d.pages[0].children[6]].opacity = 0.6
  })
  expect(pageShapeEdit(d, mixed)).toBeUndefined()
})

test('preview samples share the page directory, revalidate geometry and keep metadata edits', () => {
  const d = fixture(), n = node('rectangle'), page = d.pages[0].id
  kernelSpatialDocument(d)
  const first = withPreviewNode(d, page, n)
  const last = withPreviewNode(d, page, { ...n, width: 275 })
  expect(first.pages).toBe(last.pages)
  expect(hasSharedRoster(first, last)).toBe(true)
  expect(projectedNode(first, n.id).width).toBe(n.width)
  expect(documentPatch(first, last).fields).toEqual({})
  expect(flatPreviewProbe(d, first, 5)).toBeUndefined()
  expect(flatPreviewProbe(d, first, 100000)?.wire.length).toBeLessThan(4096)
  expect(flatPreviewProbe(d, append(d, n), 100000)).toBeUndefined()
  expect(kernelSpatialDocument(last)).toBe(last)
  const bad = withPreviewNode(d, page, { ...n, transform: [0,0,0,0,0,0] })
  expect(() => kernelSpatialDocument(bad)).toThrow()
  const committed = append(d, { ...n, width: 281 })
  const patch = documentPatch(last, committed)
  omitUnchangedPreviewPages(last, committed, patch)
  expect(patch.fields).toEqual({})
  const renamed = produceDocumentDraft(committed, draft => { draft.pages[0].name += ' changed' })
  const edited = documentPatch(last, renamed)
  omitUnchangedPreviewPages(last, renamed, edited)
  expect(edited.fields.pages).toBe(renamed.pages)
})
