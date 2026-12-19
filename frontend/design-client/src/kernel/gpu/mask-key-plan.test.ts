import { expect, test } from 'vitest'
import { maskKeyPlan } from './mask-key-plan'
import type { PathMesh } from './types'

// The inline templates renderer.mask() built for every path, frame and sample
// before the plan existed. The plan must reproduce them character for character.
function referenceKey(path: PathMesh, sample: number | undefined) {
  const analytic =
    path.analyticRect
      ?.map((v, i) => Math.fround(v - (i % 2 ? path.rect.y : path.rect.x)))
      .join(',') || ''
  const program = path.area
    ? `area-${path.area.first}-${path.area.count}`
    : path.analytic
      ? `ray-${path.analytic.first}-${path.analytic.count}`
      : 'mesh'
  return `${sample ?? 'resolved'}:${program}:${path.sampleCount || 16}:${analytic}:${path.first}:${path.count}:${path.rule}:${path.rect.x}:${path.rect.y}:${path.rect.w}:${path.rect.h}`
}
function referenceShape(path: PathMesh, sample: number | undefined, fingerprint: string) {
  const analytic =
    path.analyticRect
      ?.map((v, i) => Math.fround(v - (i % 2 ? path.rect.y : path.rect.x)))
      .join(',') || ''
  return `${sample ?? 'resolved'}:${path.area ? 'area' : path.analytic ? 'ray' : 'mesh'}:${path.sampleCount || 16}:${analytic}:${path.rule}:${path.rect.w}:${path.rect.h}:${path.count}:${fingerprint}`
}

const samples: (number | undefined)[] = [undefined, 0, 1, 2, 3, 4, -1, 1.5]
const paths = (): PathMesh[] => [
  { rect: { x: 0, y: -0, w: 1, h: 1 }, first: 0, count: 0, rule: 'evenodd' },
  { rect: { x: 13.37, y: -2.5, w: 400.125, h: 99 }, first: 3, count: 40, rule: 'nonzero' },
  { rect: { x: 1e-7, y: 1e21, w: 0.1, h: 0.30000000000000004 }, first: 7, count: 9, rule: 'union',
    sampleCount: 4, analyticRect: [0.25, -0.5, 1.0000001192092896, 3] },
  { rect: { x: -8, y: 8, w: 16, h: 16 }, first: 1, count: 12, rule: 'nonzero', sampleCount: 16,
    area: { first: 4, count: 32 } },
  { rect: { x: 0.5, y: 0.5, w: 2, h: 2 }, first: 2, count: 6, rule: 'evenodd',
    analytic: { first: 9, count: 3 }, analyticRect: [1, 2, 3, 4] },
]

test('mask key and shape strings equal the former inline templates for every path shape and sample', () => {
  for (const path of paths())
    for (const sample of samples) {
      const plan = maskKeyPlan(path)
      expect(plan.key(sample)).toBe(referenceKey(path, sample))
      for (const fingerprint of ['u64:0:0', 'u64:4294967295:1', 'u32:2166136261'])
        expect(plan.shape(sample, fingerprint)).toBe(referenceShape(path, sample, fingerprint))
    }
})

test('a repeated plan returns the same string object, so a Map lookup reuses its hash', () => {
  const path = paths()[3]
  const plan = maskKeyPlan(path)
  const key = plan.key(2), shape = plan.shape(2, 'u64:1:2')
  expect(maskKeyPlan(path).key(2)).toBe(key)
  expect(maskKeyPlan(path).shape(2, 'u64:1:2')).toBe(shape)
  // The fingerprint can come from the frame's curve words; another value composes.
  expect(maskKeyPlan(path).shape(2, 'u32:7')).toBe(referenceShape(path, 2, 'u32:7'))
  expect(maskKeyPlan(path).shape(2, 'u64:1:2')).toBe(shape)
})

test('any in-place change of a key input recomputes instead of reusing a stale string', () => {
  const path: PathMesh = { rect: { x: 1, y: 2, w: 3, h: 4 }, first: 5, count: 6, rule: 'nonzero' }
  expect(maskKeyPlan(path).key(0)).toBe(referenceKey(path, 0))
  const mutations: Array<() => void> = [
    () => { path.rect.x = 9 }, () => { path.rect.y += 0 }, () => { path.rect.w = 30 }, () => { path.rect.h = -0 },
    () => { path.first++ }, () => { path.count = 0 }, () => { path.rule = 'union' }, () => { path.sampleCount = 4 },
    () => { path.area = { first: 1, count: 2 } }, () => { path.analytic = { first: 3, count: 4 } },
    () => { path.analyticRect = [1, 2, 3, 4] }, () => { path.analyticRect![2] = 5 }, () => { path.area!.count = 7 },
    () => { delete path.analyticRect }, () => { delete path.analytic }, () => { delete path.area },
    () => { path.sampleCount = undefined },
  ]
  for (const mutate of mutations) {
    mutate()
    const plan = maskKeyPlan(path)
    expect(plan.key(undefined)).toBe(referenceKey(path, undefined))
    expect(plan.shape(1, 'u32:5')).toBe(referenceShape(path, 1, 'u32:5'))
  }
})
