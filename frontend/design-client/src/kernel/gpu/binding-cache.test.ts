import { expect, test, vi } from 'vitest'
import { GpuBindingCache } from './binding-cache'

test('default views reuse resource identity and do not alias replacement textures', () => {
  const cache = new GpuBindingCache(), createView = vi.fn(() => ({} as GPUTextureView))
  const first = { createView } as unknown as GPUTexture, replacement = { createView } as unknown as GPUTexture
  expect(cache.view(first)).toBe(cache.view(first)); expect(createView).toHaveBeenCalledTimes(1)
  expect(cache.view(replacement)).not.toBe(cache.view(first)); expect(createView).toHaveBeenCalledTimes(2)
  cache.clear(); cache.view(first); expect(createView).toHaveBeenCalledTimes(3)
})

test('uniform contents can change while binding identities and offsets remain exact', () => {
  const cache = new GpuBindingCache(), layout = {}, uniforms = {}, curves = {}, texture = {}
  const create = vi.fn(() => ({} as GPUBindGroup)), resources = [layout, uniforms, curves, texture]
  const first = cache.group(resources, 0, create)
  cache.begin()
  expect(cache.group(resources, 0, create)).toBe(first)
  expect(cache.group(resources, 1024, create)).not.toBe(first)
  expect(cache.group([layout, {}, curves, texture], 0, create)).not.toBe(first)
  expect(cache.group([layout, uniforms, {}, texture], 0, create)).not.toBe(first)
  expect(cache.group([layout, uniforms, curves, {}], 0, create)).not.toBe(first)
  expect(cache.groupHits).toBe(1)
})

test('descriptor retention is bounded and revocation clears every old identity', () => {
  const cache = new GpuBindingCache(2), create = vi.fn(() => ({} as GPUBindGroup)), resources = [{}]
  const first = cache.group(resources, 0, create)
  cache.group(resources, 1, create); cache.group(resources, 2, create)
  expect(cache.size).toBe(2); expect(cache.group(resources, 0, create)).not.toBe(first)
  cache.clear(); expect(cache.size).toBe(0)
})

test('a cache hit refreshes LRU order instead of evicting the live descriptor', () => {
  const cache = new GpuBindingCache(2), create = vi.fn(() => ({} as GPUBindGroup))
  const a = [{}], b = [{}, {}], c = [{}, {}, {}]
  const first = cache.group(a, 0, create)
  const second = cache.group(b, 0, create)
  // Refreshing `a` makes `b` the oldest entry even though `a` was inserted first.
  expect(cache.group(a, 0, create)).toBe(first)
  const cGroup = cache.group(c, 0, create)
  expect(cache.group(a, 0, create)).toBe(first)
  expect(cache.group(c, 0, create)).toBe(cGroup)
  expect(cache.group(b, 0, create)).not.toBe(second)
  expect(cache.size).toBe(2)
  expect(cache.groupHits).toBe(3)
  expect(cache.groupCreates).toBe(4)
})

test('empty, long and colliding resource tuples keep exact identity and bounded eviction', () => {
  const cache = new GpuBindingCache(3), create = vi.fn(() => ({} as GPUBindGroup))
  expect(cache.group([], 0, create)).toBe(cache.group([], 0, create))
  expect(cache.group([], 1, create)).not.toBe(cache.group([], 0, create))
  const eight = Array.from({ length: 8 }, () => ({}))
  const long = cache.group(eight, 0, create)
  expect(cache.group(eight, 0, create)).toBe(long)
  expect(cache.group(eight, 1024, create)).not.toBe(long)
  expect(cache.group(eight, -0, create)).toBe(long)
  const reset = new GpuBindingCache(3)
  const objects = Array.from({ length: 2000 }, () => ({}))
  const groups = new Map<number, GPUBindGroup>()
  for (let i = 0; i < objects.length; i++) {
    groups.set(i, reset.group([objects[i]], i, create))
  }
  expect(reset.size).toBe(3)
  // The old bucket entries were removed with their LRU entries, so a
  // recycled descriptor is still found only under its new identity.
  for (let i = objects.length - 3; i < objects.length; i++) {
    expect(reset.group([objects[i]], i, create)).toBe(groups.get(i))
  }
  for (let i = 0; i < 256; i++) {
    expect(reset.group([objects[i]], i, create)).not.toBe(groups.get(i))
  }
})
