import { expect, test } from 'vitest'
import shader from './prefix-int256.wgsl?raw'
import { divisionCases } from '../../../scripts/exact-prefix-division-vectors'

const mask256 = (1n << 256n) - 1n
const wrap256 = (value: bigint) => value & mask256

function extractFunction(source: string, name: string, patch?: (body: string) => string) {
  const start = source.indexOf(`fn ${name}(`)
  if (start < 0) throw Error(`Missing production function ${name}`)
  const open = source.indexOf('{', start)
  let close = open + 1, depth = 1
  for (; depth && close < source.length; close++) {
    if (source[close] === '{') depth++
    else if (source[close] === '}') depth--
  }
  if (depth) throw Error(`Unclosed production function ${name}`)
  const signature = source.slice(start, open)
  const params = signature.slice(signature.indexOf('(') + 1, signature.indexOf(')'))
    .split(',').map(argument => argument.split(':')[0].trim()).filter(Boolean).join(',')
  let body = source.slice(open + 1, close - 1)
  if (patch) body = patch(body)
  body = body
    .replace(/\bvar\b/g, 'let')
    .replace(/\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)u\b/g, '$1')
    .replace(/vec2<u32>/g, 'vec2u')
    .replace(/:\s*[A-Za-z_][A-Za-z0-9_<>]*/g, '')
    .replace(/\b([A-Za-z_]\w*)\s*\[([^\]]+)\]/g, '__word($1,$2)')
  return `function ${name}(${params}){${body}}`
}

interface RoundHelpers { wide_round(input: bigint, divisorBase: bigint, quantum: number): number[] }
type Patch = { estimate?: boolean; decline?: boolean; instrument?: boolean }

function helpers(mode: Patch = {}): RoundHelpers {
  let roundPatch: ((body: string) => string) | undefined
  if (mode.estimate || mode.decline || mode.instrument) {
    roundPatch = body => {
      if (mode.estimate) {
        body = body.replace(/let estimate:f32=[\s\S]*?;/, 'let estimate:f32=globalThis.__forcedEstimate;')
      }
      if (mode.decline) body = body.replace('if(estimate>=0.0&&estimate<=16777216.0){', 'if(false&&estimate>=0.0&&estimate<=16777216.0){')
      if (mode.instrument) body = body.replace('mantissa=candidate;fastAccepted=true;', 'mantissa=candidate;fastAccepted=true;globalThis.__wideRoundHits=(globalThis.__wideRoundHits||0)+1;')
      return body
    }
  }
  const names = ['wide_scaled_float', 'wide_scale_pow2_words', 'wide_round']
  const functions = names.map(name => name === 'wide_round'
    ? extractFunction(shader, name, roundPatch)
    : extractFunction(shader, name)).join('\n')
  const high = (value: bigint) => { const v = wrap256(value); return v === 0n ? -1 : v.toString(2).length - 1 }
  const bindings = {
    __word: (value: bigint, index: number) => Number((wrap256(value) >> BigInt((index >>> 0) * 32)) & 0xffffffffn),
    wide_add: (a: bigint, b: bigint) => wrap256(a + b),
    wide_sub: (a: bigint, b: bigint) => wrap256(a - b),
    wide_neg: (a: bigint) => wrap256(-a),
    wide_shl: (a: bigint, shift: number) => shift >= 256 ? 0n : wrap256(a << BigInt(shift >>> 0)),
    wide_mul_u32: (a: bigint, k: number) => wrap256(a * BigInt(k >>> 0)),
    wide_compare: (a: bigint, b: bigint) => { const x = wrap256(a), y = wrap256(b); return x < y ? -1 : x > y ? 1 : 0 },
    wide_high: high,
    vec2u: (a: number, b = a) => [a >>> 0, b >>> 0],
    f32: Math.fround,
    u32: (value: number) => Math.trunc(Number(value)) >>> 0,
    i32: (value: number) => Number(value) | 0,
    min: Math.min,
    max: Math.max,
    select: (a: unknown, b: unknown, condition: boolean) => condition ? b : a,
  }
  return new Function(...Object.keys(bindings), `${functions};return {wide_round};`)(...Object.values(bindings))
}

const candidate = helpers({ instrument: true })
const fallback = helpers({ decline: true })
const forced = helpers({ estimate: true })

function analyzeWideRound(input: bigint, divisorBase: bigint, quantum: number) {
  const denominator = wrap256(divisorBase)
  const denominatorHigh = denominator === 0n ? -1 : denominator.toString(2).length - 1
  if (denominatorHigh < 0 || denominatorHigh > 183 || quantum < -149 || quantum > 104) {
    return { result: [0, 0], quotient: undefined as number | undefined }
  }
  const wrapped = wrap256(input)
  if (wrapped === 0n) return { result: [0, 1], quotient: undefined as number | undefined }
  const sign = (wrapped & (1n << 255n)) !== 0n ? 0x80000000 : 0
  const magnitude = sign ? wrap256(-wrapped) : wrapped
  const numeratorHigh = magnitude.toString(2).length - 1
  let power = numeratorHigh - denominatorHigh
  if (power >= 0) {
    if (magnitude < wrap256(denominator << BigInt(power))) power--
  } else if (wrap256(magnitude << BigInt(-power)) < denominator) power--
  let exponent = power + quantum
  if (exponent >= 128) return { result: [(sign | 0x7f800000) >>> 0, 1], quotient: undefined as number | undefined }
  const unit = Math.max(exponent - 23, -149)
  const shift = unit - quantum
  if (shift >= 256 || shift <= -256 || numeratorHigh + Math.max(0, -shift) > 253 || denominatorHigh + Math.max(0, shift) + 23 > 253) {
    return { result: [0, 0], quotient: undefined as number | undefined }
  }
  let remainder = magnitude, divisor = denominator
  if (shift < 0) remainder = wrap256(magnitude << BigInt(-shift))
  else divisor = wrap256(denominator << BigInt(shift))
  const quotient = remainder / divisor
  const residual = remainder % divisor
  const twice = residual * 2n
  let mantissa = quotient
  if (twice > divisor || (twice === divisor && (mantissa & 1n) !== 0n)) mantissa++
  if (mantissa >= 0x1000000n) { mantissa >>= 1n; exponent++ }
  if (exponent >= 128) return { result: [(sign | 0x7f800000) >>> 0, 1], quotient: Number(quotient) }
  let raw = 0
  if (exponent >= -126) raw = exponent + 127
  if (raw === 0 && mantissa >= 0x800000n) raw = 1
  const bits = Number(BigInt(sign) | (BigInt(raw) << 23n) | (mantissa & 0x7fffffn)) >>> 0
  return { result: [bits, 1], quotient: Number(quotient) }
}

