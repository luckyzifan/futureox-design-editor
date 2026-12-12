import { expect, test } from 'vitest'
import { node } from './model'
import { sharedStyleValue } from './shared-style-value'

test('text shared style capture keeps the source font size', () => {
  const n = node('text', 0, 0, 120, 40)
  n.fontSize = 42
  const value = sharedStyleValue('text', n) as { fontSize?: number }
  expect(value.fontSize).toBe(42)
  expect(sharedStyleValue('paint', n)).toBe(n.fills)
})