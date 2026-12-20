import { expect, test } from 'vitest'
import { effect } from '../../model'
import { compositorModes, webglCompositorModes } from './compositor-modes'
import type { GpuScene } from './types'

function scene(
  kind: 'blur' | 'background-blur',
  progressive: boolean,
  visible = true,
  floatCompositing = false,
  integratedBlur?: boolean,
): GpuScene {
  const fx = effect(kind)
  fx.visible = visible
  fx.radius = 1
  if (progressive) fx.gradientBlur = { start: [0, 4], end: [32, 4], startCount: 0, endCount: 6, smooth: true }
  return { floatCompositing, integratedBlur, nodes: { lens: { blend: 'normal', fills: [], strokes: [], effects: [fx] } } } as unknown as GpuScene
}

test('progressive backdrop prepares the compositor that matches the scene precision', () => {
  expect(compositorModes(scene('background-blur', true)).has(65)).toBe(true)
  expect(compositorModes(scene('background-blur', true)).has(46)).toBe(false)
  expect(compositorModes(scene('background-blur', true)).has(66)).toBe(false)
  const analytic = compositorModes(scene('background-blur', true, true, true, false))
  expect(analytic.has(66)).toBe(true)
  expect(analytic.has(46)).toBe(false)
  expect(analytic.has(65)).toBe(false)
  const managed = compositorModes(scene('background-blur', true, true, true, true))
  expect(managed.has(46)).toBe(true)
  expect(managed.has(66)).toBe(false)
  expect(managed.has(65)).toBe(false)
  expect(compositorModes(scene('blur', true)).has(65)).toBe(true)
  expect(compositorModes(scene('blur', true, true, true, true)).has(46)).toBe(true)
  expect(compositorModes(scene('background-blur', false)).has(65)).toBe(false)
  expect(compositorModes(scene('background-blur', true, false)).has(65)).toBe(false)
})

test('GL mode selection visits an empty or single-node table just once', () => {
  for (const empty of [true, false]) for (const managed of [true, false]) {
    const input = scene('background-blur', true)
    if (empty) input.nodes = {}
    const expected = compositorModes(input)
    if (!managed) for (const m of expected) if (![61, 62, 65].includes(m)) expected.delete(m)
    if (!empty) expected.add(3)
    let passes = 0
    input.nodes = new Proxy(input.nodes, {
      ownKeys(target) { passes++; return Reflect.ownKeys(target) },
    })
    expect(webglCompositorModes(input, managed)).toEqual(expected)
    expect(passes).toBe(1)
  }
})