function* wideRoundCases() {
  for (const item of divisionCases()) {
    yield { numerator: item.numerator, denominator: item.denominator, quantum: item.quantum }
  }
  let state = 0x9e3779b97f4a7c15n
  const next = () => {
    state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n)
    return state
  }
  const randomBits = (bits: number) => {
    let value = 0n
    for (let at = 0; at < bits; at += 64) {
      const chunk = next()
      value = (value << 64n) | chunk
    }
    return value & ((1n << BigInt(bits)) - 1n)
  }
  const denominatorBits = [1, 2, 31, 32, 33, 63, 64, 65, 95, 96, 127, 128, 159, 160, 183, 184, 200]
  for (const bits of denominatorBits) {
    const base = (1n << BigInt(bits - 1)) | randomBits(bits - 1)
    for (const delta of [-1n, 0n, 1n]) {
      const denominator = base + delta
      if (denominator <= 0n) continue
      for (const quotient of [0n, 1n, 2n, 0x7fffffn, 0x800000n, 0xffffffn]) {
        for (const residual of [0n, denominator / 2n, denominator - 1n]) {
          const magnitude = denominator * quotient + residual
          for (const quantum of [-149, -126, -24, 0, 104, -150, 105]) {
            yield { numerator: magnitude, denominator, quantum }
            yield { numerator: -magnitude, denominator, quantum }
          }
        }
      }
    }
  }
  for (const magnitude of [1n, 2n, (1n << 253n) - 1n, 1n << 253n, 1n << 254n, (1n << 255n) - 1n, 1n << 255n]) {
    for (const denominator of [0n, 1n, 3n, (1n << 183n) - 1n, 1n << 183n, 1n << 184n]) {
      for (const quantum of [-150, -149, -126, -23, 0, 104, 105]) {
        yield { numerator: magnitude, denominator, quantum }
        yield { numerator: -magnitude, denominator, quantum }
      }
    }
  }
  for (let i = 0; i < 800; i++) {
    const dbits = 1 + Number(next() % 184n)
    const denominator = (1n << BigInt(dbits - 1)) | randomBits(dbits - 1)
    const nbits = Number(next() % 254n) + 1
    const magnitude = randomBits(nbits)
    const quantum = -149 + Number(next() % 254n)
    yield { numerator: i % 2 ? magnitude : -magnitude, denominator, quantum }
  }
}

test('production wide_round fast quotient matches the original 24-step division and independent oracle', () => {
  (globalThis as any).__wideRoundHits = 0
  let checked = 0
  for (const item of wideRoundCases()) {
    const expected = analyzeWideRound(item.numerator, item.denominator, item.quantum).result
    const input = wrap256(item.numerator), divisor = wrap256(item.denominator)
    expect(candidate.wide_round(input, divisor, item.quantum)).toEqual(expected)
    expect(fallback.wide_round(input, divisor, item.quantum)).toEqual(expected)
    checked++
  }
  expect(checked).toBeGreaterThan(10000)
  expect((globalThis as any).__wideRoundHits).toBeGreaterThan(1000)
})

test('forced f32 quotient proposals only commit after exact certification', () => {
  (globalThis as any).__forcedEstimate = 0
  let checked = 0
  for (const item of wideRoundCases()) {
    const analysis = analyzeWideRound(item.numerator, item.denominator, item.quantum)
    if (analysis.quotient === undefined) continue
    const input = wrap256(item.numerator), divisor = wrap256(item.denominator)
    const proposals = [0, 1, 0x7fffff, 0x800000, 0xffffff, analysis.quotient + 100]
    for (const offset of [-100, -9, -8, -1, 0, 1, 8, 9, 100]) proposals.push(analysis.quotient + offset)
    for (const estimate of [NaN, Infinity, -Infinity, -1, ...proposals]) {
      (globalThis as any).__forcedEstimate = Math.fround(estimate)
      expect(forced.wide_round(input, divisor, item.quantum)).toEqual(analysis.result)
    }
    checked++
    if (checked >= 300) break
  }
  expect(checked).toBe(300)
})

test('production fast path keeps the exact 24-step fallback reachable', () => {
  expect(shader).toContain('if(!fastAccepted){')
  expect(shader).toContain('for(var bit=23;bit>=0;bit=bit-1)')
  expect(shader).toContain('estimate>=0.0&&estimate<=16777216.0')
  expect(shader).toContain('wide_compare(residual,divisor)<0')
})
