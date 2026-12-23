import { expect, test } from 'vitest'
import { blank, node, paint, stroke, type DesignDocument, type DesignNode, type Matrix } from '../../model'
import { emptySystem } from '../../design-system'
import { documentTransitionNodeIds, equalValue, produceDocumentDraft, produceNodeTransformsDraft, rememberDocumentTransition } from '../../document-patch'
import { freezeOwnedDocument, pagedDocument, projectedIds, projectedNode, projectionRoot, projectionShape, publishImmutableRows, tableIdentity } from '../../immutable-document'
import { pluginDocumentChanges, type PluginDocumentChanges } from './document-changes'
import { figmaType } from './node-type'
import { collectParents } from './document-tree'
import { documentNeedsDerivedLayout } from './session-compiler'

const REF_PROPERTIES: readonly (readonly [keyof DesignNode, string])[] = [
  ['name', 'name'], ['visible', 'visible'], ['locked', 'locked'], ['opacity', 'opacity'],
  ['width', 'width'], ['height', 'height'], ['fills', 'fills'], ['strokes', 'strokes'],
  ['effects', 'effects'], ['blend', 'blendMode'], ['clip', 'clipsContent'],
  ['radii', 'cornerRadius'], ['children', 'children'], ['text', 'characters'],
  ['fontSize', 'fontSize'],
]

function refChangedProperties(previous: DesignNode, next: DesignNode) {
  const properties: string[] = []
  for (const [field, property] of REF_PROPERTIES) {
    if (previous[field] !== next[field]) properties.push(property)
  }
  if (previous.transform.some((value, index) => value !== next.transform[index])) {
    properties.push('relativeTransform')
    if (previous.transform[4] !== next.transform[4]) properties.push('x')
    if (previous.transform[5] !== next.transform[5]) properties.push('y')
  }
  if (previous.layout?.mode !== next.layout?.mode) properties.push('layoutMode')
  if (previous.layout?.gap !== next.layout?.gap) properties.push('itemSpacing')
  if (previous.styleRefs?.fills !== next.styleRefs?.fills) properties.push('fillStyleId')
  if (previous.styleRefs?.strokes !== next.styleRefs?.strokes) properties.push('strokeStyleId')
  if (previous.styleRefs?.effects !== next.styleRefs?.effects) properties.push('effectStyleId')
  if (previous.styleRefs?.textStyle !== next.styleRefs?.textStyle) properties.push('textStyleId')
  if (previous.styleRefs?.layoutGrids !== next.styleRefs?.layoutGrids) properties.push('gridStyleId')
  return properties
}

function refSubtreeRoots(ids: string[], nodes: DesignDocument['nodes']) {
  const roots = new Set(ids)
  for (const id of ids) {
    for (const child of nodes[id].children) roots.delete(child)
  }
  return roots
}

// The original nested implementation, kept verbatim as the differential oracle.
function refDocumentChanges(previous: DesignDocument, next: DesignDocument): PluginDocumentChanges {
  const documentChanges: PluginDocumentChanges['documentChanges'] = []
  let truncated = false
  function record(change: PluginDocumentChanges['documentChanges'][number]) {
    if (documentChanges.length < 256) documentChanges.push(change)
    else truncated = true
  }
  if (previous.nodes !== next.nodes) {
    const created: string[] = []
    const deleted: string[] = []
    for (const id in next.nodes) {
      const before = previous.nodes[id]
      const after = next.nodes[id]
      if (before === after) continue
      if (!before) created.push(id)
      else {
        const properties = refChangedProperties(before, after)
        if (properties.length) {
          record({ type: 'PROPERTY_CHANGE', id, properties })
          if (truncated) return { documentChanges, truncated: true }
        }
      }
    }
    for (const id in previous.nodes) {
      if (!next.nodes[id]) deleted.push(id)
    }
    for (const id of refSubtreeRoots(created, next.nodes)) record({ type: 'CREATE', id })
    for (const id of refSubtreeRoots(deleted, previous.nodes))
      record({ type: 'DELETE', id, nodeType: figmaType(previous.nodes[id]) })
  }
  const previousStyles = previous.designSystem?.styles
  const nextStyles = next.designSystem?.styles
  if (previousStyles !== nextStyles) {
    for (const [id, style] of Object.entries(nextStyles ?? {})) {
      const prior = previousStyles?.[id]
      if (!prior) record({ type: 'STYLE_CREATE', id })
      else if (prior !== style) {
        const properties: string[] = []
        if (prior.name !== style.name) properties.push('name')
        if (prior.kind === 'paint' && style.kind === 'paint') {
          const before = Array.isArray(prior.value) && prior.value.length ? prior.value : prior.strokes?.map(item => item.paint) ?? []
          const after = Array.isArray(style.value) && style.value.length ? style.value : style.strokes?.map(item => item.paint) ?? []
          if (!equalValue(before, after)) properties.push('paint')
        }
        if (properties.length) record({ type: 'STYLE_PROPERTY_CHANGE', id, properties })
      }
    }
    for (const id of Object.keys(previousStyles ?? {})) {
      if (!nextStyles?.[id]) record({ type: 'STYLE_DELETE', id })
    }
  }
  return truncated ? { documentChanges, truncated: true } : { documentChanges }
}

