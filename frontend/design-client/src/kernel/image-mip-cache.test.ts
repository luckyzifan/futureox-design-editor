import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const moduleIdentity = vi.hoisted(() => vi.fn())
vi.mock('./module', () => ({ kernelModuleResourceIdentity: moduleIdentity }))

// The persistent cache module must degrade silently when storage or the wasm
// asset is unavailable: keys turn undefined instead of keying unsafely.
// Install the stubs and the absent build identity before every case: the
// positive case installs a bundled digest, and shuffled order must not carry
// that digest into the absent-digest case.
beforeEach(() => {
  vi.stubGlobal('indexedDB', undefined)
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('no asset host'))))
  moduleIdentity.mockReturnValue(undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

test('imageCacheKey returns undefined when the kernel build digest is unavailable', async () => {
  const { imageCacheKey } = await import('./image-mip-cache')
  expect(await imageCacheKey('data:image/png;base64,AAA', 'byte', '')).toBeUndefined()
})

test('readCachedImage and writeCachedImage never throw without indexedDB', async () => {
  const { readCachedImage, writeCachedImage } = await import('./image-mip-cache')
  expect(await readCachedImage('k')).toBeUndefined()
  expect(() =>
    writeCachedImage('k', { width: 2, height: 2, data: new Uint8Array(16) }),
  ).not.toThrow()
})

test('keys bind variant and color settings distinctly', async () => {
  const digest = vi.fn(async (_a: string, b: BufferSource) => b)
  vi.stubGlobal('crypto', { subtle: { digest } })
  moduleIdentity.mockReturnValue({ bundled: true, wasmSha256: 'a'.repeat(64) })
  const { imageCacheKey } = await import('./image-mip-cache')
  const a = await imageCacheKey('data:image/png;base64,AAA', 'byte', '')
  const b = await imageCacheKey('data:image/png;base64,AAA', 'linear', '')
  const c = await imageCacheKey('data:image/png;base64,AAA', 'byte', '{"documentSpace":"srgb"}')
  const d = await imageCacheKey('data:image/png;base64,BBB', 'byte', '')
  expect(a).toBeTruthy()
  expect(new Set([a, b, c, d]).size).toBe(4)
  expect(a?.startsWith('a'.repeat(16))).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
  expect(digest).toHaveBeenCalledTimes(3)
})
