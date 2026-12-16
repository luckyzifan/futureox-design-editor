import { expect, test } from 'vitest'
import { node, paint, stroke } from './model'
import { defaultBrush, freehandNode } from './freehand'
import { liveStretchOutline } from './freehand-stretch-preview'
import { defaultVectorBrush } from './vector-brush'
import { pathNetwork } from './path-network'
import { kernelBounds, kernelSvgPaths, stretchPreparationInput } from './kernel/picking'
import { prepareStretchOutline } from './kernel/prepare-stretch-outline'

test('brush bounds, committed SVG and repeated outline queries use the same pressure profile', () => {
  const line = node('vector', 0, 0, 140, 1)
  line.network = pathNetwork('M0 0 L140 0')
  line.fills = [paint('#167acc')]
  line.strokes = [{ ...stroke('#167acc', 12), visible: false }]
  line.vectorBrush = {
    ...defaultVectorBrush(pathNetwork('M0 0 L10 0 L10 10 L0 10 Z')),
    mode: 'stretch', width: 12,
  }
  const shape = (width: number) => {
    const n = structuredClone(line)
    n.strokes[0].widthProfile = [0, 1].map(position => ({ position, left: width, right: width }))
    const input = stretchPreparationInput(n)!
    const geometry = JSON.parse(input)
    expect(geometry.strokes[0].widthProfile).toEqual(n.strokes[0].widthProfile)
    expect(geometry).not.toHaveProperty('transform')
    expect(geometry).not.toHaveProperty('name')
    prepareStretchOutline(input)
    return { bounds: kernelBounds(n), fill: kernelSvgPaths(n)?.fill }
  }
  expect(stretchPreparationInput(node('rectangle', 0, 0, 40, 40))).toBeUndefined()
  expect(stretchPreparationInput({ ...line, vectorBrush: { ...line.vectorBrush, mode: 'scatter' } })).toBeUndefined()
  expect(() => prepareStretchOutline('{')).not.toThrow()
  const a = shape(1), b = shape(2)
  expect(a.bounds?.height).toBeCloseTo(12, 4)
  expect(b.bounds?.height).toBeCloseTo(24, 4)
  expect(a.fill).not.toEqual(b.fill)
  expect(shape(1)).toEqual(a)
})

test('sampling a curved Heist preview respects direction and leaves the authored brush unchanged', () => {
  const guide = [{ x: 0, y: 0, pressure: .25 }, { x: 60, y: 6, pressure: .5 }, { x: 120, y: 2, pressure: .75 }]
  const n = freehandNode('ink', guide, { ...defaultBrush(), style: 'heist' }, 1, 'brush', 'figma')
  const original = structuredClone(n)
  const outline = liveStretchOutline(n, 1)
  expect(outline).toMatch(/^M.+Z$/)
  expect(outline).not.toMatch(/NaN|Infinity/)
  expect(n).toEqual(original)
  n.vectorBrush!.direction = 'backward'
  expect(liveStretchOutline(n, 1)).not.toEqual(outline)
  n.vectorBrush!.mode = 'scatter'
  expect(liveStretchOutline(n, 1)).toBeUndefined()
})
