import { expect, test } from 'vitest'
import { defaultTextStyle, effect, node, paint, stroke } from './model'
import { equalValue } from './document-patch'

function referenceEqualValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const x = Object.keys(a),
    y = Object.keys(b)
  return (
    x.length === y.length &&
    x.every(
      (key) =>
        Object.hasOwn(b, key) &&
        referenceEqualValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  )
}

test('equalValue preserves primitives, NaN, signed zero and symbol/function identities', () => {
  const sameFunction = () => 1
  const sameSymbol = Symbol('same')
  const objectWithSymbolKeyA: Record<PropertyKey, unknown> = { a: 1 }
  const objectWithSymbolKeyB: Record<PropertyKey, unknown> = { a: 1 }
  objectWithSymbolKeyA[Symbol('key')] = 2
  objectWithSymbolKeyB[Symbol('key')] = 3
  const cases: [string, unknown, unknown, boolean][] = [
    ['same string', 'a', 'a', true],
    ['different string', 'a', 'b', false],
    ['same number', 1, 1, true],
    ['different number', 1, 2, false],
    ['signed zero', 0, -0, false],
    ['NaN self', NaN, NaN, true],
    ['NaN property', { x: NaN }, { x: NaN }, true],
    ['NaN property vs number', { x: NaN }, { x: 1 }, false],
    ['bigint', 123n, 123n, true],
    ['different bigint', 123n, 124n, false],
    ['null self', null, null, true],
    ['false self', false, false, true],
    ['undefined self', undefined, undefined, true],
    ['null vs undefined', null, undefined, false],
    ['zero vs empty string', 0, '', false],
    ['number vs string', 0, '0', false],
    ['same function', sameFunction, sameFunction, true],
    ['different functions', () => 1, () => 1, false],
    ['functions with equal own properties', Object.assign(() => 1, { x: 1 }), Object.assign(() => 1, { x: 1 }), false],
    ['same symbol', sameSymbol, sameSymbol, true],
    ['different symbols with same description', Symbol('same'), Symbol('same'), false],
    ['symbol key ignored', objectWithSymbolKeyA, objectWithSymbolKeyB, true],
  ]
  for (const [label, a, b, expected] of cases) {
    expect(equalValue(a, b), label).toBe(expected)
    expect(referenceEqualValue(a, b), `reference ${label}`).toBe(expected)
    expect(equalValue(b, a), `${label} reversed`).toBe(referenceEqualValue(b, a))
  }
})

test('equalValue compares arrays by own enumerable string keys like the reference', () => {
  const sparseA = new Array(2)
  sparseA[1] = 1
  const sparseB = new Array(2)
  sparseB[1] = 1
  const sparseWithUndefined = new Array(2)
  sparseWithUndefined[0] = undefined
  sparseWithUndefined[1] = 1
  const empty: unknown[] = []
  const lengthFive = new Array(5)
  const one = [1]
  const oneTrailingHole = [1]
  oneTrailingHole.length = 2
  const extraPropA = Object.assign([1, 2], { extra: 3 })
  const extraPropB = Object.assign([1, 2], { extra: 3 })
  const extraPropDifferent = Object.assign([1, 2], { extra: 4 })
  const extraPropMissing = Object.assign([1, 2], { other: 3 })
  const symbolProp: unknown[] = [1]
  ;(symbolProp as unknown as Record<PropertyKey, unknown>)[Symbol('ignored')] = 2
  const nonEnumerableProp: unknown[] = [1]
  Object.defineProperty(nonEnumerableProp, 'hidden', { value: 2, enumerable: false })
  const hiddenIndex = [1, 2]
  Object.defineProperty(hiddenIndex, '0', { value: 1, enumerable: false })
  const sparseIndexOnly = new Array(2)
  sparseIndexOnly[1] = 2
  const arrayLike = { 0: 1, 1: 2 }
  const customPrototype = Object.setPrototypeOf([1, 2], { inherited: 99 })
  const cases: [string, unknown, unknown, boolean][] = [
    ['dense equal', [1, 2, { a: 3 }], [1, 2, { a: 3 }], true],
    ['dense different value', [1, 2], [1, 3], false],
    ['dense different length', [1, 2], [1, 2, 3], false],
    ['sparse holes equal', sparseA, sparseB, true],
    ['hole vs undefined', sparseA, sparseWithUndefined, false],
    ['empty vs long sparse', empty, lengthFive, true],
    ['trailing hole ignored', one, oneTrailingHole, true],
    ['extra own property equal', extraPropA, extraPropB, true],
    ['extra own property differs', extraPropA, extraPropDifferent, false],
    ['extra own property missing', extraPropA, extraPropMissing, false],
    ['extra own property vs plain array', extraPropA, [1, 2], false],
    ['symbol property ignored', symbolProp, [1], true],
    ['non-enumerable property ignored', nonEnumerableProp, [1], true],
    ['non-enumerable index follows Object.keys', hiddenIndex, sparseIndexOnly, true],
    ['array vs object', [1, 2], arrayLike, false],
    ['array prototype ignored', customPrototype, [1, 2], true],
  ]
  for (const [label, a, b, expected] of cases) {
    expect(equalValue(a, b), label).toBe(expected)
    expect(referenceEqualValue(a, b), `reference ${label}`).toBe(expected)
    expect(equalValue(b, a), `${label} reversed`).toBe(referenceEqualValue(b, a))
  }
})

