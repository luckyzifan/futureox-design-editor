import { documentDerivedNodes } from './document-derived'
import { preferredNodeFlipAxis, rememberNodeFlipAxis, syncRememberedFlipAxes } from './rotation-field'
import { Editor } from './engine'
import { expect, test, vi } from 'vitest'
import * as compactCodec from '../../design-desktop/src/document-compact-json.mjs'
import { blank, node, type DesignNode } from './model'
import { captureImmutableTransition, freezeOwnedDocument, projectedNode, projectionShape, tableIdentity } from './immutable-document'
import { documentPatch, produceNodeTransformsDraft, produceDocumentDraft, shareDocument, inspectNodeRows } from './document-patch'
import { projectedIds, projectedNodeCount, projectedOrder, documentNodeValues, pagedDocument } from './immutable-document'
import { producePoseDocument } from './pose-document'
import { interactionPatchedDocument } from './kernel/interaction-document-source'
import { compileEditOps } from './kernel/op-sync'
import { historyProjection, materializeHistory } from './kernel/history-projection'
import { createGraphHistory } from './kernel/graph-history'
import { serializeDocumentJson } from './document-compact-json'
import { serializeEditorDocument } from '../../design-desktop/src/document-compact-json.mjs'
import { hasLockedAncestor, isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { LayerRowsCache, layerTreeRows, relatedLayerRows, visibleLayerBranch } from './layer-tree'
import { interactivePath, navigateSelection, selectionFamilyIds } from './selection-hierarchy'
import { canReparentRoots, layerDropPlan } from './layer-drop'

function scene(count = 8193) {
  const doc = blank()
  const model = node('rectangle',0,0,17,19)
  doc.nodes = Object.fromEntries(Array.from({length:count},(_,i) => {
    const id = 'row-' + i
    return [id,{ ...model,id }]
  }))
  doc.pages[0].children = Object.keys(doc.nodes)
  freezeOwnedDocument(doc)
  return doc
}

test('a sequential scan over budget still reuses unchanged encoded pages', () => {
  const model = node('rectangle')
  const doc = blank()
  for (let i = 0; i < 6144; i++) {
    const id = 'row-' + i
    doc.nodes[id] = { ...model, id, name: 'x'.repeat(840) }
    doc.pages[0].children.push(id)
  }
  expect(freezeOwnedDocument(doc)).toBe(true)
  const first = produceNodeTransformsDraft(doc, { 'row-0': [1,0,0,1,4,6] })
  const second = produceNodeTransformsDraft(first, { 'row-1': [1,0,0,1,11,1] })
  const spy = vi.spyOn(compactCodec,'serializeEditorPart')
  try {
    serializeDocumentJson(first)
    spy.mockClear()
    const wire = serializeDocumentJson(second)
    expect(spy.mock.calls.filter(args => args[1]).length).toBeLessThan(48)
    expect(wire).toBe(serializeEditorDocument(second))
  } finally { spy.mockRestore() }
})

test('read-only traversal sees the current record draft including moved and edited rows', () => {
  const initial = scene(1000)
  const base = produceNodeTransformsDraft(initial, { 'row-0': [1,0,0,1,4,6] })
  produceDocumentDraft(base, draft => {
    draft.nodes['row-2'].children.push('added')
    draft.nodes.added = { ...draft.nodes['row-1'], id: 'added' }
    delete draft.nodes['row-1']
    const seen: string[] = []
    inspectNodeRows(draft, (row, id) => {
      if (id === 'row-2') expect(row.children).toEqual(['added'])
      if (id === 'row-3') expect(row).toBe(projectedNode(base, id))
      seen.push(id)
    })
    expect(seen).toEqual(Object.keys(draft.nodes))
  })
  expect(projectionShape(base, base)?.materialized).toBe(false)
})

test('paged structural edits share untouched rows across a branch boundary and never serialize holes', () => {
  const original = scene(8192)
  const base = produceNodeTransformsDraft(original, { 'row-0': [1,0,0,1,4,6] })
  const added = { ...projectedNode(base, 'row-0'), id: 'inserted' }
  const next = shareDocument(base, produceDocumentDraft(base, draft => {
    draft.nodes[added.id] = added
    delete draft.nodes['row-1']
    draft.pages[0].children.splice(1, 1, added.id)
  }))
  expect(pagedDocument(next)).toBe(true)
  expect(projectedNodeCount(next)).toBe(8192)
  expect(projectedNode(next, 'row-4000')).toBe(projectedNode(base, 'row-4000'))
  expect(projectedNode(next, 'row-1')).toBeUndefined()
  expect(projectedOrder(next, ['inserted', 'row-1', 'row-128'])).toEqual(['row-128', 'inserted'])
  expect(projectedIds(next)).toEqual(documentNodeValues(next).map(n => n.id))
  const restored = produceDocumentDraft(next, draft => {
    draft.nodes['row-1'] = projectedNode(base, 'row-1')
    delete draft.nodes.inserted
    draft.pages[0].children.splice(1, 1, 'row-1')
  })
  expect(projectedIds(restored).at(-1)).toBe('row-1')
  expect(projectionShape(base, base)?.materialized).toBe(false)
  expect(projectionShape(next, next)?.materialized).toBe(false)
  expect(projectionShape(restored, restored)?.materialized).toBe(false)
  for (const doc of [next, restored]) {
    const wire = serializeDocumentJson(doc)
    expect(wire).toBe(serializeEditorDocument(doc))
    expect(projectedIds(doc)).toEqual(Object.keys(doc.nodes))
  }
})

test('deleting an entire page and compacting the roster preserve key order and exact encodings', () => {
  const base = scene(1500)
  const first = produceNodeTransformsDraft(base, { 'row-0': [1,0,0,1,8,4] })
  const next = produceDocumentDraft(first, draft => {
    for (const key of draft.pages[0].children.splice(128, 128)) delete draft.nodes[key]
  })
  expect(serializeDocumentJson(next)).toBe(serializeEditorDocument(next))
  const compacted = produceDocumentDraft(next, draft => {
    for (const key of draft.pages[0].children.splice(0, 960)) delete draft.nodes[key]
  })
  expect(projectedNodeCount(compacted)).toBe(412)
  expect(projectedIds(compacted)).toEqual(compacted.pages[0].children)
  expect(serializeDocumentJson(compacted)).toBe(serializeEditorDocument(compacted))
})

test('keyed reads, publication diffs and interaction handoffs never expand the full node table', () => {
  const doc=scene()
  expect(documentDerivedNodes(doc).spatialCount).toBe(0)
  const a = produceNodeTransformsDraft(doc, {
    'row-1':[1,0,0,1,7,3], 'row-127':[1,0,0,1,5,0], 'row-8192':[1,0,0,1,15,0],
  })
  expect(projectionShape(a,doc)).toEqual({copiedPages:2,materialized:false})
  const b=produceNodeTransformsDraft(a,{'row-1':[1,0,0,1,8,3]})
  const c=interactionPatchedDocument(a,{'row-1':{transform:[1,0,0,1,8,3]}})
  expect(documentDerivedNodes(b).spatialCount).toBe(0)
  expect(tableIdentity(b)).toBe(tableIdentity(c))
  expect(projectedNode(a,'row-1').transform[4]).toBe(7)
  expect(projectedNode(b,'row-1').transform[4]).toBe(8)
  expect(projectedNode(b,'row-128')).toBe(doc.nodes['row-128'])
  expect(Object.keys(documentPatch(a,b).nodes)).toEqual(['row-1'])
  expect(projectionShape(a,doc)?.materialized).toBe(false)
  expect(projectionShape(b,a)).toEqual({copiedPages:1,materialized:false})
  expect(Object.keys(b.nodes)).toEqual(Object.keys(doc.nodes))
  expect(Object.isFrozen(b.nodes)).toBe(true)
  expect(structuredClone(b).nodes['row-8192'].transform[4]).toBe(15)
  expect(c.nodes).toBe(b.nodes)
  expect(projectionShape(b,a)?.materialized).toBe(true)
})

test('Rust undo and redo keep a large authored pose paged until a transport requests the plain table', () => {
  const doc = scene(768), id = 'row-300'
  const history = createGraphHistory(doc)
  try {
    const pose = producePoseDocument(doc, { [id]:{transform:[1,0,0,1,36,72]} })
    if (!pose) throw Error('missing pose')
    const result = history.apply(0,pose)
    expect(result.changedIds).toEqual([id])
    expect(history.undo().document).toBe(doc)
    expect(history.redo().document).toBe(pose)
    expect(projectionShape(pose,doc)).toEqual({copiedPages:1,materialized:false})
    const decoded = JSON.parse(serializeDocumentJson(pose))
    expect(projectionShape(pose,doc)?.materialized).toBe(false)
    expect(decoded.nodes[id].transform).toEqual([1,0,0,1,36,72])
    expect(Object.keys(decoded.nodes)).toEqual(Object.keys(doc.nodes))
  } finally { history.free() }
})

test('property-like IDs and explicit signed zero survive materialization and repeated edits', () => {
  const doc = structuredClone(scene(600))
  for (const id of ['__proto__','constructor','toString','0']) {
    const sample: DesignNode = {...doc.nodes['row-1'],id}
    Object.defineProperty(doc.nodes,id,{value:sample,enumerable:true})
  }
  freezeOwnedDocument(doc)
  const pose = producePoseDocument(doc,{['__proto__']:{transform:[1,0,0,1,19,2]}})
  if (!pose) throw Error('property-like pose was rejected')
  expect(projectedNode(pose,'__proto__').transform[4]).toBe(19)
  let current = doc
  for(let i=0;i<257;i++)
    current=produceNodeTransformsDraft(current,{['__proto__']:[1,-0,0,1,i,0]})
  expect(projectionShape(current,doc)?.materialized).toBe(false)
  expect(Object.keys(documentPatch(doc,current).nodes)).toEqual(['__proto__'])
  expect(Object.getPrototypeOf(current.nodes)).toBe(Object.prototype)
  expect(Object.is(projectedNode(current,'__proto__').transform[1],-0)).toBe(true)
  expect(current.nodes.__proto__.transform[4]).toBe(256)
  expect(doc.nodes.__proto__.transform[4]).toBe(0)
})

test('operation order, scalar undo with released identity and long-range diffs avoid transport copies', () => {
  const doc = scene(768)
  const a = produceNodeTransformsDraft(doc,{'row-5':[1,0,0,1,5,1]})
  const b = produceNodeTransformsDraft(a,{'row-32':[1,0,0,1,3,8], 'row-7':[1,0,0,1,4,8]})
  expect(compileEditOps(a,b)).toMatchObject({mode:'ops',ops:[{id:'row-7'},{id:'row-32'}]})
  const row = {...projectedNode(b,'row-7'),opacity:.25}
  const after = captureImmutableTransition(b,{...doc,nodes:{...doc.nodes,'row-5':projectedNode(a,'row-5'),
    'row-7':row,'row-32':projectedNode(b,'row-32')}},['row-7'])
  if (!after) throw Error('missing capture')
  row.opacity = .15
  expect(projectedNode(after,'row-7').opacity).toBe(.25)
  const entry = historyProjection(b,after,documentPatch(b,after))
  if ('full' in entry) throw Error('missing inverse')
  const restored = materializeHistory({...entry,exact:{deref:()=>undefined} as typeof entry.exact},after)
  expect(projectedNode(restored,'row-7')).toBe(projectedNode(b,'row-7'))
  let last = restored
  for(let i=0;i<80;i++) last=produceNodeTransformsDraft(last,{'row-153':[1,0,0,1,i,0]})
  expect(Object.keys(documentPatch(b,last).nodes)).toEqual(['row-153'])
  for (const item of [a,b,after,restored,last]) expect(projectionShape(item,doc)?.materialized).toBe(false)
})

test.each([768, 4096])('editor move previews retain paged snapshots across a gesture (%d nodes)', (count) => {
  const doc=blank()
  for (let i=0;i<count;i++) {
    const row=node('rectangle',i*24,0,16,12)
    doc.nodes[row.id]=row
    doc.pages[0].children.push(row.id)
  }
  const editor = new Editor(blank())
  const id=doc.pages[0].children[23]
  try {
    expect(editor.load(doc)).toBe(true)
    editor.select([id])
    editor.begin('Move')
    const base=editor.state.doc
    for (let i=1;i<=8;i++) {
      expect(editor.preview({[id]:{transform:[1,0,0,1,552+i,0]}},undefined,true)).toBe(true)
      expect(projectedNode(editor.state.doc,id).transform[4]).toBe(552+i)
      expect(projectionShape(editor.state.doc,base)).toEqual({copiedPages:1,materialized:false})
    }
    editor.commit()
    expect(projectedNode(editor.state.doc,id).transform[4]).toBe(560)
    editor.undo()
    expect(projectedNode(editor.state.doc,id).transform[4]).toBe(552)
    editor.redo()
    expect(projectedNode(editor.state.doc,id).transform[4]).toBe(560)
  } finally { editor.dispose() }
})

test('flip-axis synchronization retains lazy projections with or without a witness (#6377)', () => {
  const base = scene(768), id = 'row-23'
  const reflected = produceNodeTransformsDraft(base, { [id]: [-1, 0, 0, 1, 5, 0] })
  try {
    syncRememberedFlipAxes(base, reflected, new Set([id]))
    expect(preferredNodeFlipAxis(id, projectedNode(reflected, id).transform)).toBe('h')
    expect(projectionShape(reflected, base)).toEqual({ copiedPages: 1, materialized: false })
    const rotated = produceNodeTransformsDraft(reflected, { [id]: [.5, -Math.sqrt(3)/2, -Math.sqrt(3)/2, -.5, 5, 0] })
    syncRememberedFlipAxes(reflected, rotated)
    expect(preferredNodeFlipAxis(id, projectedNode(rotated, id).transform)).toBe('h')
    expect(projectionShape(rotated, reflected)).toEqual({ copiedPages: 1, materialized: false })
    const normal = produceNodeTransformsDraft(rotated, { [id]: [1, 0, 0, 1, 5, 0] })
    syncRememberedFlipAxes(rotated, normal, new Set([id]))
    expect(preferredNodeFlipAxis(id, projectedNode(normal, id).transform)).toBeUndefined()
    expect(projectionShape(normal, rotated)).toEqual({ copiedPages: 1, materialized: false })
  } finally { rememberNodeFlipAxis(id, null) }
})

test('layer lock, tree, selection and drop helpers read paged rows without materializing the table', () => {
  const base = blank()
  const pageId = base.pages[0].id
  const frame: DesignNode = { ...node('frame', 0, 0, 1000, 1000), id: 'frame-root' }
  const rows: Record<string, DesignNode> = { [frame.id]: frame }
  for (let i = 0; i < 768; i++) {
    const id = 'row-' + i
    const row: DesignNode = { ...node('rectangle', i, 0, 10, 10), id }
    frame.children.push(id)
    rows[id] = row
  }
  base.nodes = rows
  base.pages[0].children = [frame.id]
  freezeOwnedDocument(base)
  const parents = new Map<string, string>([[frame.id, pageId], ...frame.children.map(id => [id, frame.id] as [string, string])])
  const doc = produceNodeTransformsDraft(base, { 'row-5': [1, 0, 0, 1, 7, 3] })
  const tree = layerTreeRows(doc, pageId, new Set(), '', false)
  expect(tree).toHaveLength(769)
  expect(visibleLayerBranch(doc, frame.id)).toEqual([frame.id])
  expect(relatedLayerRows(doc, tree, ['row-5'], parents)).toHaveLength(769)
  expect(hasLockedAncestor(doc, 'row-5', parents)).toBe(false)
  expect(isEffectivelyLocked(doc, 'row-5', parents)).toBe(false)
  expect(isEffectivelyHidden(doc, 'row-5', parents)).toBe(false)
  expect(interactivePath(doc, pageId, 'row-5', false, parents)).toEqual([frame.id, 'row-5'])
  expect(navigateSelection(doc, pageId, ['row-5'], 'parent', parents)).toEqual([frame.id])
  expect(selectionFamilyIds(doc, 'row-5', parents).has(frame.id)).toBe(true)
  expect(layerDropPlan(doc, pageId, ['row-5'], 'row-9', 'above', parents, false)).toBeDefined()
  expect(canReparentRoots(doc, frame.id, ['row-5'], parents)).toBe(true)
  const cache = new LayerRowsCache()
  expect(cache.read(doc, pageId, new Set(), '', false)).toHaveLength(769)
  expect(cache.stats.builds).toBe(1)
  expect(projectionShape(doc, base)?.materialized).toBe(false)
})

test('compact transport preserves exact field order and unknown metadata without flattening paged rows', () => {
  const doc=scene(8250)
  const a=produceNodeTransformsDraft(doc,{'row-5':[1,0,0,1,7,2]})
  const b=produceNodeTransformsDraft(a,{'row-8192':[1,0,0,1,3.25,0]})
  const left=serializeDocumentJson(a), right=serializeDocumentJson(b)
  expect(serializeDocumentJson(a)).toBe(left)
  expect(left).not.toBe(right)
  expect(projectionShape(a,doc)?.materialized).toBe(false)
  expect(projectionShape(b,a)?.materialized).toBe(false)
  expect(left).toBe(serializeEditorDocument(a))
  expect(right).toBe(serializeEditorDocument(b))
})


test('multi-row paged native projections restore exact transforms without materializing the table', () => {
  const doc = scene(768), ids = ['row-3', 'row-200', 'row-767']
  const next = produceNodeTransformsDraft(doc, Object.fromEntries(ids.map((id, i) => [id, [1, 0, 0, 1, i + 7, i + 9]])))
  const entry = historyProjection(doc, next, documentPatch(doc, next), true)
  if ('full' in entry) throw Error('unexpected snapshot')
  expect(entry.transforms).toEqual(ids)
  expect(entry.rows.size).toBe(0)
  expect(projectionShape(next, doc)?.materialized).toBe(false)
  const values = (requested: readonly string[], mismatch?: number) => {
    const out = new Float64Array(requested.length * 6)
    requested.forEach((id, i) => out.set(projectedNode(doc, id).transform, i * 6))
    if (mismatch !== undefined) out[mismatch] += 1
    return out
  }
  const graph = { historyTransforms(requested: readonly string[], redo: boolean) {
    expect(redo).toBe(false)
    return values(requested)
  } }
  expect(materializeHistory(entry, next, graph)).toBe(doc)
  const expired = { ...entry, exact: { deref: () => undefined } as typeof entry.exact }
  const restored = materializeHistory(expired, next, graph)
  expect(projectionShape(restored, next)?.materialized).toBe(false)
  for (const id of ids) expect(projectedNode(restored, id).transform).toEqual(projectedNode(doc, id).transform)
  expect(projectedNode(restored, 'row-500')).toBe(projectedNode(next, 'row-500'))
  const bad = { historyTransforms(requested: readonly string[]) { return values(requested, 7) } }
  expect(() => materializeHistory(entry, next, bad)).toThrow(/Graph history projection mismatch/)
  const altered = materializeHistory(expired, next, bad)
  expect(projectionShape(altered, next)?.materialized).toBe(false)
  expect(projectedNode(altered, 'row-200').transform[1]).toBe(projectedNode(doc, 'row-200').transform[1] + 1)
  expect(projectedNode(altered, 'row-3').transform).toEqual(projectedNode(doc, 'row-3').transform)
  const nonfinite = { historyTransforms(requested: readonly string[]) {
    const out = values(requested)
    out[1] = Number.NaN
    return out
  } }
  expect(() => materializeHistory(entry, next, nonfinite)).toThrow(/Graph history projection mismatch/)
  expect(() => materializeHistory(expired, next, nonfinite)).toThrow(/Graph history projection mismatch/)
})
