import { expect, test } from 'vitest'
import { adjacentVisualOffset } from './text-navigation'

test('mixed-direction caret scan preserves visual order across ties, duplicates and absent focus', () => {
  let state = 0xb1d1
  const random = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let run = 0; run < 500; run++) {
    const xs = Array.from({ length: 64 }, () => random(9) - 4)
    const candidates = Array.from({ length: random(130) }, () => random(64))
    const focus = random(64)
    const sorted = [...new Set([...candidates, focus])].sort((a, b) => xs[a] - xs[b] || a - b)
    const index = sorted.indexOf(focus)
    expect(adjacentVisualOffset(candidates, focus, 'ArrowLeft', i => xs[i])).toBe(sorted[index - 1] ?? focus)
    expect(adjacentVisualOffset(candidates, focus, 'ArrowRight', i => xs[i])).toBe(sorted[index + 1] ?? focus)
  }
})