test('equalValue compares plain-like objects by own enumerable string keys and preserves quirks', () => {
  const inheritedSource = { inherited: 99 }
  const withInherited = Object.assign(Object.create(inheritedSource), { own: 'value' })
  const nullPrototype = Object.assign(Object.create(null), { a: 1, b: [2] })
  const withSymbol: Record<PropertyKey, unknown> = { a: 1 }
  withSymbol[Symbol('ignored')] = 2
  const withNonEnumerable = { a: 1 }
  Object.defineProperty(withNonEnumerable, 'hidden', { value: 2, enumerable: false })
  const nonEnumerableMatchA = { a: 1, b: 2 }
  const nonEnumerableMatchB = { b: 2, c: 3 }
  Object.defineProperty(nonEnumerableMatchB, 'a', { value: 1, enumerable: false })
  const differentDateA = Object.assign(new Date(1), { tag: 'same' })
  const differentDateB = Object.assign(new Date(2), { tag: 'same' })
  const differentDateC = Object.assign(new Date(2), { tag: 'other' })
  class PlainClass {
    value = 1
  }
  const cases: [string, unknown, unknown, boolean][] = [
    ['different key order', { a: 1, b: 2 }, { b: 2, a: 1 }, true],
    ['missing key', { a: 1, b: 2 }, { a: 1 }, false],
    ['extra key', { a: 1 }, { a: 1, b: 2 }, false],
    ['undefined property present', { a: undefined }, { a: undefined }, true],
    ['undefined property missing', { a: undefined }, {}, false],
    ['undefined vs null property', { a: undefined }, { a: null }, false],
    ['nested equal', { a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }, true],
    ['nested differs', { a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }, false],
    ['inherited property ignored', withInherited, { own: 'value' }, true],
    ['inherited property not added', withInherited, { own: 'value', inherited: 99 }, false],
    ['null prototype object', nullPrototype, { a: 1, b: [2] }, true],
    ['symbol-keyed property ignored', withSymbol, { a: 1 }, true],
    ['non-enumerable property ignored', withNonEnumerable, { a: 1 }, true],
    ['non-enumerable own key quirk forward', nonEnumerableMatchA, nonEnumerableMatchB, true],
    ['non-enumerable own key quirk reverse', nonEnumerableMatchB, nonEnumerableMatchA, false],
    ['different Dates without own keys', new Date(1), new Date(2), true],
    ['different RegExps without own keys', /a/g, /b/i, true],
    ['different maps without own keys', new Map([['a', 1]]), new Map([['b', 2]]), true],
    ['different sets without own keys', new Set([1]), new Set([2]), true],
    ['different dates with equal prop', differentDateA, differentDateB, true],
    ['different dates with different prop', differentDateA, differentDateC, false],
    ['class instances same own keys', new PlainClass(), new PlainClass(), true],
  ]
  for (const [label, a, b, expected] of cases) {
    expect(equalValue(a, b), label).toBe(expected)
    expect(referenceEqualValue(a, b), `reference ${label}`).toBe(expected)
    expect(equalValue(b, a), `${label} reversed`).toBe(referenceEqualValue(b, a))
  }
})

