import { expect, test } from 'vitest'
import { freezeOwnedDocument } from './immutable-document'
import { blank, node, type DesignDocument } from './model'
import { produceDocumentDraft } from './document-patch'
import {
  documentCodeBlockIds,
  documentDerivedNodes,
  documentFreeConnectorIds,
  documentHasSpatial,
  isCodeBlockNode,
  isFreeConnectorNode,
} from './document-derived'

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

function referenceDerived(document: DesignDocument) {
  let spatialCount = 0
  const freeConnectorIds: string[] = []
  const codeBlockIds: string[] = []
  for (const id in document.nodes) {
    const node = document.nodes[id]
    if (node.spatial !== undefined) spatialCount++
    if (isFreeConnectorNode(node)) freeConnectorIds.push(id)
    if (isCodeBlockNode(node)) codeBlockIds.push(id)
  }
  return { spatialCount, freeConnectorIds: freeConnectorIds.sort(), codeBlockIds: codeBlockIds.sort() }
}

function expectExact(document: DesignDocument) {
  const expected = referenceDerived(document)
  const derived = documentDerivedNodes(document)
  expect({
    spatialCount: derived.spatialCount,
    freeConnectorIds: [...derived.freeConnectorIds].sort(),
    codeBlockIds: [...derived.codeBlockIds].sort(),
  }).toEqual(expected)
  expect(documentHasSpatial(document)).toBe(expected.spatialCount > 0)
  expect([...documentFreeConnectorIds(document)].sort()).toEqual(expected.freeConnectorIds)
  expect([...documentCodeBlockIds(document)].sort()).toEqual(expected.codeBlockIds)
}

function baseFixture() {
  const document = blank('derived')
  document.id = uuid(1)
  document.pages[0].id = uuid(2)
  document.schemaVersion = 41
  const rect = node('rectangle', 0, 0, 40, 30); rect.id = uuid(10)
  const anchored = node('vector', 0, 0, 20, 10); anchored.id = uuid(11)
  anchored.connector = {
    from: { point: { x: 0, y: 0 }, nodeId: rect.id, anchor: { x: 0.5, y: 0.5 } },
    to: { point: { x: 20, y: 10 }, nodeId: rect.id, anchor: { x: 0.5, y: 0.5 } },
    style: 'straight',
  }
  const free = node('vector', 0, 0, 20, 10); free.id = uuid(12)
  free.connector = { from: { point: { x: 0, y: 0 } }, to: { point: { x: 20, y: 10 } }, style: 'straight' }
  const partial = node('vector', 0, 0, 20, 10); partial.id = uuid(13)
  partial.connector = {
    from: { point: { x: 0, y: 0 }, nodeId: rect.id, anchor: { x: 0, y: 0 } },
    to: { point: { x: 20, y: 10 } },
    style: 'elbow',
  }
  const code = node('frame', 0, 0, 240, 120); code.id = uuid(14)
  code.board = { kind: 'code-block', language: 'javascript' }
  const codeText = node('text', 16, 16, 208, 88); codeText.id = uuid(15)
  codeText.text = 'const value = 1\nconsole.log(value)'
  code.children = [codeText.id]
  const spatial = node('rectangle', 100, 0, 30, 30); spatial.id = uuid(16)
  spatial.spatial = { perspective: { distance: 500, visible: true } }
  document.nodes = {
    [rect.id]: rect, [anchored.id]: anchored, [free.id]: free, [partial.id]: partial,
    [code.id]: code, [codeText.id]: codeText, [spatial.id]: spatial,
  }
  document.pages[0].children = [rect.id, anchored.id, free.id, partial.id, code.id, spatial.id]
  expect(freezeOwnedDocument(document)).toBe(true)
  return { document, rect, anchored, free, partial, code, codeText, spatial }
}

