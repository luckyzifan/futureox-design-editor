import { afterEach, expect, test, vi } from 'vitest'
import { WebGpuDriver } from './webgpu'
import { profilePassTimings } from './pass-timings'
import type { Driver, GpuPassTiming } from './types'

afterEach(() => vi.unstubAllGlobals())

test('a driver with the narrow accessor reports pass timings without the texture census', () => {
  vi.stubGlobal('OffscreenCanvas', class {})
  let reads = 0
  const texture = () => ({ get bytes() { reads++; return 1024 } })
  const raw = new WebGpuDriver(true) as any
  raw.textures = new Set([texture(), texture(), texture(), texture()])
  const timings: GpuPassTiming[] = [{ mode: 1, radius: 2, width: 4, height: 4, count: 1, ms: 0.5 }]
  raw.passTimings = timings
  expect(profilePassTimings(raw as Driver)).toBe(timings)
  expect(reads).toBe(0)
  // The census itself is unchanged for the callers that still need it.
  expect(raw.stats().passTimings).toBe(timings)
  expect(reads).toBe(4)
  raw.passTimings = undefined
  expect(profilePassTimings(raw as Driver)).toBeUndefined()
  expect(raw.stats().passTimings).toBeUndefined()
})

test('drivers without the accessor keep reporting through stats()', () => {
  const stats = vi.fn<() => { passTimings?: GpuPassTiming[] }>(() => ({ passTimings: undefined }))
  expect(profilePassTimings({ stats } as unknown as Driver)).toBeUndefined()
  expect(stats).toHaveBeenCalledTimes(1)
  const timings: GpuPassTiming[] = [{ mode: 3, radius: 0, width: 1, height: 1, count: 2, ms: 1 }]
  stats.mockReturnValue({ passTimings: timings })
  expect(profilePassTimings({ stats } as unknown as Driver)).toBe(timings)
  expect(profilePassTimings(undefined)).toBeUndefined()
  expect(profilePassTimings({} as Driver)).toBeUndefined()
  expect(stats).toHaveBeenCalledTimes(2)
})