test('equalValue preserves getter reads, exceptions and realistic node comparisons', () => {
  let leftReads = 0
  let rightReads = 0
  const leftGetter = {
    get value() {
      leftReads++
      return { nested: 1 }
    },
  }
  const rightGetter = {
    get value() {
      rightReads++
      return { nested: 1 }
    },
  }
  expect(equalValue(leftGetter, rightGetter)).toBe(true)
  expect(leftReads).toBe(1)
  expect(rightReads).toBe(1)

  const failure = new Error('getter failed')
  const throwingGetter = {
    get value(): never {
      throw failure
    },
  }
  expect(() => equalValue(throwingGetter, { value: 1 })).toThrow(failure)
  expect(() => referenceEqualValue(throwingGetter, { value: 1 })).toThrow(failure)

  const hiddenGetter = {}
  Object.defineProperty(hiddenGetter, 'value', {
    enumerable: false,
    get() {
      throw new Error('must not run')
    },
  })
  expect(equalValue(hiddenGetter, {})).toBe(true)

  const original = node('text')
  original.fills = [paint('#111111'), paint('#222222', 'linear')]
  original.strokes = [stroke('#333333', 2)]
  original.effects = [effect('shadow'), effect('blur')]
  original.textStyle = { ...defaultTextStyle(), fallbacks: ['Inter'], features: ['kern'] }
  original.textRuns = [{ start: 0, end: 4, weight: 700, color: '#111111' }]
  const copy = structuredClone(original)
  expect(equalValue(original, copy)).toBe(true)
  copy.fills[1].stops[1].offset = 0.75
  expect(equalValue(original, copy)).toBe(false)
  expect(referenceEqualValue(original, copy)).toBe(false)
})

test('matches the reference across the cross-product of tricky values', () => {
  const sparse = new Array(2)
  sparse[1] = 1
  const extraArray = Object.assign([1], { extra: 2 })
  const extraArrayOther = Object.assign([1], { extra: 3 })
  const nonEnumerable = { a: 1 }
  Object.defineProperty(nonEnumerable, 'hidden', { value: 2, enumerable: false })
  const inherited = Object.assign(Object.create({ inherited: 1 }), { own: 2 })
  const nullPrototype = Object.assign(Object.create(null), { own: 2 })
  const nested = { a: [1, { b: undefined, c: NaN }], d: { e: -0 } }
  const sameFunction = () => 1
  const values: unknown[] = [
    undefined,
    null,
    false,
    0,
    -0,
    NaN,
    1,
    '1',
    'text',
    1n,
    sameFunction,
    () => 1,
    Symbol.for('shared'),
    Symbol('shared'),
    [],
    new Array(2),
    sparse,
    [undefined, 1],
    [1],
    extraArray,
    extraArrayOther,
    { a: 1 },
    { a: 1, b: 2 },
    { b: 2, a: 1 },
    { a: undefined },
    { a: NaN },
    nested,
    structuredClone(nested),
    nonEnumerable,
    inherited,
    nullPrototype,
    new Date(1),
    new Date(2),
    /a/g,
    new Map(),
    new Set(),
  ]
  for (let i = 0; i < values.length; i++) {
    for (let j = 0; j < values.length; j++) {
      const a = values[i],
        b = values[j]
      const expected = referenceEqualValue(a, b)
      expect(equalValue(a, b), `values[${i}] vs values[${j}]`).toBe(expected)
    }
  }
})
