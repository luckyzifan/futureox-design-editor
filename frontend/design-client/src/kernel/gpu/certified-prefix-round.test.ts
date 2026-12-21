import { expect, test } from 'vitest'
import shader from './certified-prefix.wgsl?raw'
import { mask128, roundFraction, words128 } from '../../../scripts/exact-prefix-division-vectors'

const wrap128 = (value: bigint) => value & mask128
const high = (value: bigint) => value === 0n ? -1 : value.toString(2).length - 1

function productionFunction(name: string) {
  const start = shader.indexOf(`fn ${name}(`)
  if (start < 0) throw Error(`Missing production function ${name}`)
  const open = shader.indexOf('{', start)
  let close = open + 1, depth = 1
  for (; depth && close < shader.length; close++) {
    if (shader[close] === '{') depth++
    else if (shader[close] === '}') depth--
  }
  if (depth) throw Error(`Unclosed production function ${name}`)
  const signature = shader.slice(start, open)
  const params = signature.slice(signature.indexOf('(') + 1, signature.indexOf(')'))
    .split(',').map(argument => argument.split(':')[0].trim()).join(',')
  let body = shader.slice(open + 1, close - 1)
    .replace(/\bvar\b/g, 'let')
    .replace(/\b(0x[0-9a-fA-F]+|\d+)u\b/gi, '$1')
    .replace(/:\s*(?:PrefixInt|u32|i32|f32|bool)\b/g, '')
    .replace(/\b(\w+)\.([xyzw])\b/g, (_match, value, axis) => `__word(${value},${'xyzw'.indexOf(axis)})`)
    .replace(/amount\/32\b/g, 'Math.floor(amount/32)')
    .replace(/guard\/32\b/g, 'Math.floor(guard/32)')
    .replace(/>>/g, '>>>')
    .replace(/mantissa=__word\(value,0\)<<u32\(-shift\);/g, 'mantissa=__shl(__word(value,0),u32(-shift));')
    .replace(/mantissa=__word\(value,(\d)\)>>>(rest);/g, 'mantissa=__word(value,$1)>>>rest;')
    .replace(/mantissa=mantissa\|\(__word\(value,(\d)\)<<\(32-rest\)\);/g, 'mantissa=(mantissa|__shl(__word(value,$1),(32-rest)))>>>0;')
    .replace(/\(1<<bit\)/g, '__shl(1,bit)')
    .replace(/\(guardValue&\(1<<bit\)\)/g, '(guardValue&__shl(1,bit))')
    .replace(/raw<<23/g, '__shl(raw,23)')
    .replace(/mantissa=mantissa\+1;/g, 'mantissa=(mantissa+1)>>>0;')
  return `function ${name}(${params}){${body}}`
}

function helpers() {
  const names = ['prefixRoundDyadic']
  const functions = names.map(productionFunction).join('\n')
  const bindings = {
    PrefixInt: (...words: number[]) => words.reduce((value, word, index) => value | (BigInt(word >>> 0) << BigInt(index * 32)), 0n),
    __word: (value: bigint, index: number) => Number((value >> BigInt(index * 32)) & 0xffffffffn),
    bsHigh: (value: number) => 31 - Math.clz32(value),
    u32: (value: number) => value >>> 0,
    i32: (value: number) => value | 0,
    max: Math.max,
    all: (value: boolean) => value,
    select: (a: number, b: number, condition: boolean) => condition ? b : a,
    __shl: (a: number, b: number) => (a << (b & 31)) >>> 0,
  }
  return new Function(...Object.keys(bindings), `${functions};return {${names.join(',')}}`)(...Object.values(bindings))
}

const production = helpers()
const cases: bigint[] = []
const add = (value: bigint) => { cases.push(wrap128(value)) }
for (const bit of [0, 1, 2, 23, 24, 31, 32, 63, 64, 95, 96, 125, 126, 127]) {
  const one = 1n << BigInt(bit)
  for (const delta of [-1n, 0n, 1n]) {
    add(one + delta); add(-one + delta)
    add((one + delta) * 3n); add(-(one + delta) * 3n)
  }
}
let state = 0x9e3779b97f4a7c15n
const next = () => {
  state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)
  return state
}
for (let i = 0; i < 256; i++) {
  const bits = BigInt(1 + Number(next() % 127n))
  const magnitude = ((1n << bits) - 1n) ^ (next() & ((1n << bits) - 1n))
  add(i % 2 ? magnitude : -magnitude)
}

test('unrolled production prefixRoundDyadic matches independent exact RNE', () => {
  let checked = 0
  for (const input of cases) {
    const signed = input >= (1n << 127n) ? input - (1n << 128n) : input
    for (const quantum of [-149, -126, -100, -64, -24, -23, -1, 0, 1, 23, 24, 103, 104]) {
      const actual = production.prefixRoundDyadic(input, quantum) >>> 0
      const expected = roundFraction(signed, 1n, quantum)
      expect(actual, `input=${input.toString(16)} quantum=${quantum}`).toBe(expected)
      checked++
    }
  }
  expect(checked).toBeGreaterThan(5000)
  expect([...words128(1n)]).toEqual([1, 0, 0, 0])
  expect(high(0n)).toBe(-1)
})
