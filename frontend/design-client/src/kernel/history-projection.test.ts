import { expect, test } from 'vitest'
import { blank, node, type DesignNode } from '../model'
import { documentPatch, produceNodeTransformsDraft } from '../document-patch'
import { freezeOwnedDocument, immutableDocument, projectedNode } from '../immutable-document'
import { connectorIntoSubtree, sceneDependencies, snapshotParent } from '../page-edit-scope'
import { historyProjection, materializeHistory } from './history-projection'
import { createGraphHistoryState } from './graph-history-state'

test('an expired undo shortcut reconstructs exact authored records over a shared table', () => {
  const doc = blank(), a = node('rectangle'), b = node('frame')
  Object.assign(a, { extension: { sample: -0, futureField: null } })
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  expect(freezeOwnedDocument(doc)).toBe(true)
  const next = { ...doc, nodes: { ...doc.nodes, [a.id]: { ...a, name: 'changed' } } }
  expect(freezeOwnedDocument(next)).toBe(true)
  const inverse = historyProjection(doc, next, documentPatch(doc, next))
  if ('full' in inverse) throw Error('whole snapshot retained')
  expect(inverse.rows.size).toBe(1)
  expect(inverse.root.nodes).toBeUndefined()
  expect(materializeHistory(inverse, next)).toBe(doc)
  const expired = { ...inverse, exact: { ...inverse.exact, deref: () => undefined } }
  const restored = materializeHistory(expired, next)
  expect(immutableDocument(restored)).toBe(true)
  expect(restored.nodes[a.id]).toBe(a)
  expect(restored.nodes[b.id]).toBe(b)
  expect(JSON.stringify(restored)).toBe(JSON.stringify(doc))
  const reordered = { ...next, nodes: { [b.id]: b, [a.id]: next.nodes[a.id] } }
  freezeOwnedDocument(reordered)
  expect(historyProjection(doc, reordered, documentPatch(doc, reordered))).toEqual({ full: doc })
})

test('dependency sharing survives a scalar edit and drops after a connector retargets', () => {
  const doc = blank(), a = node('rectangle'), b = node('rectangle'), wire = node('line')
  const connect = (id: string) => ({ from: { nodeId:id }, to: { nodeId: b.id } } as DesignNode['connector'])
  wire.connector = connect(a.id)
  doc.nodes = { [a.id]: a, [b.id]: b, [wire.id]: wire }
  doc.pages[0].children = Object.keys(doc.nodes)
  freezeOwnedDocument(doc)
  expect(snapshotParent(doc, a.id)).toBe(doc.pages[0].id)
  const base = sceneDependencies(doc)
  expect(connectorIntoSubtree(doc, [a.id])).toBe(true)
  expect(connectorIntoSubtree(doc, [doc.pages[0].id])).toBe(true)
  const renamed = { ...doc, nodes: { ...doc.nodes, [a.id]: { ...a, name:'changed' } } }
  freezeOwnedDocument(renamed)
  documentPatch(doc, renamed)
  expect(sceneDependencies(renamed).endpoints).toBe(base.endpoints)
  const changed = { ...renamed, nodes: { ...renamed.nodes, [wire.id]: { ...wire, connector:connect(b.id) } } }
  freezeOwnedDocument(changed)
  documentPatch(renamed, changed)
  expect(sceneDependencies(changed).endpoints.has(a.id)).toBe(false)
  expect(connectorIntoSubtree(changed, [a.id])).toBe(false)
  expect(connectorIntoSubtree(renamed, [a.id])).toBe(true)
  expect(base.endpoints.has(a.id)).toBe(true)
})

test('native history projects only touched matrices, with no retained TS rows after collection', async () => {
  const { Graph } = await import('./graph')
  const { augmentedDocumentJson } = await import('./op-sync')
  const { produceNodeTransformsDraft } = await import('../document-patch')
  const doc = blank(), a = node('rectangle',3,4,10,12), b = node('rectangle')
  doc.nodes = { [a.id]:a, [b.id]:b }
  doc.pages[0].children = [a.id,b.id]
  freezeOwnedDocument(doc)
  const next = produceNodeTransformsDraft(doc,{ [a.id]:[1,0,0,1,130.125,10] })
  const patch = documentPatch(doc,next)
  const inverse = historyProjection(doc,next,patch,true)
  if ('full' in inverse) throw Error('unexpected snapshot')
  expect(inverse.rows.size).toBe(0)
  expect(inverse.transforms).toEqual([a.id])
  const graph = Graph.open(augmentedDocumentJson(doc))
  try {
    graph.applyOps([{type:'setTransform',id:a.id,matrix:next.nodes[a.id].transform}])
    const expired = {...inverse,exact:{...inverse.exact,deref:()=>undefined}}
    const old = materializeHistory(expired,next,graph)
    expect(old).toEqual(doc)
    expect(old.nodes[b.id]).toBe(b)
    expect(() => materializeHistory(expired,next,graph,true)).toThrow()
    expect(graph.undoDepth()).toBe(1)
    expect(graph.undo()).toBe(true)
    const forward = historyProjection(next,old,patch,true)
    if ('full' in forward) throw Error('unexpected snapshot')
    expect(materializeHistory({...forward,exact:expired.exact},old,graph,true)).toEqual(next)
    expect(graph.redoDepth()).toBe(1)
  } finally { graph.free() }
})