function plainView(doc: DesignDocument): DesignDocument {
  const nodes: DesignDocument['nodes'] = {}
  for (const id of projectedIds(doc)) {
    Object.defineProperty(nodes, id, { value: projectedNode(doc, id), enumerable: true, writable: true, configurable: true })
  }
  return { ...projectionRoot(doc), nodes } as DesignDocument
}

function scene(count = 600): DesignDocument {
  const doc = blank('Paged plugin changes')
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const row = node(i % 7 === 0 ? 'text' : i % 5 === 0 ? 'ellipse' : 'rectangle', i % 17, i % 11, 20 + i % 7, 10 + i % 3)
    row.id = 'row-' + i
    row.name = 'row ' + i
    row.fills = [{ ...paint('#818cf8'), id: 'fill-' + i, color: '#81' + (i % 16).toString(16) + 'cf8' }]
    row.strokes = i % 3 === 0 ? [{ ...stroke(), id: 'stroke-' + i }] : []
    if (row.kind === 'text') row.text = 'text ' + i
    doc.nodes[row.id] = row
    ids.push(row.id)
  }
  doc.pages[0].children = ids
  return doc
}

function frozenScene(recipe?: (doc: DesignDocument) => void, count = 600): DesignDocument {
  const doc = scene(count)
  recipe?.(doc)
  if (!freezeOwnedDocument(doc)) throw new Error('Unable to freeze fixture')
  return doc
}

function derivePlain(source: DesignDocument, recipe: (doc: DesignDocument) => void): DesignDocument {
  const doc: DesignDocument = {
    ...source,
    pages: structuredClone(source.pages),
    nodes: { ...source.nodes },
  }
  recipe(doc)
  if (!freezeOwnedDocument(doc)) throw new Error('Unable to freeze derived fixture')
  return doc
}

function pageSnapshot(doc: DesignDocument): DesignDocument {
  const anchor = projectedIds(doc)[0]
  if (!anchor) throw new Error('Empty fixture')
  const paged = publishImmutableRows(doc, doc, [[anchor, projectedNode(doc, anchor)]])
  if (!paged) throw new Error('Unable to publish paged fixture')
  if (!pagedDocument(paged)) throw new Error('Fixture is not paged')
  return paged
}

function pagedBase(count = 600): DesignDocument {
  return pageSnapshot(frozenScene(undefined, count))
}

function pagedPair(recipe: (doc: DesignDocument) => void, count = 600) {
  const beforePlain = frozenScene(undefined, count)
  const afterPlain = derivePlain(beforePlain, recipe)
  return { before: pageSnapshot(beforePlain), after: pageSnapshot(afterPlain) }
}

function idAt(doc: DesignDocument, index: number): string {
  const id = projectedIds(doc)[index]
  if (!id) throw new Error('Missing fixture id')
  return id
}