test('derived node facts follow producer transitions exactly and inherit over edited chains', () => {
  const fixture = baseFixture()
  let document = fixture.document
  expectExact(document)

  // A metadata-only edit keeps node membership; the cached ancestor is reused.
  document = produceDocumentDraft(document, draft => { draft.nodes[fixture.rect.id].name = 'Renamed' })
  freezeOwnedDocument(document)
  expectExact(document)

  // Adding a new free connector, code block and spatial node updates every set.
  const addedFreeId = uuid(30), addedAnchoredId = uuid(31), addedCodeId = uuid(32), addedTextId = uuid(33), addedSpatialId = uuid(34)
  document = produceDocumentDraft(document, draft => {
    const addedFree = node('vector', 0, 0, 10, 10); addedFree.id = addedFreeId
    addedFree.connector = { from: { point: { x: 1, y: 2 } }, to: { point: { x: 3, y: 4 } }, style: 'straight' }
    const addedAnchored = node('vector', 0, 0, 10, 10); addedAnchored.id = addedAnchoredId
    addedAnchored.connector = {
      from: { point: { x: 0, y: 0 }, nodeId: fixture.rect.id, anchor: { x: 0, y: 0 } },
      to: { point: { x: 10, y: 10 }, nodeId: fixture.rect.id, anchor: { x: 1, y: 1 } },
      style: 'elbow',
    }
    const addedCode = node('frame', 0, 0, 200, 80); addedCode.id = addedCodeId
    addedCode.board = { kind: 'code-block' }
    const addedText = node('text', 16, 16, 168, 48); addedText.id = addedTextId
    addedText.text = 'hello'
    addedCode.children = [addedText.id]
    const addedSpatial = node('rectangle', 0, 0, 10, 10); addedSpatial.id = addedSpatialId
    addedSpatial.spatial = { preserve3d: true }
    draft.nodes[addedFreeId] = addedFree
    draft.nodes[addedAnchoredId] = addedAnchored
    draft.nodes[addedCodeId] = addedCode
    draft.nodes[addedTextId] = addedText
    draft.nodes[addedSpatialId] = addedSpatial
  })
  freezeOwnedDocument(document)
  expectExact(document)
  expect(referenceDerived(document).freeConnectorIds).toEqual([fixture.free.id, fixture.partial.id, addedFreeId].sort())
  expect(referenceDerived(document).codeBlockIds).toEqual([fixture.code.id, addedCodeId].sort())
  expect(referenceDerived(document).spatialCount).toBe(2)

  // Connector retargeting: anchored -> free -> anchored, plus connector removal.
  document = produceDocumentDraft(document, draft => {
    draft.nodes[addedAnchoredId].connector = {
      from: { point: { x: 4, y: 5 } },
      to: { point: { x: 9, y: 9 } },
      style: 'straight',
    }
    delete draft.nodes[fixture.free.id].connector
  })
  freezeOwnedDocument(document)
  expectExact(document)
  expect([...documentFreeConnectorIds(document)].sort()).toEqual([fixture.partial.id, addedFreeId, addedAnchoredId].sort())

  document = produceDocumentDraft(document, draft => {
    draft.nodes[fixture.free.id].connector = {
      from: { point: { x: 0, y: 0 } }, to: { point: { x: 8, y: 8 } }, style: 'straight',
    }
    draft.nodes[addedAnchoredId].connector = {
      from: { point: { x: 0, y: 0 }, nodeId: fixture.rect.id, anchor: { x: 0, y: 0 } },
      to: { point: { x: 1, y: 1 }, nodeId: fixture.rect.id, anchor: { x: 1, y: 1 } },
      style: 'straight',
    }
  })
  freezeOwnedDocument(document)
  expectExact(document)

  // Remove nodes entirely: code block, spatial node and a free connector.
  document = produceDocumentDraft(document, draft => {
    delete draft.nodes[addedCodeId]
    delete draft.nodes[addedTextId]
    delete draft.nodes[addedSpatialId]
    delete draft.nodes[fixture.spatial.id]
    delete draft.nodes[fixture.partial.id]
  })
  freezeOwnedDocument(document)
  expectExact(document)
  expect(documentHasSpatial(document)).toBe(false)

  // Add spatial back and edit an existing code block child text.
  document = produceDocumentDraft(document, draft => {
    const spatial = node('rectangle', 0, 0, 12, 12); spatial.id = uuid(40)
    spatial.spatial = { pose: { rotateX: 0, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true } }
    draft.nodes[spatial.id] = spatial
    draft.nodes[fixture.codeText.id].text = 'changed code text'
  })
  freezeOwnedDocument(document)
  expectExact(document)
  expect(documentHasSpatial(document)).toBe(true)

  // Skip querying intermediate snapshots: inheritance still walks to the last cached ancestor.
  const first = document
  document = produceDocumentDraft(document, draft => { draft.nodes[addedFreeId].name = 'renamed 1' })
  freezeOwnedDocument(document)
  document = produceDocumentDraft(document, draft => { delete draft.nodes[addedAnchoredId] })
  freezeOwnedDocument(document)
  document = produceDocumentDraft(document, draft => { draft.nodes[uuid(40)].spatial = undefined })
  freezeOwnedDocument(document)
  document = produceDocumentDraft(document, draft => { draft.nodes[fixture.code.id].board = { kind: 'sticky' } })
  freezeOwnedDocument(document)
  expect(first).not.toBe(document)
  expectExact(document)

  // New document tables without a producer witness fall back to the full scan.
  const clone = structuredClone(document)
  expectExact(clone)
})

test('unknown mutation inside nodes table is not assumed by fresh snapshots', () => {
  const fixture = baseFixture()
  const clone = structuredClone(fixture.document)
  delete clone.nodes[fixture.free.id]
  clone.nodes[fixture.spatial.id].spatial = undefined
  const block = clone.nodes[fixture.code.id]
  block.board = undefined
  expectExact(clone)
  expect(documentHasSpatial(clone)).toBe(false)
  expect(documentCodeBlockIds(clone)).toEqual([])
  expect(documentFreeConnectorIds(clone)).toEqual([fixture.partial.id])
})

test('draft and shallow-frozen node maps cannot retain old spatial, connector or code facts', () => {
  for (const shallow of [false, true]) {
    const fixture = baseFixture()
    const draft = structuredClone(fixture.document)
    if (shallow) Object.freeze(draft.nodes)
    expectExact(draft)
    draft.nodes[fixture.spatial.id].spatial = undefined
    draft.nodes[fixture.code.id].board = undefined
    draft.nodes[fixture.free.id].connector = undefined
    expectExact(draft)
    expect(documentHasSpatial(draft)).toBe(false)
    expect(documentCodeBlockIds(draft)).toEqual([])
    expect(documentFreeConnectorIds(draft)).toEqual([fixture.partial.id])
  }
})
