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
