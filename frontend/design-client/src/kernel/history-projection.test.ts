import { expect, test } from 'vitest'
import { blank, node, type DesignNode } from '../model'
import { documentPatch } from '../document-patch'
import { freezeOwnedDocument, immutableDocument } from '../immutable-document'
import { connectorIntoSubtree, sceneDependencies, snapshotParent } from '../page-edit-scope'
import { historyProjection, materializeHistory } from './history-projection'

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