function rowSnapshot(base: DesignDocument, ids: readonly string[], rename: string): [string, DesignNode][] {
  return ids.map(id => [id, { ...projectedNode(base, id), name: rename + id }])
}

function expectSameAsReference(before: DesignDocument, after: DesignDocument, label: string) {
  expect(projectionShape(before, before)?.materialized, label).toBe(false)
  expect(projectionShape(after, after)?.materialized, label).toBe(false)
  const expected = refDocumentChanges(plainView(before), plainView(after))
  const actual = pluginDocumentChanges(before, after)
  expect(projectionShape(before, before)?.materialized, label).toBe(false)
  expect(projectionShape(after, after)?.materialized, label).toBe(false)
  expect(actual, label).toEqual(expected)
  return actual
}

test('single rename and fill edits on paged snapshots stay unmaterialized and match the reference', () => {
  const base = pagedBase()
  const renameId = idAt(base, 73)
  const renamed = produceDocumentDraft(base, draft => { draft.nodes[renameId].name = 'Renamed row' })
  expect(pagedDocument(renamed)).toBe(true)
  expect(documentTransitionNodeIds(base, renamed)).toEqual(new Set([renameId]))
  expect(pluginDocumentChanges(base, renamed).documentChanges).toEqual([
    { type: 'PROPERTY_CHANGE', id: renameId, properties: ['name'] },
  ])
  expect(projectionShape(base, base)?.materialized).toBe(false)
  expect(projectionShape(renamed, base)).toEqual({ copiedPages: 1, materialized: false })
  expect(pluginDocumentChanges(base, renamed)).toEqual(refDocumentChanges(plainView(base), plainView(renamed)))
  expect(projectionShape(base, base)?.materialized).toBe(false)
  expect(projectionShape(renamed, base)?.materialized).toBe(false)

  const fillId = idAt(base, 201)
  const filled = produceDocumentDraft(base, draft => {
    draft.nodes[fillId].fills[0].color = '#abcdef'
  })
  expect(pagedDocument(filled)).toBe(true)
  expect(documentTransitionNodeIds(base, filled)).toEqual(new Set([fillId]))
  expect(pluginDocumentChanges(base, filled).documentChanges).toEqual([
    { type: 'PROPERTY_CHANGE', id: fillId, properties: ['fills'] },
  ])
  expect(pluginDocumentChanges(base, filled)).toEqual(refDocumentChanges(plainView(base), plainView(filled)))
  expect(projectionShape(base, base)?.materialized).toBe(false)
  expect(projectionShape(filled, base)?.materialized).toBe(false)
})

test('paged delete, create, and reorder fallback scans stay unmaterialized and match the reference', () => {
  const deletedId = 'row-100'
  const { before: beforeDelete, after: afterDelete } = pagedPair(doc => {
    delete doc.nodes[deletedId]
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== deletedId)
  })
  expect(documentTransitionNodeIds(beforeDelete, afterDelete)).toBeUndefined()
  expect(expectSameAsReference(beforeDelete, afterDelete, 'delete').documentChanges).toEqual([
    { type: 'DELETE', id: deletedId, nodeType: figmaType(projectedNode(beforeDelete, deletedId)) },
  ])

  const createdId = 'row-created'
  const { before: beforeCreate, after: afterCreate } = pagedPair(doc => {
    const created = node('rectangle', 4, 5, 30, 40)
    created.id = createdId
    created.name = 'Created row'
    created.fills = []
    created.strokes = []
    doc.nodes[createdId] = created
    doc.pages[0].children.push(createdId)
  })
  expect(documentTransitionNodeIds(beforeCreate, afterCreate)).toBeUndefined()
  expect(expectSameAsReference(beforeCreate, afterCreate, 'create').documentChanges).toEqual([
    { type: 'CREATE', id: createdId },
  ])

  const { before: beforeReorder, after: afterReorder } = pagedPair(doc => {
    doc.nodes = Object.fromEntries(Object.entries(doc.nodes).reverse())
    doc.pages[0].children = [...doc.pages[0].children].reverse()
  })
  expect(documentTransitionNodeIds(beforeReorder, afterReorder)).toBeUndefined()
  expect(expectSameAsReference(beforeReorder, afterReorder, 'reorder')).toEqual({ documentChanges: [] })
})

