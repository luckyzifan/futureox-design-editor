import { expect, test } from 'vitest'
import { blank, effect, node, validateDocument } from './model'
import { classifyCompiledSourceReuse, effectBlend, hasBlendedDropShadow } from './kernel/render-dependency'
import type { GpuNode } from './kernel/gpu/types'

function sampleGpuNode(effects: ReturnType<typeof effect>[]): GpuNode {
  return {
    id: 'n1',
    matrix: [1, 0, 0, 1, 0, 0],
    inverse: [1, 0, 0, 1, 0, 0],
    size: [100, 100],
    rect: { x: 0, y: 0, w: 100, h: 100 },
    opacity: 1,
    blend: 'normal',
    passthrough: false,
    clip: false,
    mask: false,
    fills: [],
    strokes: [],
    effects,
    children: [],
    fill: { rect: { x: 0, y: 0, w: 100, h: 100 }, first: 0, count: 0, rule: 'nonzero' },
  }
}

test('validateDocument admits structured mono/duotone/multitone noise and per-effect blend modes', () => {
  const doc = blank()
  doc.schemaVersion = 5
  const rect = node('rectangle', 10, 10, 80, 60)
  rect.effects = [
    { ...effect('shadow'), blend: 'multiply', radius: 6, opacity: 0.5 },
    { ...effect('inner-shadow'), blend: 'overlay', radius: 4, opacity: 0.4 },
    {
      ...effect('noise'),
      blend: 'soft-light',
      color: '#112233',
      opacity: 0.5,
      noise: {
        mode: 'duotone',
        noiseSize: 2.5,
        density: 0.75,
        secondaryColor: '#ffee88',
        secondaryOpacity: 0.8,
      },
    },
  ]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  expect(() => validateDocument(doc)).not.toThrow()

  // Schema < 5 rejects structured noise material parameters
  doc.schemaVersion = 4
  expect(() => validateDocument(doc)).toThrow(/版本 5/)
  doc.schemaVersion = 5

  // secondaryColor on mono mode is rejected
  const monoWithSecondary = structuredClone(doc)
  monoWithSecondary.nodes[rect.id].effects[2].noise!.mode = 'mono'
  expect(() => validateDocument(monoWithSecondary)).toThrow()

  // Per-effect blend on layer blur is rejected
  const blurWithBlend = structuredClone(doc)
  blurWithBlend.nodes[rect.id].effects = [{ ...effect('blur'), blend: 'screen' }]
  expect(() => validateDocument(blurWithBlend)).toThrow()
})

test('blended drop shadows mark compiled source reuse as backdrop-dependent while inner shadows remain isolated', () => {
  expect(effectBlend(effect('noise'))).toBe('soft-light')
  expect(effectBlend(effect('shadow'))).toBe('normal')

  const normalShadow = sampleGpuNode([{ ...effect('shadow'), visible: true }])
  expect(hasBlendedDropShadow(normalShadow)).toBe(false)
  expect(classifyCompiledSourceReuse(normalShadow)).toEqual({ reusable: true, reason: 'isolated' })

  const innerMultiply = sampleGpuNode([{ ...effect('inner-shadow'), visible: true, blend: 'multiply' }])
  expect(hasBlendedDropShadow(innerMultiply)).toBe(false)
  expect(classifyCompiledSourceReuse(innerMultiply)).toEqual({ reusable: true, reason: 'isolated' })

  const outerMultiply = sampleGpuNode([{ ...effect('shadow'), visible: true, blend: 'multiply' }])
  expect(hasBlendedDropShadow(outerMultiply)).toBe(true)
  expect(classifyCompiledSourceReuse(outerMultiply)).toEqual({ reusable: false, reason: 'backdrop' })
})
