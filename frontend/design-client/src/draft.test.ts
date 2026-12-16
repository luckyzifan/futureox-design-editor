import { expect, test } from 'vitest'
import { isDraft } from 'immer'
import { blank, defaultTextStyle, effect, node, paint, stroke } from './model'
import { cloneValue, produceDraft } from './draft'

function expectSameCloneError(value: unknown) {
  let expectedName: string | undefined
  try {
    structuredClone(value)
  } catch (error) {
    expectedName = (error as Error).name
  }
  expect(expectedName).toBeDefined()
  let actualName: string | undefined
  try {
    cloneValue(value)
  } catch (error) {
    actualName = (error as Error).name
  }
  expect(actualName).toBe(expectedName)
}

test('mixed objects read each getter once and nested non-Immer proxies remain uncloneable', () => {
  let reads = 0
  const input = { get counter() { return ++reads }, later: new Date(0) }
  expect(cloneValue(input).counter).toBe(1)
  expect(reads).toBe(1)
  expectSameCloneError({ nested: new Proxy({ ok: true }, {}) })
})

test('clones primitives with structuredClone semantics', () => {
  for (const value of [
    undefined,
    null,
    true,
    false,
    0,
    -0,
    1.25,
    NaN,
    Infinity,
    -Infinity,
    '',
    'text',
    123n,
  ]) {
    const cloned = cloneValue(value)
    expect(Object.is(cloned, value), String(value)).toBe(true)
    expect(Object.is(cloned, structuredClone(value)), `${String(value)} native`).toBe(true)
  }
})

test('clones nested plain objects and arrays without sharing structure', () => {
  const input = {
    a: 1,
    b: [1, { c: undefined, d: NaN, e: -0, bigint: 7n }],
    nested: { text: 'value', flag: false, nothing: null },
    2: 'two',
    1: 'one',
  }
  const cloned = cloneValue(input)
  const expected = structuredClone(input)
  expect(cloned).toEqual(expected)
  expect(cloned).not.toBe(input)
  expect(cloned.b).not.toBe(input.b)
  expect(cloned.b[1]).not.toBe(input.b[1])
  expect(cloned.nested).not.toBe(input.nested)
  expect(Object.keys(cloned)).toEqual(Object.keys(expected))
  const item = cloned.b[1] as { c: undefined; d: number; e: number; bigint: bigint }
  expect(Object.hasOwn(item, 'c')).toBe(true)
  expect(item.c).toBeUndefined()
  expect(Number.isNaN(item.d)).toBe(true)
  expect(Object.is(item.e, -0)).toBe(true)
  expect(item.bigint).toBe(7n)
  expect(Object.isFrozen(cloned)).toBe(false)
})

test('preserves cycles and shared references like structuredClone', () => {
  const shared = { value: 1 }
  const graph: Record<string, unknown> = {
    left: shared,
    right: shared,
    list: [shared, shared],
  }
  const clonedGraph = cloneValue(graph)
  expect(clonedGraph).not.toBe(graph)
  expect(clonedGraph.left).toBe(clonedGraph.right)
  expect((clonedGraph.list as unknown[])[0]).toBe(clonedGraph.left)
  expect((clonedGraph.list as unknown[])[1]).toBe(clonedGraph.left)
  expect(clonedGraph.left).not.toBe(shared)
  expect(clonedGraph).toEqual(structuredClone(graph))

  const cyclic: Record<string, unknown> = { name: 'root', list: [] }
  cyclic.self = cyclic
  ;(cyclic.list as unknown[]).push(cyclic)
  const clonedCyclic = cloneValue(cyclic)
  expect(clonedCyclic).not.toBe(cyclic)
  expect(clonedCyclic.self).toBe(clonedCyclic)
  expect((clonedCyclic.list as unknown[])[0]).toBe(clonedCyclic)

  const left: Record<string, unknown> = {}
  const right: Record<string, unknown> = {}
  left.other = right
  right.other = left
  const clonedLeft = cloneValue(left)
  expect(clonedLeft).not.toBe(left)
  expect(clonedLeft.other).not.toBe(right)
  expect((clonedLeft.other as Record<string, unknown>).other).toBe(clonedLeft)
})

