import { expect, test } from 'vitest'
import { authoredContours, contours } from './geometry'
import { node } from './model'

test('rounded rectangles expose their authored contour instead of the crisp box', () => {
  const rounded = node('rectangle', 0, 0, 120, 80)
  rounded.radii = [24, 24, 24, 24]
  const outline = authoredContours(rounded)
  expect(outline).toHaveLength(1)
  expect(outline[0].length).toBeGreaterThan(8)
  // The rounded corner pulls sampled points off the sharp box corners.
  expect(outline[0].some(point => point.x > 0 && point.y > 0 && point.x < 120 && point.y < 80)).toBe(true)

  const square = node('rectangle', 0, 0, 120, 80)
  const squareOutline = authoredContours(square)
  expect(squareOutline[0]).toEqual(contours(square)[0])
})

test('boolean networks expose every authored filled walk', () => {
  const shape = node('vector', 0, 0, 100, 60)
  shape.booleanOperation = 'union'
  const ids = ['a', 'b', 'c', 'd'].map(id => ({ id, x: { a: 0, b: 100, c: 100, d: 0 }[id]!, y: { a: 0, b: 0, c: 60, d: 60 }[id]! }))
  shape.network = {
    vertices: ids,
    edges: [
      { id: 'ab', from: 'a', to: 'b' },
      { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd' },
      { id: 'da', from: 'd', to: 'a' },
    ],
    fillRule: 'evenodd',
  }
  const outline = authoredContours(shape)
  expect(outline).toHaveLength(1)
  expect(outline[0].map(point => [point.x, point.y])).toEqual([[0, 0], [100, 0], [100, 60], [0, 60]])
})