test('trusted structural witnesses preserve reference order, subtree dedupe, and truncation', () => {
  const { before, after } = pagedPair(doc => {
    delete doc.nodes['row-1']
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== 'row-1')
    doc.nodes['row-2'] = { ...doc.nodes['row-2'], name: 'two' }
    doc.nodes['row-5'] = { ...doc.nodes['row-5'], opacity: 0.25 }
    doc.nodes['row-22'] = { ...doc.nodes['row-22'], name: 'twenty-two' }
    const added = node('rectangle', 1, 1, 12, 12)
    added.id = 'row-added'
    added.name = 'Added'
    added.fills = []
    added.strokes = []
    doc.nodes[added.id] = added
    doc.pages[0].children.push(added.id)
  })
  rememberDocumentTransition(before, after, ['row-added', 'row-22', 'row-1', 'row-5', 'row-2', 'row-5', 'row-1'])
  expect(documentTransitionNodeIds(before, after)).toEqual(new Set(['row-added', 'row-22', 'row-1', 'row-5', 'row-2']))
  expect(expectSameAsReference(before, after, 'mixed witness')).toEqual({
    documentChanges: [
      { type: 'PROPERTY_CHANGE', id: 'row-2', properties: ['name'] },
      { type: 'PROPERTY_CHANGE', id: 'row-5', properties: ['opacity'] },
      { type: 'PROPERTY_CHANGE', id: 'row-22', properties: ['name'] },
      { type: 'CREATE', id: 'row-added' },
      { type: 'DELETE', id: 'row-1', nodeType: figmaType(projectedNode(before, 'row-1')) },
    ],
  })

  const parentId = 'row-created-parent'
  const childA = 'row-created-child-a'
  const childB = 'row-created-child-b'
  const subtree = pagedPair(doc => {
    const parent = node('frame', 0, 0, 100, 100)
    parent.id = parentId
    parent.children = [childA, childB]
    parent.fills = []
    const a = node('rectangle', 1, 1, 10, 10)
    a.id = childA
    a.fills = []
    a.strokes = []
    const b = node('rectangle', 2, 2, 10, 10)
    b.id = childB
    b.fills = []
    b.strokes = []
    doc.nodes[parentId] = parent
    doc.nodes[childA] = a
    doc.nodes[childB] = b
    doc.pages[0].children.push(parentId)
  })
  rememberDocumentTransition(subtree.before, subtree.after, [parentId, childA, childB, childA])
  expect(expectSameAsReference(subtree.before, subtree.after, 'created subtree')).toEqual({
    documentChanges: [{ type: 'CREATE', id: parentId }],
  })
})

test('missing witness falls back to projected changes or a bounded projected scan', () => {
  const base = pagedBase()
  const target = idAt(base, 44)
  const shared = publishImmutableRows(base, base, [[target, { ...projectedNode(base, target), name: 'No witness', opacity: 0.5 }]])
  if (!shared) throw new Error('Missing shared-roster snapshot')
  expect(pagedDocument(shared)).toBe(true)
  expect(documentTransitionNodeIds(base, shared)).toBeUndefined()
  expect(expectSameAsReference(base, shared, 'shared roster fallback').documentChanges).toEqual([
    { type: 'PROPERTY_CHANGE', id: target, properties: ['name', 'opacity'] },
  ])

  const separate = pagedPair(doc => {
    doc.nodes['row-310'] = { ...doc.nodes['row-310'], name: 'separate roster' }
    delete doc.nodes['row-311']
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== 'row-311')
  })
  expect(documentTransitionNodeIds(separate.before, separate.after)).toBeUndefined()
  expect(expectSameAsReference(separate.before, separate.after, 'projected scan fallback').documentChanges).toEqual([
    { type: 'PROPERTY_CHANGE', id: 'row-310', properties: ['name'] },
    { type: 'DELETE', id: 'row-311', nodeType: figmaType(projectedNode(separate.before, 'row-311')) },
  ])
})