test('matches structuredClone for sparse arrays and arrays with extra properties', () => {
  const sparse = new Array(3)
  sparse[1] = 2
  const clonedSparse = cloneValue(sparse)
  const nativeSparse = structuredClone(sparse)
  expect(clonedSparse).toEqual(nativeSparse)
  expect(clonedSparse.length).toBe(3)
  expect(Object.hasOwn(clonedSparse, 0)).toBe(false)
  expect(Object.hasOwn(clonedSparse, 2)).toBe(false)
  expect(clonedSparse[1]).toBe(2)

  const extra = Object.assign([1, 2], { meta: { ok: true } })
  const clonedExtra = cloneValue(extra)
  const nativeExtra = structuredClone(extra)
  expect(clonedExtra).toEqual(nativeExtra)
  expect((clonedExtra as unknown as { meta: unknown }).meta).toEqual({ ok: true })
  expect(Reflect.ownKeys(clonedExtra)).toEqual(Reflect.ownKeys(nativeExtra))

  const holeAndExtra = new Array(2)
  holeAndExtra[1] = 1
  Object.assign(holeAndExtra, { tag: 'x' })
  const clonedHoleAndExtra = cloneValue(holeAndExtra)
  expect(clonedHoleAndExtra).toEqual(structuredClone(holeAndExtra))
  expect(Reflect.ownKeys(clonedHoleAndExtra)).toEqual(Reflect.ownKeys(structuredClone(holeAndExtra)))

  const hiddenIndex = [1, 2]
  Object.defineProperty(hiddenIndex, '0', {
    value: 1,
    writable: true,
    configurable: true,
    enumerable: false,
  })
  const clonedHiddenIndex = cloneValue(hiddenIndex)
  const nativeHiddenIndex = structuredClone(hiddenIndex)
  expect(Reflect.ownKeys(clonedHiddenIndex)).toEqual(Reflect.ownKeys(nativeHiddenIndex))
  expect(Object.hasOwn(clonedHiddenIndex, 0)).toBe(Object.hasOwn(nativeHiddenIndex, 0))
  expect(clonedHiddenIndex).toEqual(nativeHiddenIndex)

  class SubArray extends Array<unknown> {}
  const subArray = new SubArray()
  subArray.push(1, 2)
  const clonedSubArray = cloneValue(subArray)
  expect(Array.isArray(clonedSubArray)).toBe(true)
  expect(Object.getPrototypeOf(clonedSubArray)).toBe(Object.getPrototypeOf(structuredClone(subArray)))
  expect(clonedSubArray).toEqual(structuredClone(subArray))
})

test('ignores symbol and non-enumerable properties like structuredClone', () => {
  const input: Record<PropertyKey, unknown> = { a: 1 }
  input[Symbol('ignored')] = 2
  Object.defineProperty(input, 'hidden', { value: 3, enumerable: false })
  const cloned = cloneValue(input)
  expect(cloned).toEqual(structuredClone(input))
  expect(Object.keys(cloned)).toEqual(['a'])
  expect(Object.getOwnPropertySymbols(cloned)).toEqual([])
  expect(Object.hasOwn(cloned, 'hidden')).toBe(false)

  const denseArray: unknown[] = [1, 2]
  ;(denseArray as unknown as Record<PropertyKey, unknown>)[Symbol('ignored')] = 3
  Object.defineProperty(denseArray, 'hidden', { value: 4, enumerable: false })
  const clonedArray = cloneValue(denseArray)
  expect(clonedArray).toEqual(structuredClone(denseArray))
  expect(Reflect.ownKeys(clonedArray)).toEqual(Reflect.ownKeys(structuredClone(denseArray)))
})

test('falls back to structuredClone for dates, regexps, collections, buffers and boxed primitives', () => {
  const values: unknown[] = [
    new Date(1700000000000),
    /ab+/gi,
    new Map<string, unknown>([
      ['a', 1],
      ['nested', { value: 2 }],
    ]),
    new Set([1, 2, 3]),
    new Uint8Array([1, 2, 255]),
    new Float64Array([1.5, -0, NaN]),
    new DataView(new Uint8Array([1, 2, 3, 4]).buffer),
    new ArrayBuffer(4),
    new Error('fixture error'),
    new Number(3),
    new String('boxed'),
    new Boolean(false),
  ]
  for (const value of values) {
    const expected = structuredClone(value)
    const cloned = cloneValue(value)
    expect(cloned, Object.prototype.toString.call(value)).toEqual(expected)
    expect(cloned).not.toBe(value)
    if (value instanceof Error) {
      expect(cloned).toBeInstanceOf(Error)
      expect((cloned as Error).message).toBe('fixture error')
    }
    if (value instanceof Uint8Array) {
      expect(cloned).toBeInstanceOf(Uint8Array)
      expect((cloned as Uint8Array).buffer).not.toBe(value.buffer)
    }
    if (value instanceof ArrayBuffer) {
      expect(cloned).toBeInstanceOf(ArrayBuffer)
      expect(cloned).not.toBe(value)
    }
  }
  const nestedUnsupported = {
    a: [{ date: new Date(5), regex: /x/ }],
    b: { map: new Map([['key', 1]]) },
  }
  expect(cloneValue(nestedUnsupported)).toEqual(structuredClone(nestedUnsupported))

  const graphWithUnsupported: Record<string, unknown> = { when: new Date(123), flag: true }
  graphWithUnsupported.self = graphWithUnsupported
  const clonedUnsupportedGraph = cloneValue(graphWithUnsupported)
  expect(clonedUnsupportedGraph).toEqual(structuredClone(graphWithUnsupported))
  expect(clonedUnsupportedGraph.self).toBe(clonedUnsupportedGraph)
})

