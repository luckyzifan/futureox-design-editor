import { afterEach, expect, test, vi } from 'vitest'
import { svgColorParser, svgColorWithAlphaParser } from './svg-color'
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

test('pure-CPU parser resolves rgb/rgba/hsl/hsla/#rrggbbaa/transparent without Canvas2D and rejects invalid colors', () => {
  vi.stubGlobal('document', undefined)
  vi.stubGlobal('OffscreenCanvas', undefined)
  const parse = svgColorParser()
  const parseAlpha = svgColorWithAlphaParser()

  for (let i = 0; i < 1000; i++) expect(parse('rgb(255 0 0)')).toBe('#ff0000')
  expect(parse('rgb(255, 0, 0)')).toBe('#ff0000')
  expect(parse('rgb(100%, 0%, 50%)')).toBe('#ff0080')
  expect(parse('hsl(240 100% 50%)')).toBe('#0000ff')
  expect(parse('hsl(120, 100%, 50%)')).toBe('#00ff00')
  expect(parse('hsl(0.5turn 100% 50%)')).toBe('#00ffff')

  expect(parseAlpha('rgba(255, 0, 0, 0.5)')).toEqual({ color: '#ff0000', alpha: 0.5 })
  expect(parseAlpha('rgb(255 0 0 / 50%)')).toEqual({ color: '#ff0000', alpha: 0.5 })
  expect(parseAlpha('hsla(240, 100%, 50%, 0.25)')).toEqual({ color: '#0000ff', alpha: 0.25 })
  expect(parseAlpha('#ff000080')).toEqual({ color: '#ff0000', alpha: 0x80 / 255 })
  expect(parseAlpha('#0f08')).toEqual({ color: '#00ff00', alpha: 0x88 / 255 })
  expect(parseAlpha('transparent')).toEqual({ color: '#000000', alpha: 0 })
  expect(parse('transparent')).toBe('color(srgb 0 0 0 / 0)')

  for (const bad of ['invalid', 'rgb(1, 2)', 'rgb(1, 50%, 0)', 'rgba(1,2,3,NaN)', '#12345', 'hsl(10, 20)', 'rgb(1,2,3,4,5)']) {
    expect(() => parse(bad), bad).toThrow(/不支持/)
    expect(() => parseAlpha(bad), bad).toThrow(/不支持/)
  }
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