test('same-table style changes and identical snapshots skip nodes without materializing', () => {
  const base = pagedBase()
  expect(pluginDocumentChanges(base, base)).toEqual({ documentChanges: [] })
  expect(refDocumentChanges(plainView(base), plainView(base))).toEqual({ documentChanges: [] })
  expect(projectionShape(base, base)?.materialized).toBe(false)

  const borderStroke = stroke()
  const beforeSystem = emptySystem()
  beforeSystem.styles = {
    keep: { kind: 'paint', name: 'Before', value: [paint('#112233')] },
    border: { kind: 'paint', name: 'Border', value: [], strokes: [borderStroke] },
    gone: { kind: 'text', name: 'Gone', value: {} },
  }
  const before = publishImmutableRows(base, { ...projectionRoot(base), designSystem: beforeSystem }, [])
  if (!before) throw new Error('Missing styled fixture')
  const afterSystem = emptySystem()
  afterSystem.styles = {
    keep: { kind: 'paint', name: 'After', value: [paint('#abcdef')] },
    border: { kind: 'paint', name: 'Border', value: [], strokes: [{ ...borderStroke, width: 8 }] },
    added: { kind: 'effect', name: 'Added', value: [] },
  }
  const after = publishImmutableRows(before, { ...projectionRoot(before), designSystem: afterSystem }, [])
  if (!after) throw new Error('Missing styled snapshot')
  expect(tableIdentity(before)).toBe(tableIdentity(after))
  expect(documentTransitionNodeIds(before, after)).toBeUndefined()
  expect(expectSameAsReference(before, after, 'style lifecycle')).toEqual({
    documentChanges: [
      { type: 'STYLE_PROPERTY_CHANGE', id: 'keep', properties: ['name', 'paint'] },
      { type: 'STYLE_CREATE', id: 'added' },
      { type: 'STYLE_DELETE', id: 'gone' },
    ],
  })
  expect(projectionShape(before, before)?.materialized).toBe(false)
  expect(projectionShape(after, after)?.materialized).toBe(false)
})

test('paged cap behavior matches the reference for property counts and style tails', () => {
  const base = pagedBase()
  const ids = projectedIds(base).slice(0, 300)
  const withStyle = (count: number) => {
    const system = emptySystem()
    system.styles.added = { kind: 'paint', name: 'Added', value: [] }
    const root = { ...projectionRoot(base), designSystem: system }
    const after = publishImmutableRows(base, root, rowSnapshot(base, ids.slice(0, count), 'Changed'))
    if (!after) throw new Error('Missing capped snapshot')
    return after
  }
  const at200 = withStyle(200)
  const events200 = expectSameAsReference(base, at200, 'cap 200')
  expect(events200.documentChanges).toHaveLength(201)
  expect(events200.documentChanges[200]).toEqual({ type: 'STYLE_CREATE', id: 'added' })
  expect(events200.truncated).toBeUndefined()

  const at255 = withStyle(255)
  const events255 = expectSameAsReference(base, at255, 'cap 255')
  expect(events255.documentChanges).toHaveLength(256)
  expect(events255.documentChanges[255]).toEqual({ type: 'STYLE_CREATE', id: 'added' })
  expect(events255.truncated).toBeUndefined()

  const at256 = withStyle(256)
  const events256 = expectSameAsReference(base, at256, 'cap 256')
  expect(events256.documentChanges).toHaveLength(256)
  expect(events256.documentChanges.every(change => change.type === 'PROPERTY_CHANGE')).toBe(true)
  expect(events256.truncated).toBe(true)

  const at257 = withStyle(257)
  const events257 = expectSameAsReference(base, at257, 'cap 257')
  expect(events257.documentChanges).toHaveLength(256)
  expect(events257.truncated).toBe(true)

  const transforms: Record<string, Matrix> = {}
  for (let i = 0; i < 300; i++) {
    const id = idAt(base, i)
    transforms[id] = [1, 0, 0, 1, (i % 17) + 0.5, i % 11]
  }
  const moved = produceNodeTransformsDraft(base, transforms)
  expect(pagedDocument(moved)).toBe(true)
  expect(documentTransitionNodeIds(base, moved)?.size).toBe(300)
  const eventsMoved = expectSameAsReference(base, moved, 'witness cap')
  expect(eventsMoved.documentChanges).toHaveLength(256)
  expect(eventsMoved.truncated).toBe(true)
  expect(projectionShape(base, base)?.materialized).toBe(false)
  expect(projectionShape(moved, base)?.materialized).toBe(false)
})