test('matches structuredClone for class instances, null prototypes and inherited properties', () => {
  class FixtureClass {
    value = 1
    method() {
      return this.value
    }
  }
  const classInstance = new FixtureClass()
  const clonedClass = cloneValue(classInstance)
  expect(clonedClass).toEqual(structuredClone(classInstance))
  expect(Object.getPrototypeOf(clonedClass)).toBe(Object.getPrototypeOf(structuredClone(classInstance)))
  expect((clonedClass as FixtureClass).method).toBeUndefined()

  const nullPrototype = Object.assign(Object.create(null), { a: 1, b: [2] })
  const clonedNullPrototype = cloneValue(nullPrototype)
  expect(clonedNullPrototype).toEqual(structuredClone(nullPrototype))
  expect(Object.getPrototypeOf(clonedNullPrototype)).toBe(Object.getPrototypeOf(structuredClone(nullPrototype)))

  const inherited = Object.assign(Object.create({ inherited: 9 }), { own: 2 })
  const clonedInherited = cloneValue(inherited)
  expect(clonedInherited).toEqual(structuredClone(inherited))
  expect(Object.getPrototypeOf(clonedInherited)).toBe(Object.getPrototypeOf(structuredClone(inherited)))
  expect('inherited' in clonedInherited).toBe(false)
})

test('matches structuredClone throw behavior for functions, symbols and arguments objects', () => {
  const fn = () => 1
  const symbol = Symbol('cannot clone')
  expectSameCloneError(fn)
  expectSameCloneError(symbol)
  expectSameCloneError({ nested: [fn] })
  expectSameCloneError({ nested: { value: symbol } })
  expectSameCloneError({ date: new Date(), method: fn })
  function collectArguments(..._values: unknown[]) {
    return arguments
  }
  const args = collectArguments(1, 2)
  expectSameCloneError(args)

  const ignoredSymbolKey: Record<PropertyKey, unknown> = { ok: 1 }
  Object.defineProperty(ignoredSymbolKey, Symbol('fn'), { value: fn, enumerable: true })
  expect(cloneValue(ignoredSymbolKey)).toEqual(structuredClone(ignoredSymbolKey))
  const ignoredNonEnumerable: Record<string, unknown> = {}
  Object.defineProperty(ignoredNonEnumerable, 'hidden', { value: fn, enumerable: false })
  expect(cloneValue(ignoredNonEnumerable)).toEqual(structuredClone(ignoredNonEnumerable))

  const throwingGetter = {
    get value(): number {
      throw new RangeError('getter failed')
    },
  }
  expect(() => cloneValue(throwingGetter)).toThrow(RangeError)
  expect(() => structuredClone(throwingGetter)).toThrow(RangeError)
})

