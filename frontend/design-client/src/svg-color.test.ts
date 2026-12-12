import { afterEach, expect, test, vi } from 'vitest'
import { svgColorParser } from './svg-color'
import { importSvg } from './import-svg'
import { validateDocument } from './model'

afterEach(() => vi.unstubAllGlobals())

test('opaque hex parsing is CPU-only, exact and import-local', () => {
  const createElement = vi.fn(() => { throw new Error('Canvas must not be requested') })
  vi.stubGlobal('document', { createElement })
  const parse = svgColorParser()
  for (let i = 0; i < 10000; i++) expect(parse('#AbC')).toBe('#aabbcc')
  expect(parse('  #abcdef ')).toBe('#abcdef')
  expect(createElement).not.toHaveBeenCalled()
})

test('fallback creates one context and normalizes each unique color once; invalid colors cannot reuse a previous value', () => {
  let assignments = 0, value = '#000000'
  // Deliberate Canvas host double: verifies cache and sentinel control flow,
  // not browser CSS color parsing or pixel fidelity.
  const context = {
    get fillStyle() { return value },
    set fillStyle(input: string) {
      assignments++
      if (/^#[\da-f]{6}$/i.test(input)) value = input.toLowerCase()
      if (input === 'rgb(255 0 0)') value = '#ff0000'
      if (input === 'hsl(240 100% 50%)') value = '#0000ff'
      if (input === 'transparent') value = 'rgba(0, 0, 0, 0)'
    },
  }
  const getContext = vi.fn(() => context), createElement = vi.fn(() => ({ getContext }))
  vi.stubGlobal('document', { createElement })
  const parse = svgColorParser()
  for (let i = 0; i < 1000; i++) expect(parse('rgb(255 0 0)')).toBe('#ff0000')
  expect(assignments).toBe(4)
  expect(parse('hsl(240 100% 50%)')).toBe('#0000ff')
  expect(assignments).toBe(8)
  expect(() => parse('invalid')).toThrow(/不支持/)
  expect(() => parse('transparent')).toThrow(/fill-opacity/)
  expect(createElement).toHaveBeenCalledTimes(1)
  expect(getContext).toHaveBeenCalledTimes(1)
  expect(svgColorParser()('rgb(255 0 0)')).toBe('#ff0000')
  expect(createElement).toHaveBeenCalledTimes(2)
})

test('a DOM-free SVG import preserves a rectangular clip and an editable named-color curve', () => {
  vi.stubGlobal('DOMParser', undefined)
  vi.stubGlobal('document', undefined)
  vi.stubGlobal('OffscreenCanvas', undefined)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
    <defs><clipPath id="coverage"><rect x="8" width="112" height="128"/></clipPath></defs>
    <g clip-path="url(#coverage)">
      <path fill=" White " d="M0 0H128V128H0Z"/>
      <path id="editable" fill="BLACK" d="M-30 45C0 10 45 10 80 70C116 120 10 135 -30 80Z"/>
    </g>
  </svg>`
  const doc = validateDocument(importSvg(svg).document)
  const nodes = Object.values(doc.nodes)
  const mask = nodes.find(node => node.mask)
  expect(mask?.maskType).toBe('alpha')
  expect(mask?.children.map(id => doc.nodes[id].width)).toEqual([112])
  const curve = nodes.find(node => node.name === 'editable')
  expect(curve?.kind).toBe('vector')
  expect(curve?.network?.edges.some(edge => edge.c1 && edge.c2)).toBe(true)
  expect(curve?.fills[0].color).toBe('#000000')
  expect(() => importSvg(svg.replaceAll('clipPath', 'mask'))).toThrow(/clipPath 定义/)
})