test('master backdrop and mask dependencies invalidate inherited facts without dropping topology on simple poses', async () => {
  const { componentEffectIndex, hasMaskSemantic, hasVisibleBackdropEffect } = await import('../scene-dependencies')
  const doc = blank(), layer = node('rectangle')
  doc.nodes = {[layer.id]:layer}
  doc.pages[0].children = [layer.id]
  freezeOwnedDocument(doc)
  const revised = (change:Partial<DesignNode>) => {
    const result = {...doc,nodes:{[layer.id]:{...layer,...change}}}
    freezeOwnedDocument(result)
    documentPatch(doc,result)
    return result
  }
  const cached = componentEffectIndex(doc)
  expect(componentEffectIndex(revised({width:330}))).toBe(cached)
  const mask = revised({mask:true})
  expect(hasMaskSemantic(mask.nodes[layer.id])).toBe(true)
  expect(componentEffectIndex(mask)).not.toBe(cached)
  const effect = revised({effects:[{kind:'background-blur',visible:true} as DesignNode['effects'][number]]})
  expect(hasVisibleBackdropEffect(effect.nodes[layer.id])).toBe(true)
  expect(componentEffectIndex(effect)).not.toBe(cached)
})


test('projection eligibility ignores non-own patch fields and keeps native key and id proofs exact', () => {
  const doc = blank(), a = node('rectangle', 3, 4, 10, 12), b = node('rectangle')
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  freezeOwnedDocument(doc)
  const next = produceNodeTransformsDraft(doc, { [a.id]: [1, 0, 0, 1, 130.125, 10] })
  const patch = documentPatch(doc, next)
  const ignored = Object.create({ inherited: true }) as Record<string, unknown>
  Object.defineProperty(ignored, 'hidden', { value: 1, enumerable: false })
  Object.defineProperty(ignored, Symbol('symbol'), { value: 1, enumerable: true })
  const projected = historyProjection(doc, next, { ...patch, fields: ignored }, true)
  if ('full' in projected) throw Error('unexpected snapshot')
  expect(projected.transforms).toEqual([a.id])
  expect(projected.rows.size).toBe(0)
  expect(historyProjection(doc, next, { ...patch, fields: { visible: 1 } }, true)).toEqual({ full: doc })
  const widened = { ...next, nodes: { ...next.nodes, [a.id]: { ...next.nodes[a.id], extra: 1 } } }
  freezeOwnedDocument(widened)
  const counted = historyProjection(next, widened, documentPatch(next, widened), true)
  if ('full' in counted) throw Error('unexpected snapshot')
  expect(counted.transforms).toBeUndefined()
  expect(counted.rows.size).toBe(1)
  for (const length of [256, 257]) {
    const source = blank(), id = 'x'.repeat(length), row: DesignNode = { ...node('rectangle'), id }
    source.nodes = { [id]: row }
    source.pages[0].children = [id]
    freezeOwnedDocument(source)
    const posed = produceNodeTransformsDraft(source, { [id]: [1, 0, 0, 1, 4, 5] })
    const entry = historyProjection(source, posed, documentPatch(source, posed), true)
    if ('full' in entry) throw Error('unexpected snapshot')
    if (length === 256) {
      expect(entry.transforms).toEqual([id])
      expect(entry.rows.size).toBe(0)
    } else {
      expect(entry.transforms).toBeUndefined()
      expect(entry.rows.size).toBe(1)
    }
  }
})