test('preserves getters, property order, undefined values and __proto__ keys', () => {
  const makeInput = () => {
    let calls = 0
    const input = {
      2: 'two',
      1: 'one',
      x: 1,
      get computed() {
        calls++
        return { value: 2 }
      },
      plain: undefined,
    }
    return { input, getCalls: () => calls }
  }
  const native = makeInput()
  const expected = structuredClone(native.input)
  const source = makeInput()
  const cloned = cloneValue(source.input) as Record<string, unknown>
  expect(source.getCalls()).toBe(1)
  expect(native.getCalls()).toBe(1)
  expect(cloned).toEqual(expected)
  expect(Object.keys(cloned)).toEqual(Object.keys(expected))
  const descriptor = Object.getOwnPropertyDescriptor(cloned, 'computed')
  expect(descriptor).toEqual({
    value: { value: 2 },
    writable: true,
    enumerable: true,
    configurable: true,
  })
  expect(Object.hasOwn(cloned, 'plain')).toBe(true)
  expect(cloned.plain).toBeUndefined()

  const hiddenGetter = {}
  Object.defineProperty(hiddenGetter, 'hidden', {
    enumerable: false,
    get() {
      throw new Error('must not be invoked')
    },
  })
  expect(cloneValue(hiddenGetter)).toEqual({})

  const parsed = JSON.parse('{"2":"two","1":"one","x":1,"__proto__":{"safe":true},"0":"zero"}')
  const clonedParsed = cloneValue(parsed)
  const nativeParsed = structuredClone(parsed)
  expect(clonedParsed).toEqual(nativeParsed)
  expect(Object.keys(clonedParsed)).toEqual(Object.keys(nativeParsed))
  expect(Object.hasOwn(clonedParsed, '__proto__')).toBe(true)
  expect(Object.getPrototypeOf(clonedParsed)).toBe(Object.getPrototypeOf(nativeParsed))
  expect((clonedParsed as Record<string, unknown>)['__proto__']).toEqual({ safe: true })

  const frozen = Object.freeze({ a: Object.freeze([1, 2]) })
  const clonedFrozen = cloneValue(frozen)
  expect(clonedFrozen).toEqual(structuredClone(frozen))
  expect(Object.isFrozen(clonedFrozen)).toBe(false)
  expect(Object.isFrozen(clonedFrozen.a)).toBe(false)
})

test('resolves Immer drafts before cloning and preserves nested draft errors', () => {
  const base = { a: 1, nested: { b: [1, 2] }, shared: { value: 1 } }
  let clonedFromDraft: { a: number; nested: { b: number[] }; shared: { value: number } } | undefined
  const produced = produceDraft(base, (draft) => {
    draft.a = 2
    draft.nested.b.push(3)
    clonedFromDraft = cloneValue(draft)
    expect(isDraft(clonedFromDraft)).toBe(false)
    expect(clonedFromDraft).toEqual({ a: 2, nested: { b: [1, 2, 3] }, shared: { value: 1 } })
    clonedFromDraft!.nested.b.push(4)
    expect(draft.nested.b).toEqual([1, 2, 3])
  })
  expect(produced).toEqual({ a: 2, nested: { b: [1, 2, 3] }, shared: { value: 1 } })
  expect(clonedFromDraft).toEqual({ a: 2, nested: { b: [1, 2, 3, 4] }, shared: { value: 1 } })

  produceDraft(base, (draft) => {
    expectSameCloneError({ wrapped: draft })
  })
})

test('round-trips a realistic DesignDocument identically to structuredClone', () => {
  const doc = blank('Roundtrip')
  const kinds = ['rectangle', 'text', 'frame', 'vector', 'ellipse'] as const
  for (let i = 0; i < 100; i++) {
    const kind = kinds[i % kinds.length]
    const n = node(kind, (i % 10) * 80, Math.floor(i / 10) * 80)
    n.name = `Layer ${i}`
    n.fills = [paint('#818cf8'), paint('#f5b8dc', 'linear')]
    n.strokes = [stroke('#303344', 2)]
    n.effects = [effect('shadow'), effect('blur')]
    if (kind === 'text') {
      n.textStyle = {
        ...defaultTextStyle(),
        fallbacks: ['Inter', 'sans-serif'],
        features: ['-liga', 'kern'],
        variations: [{ tag: 'wdth', value: 100 }],
      }
      n.text = `Realistic text layer ${i}`
      n.textRuns = [{ start: 0, end: 8, weight: 700, color: '#111827' }]
    }
    doc.nodes[n.id] = n
    doc.pages[0].children.push(n.id)
  }
  const expected = structuredClone(doc)
  const actual = cloneValue(doc)
  expect(actual).toEqual(expected)
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected))
  expect(actual).not.toBe(doc)
  expect(actual.nodes).not.toBe(doc.nodes)
  for (const id of Object.keys(doc.nodes)) {
    expect(actual.nodes[id]).not.toBe(doc.nodes[id])
  }
  actual.nodes[doc.pages[0].children[0]].opacity = 0.5
  expect(doc.nodes[doc.pages[0].children[0]].opacity).toBe(1)
})
