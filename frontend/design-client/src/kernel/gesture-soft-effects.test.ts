import { expect, test } from 'vitest'
import { hasEligibleGestureSoftEffect } from './gesture-soft-effects'
import type { GpuNode, GpuScene } from './gpu/types'

function gpuNode(
  id: string,
  rect: { x: number; y: number; w: number; h: number },
  effects: Partial<GpuNode['effects'][number]>[],
  matrix: [number, number, number, number, number, number] = [1, 0, 0, 1, rect.x, rect.y],
): GpuNode {
  return {
    id,
    kind: 'rectangle',
    matrix,
    rect,
    opacity: 1,
    blend: 'normal',
    clip: false,
    mask: false,
    children: [],
    fills: [],
    strokes: [],
    effects: effects.map((fx, index) => ({
      id: `fx-${index}`,
      kind: 'gaussian-blur',
      visible: true,
      radius: 16,
      x: 0,
      y: 0,
      spread: 0,
      color: '#000000',
      opacity: 1,
      amount: 0,
      ...fx,
    })),
  } as unknown as GpuNode
}

function makeScene(nodes: GpuNode[], extent = { x: 0, y: 0, w: 1200, h: 1200 }): Pick<GpuScene, 'nodes' | 'extent' | 'width' | 'height' | 'output' | 'resolve' | 'presentation'> {
  return {
    extent,
    width: extent.w,
    height: extent.h,
    nodes: Object.fromEntries(nodes.map(n => [n.id, n])),
  }
}

test('hasEligibleGestureSoftEffect gates strictly on halfResolutionBlur sigma and area thresholds', () => {
  const big = { x: 100, y: 100, w: 300, h: 300 } // area = 90000 >= 65536
  const small = { x: 100, y: 100, w: 200, h: 200 } // area = 40000 < 65536

  // Eligible gaussian-blur (sigma = radius * scale = 16 in [8, 128])
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 16 }])]), ['a'], undefined, false)).toBe(true)

  // Shadow / blur use sigma = (radius * scale) / 2: radius 14 -> sigma 7 (< 8, ineligible); radius 16 -> sigma 8 (eligible)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'shadow', radius: 14 }])]), ['a'], undefined, false)).toBe(false)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'shadow', radius: 16 }])]), ['a'], undefined, false)).toBe(true)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'blur', radius: 16 }])]), ['a'], undefined, false)).toBe(true)

  // Upper bound sigma > 128 rejected
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 129 }])]), ['a'], undefined, false)).toBe(false)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 128 }])]), ['a'], undefined, false)).toBe(true)

  // Scale-adjusted sigma
  expect(hasEligibleGestureSoftEffect(
    makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 4 }], [2, 0, 0, 2, 100, 100])]),
    ['a'], undefined, false,
  )).toBe(true)

  // Small area rejected even with eligible sigma
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', small, [{ kind: 'gaussian-blur', radius: 24 }])]), ['a'], undefined, false)).toBe(false)

  // Non-soft effects, invisible effects, gradientBlur, zoomBlur, empty selection -> false
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'background-blur', radius: 24 }])]), ['a'], undefined, false)).toBe(false)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 24, visible: false }])]), ['a'], undefined, false)).toBe(false)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 24, gradientBlur: { start: [0, 0], end: [10, 10], startCount: 1, endCount: 2, smooth: true } } as any])]), ['a'], undefined, false)).toBe(false)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [])]), ['a'], undefined, false)).toBe(false)
  expect(hasEligibleGestureSoftEffect(makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 24 }])]), [], undefined, false)).toBe(false)
})

test('hasEligibleGestureSoftEffect checks interactionWindow draw-region compatibility', () => {
  const big = { x: 100, y: 100, w: 300, h: 300 }
  const scene = makeScene([gpuNode('a', big, [{ kind: 'gaussian-blur', radius: 20 }])])

  // Full node covered by interactionWindow -> true
  expect(hasEligibleGestureSoftEffect(scene, ['a'], { x: 80, y: 80, w: 360, h: 360 }, false)).toBe(true)
  // Partially clipped when interactionLocalFootprint is false -> false (renderer requires x==0 && y==0 && w==r.w && h==r.h)
  expect(hasEligibleGestureSoftEffect(scene, ['a'], { x: 250, y: 250, w: 100, h: 100 }, false)).toBe(false)
  // Partially overlapping when interactionLocalFootprint is true -> true
  expect(hasEligibleGestureSoftEffect(scene, ['a'], { x: 250, y: 250, w: 100, h: 100 }, true)).toBe(true)
  // Disjoint window -> false even with interactionLocalFootprint
  expect(hasEligibleGestureSoftEffect(scene, ['a'], { x: 800, y: 800, w: 100, h: 100 }, true)).toBe(false)
})
