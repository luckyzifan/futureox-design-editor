import { describe, expect, test, vi } from 'vitest'
import { accessibilitySelectionSummary } from './accessibility-summary'
import { createSceneNodeTally, documentNodeCount, rememberDocumentNodeCount } from './document-node-count'
import { applyDocumentPatch, type DocumentPatch } from './document-patch'
import {
  captureImmutableTransforms,
  captureImmutableTransition,
  freezeOwnedDocument,
  immutableDocument,
} from './immutable-document'
import { blank, node, type DesignDocument } from './model'

const shape = (id: string, name = id) => ({ ...node('rectangle', 0, 0, 10, 10), id, name })

function fixture(ids: string[]): DesignDocument {
  const doc = blank('Node count')
  for (const id of ids) doc.nodes[id] = shape(id)
  return doc
}

function expectSeededCount(nodes: object, expected: number) {
  const keys = vi.spyOn(Object, 'keys')
  try {
    expect(documentNodeCount(nodes)).toBe(expected)
    expect(keys).not.toHaveBeenCalledWith(nodes)
  } finally {
    keys.mockRestore()
  }
}

describe('documentNodeCount', () => {
  test('counts own enumerable string keys once per identity, including special keys', () => {
    const table = Object.create(null) as Record<string, unknown>
    Object.defineProperty(table, '__proto__', { value: 1, enumerable: true, writable: true, configurable: true })
    Object.defineProperty(table, 'constructor', { value: 2, enumerable: true, writable: true, configurable: true })
    table.a = 3
    Object.defineProperty(table, 'hidden', { value: 4, enumerable: false })
    Object.defineProperty(table, Symbol('symbol'), { value: 5, enumerable: true })
    expect(Object.keys(table)).toHaveLength(3)
    expect(documentNodeCount(table)).toBe(3)

    const parsed = JSON.parse('{"__proto__":{"id":"proto"},"plain":{"id":"plain"}}')
    expect(Object.keys(parsed)).toHaveLength(2)
    expect(documentNodeCount(parsed)).toBe(2)

    const empty = Object.create(null) as Record<string, unknown>
    expect(documentNodeCount(empty)).toBe(0)
  })

  test('caches by table identity and accepts an explicitly remembered zero count', () => {
    let scans = 0
    const target = Object.create(null) as Record<string, unknown>
    Object.defineProperty(target, '__proto__', { value: 1, enumerable: true })
    target.x = 2
    const proxy = new Proxy(target, { ownKeys(inner) { scans++; return Reflect.ownKeys(inner) } })
    expect(documentNodeCount(proxy)).toBe(2)
    expect(scans).toBe(1)
    expect(documentNodeCount(proxy)).toBe(2)
    expect(scans).toBe(1)

    const seeded = new Proxy({}, { ownKeys() { throw new Error('seeded table must not be scanned') } })
    rememberDocumentNodeCount(seeded, 0)
    expect(documentNodeCount(seeded)).toBe(0)
  })
})

