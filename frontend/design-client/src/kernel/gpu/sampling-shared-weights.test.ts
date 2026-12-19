import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import { expect } from 'vitest'

const wgsl = readFileSync(new URL('../../../../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl', import.meta.url), 'utf8')
const glsl = readFileSync(new URL('./sampling.glsl', import.meta.url), 'utf8')

function body(source: string, name: string) {
  const start = source.indexOf(`fn ${name}(`)
  if (start < 0) throw new Error(`Missing ${name}`)
  if (name === 'bsBilinearChannelAlpha') {
    const marker = source.indexOf('fn bsBilinearChannelAlpha(', start)
    return source.slice(marker, source.indexOf('\n}', marker) + 2)
  }
  const next = source.indexOf('\nfn ', source.indexOf('{', start) + 1)
  return source.slice(start, next < 0 ? undefined : next)
}

function glslBody(source: string, name: string) {
  const start = source.indexOf(` ${name}(`)
  if (start < 0) throw new Error(`Missing ${name}`)
  const open = source.indexOf('{', start)
  let depth = 1, end = open + 1
  while (end < source.length && depth) {
    if (source[end] === '{') depth++
    else if (source[end] === '}') depth--
    end++
  }
  return source.slice(start, end)
}

const count = (text: string, pattern: RegExp) => (text.match(pattern) || []).length

test('WGSL and GLSL bilinear channel paths share one dyadic decomposition and weight table', () => {
  const wgslAlpha = body(wgsl, 'bsBilinearChannelAlpha')
  expect(count(wgslAlpha, /bsFraction\(/g)).toBe(2)
  expect(count(wgslAlpha, /bsBilinearWithWeights\(/g)).toBe(2)
  expect(count(wgslAlpha, /\bbsBilinear\(/g)).toBe(0)
  expect(count(wgslAlpha, /bsMultiply\(/g)).toBe(4)

  const glslFour = glslBody(glsl, 'bsBilinear4')
  expect(count(glslFour, /bsFraction\(/g)).toBe(2)
  expect(count(glslFour, /bsBilinearWithWeights\(/g)).toBe(4)
  expect(count(glslFour, /\bbsBilinear\(/g)).toBe(0)
  expect(count(glslFour, /bsMultiply\(/g)).toBe(4)
  expect(glsl).toContain('float bsBilinearWithWeights(')

  const glslAlpha = glslBody(glsl, 'bsBilinearChannelAlpha')
  expect(count(glslAlpha, /bsFraction\(/g)).toBe(2)
  expect(count(glslAlpha, /bsBilinearWithWeights\(/g)).toBe(2)
  expect(count(glslAlpha, /\bbsBilinear\(/g)).toBe(0)
  expect(count(glslAlpha, /bsMultiply\(/g)).toBe(4)
})
