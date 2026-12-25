import { describe, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import {
  captureImmutable,
  captureImmutableTransforms,
  createProjectedSubsetDocument,
  freezeOwnedDocument,
  freezeOwnedDocumentInTasks,
  freezeTrustedJsonDocumentInTasks,
  immutableDocument,
  patchProjectedRows,
  projectedNode,
  projectedNodeCount,
  projectedOverlayDocument,
  projectionShape,
} from './immutable-document'
import { accessibilitySelectionSummary } from './accessibility-summary'
import { visibleTitleEntries } from './page-frame-chrome'
import { cloneEffectsAt, cloneFillsAt, cloneStrokesPaintAt, cloneStrokeWidthProfileAt } from './canvas-drag-clone'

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

test('paged COW document operations never materialize plainRows during count, overlay, patch, subset, chrome, or drag clone', () => {
  const base = blank('Paged1024')
  const children: string[] = []
  for (let i = 0; i < 1024; i++) {
    const n = { ...node('rectangle', i * 10, 0, 40, 20), id: `n-${i}`, name: `Layer ${i}` }
    base.nodes[n.id] = n
    children.push(n.id)
  }
  base.pages[0].children = children
  expect(freezeOwnedDocument(base)).toBe(true)

  const moved = captureImmutableTransforms(base, [['n-0', [1, 0, 0, 1, 99, 77]]])
  if (!moved) throw Error('Expected moved paged document')
  expect(projectionShape(moved, base)?.materialized).toBe(false)

  // O(1) count, projected reads, accessibility summary, and frame titles keep materialized === false
  expect(projectedNodeCount(moved)).toBe(1024)
  expect(projectedNode(moved, 'n-0').transform[4]).toBe(99)
  expect(accessibilitySelectionSummary(moved, [], base.pages[0].id, 'en')).toContain('1024 layers')
  expect(accessibilitySelectionSummary(moved, ['n-0'], base.pages[0].id, 'en')).toContain('Layer 0')
  const fakeEntries = children.slice(0, 80).map((id, i) => ({
    id, depth: 0, parent: base.pages[0].id, ancestors: [],
    matrix: [1, 0, 0, 1, i * 100, 0] as [number, number, number, number, number, number],
    bounds: { x: i * 100, y: 0, width: 40, height: 20 },
  }))
  expect(visibleTitleEntries(fakeEntries, id => projectedNode(moved, id), new Set(), null, undefined,
    { x: 0, y: 0, zoom: 1 }, { width: 800, height: 600 }, 0).length).toBeGreaterThan(0)
  expect(projectionShape(moved, base)?.materialized).toBe(false)

  // Transient overlay & patchProjectedRows & subset keep both base and moved un-materialized
  const overlay = projectedOverlayDocument(moved, { 'n-1': { transform: [1, 0, 0, 1, 123, 45] } })
  expect(projectedNode(overlay, 'n-1').transform[4]).toBe(123)
  expect(projectionShape(moved, base)?.materialized).toBe(false)
  expect(projectionShape(overlay, base)?.materialized).toBe(false)

  const patched = patchProjectedRows(moved, [['n-2', { ...projectedNode(moved, 'n-2'), visible: false }]])
  expect(projectedNode(patched, 'n-2').visible).toBe(false)
  expect(projectionShape(moved, base)?.materialized).toBe(false)
  expect(projectionShape(patched, base)?.materialized).toBe(false)

  const subset = createProjectedSubsetDocument(moved, { nodes: { 'n-0': projectedNode(moved, 'n-0') } })
  expect(Object.keys(subset.nodes)).toEqual(['n-0'])
  expect(projectionShape(moved, base)?.materialized).toBe(false)

  // Targeted drag clone shares untouched paints/effects/strokes without mutating source
  const baseEffects = [
    { id: 'e0', kind: 'blur' as const, visible: true, radius: 4 },
    { id: 'e1', kind: 'glass' as const, visible: true, radius: 8, glass: { lightAngle: 45, refraction: 0.5, depth: 10, dispersion: 0.2, frost: 0.1 } },
  ]
  const nextEffects = cloneEffectsAt(baseEffects, 1)
  expect(nextEffects[0]).toBe(baseEffects[0])
  expect(nextEffects[1]).not.toBe(baseEffects[1])
  if (nextEffects[1].glass) nextEffects[1].glass.lightAngle = 90
  expect(baseEffects[1].glass?.lightAngle).toBe(45)

  const baseFills = [
    { id: 'f0', kind: 'solid' as const, visible: true, opacity: 1, blend: 'normal' as const, color: '#112233' },
    { id: 'f1', kind: 'linear' as const, visible: true, opacity: 1, blend: 'normal' as const, angle: 0, stops: [{ offset: 0, color: '#000' }, { offset: 1, color: '#fff' }] },
  ]
  const nextFills = cloneFillsAt(baseFills, 1)
  expect(nextFills[0]).toBe(baseFills[0])
  if (nextFills[1].stops) nextFills[1].stops[0].offset = 0.25
  expect(baseFills[1].stops?.[0].offset).toBe(0)

  const baseStrokes = [
    { id: 's0', visible: true, width: 2, align: 'center' as const, cap: 'butt' as const, join: 'miter' as const, paint: baseFills[0] },
    { id: 's1', visible: true, width: 4, align: 'center' as const, cap: 'round' as const, join: 'round' as const, paint: baseFills[1], widthProfile: [{ t: 0, left: 1, right: 1 }, { t: 1, left: 1, right: 1 }] },
  ]
  const nextStrokePaint = cloneStrokesPaintAt(baseStrokes, 1)
  expect(nextStrokePaint[0]).toBe(baseStrokes[0])
  const nextStrokeWidth = cloneStrokeWidthProfileAt(baseStrokes, 1)
  expect(nextStrokeWidth[0]).toBe(baseStrokes[0])
  if (nextStrokeWidth[1].widthProfile) nextStrokeWidth[1].widthProfile[0].left = 2
  expect(baseStrokes[1].widthProfile?.[0].left).toBe(1)
})