test('plain small documents keep the existing nested path and match the reference', () => {
  const before = blank('Small plain fixture')
  const shape = node('rectangle', 10, 20, 30, 40)
  const group = node('group')
  const child = node('ellipse')
  group.children = [child.id]
  for (const row of [shape, group, child]) before.nodes[row.id] = row
  before.pages[0].children = [shape.id, group.id]
  const system = emptySystem()
  system.styles.keep = { kind: 'paint', name: 'Keep', value: [paint('#112233')] }
  system.styles.gone = { kind: 'text', name: 'Gone', value: {} }
  before.designSystem = system
  const added = node('frame')
  added.id = 'small-added'
  const keep = system.styles.keep
  const after: DesignDocument = {
    ...before,
    nodes: {
      ...before.nodes,
      [shape.id]: { ...shape, name: 'Renamed' },
      [group.id]: { ...group, children: [] },
      [added.id]: added,
    },
    pages: [{ ...before.pages[0], children: [...before.pages[0].children, added.id] }],
    designSystem: {
      ...system,
      styles: {
        keep: { ...keep, value: [paint('#abcdef')] },
        added: { kind: 'effect', name: 'Added', value: [] },
      },
    },
  }
  delete after.nodes[child.id]
  expect(pluginDocumentChanges(before, after)).toEqual(refDocumentChanges(before, after))
  expect(pluginDocumentChanges(before, after)).toEqual({
    documentChanges: [
      { type: 'PROPERTY_CHANGE', id: shape.id, properties: ['name'] },
      { type: 'PROPERTY_CHANGE', id: group.id, properties: ['children'] },
      { type: 'CREATE', id: added.id },
      { type: 'DELETE', id: child.id, nodeType: 'ELLIPSE' },
      { type: 'STYLE_PROPERTY_CHANGE', id: 'keep', properties: ['paint'] },
      { type: 'STYLE_CREATE', id: 'added' },
      { type: 'STYLE_DELETE', id: 'gone' },
    ],
  })
  expect(pluginDocumentChanges(before, before)).toEqual({ documentChanges: [] })
  expect(refDocumentChanges(before, before)).toEqual({ documentChanges: [] })
})

test('paged parent topology and layout probes stay unmaterialized', () => {
  const doc = blank('Paged helpers')
  const frame = node('frame', 1, 2, 100, 100)
  frame.id = 'frame-root'
  frame.children = []
  for (let i = 0; i < 520; i++) {
    const row = node('rectangle', i, 0, 5, 5)
    row.id = 'child-' + i
    frame.children.push(row.id)
    doc.nodes[row.id] = row
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  if (!freezeOwnedDocument(doc)) throw new Error('Unable to freeze tree fixture')
  const paged = pageSnapshot(doc)
  const parents = collectParents(paged)
  expect(parents.size).toBe(521)
  expect(parents.get(frame.id)).toBe(paged.pages[0].id)
  expect(parents.get('child-17')).toBe(frame.id)
  expect(documentNeedsDerivedLayout(paged)).toBe(false)
  expect(projectionShape(paged, paged)?.materialized).toBe(false)

  const textPlain = frozenScene(undefined, 520)
  const textPaged = pageSnapshot(textPlain)
  expect(documentNeedsDerivedLayout(textPaged)).toBe(true)
  expect(projectionShape(textPaged, textPaged)?.materialized).toBe(false)
})