test('retained and expired native proofs reject mismatched or malformed graph transforms', () => {
  const doc = blank(), a = node('rectangle', 3, 4, 10, 12), b = node('rectangle', 5, 6, 10, 12)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  freezeOwnedDocument(doc)
  const next = produceNodeTransformsDraft(doc, {
    [a.id]: [1, 0, 0, 1, 130.125, 10], [b.id]: [1, 0, 0, 1, 7, 8],
  })
  const entry = historyProjection(doc, next, documentPatch(doc, next), true)
  if ('full' in entry) throw Error('unexpected snapshot')
  const ids = entry.transforms
  if (!ids) throw Error('missing native transform proof')
  const values = (mismatch?: number) => {
    const out = new Float64Array(ids.length * 6)
    for (let i = 0; i < ids.length; i++) {
      const transform = projectedNode(doc, ids[i]).transform
      for (let j = 0; j < 6; j++) out[i * 6 + j] = transform[j]
    }
    if (mismatch !== undefined) out[mismatch] += 1
    return out
  }
  const graph = { historyTransforms(requested: readonly string[], redo: boolean) {
    expect(requested).toBe(ids)
    expect(redo).toBe(false)
    return values()
  } }
  const mismatched = { historyTransforms() { return values(8) } }
  const malformed = { historyTransforms() { return new Float64Array(ids.length * 6 - 1) } }
  const nonfinite = { historyTransforms() { const out = values(); out[1] = NaN; return out } }
  const expired = { ...entry, exact: { deref: () => undefined } as typeof entry.exact }
  expect(materializeHistory(entry, next, graph)).toBe(doc)
  expect(materializeHistory(expired, next, graph)).toEqual(doc)
  expect(() => materializeHistory(entry, next, mismatched)).toThrow(/Graph history projection mismatch/)
  const altered = materializeHistory(expired, next, mismatched)
  expect(altered).not.toEqual(doc)
  expect(projectedNode(altered, ids[1]).transform[2]).toBe(projectedNode(doc, ids[1]).transform[2] + 1)
  expect(projectedNode(altered, ids[0]).transform).toEqual(projectedNode(doc, ids[0]).transform)
  for (const bad of [entry, expired]) {
    expect(() => materializeHistory(bad, next, nonfinite)).toThrow(/Graph history projection mismatch/)
    expect(() => materializeHistory(bad, next, malformed)).toThrow(/Invalid graph history projection/)
  }
  let nodeReads = 0
  const retainedView = { get nodes() { nodeReads++; return doc.nodes } } as unknown as typeof doc
  const viewed = { ...entry, exact: { deref: () => retainedView } as unknown as typeof entry.exact }
  expect(materializeHistory(viewed, next, graph)).toBe(retainedView)
  expect(nodeReads).toBe(ids.length)
})

function historyGraph() {
  const state = { past: 0, future: 0, undoDepthCalls: 0, redoDepthCalls: 0 }
  const graph = {
    free() {},
    replaceDocument() { state.past++; state.future = 0; return state.past + 1 },
    undoDepth() { state.undoDepthCalls++; return state.past },
    redoDepth() { state.redoDepthCalls++; return state.future },
    undo() { if (!state.past) return false; state.past--; state.future++; return true },
    redo() { if (!state.future) return false; state.future--; state.past++; return true },
    opsFrame() { return new Uint8Array() },
    decodeOpsFrame() { return { revision: 0, ops: [] } },
    applyOps() { state.past++; state.future = 0 },
  }
  return { graph, state }
}

function historyFixture() {
  const doc = blank(), a = node('rectangle', 10, 20, 40, 30)
  doc.nodes[a.id] = a
  doc.pages[0].children = [a.id]
  freezeOwnedDocument(doc)
  const after = produceNodeTransformsDraft(doc, { [a.id]: [1, 0, 0, 1, 25, 35] })
  return { doc, after, id: a.id }
}

test('graph history results expose cached changedIds lazily and capture apply depth once', () => {
  const { doc, after, id } = historyFixture(), { graph, state } = historyGraph()
  const history = createGraphHistoryState(doc, graph)
  try {
    const committed = history.apply(0, after)
    expect(state.undoDepthCalls).toBe(1)
    expect(state.redoDepthCalls).toBe(1)
    const descriptor = Object.getOwnPropertyDescriptor(committed, 'changedIds')
    expect(descriptor?.enumerable).toBe(true)
    expect(typeof descriptor?.get).toBe('function')
    expect(Object.keys(committed)).toContain('changedIds')
    const keys = committed.changedIds
    expect(keys).toEqual([id])
    expect(committed.changedIds).toBe(keys)
    const undone = history.undo()
    expect(undone.document).toBe(doc)
    expect(undone.changedIds).toEqual([id])
    expect(undone.changedIds).toBe(undone.changedIds)
    const redone = history.redo()
    expect(redone.document).toBe(after)
    expect(redone.changedIds).toEqual([id])
    expect(history.undo().changedIds).toEqual([id])
    expect(history.undo().changedIds).toEqual([])
  } finally { history.free() }
})

test('externally mutated graph depths fail closed before moving the authored timeline', () => {
  {
    const { doc, after } = historyFixture(), { graph, state } = historyGraph()
    const history = createGraphHistoryState(doc, graph)
    try {
      history.apply(0, after)
      graph.applyOps()
      state.undoDepthCalls = 0
      expect(() => history.undo()).toThrow(/记录不一致/)
      expect(state.undoDepthCalls).toBe(1)
      expect(history.revision).toBe(1)
      expect(history.document).toBe(after)
      expect(() => history.rollbackLast(1)).toThrow(/记录不一致/)
      expect(history.revision).toBe(1)
      expect(history.document).toBe(after)
    } finally { history.free() }
  }
  {
    const { doc, after } = historyFixture(), { graph, state } = historyGraph()
    const history = createGraphHistoryState(doc, graph)
    try {
      history.apply(0, after)
      history.undo()
      graph.redo()
      state.redoDepthCalls = 0
      expect(() => history.redo()).toThrow(/记录不一致/)
      expect(state.redoDepthCalls).toBe(1)
      expect(history.revision).toBe(2)
      expect(history.document).toBe(doc)
    } finally { history.free() }
  }
})
