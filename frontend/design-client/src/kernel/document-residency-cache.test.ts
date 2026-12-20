import { describe, expect, test } from 'vitest'
import { DocumentResidencyCache, documentResidencyScope } from './document-residency-cache'
import type { ResidentTile } from './page-memory-policy'

type FakeTile = ResidentTile & { name: string }

function tile(name: string, gpuTile: number, width = 64, height = 64): FakeTile {
  return { name, gpuTile, width, height, bytes: new Uint8Array(0) }
}

const baseScope = documentResidencyScope({
  backend: 'webgpu',
  grid: false,
  checkerboard: false,
  pixelPreview: 0,
  rasterProfile: 'analytic',
  displayCapability: 'srgb',
  hdrCompositing: false,
})

describe('DocumentResidencyCache', () => {
  test('restores exact immutable document tiles on Project A -> B -> A switch', () => {
    const retired: string[] = []
    const cache = new DocumentResidencyCache<FakeTile>(1024 * 1024, 4, t => retired.push(t.name))
    const docA = Object.freeze({ id: 'doc-a' })
    const docB = Object.freeze({ id: 'doc-b' })
    const tileA = tile('a-1', 101)

    expect(cache.store('doc-a', 'page-1', docA, baseScope, 'dev-1', [tileA])).toBe(true)
    expect(cache.size).toBe(1)
    expect(cache.bytes).toBe(64 * 64 * 4)

    // Visiting docB does not disturb docA.
    expect(cache.synchronize('doc-b', docB, baseScope)).toBe(false)
    expect(cache.take('doc-b', 'page-1', docB, baseScope, 'dev-1')).toBeUndefined()
    expect(cache.misses).toBe(1)

    // Returning to docA hits with zero retirements.
    const restored = cache.take('doc-a', 'page-1', docA, baseScope, 'dev-1')
    expect(restored).toEqual([tileA])
    expect(cache.hits).toBe(1)
    expect(retired).toEqual([])
    expect(cache.size).toBe(0)
  })

  test('fails closed and retires tiles on document edit, device change, or raster scope change', () => {
    const retired: string[] = []
    const cache = new DocumentResidencyCache<FakeTile>(1024 * 1024, 4, t => retired.push(t.name))
    const docA1 = Object.freeze({ id: 'doc-a', rev: 1 })
    const docA2 = Object.freeze({ id: 'doc-a', rev: 2 })
    const docB = Object.freeze({ id: 'doc-b', rev: 1 })

    cache.store('doc-a', 'page-1', docA1, baseScope, 'dev-1', [tile('a-old', 1)])
    // Editing docA produces a new document reference -> immediate stale eviction.
    expect(cache.synchronize('doc-a', docA2, baseScope)).toBe(true)
    expect(retired).toEqual(['a-old'])
    expect(cache.size).toBe(0)

    // Device incarnation mismatch on take fails closed and retires the dead GPU tile.
    retired.length = 0
    cache.store('doc-b', 'page-1', docB, baseScope, 'dev-1', [tile('b-dev1', 2)])
    expect(cache.take('doc-b', 'page-1', docB, baseScope, 'dev-2')).toBeUndefined()
    expect(retired).toEqual(['b-dev1'])

    // Raster scope change clears everything.
    retired.length = 0
    cache.store('doc-b', 'page-1', docB, baseScope, 'dev-2', [tile('b-dev2', 3)])
    const gridScope = documentResidencyScope({
      backend: 'webgpu',
      grid: true,
      checkerboard: false,
      pixelPreview: 0,
      rasterProfile: 'analytic',
      displayCapability: 'srgb',
      hdrCompositing: false,
    })
    expect(cache.synchronize('doc-b', docB, gridScope)).toBe(true)
    expect(retired).toEqual(['b-dev2'])
    expect(cache.size).toBe(0)
  })

  test('enforces byte and entry bounds by LRU order and clears on reclaim', () => {
    const retired: string[] = []
    const oneTileBytes = 64 * 64 * 4
    const cache = new DocumentResidencyCache<FakeTile>(oneTileBytes * 2, 4, t => retired.push(t.name))
    const docA = Object.freeze({ id: 'a' })
    const docB = Object.freeze({ id: 'b' })
    const docC = Object.freeze({ id: 'c' })

    expect(cache.store('a', 'p', docA, baseScope, 'dev', [tile('a', 1)])).toBe(true)
    expect(cache.store('b', 'p', docB, baseScope, 'dev', [tile('b', 2)])).toBe(true)
    expect(cache.store('c', 'p', docC, baseScope, 'dev', [tile('c', 3)])).toBe(true)

    expect(retired).toEqual(['a'])
    expect(cache.evictions).toBe(1)
    expect(cache.size).toBe(2)
    expect(cache.bytes).toBe(oneTileBytes * 2)

    cache.clear()
    expect(retired).toEqual(['a', 'b', 'c'])
    expect(cache.size).toBe(0)
  })
})
