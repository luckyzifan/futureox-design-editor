import { expect, test } from 'vitest'
import { inferPins } from './layout-constraints'
import { node } from './model'

test('#5872 centered Auto-Pin is fixed/unpinned scale rather than proportional center mapping', () => {
  const parent = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 130, 85, 40, 30)
  const pins = inferPins(parent, { x: 0, y: 0, width: 300, height: 200 }, { x: 130, y: 85, width: 40, height: 30 })
  expect(pins).toMatchObject({ horizontal: 'scale', vertical: 'scale', referenceWidth: 300, referenceHeight: 200 })
  // Non-centered axes still pin to their authored edges.
  const corner = inferPins(parent, { x: 0, y: 0, width: 300, height: 200 }, { x: 246, y: 137, width: 40, height: 30 })
  expect(corner).toMatchObject({ horizontal: 'end', vertical: 'end' })
  expect(child.width).toBe(40)
})