describe('incremental node counts', () => {
  test('applyDocumentPatch seeds exact counts for additions, updates and removals', () => {
    const doc = fixture(['a', 'b'])
    expect(documentNodeCount(doc.nodes)).toBe(2)

    const added = applyDocumentPatch(doc, { nodes: { c: shape('c') }, fields: {} })
    expect(Object.keys(added.nodes)).toEqual(['a', 'b', 'c'])
    expectSeededCount(added.nodes, 3)

    const updated = applyDocumentPatch(added, { nodes: { a: shape('a', 'renamed') }, fields: {} })
    expect(updated.nodes.a.name).toBe('renamed')
    expect(updated.nodes.b).toBe(added.nodes.b)
    expectSeededCount(updated.nodes, 3)

    const removed = applyDocumentPatch(updated, { nodes: { b: null, missing: null }, fields: {} })
    expect(Object.keys(removed.nodes)).toEqual(['a', 'c'])
    expectSeededCount(removed.nodes, 2)

    const fieldOnly = applyDocumentPatch(removed, { nodes: {}, fields: { name: 'renamed document' } })
    expect(fieldOnly.nodes).toBe(removed.nodes)
    expectSeededCount(fieldOnly.nodes, 2)
  })

  test('applyDocumentPatch incremental counts match tables with own "__proto__" and null prototypes', () => {
    const doc = fixture(['x'])
    Object.defineProperty(doc.nodes, '__proto__', {
      value: shape('__proto__'), enumerable: true, writable: true, configurable: true,
    })
    expect(documentNodeCount(doc.nodes)).toBe(2)

    const patchNodes: DocumentPatch['nodes'] = {}
    Object.defineProperty(patchNodes, '__proto__', {
      value: null, enumerable: true, writable: true, configurable: true,
    })
    const removed = applyDocumentPatch(doc, { nodes: patchNodes, fields: {} })
    expect(Object.hasOwn(removed.nodes, '__proto__')).toBe(false)
    expect(Object.keys(removed.nodes)).toEqual(['x'])
    expectSeededCount(removed.nodes, 1)

    const nullPrototype = Object.assign(Object.create(null), { x: shape('x') }) as Record<string, ReturnType<typeof shape>>
    Object.defineProperty(nullPrototype, '__proto__', {
      value: shape('__proto__'), enumerable: true, writable: true, configurable: true,
    })
    const before: DesignDocument = { ...blank('Null prototype'), nodes: nullPrototype as DesignDocument['nodes'] }
    const additions = Object.create(null) as DocumentPatch['nodes']
    additions.__proto__ = shape('__proto__', 'renamed')
    additions.other = shape('other')
    const after = applyDocumentPatch(before, { nodes: additions, fields: {} })
    expect(Object.hasOwn(after.nodes, '__proto__')).toBe(true)
    expect(Object.keys(after.nodes)).toEqual(['x', '__proto__', 'other'])
    expectSeededCount(after.nodes, 3)
  })

  test('applyDocumentPatch leaves a reserved root node replacement unseeded but countable', () => {
    const doc = fixture(['a'])
    const replacement = fixture(['b', 'c'])
    const after = applyDocumentPatch(doc, { nodes: {}, fields: { nodes: replacement.nodes } })
    expect(after.nodes).toBe(replacement.nodes)
    expect(documentNodeCount(after.nodes)).toBe(2)
  })

  test('immutable pose copies and transitions seed their new node tables', () => {
    const doc = fixture(['a', 'b'])
    expect(freezeOwnedDocument(doc)).toBe(true)
    expect(documentNodeCount(doc.nodes)).toBe(2)

    const moved = captureImmutableTransforms(doc, [['a', [1, 0, 0, 1, 10, 20]]])!
    expect(moved).toBeDefined()
    expect(immutableDocument(moved)).toBe(true)
    expect(Object.keys(moved.nodes)).toEqual(['a', 'b'])
    expectSeededCount(moved.nodes, 2)

    const candidate: DesignDocument = {
      ...doc,
      nodes: { a: { ...doc.nodes.a, name: 'changed' }, c: shape('c') },
    }
    const transitioned = captureImmutableTransition(doc, candidate, ['a', 'b', 'c'])!
    expect(transitioned).toBeDefined()
    expect(immutableDocument(transitioned)).toBe(true)
    expect(Object.keys(transitioned.nodes)).toEqual(['a', 'c'])
    expect(transitioned.nodes.a.name).toBe('changed')
    expect(Object.keys(doc.nodes)).toEqual(['a', 'b'])
    expectSeededCount(transitioned.nodes, 2)
  })

  test('accessibility summaries reuse the cached node count', () => {
    const doc = fixture(['a', 'b'])
    expect(documentNodeCount(doc.nodes)).toBe(2)
    const keys = vi.spyOn(Object, 'keys')
    try {
      expect(accessibilitySelectionSummary(doc, [], doc.pages[0].id, 'en')).toContain(`${doc.pages[0].name}: 2 layers`)
      expect(accessibilitySelectionSummary(doc, [], doc.pages[0].id, 'zh-CN')).toContain('共 2 个图层')
      expect(keys).not.toHaveBeenCalledWith(doc.nodes)
    } finally {
      keys.mockRestore()
    }
  })
})


test('createSceneNodeTally reuses one table count and unions distinct tables', () => {
  const first = { a: 1, b: 2 }, second = { b: 3, c: 4 }
  const tally = createSceneNodeTally()
  expect(tally.count()).toBe(0)
  tally.add(first)
  expect(tally.count()).toBe(2)
  tally.add(first)
  expect(tally.count()).toBe(2)
  tally.add(second)
  expect(tally.count()).toBe(3)
  tally.add(first)
  expect(tally.count()).toBe(3)
})
