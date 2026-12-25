import { expect, test, vi } from 'vitest'
import { effect, type Effect } from '../../model'
import type { Surface } from './renderer-surface-math'
import { analyticGaussianBackdrop } from './renderer-progressive-blur'
import type { GpuNode, Rect } from './types'

function surface(label: string, rect: Rect): Surface {
  return {
    rect,
    texture: { width: rect.w, height: rect.h, bytes: rect.w * rect.h * 16, resource: { label } },
  } as unknown as Surface
}

function fixture(options: {
  failReclaim?: boolean
  failMode?: number
  failBlur?: boolean
  startCount?: number
  endCount?: number
} = {}) {
  const rect: Rect = { x: 0, y: 0, w: 64, h: 64 }
  const source = surface('source', rect)
  const created: Surface[] = []
  const released: Surface[] = []
  const n = { id: 'lens', matrix: [1, 0, 0, 1, 0, 0], rect, size: [64, 64] } as unknown as GpuNode
  const fx = {
    ...effect('background-blur'),
    radius: 2048,
    gradientBlur: {
      start: [0, 0],
      end: [2048, 0],
      startCount: options.startCount ?? 2,
      endCount: options.endCount ?? 2,
      smooth: true,
    },
  } as Effect
  const host = {
    run: vi.fn((mode: number, runRect: Rect, _inputs: Surface[], setup: (u: Float32Array) => void) => {
      setup(new Float32Array(256))
      if (options.failMode === mode) throw Error(`run ${mode}`)
      const next = surface(`run-${mode}-${created.length}`, runRect)
      created.push(next)
      return next
    }),
    blur: vi.fn(async (input: Surface) => {
      if (options.failBlur) throw Error('blur')
      const next = surface(`blur-${created.length}`, input.rect)
      created.push(next)
      return next
    }),
    release: vi.fn((...surfaces: (Surface | undefined)[]) => {
      for (const item of surfaces) if (item) released.push(item)
    }),
    surfaceNeedsAdmission: vi.fn(() => options.failReclaim || options.failMode !== undefined || options.failBlur === true),
    reclaimForSurface: vi.fn(async () => {
      if (options.failReclaim) throw Error('reclaim')
    }),
    checkFrameCurrent: vi.fn(),
  }
  return { host, source, n, fx, created, released }
}

function expectReleasedOnce(released: Surface[], expected: Surface[]) {
  expect(released).toHaveLength(expected.length)
  expect(new Set(released).size).toBe(expected.length)
  expect(new Set(released)).toEqual(new Set(expected))
}

test('analyticGaussianBackdrop releases the pooled 2x source when >512 downscale admission fails', async () => {
  const f = fixture({ failReclaim: true })
  await expect(analyticGaussianBackdrop.call(f.host as never, f.source, f.n, f.fx)).rejects.toThrow('reclaim')
  expectReleasedOnce(f.released, [f.source])
})

test('analyticGaussianBackdrop releases the pooled 2x source and partial downscale when a later level fails', async () => {
  const f = fixture()
  const originalRun = f.host.run.getMockImplementation()!
  let passes = 0
  f.host.run.mockImplementation((mode, rect, inputs, setup) => {
    if (mode === 75 && ++passes === 2) throw Error('downscale')
    return originalRun(mode, rect, inputs, setup)
  })
  await expect(analyticGaussianBackdrop.call(f.host as never, f.source, f.n, f.fx)).rejects.toThrow('downscale')
  expect(f.created).toHaveLength(1)
  expectReleasedOnce(f.released, [f.source, f.created[0]])
})

test('analyticGaussianBackdrop releases the source once when the recursive downsample fails', async () => {
  const f = fixture({ failMode: 66, startCount: 2, endCount: 1 })
  await expect(analyticGaussianBackdrop.call(f.host as never, f.source, f.n, f.fx)).rejects.toThrow('run 66')
  expectReleasedOnce(f.released, [f.source, ...f.created])
})

test('analyticGaussianBackdrop releases the source once when the recursive blur fails', async () => {
  const f = fixture({ failBlur: true })
  await expect(analyticGaussianBackdrop.call(f.host as never, f.source, f.n, f.fx)).rejects.toThrow('blur')
  expectReleasedOnce(f.released, [f.source, ...f.created])
})

test('analyticGaussianBackdrop releases source and filtered surfaces once when >512 reconstruction fails', async () => {
  const f = fixture({ failMode: 74 })
  await expect(analyticGaussianBackdrop.call(f.host as never, f.source, f.n, f.fx)).rejects.toThrow('run 74')
  expectReleasedOnce(f.released, [f.source, ...f.created])
})

test('analyticGaussianBackdrop >512 success returns only the reconstruction and releases every input exactly once', async () => {
  const f = fixture()
  const result = await analyticGaussianBackdrop.call(f.host as never, f.source, f.n, f.fx)
  expect(result).toBe(f.created.at(-1))
  expectReleasedOnce(f.released, [f.source, ...f.created.slice(0, -1)])
})
