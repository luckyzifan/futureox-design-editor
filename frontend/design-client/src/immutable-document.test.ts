import { describe, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import {
  captureImmutable,
  captureImmutableTransforms,
  freezeOwnedDocument,
  freezeOwnedDocumentInTasks,
  freezeTrustedJsonDocumentInTasks,
  immutableDocument,
} from './immutable-document'

describe('immutable-document security and ownership contracts', () => {
  test('pose tables retain own-key order and current values across generations and replacements', () => {
    const doc = blank()
    const ids = ['z', '__proto__', 'constructor', '5', 'a']
    doc.nodes = Object.fromEntries(ids.map(id => [id, { ...node('rectangle'), id }]))
    expect(freezeOwnedDocument(doc)).toBe(true)
    const first = captureImmutableTransforms(doc, [['z', [1, 0, 0, 1, -0, 7]]])!
    const second = captureImmutableTransforms(first, [['a', [1, 0, 0, 1, 8, 9]]])!
    expect(Object.keys(second.nodes)).toEqual(Object.keys(doc.nodes))
    expect(Object.getPrototypeOf(second.nodes)).toBe(Object.prototype)
    expect(Object.hasOwn(second.nodes, '__proto__')).toBe(true)
    expect(second.nodes.__proto__).toBe(doc.nodes.__proto__)
    expect(second.nodes.z).toBe(first.nodes.z)
    expect(Object.is(second.nodes.z.transform[4], -0)).toBe(true)
    expect(second.nodes.a.transform[5]).toBe(9)
    expect(first.nodes.a).toBe(doc.nodes.a)
    expect(Object.isFrozen(second.nodes)).toBe(true)
    expect(structuredClone(second.nodes)).toEqual(second.nodes)
    const replaced = { ...doc, nodes: { a: doc.nodes.a } }
    expect(freezeOwnedDocument(replaced)).toBe(true)
    expect(Object.keys(captureImmutableTransforms(replaced, [['a', [1, 0, 0, 1, 1, 2]]])!.nodes)).toEqual(['a'])
  })

  test('shallow Object.freeze without private traversal does not certify immutableDocument', () => {
    const doc = Object.freeze(blank('Shallow'))
    expect(immutableDocument(doc)).toBe(false)
    expect(freezeOwnedDocument(blank('Owned'))).toBe(true)
  })

  test('accepts plain objects, null-prototype objects, and dense arrays recursively', () => {
    const nullProto = Object.assign(Object.create(null), { nested: [1, 'two', true, null] })
    const root = { a: [0, 1, { b: nullProto }], empty: [] }
    const captured = captureImmutable(root)
    expect(captured).toBeDefined()
    expect(captured).not.toBe(root)
    expect(immutableDocument(captured!)).toBe(true)
    expect(immutableDocument(captured!.a)).toBe(true)
    expect(immutableDocument(captured!.a[2] as object)).toBe(true)
    expect(Object.getPrototypeOf((captured!.a[2] as { b: object }).b)).toBeNull()

    expect(freezeOwnedDocument(root)).toBe(true)
    expect(immutableDocument(root)).toBe(true)
    expect(immutableDocument(root.a)).toBe(true)
  })

  test('rejects custom prototypes, typed arrays, Map, Set, Date, functions, and symbols without invoking getters or partially freezing', () => {
    class Custom { x = 1 }
    const getterSpy = vi.fn(() => 42)
    const withGetterOnObject = {}
    Object.defineProperty(withGetterOnObject, 'boom', { get: getterSpy, enumerable: true })

    const withGetterOnArray = [1, 2]
    Object.defineProperty(withGetterOnArray, 1, { get: getterSpy, enumerable: true })

    const nonEnumObject = { ok: 1 }
    Object.defineProperty(nonEnumObject, 'hidden', { value: 2, enumerable: false })

    const nonEnumArrayExtra = [1, 2]
    Object.defineProperty(nonEnumArrayExtra, 'hidden', { value: 2, enumerable: false })

    const nonEnumArrayIndex = [1, 2]
    Object.defineProperty(nonEnumArrayIndex, 0, { value: 1, enumerable: false })

    const sparseWithNamedProp = new Array(2) as unknown[] & { extra?: number }
    sparseWithNamedProp[1] = 9
    sparseWithNamedProp.extra = 10

    const symbolObject = { [Symbol('s')]: 1 }
    const symbolArray = Object.assign([1, 2], { [Symbol('s')]: 1 })

    const cases: object[] = [
      new Custom(),
      new Map(),
      new Set(),
      new Date(),
      new Uint8Array([1, 2, 3]),
      withGetterOnObject,
      withGetterOnArray,
      nonEnumObject,
      nonEnumArrayExtra,
      nonEnumArrayIndex,
      [ , 1 ], // sparse hole
      sparseWithNamedProp,
      Object.assign([1, 2], { named: 3 }),
      symbolObject,
      symbolArray,
      { fn: () => {} },
      [() => {}],
      { sym: Symbol('v') },
      [Symbol('v')],
    ]

    for (const bad of cases) {
      const sibling = { untouched: [1, 2, 3] }
      const wrapper = { sibling, bad }
      expect(captureImmutable(wrapper)).toBeUndefined()
      expect(freezeOwnedDocument(wrapper)).toBe(false)
      expect(Object.isFrozen(sibling)).toBe(false)
      expect(immutableDocument(wrapper)).toBe(false)
    }
    expect(getterSpy).not.toHaveBeenCalled()
  })

  test('enforces depth <= 256 in captureImmutable', () => {
    const buildChain = (depth: number) => {
      let cur: Record<string, unknown> = { leaf: 1 }
      for (let i = 0; i < depth; i++) cur = { next: cur }
      return cur
    }
    expect(captureImmutable(buildChain(255))).toBeDefined()
    expect(captureImmutable(buildChain(256))).toBeDefined()
    expect(captureImmutable(buildChain(257))).toBeUndefined()
  })

  test('captureImmutableTransforms reuses unchanged subtrees and freezes updated matrices', () => {
    const doc = blank('Transforms')
    const n1 = node('rectangle', 0, 0, 10, 10)
    const n2 = node('ellipse', 5, 5, 20, 20)
    doc.nodes[n1.id] = n1
    doc.nodes[n2.id] = n2
    doc.pages[0].children = [n1.id, n2.id]
    expect(freezeOwnedDocument(doc)).toBe(true)

    const next = captureImmutableTransforms(doc, [[n1.id, [1, 0, 0, 1, 50, 60]]])
    expect(next).toBeDefined()
    expect(immutableDocument(next!)).toBe(true)
    expect(next!.nodes[n2.id]).toBe(doc.nodes[n2.id])
    expect(next!.nodes[n1.id].transform).toEqual([1, 0, 0, 1, 50, 60])
    expect(Object.isFrozen(next!.nodes[n1.id].transform)).toBe(true)
  })

  test('freezeOwnedDocumentInTasks yields across slices via MessageChannel and aborts cleanly when superseded', async () => {
    const large = {
      items: Array.from({ length: 4000 }, (_, i) => ({
        id: `n-${i}`,
        transform: [1, 0, 0, 1, i, i * 2],
        radii: [0, 0, 0, 0],
      })),
    }
    expect(await freezeOwnedDocumentInTasks(large, () => true)).toBe(true)
    expect(immutableDocument(large)).toBe(true)
    expect(immutableDocument(large.items[3999].transform)).toBe(true)

    let active = true
    let now = 0
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      now += 20 // each batched clock check advances past the 12ms slice budget
      return now
    })
    try {
      const target = {
        items: Array.from({ length: 1200 }, (_, i) => ({ id: i, box: [i, i + 1] })),
      }
      let checks = 0
      await expect(
        freezeOwnedDocumentInTasks(target, () => {
          checks += 1
          if (checks >= 2) active = false
          return active
        }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(immutableDocument(target)).toBe(false)
    } finally {
      nowSpy.mockRestore()
    }
  })

  test('freezeTrustedJsonDocumentInTasks freezes nested plain JSON graphs and rejects custom prototypes', async () => {
    const doc = blank('Trusted')
    const shape = node('rectangle', 10, 20, 30, 40)
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    expect(await freezeTrustedJsonDocumentInTasks(doc, () => true)).toBe(true)
    expect(immutableDocument(doc)).toBe(true)
    expect(immutableDocument(doc.nodes[shape.id].transform)).toBe(true)
    class Custom { value = 1 }
    expect(await freezeTrustedJsonDocumentInTasks({ bad: new Custom() }, () => true)).toBe(false)
  })
})

test('editor and worker handoffs share only identical immutable rows and keep distinct document proofs', () => {
  const doc = blank(), a = node('rectangle'), b = node('rectangle')
  doc.nodes = { [a.id]:a, [b.id]:b }
  freezeOwnedDocument(doc)
  const first = captureImmutableTransforms(doc, [[a.id,[1,0,0,1,0,11]]])
  const second = captureImmutableTransforms(doc, [[a.id,[1,0,0,1,0,11]]])
  if (!first || !second) throw Error('Missing immutable pose')
  expect(first).not.toBe(second)
  expect(first.nodes).toBe(second.nodes)
  const signed = captureImmutableTransforms(doc, [[a.id,[1,0,0,1,-0,11]]])
  expect(signed?.nodes).not.toBe(first.nodes)
  expect(Object.is(signed?.nodes[a.id].transform[4],-0)).toBe(true)
  expect(captureImmutableTransforms(doc, [[b.id,[1,0,0,1,-0,11]]])?.nodes).not.toBe(signed?.nodes)
  expect(structuredClone(second.nodes)).toEqual(first.nodes)
})
