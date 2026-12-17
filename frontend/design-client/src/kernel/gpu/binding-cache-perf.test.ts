import { expect, test } from 'vitest'
import { GpuBindingCache } from './binding-cache'

/** Frozen pre-hash reference: per-call string keys and Map insertion-order LRU. */
class LegacyStringCache {
  private ids = new WeakMap<object, number>()
  private next = 0
  private groups = new Map<string, GPUBindGroup>()
  groupCreates = 0
  groupHits = 0
  constructor(private readonly limit = 2048) {}
  private idOf(resource: object): number {
    let id = this.ids.get(resource)
    if (id === undefined) { id = ++this.next; this.ids.set(resource, id) }
    return id
  }
  group(resources: readonly object[], offset: number, create: () => GPUBindGroup) {
    const n = resources.length
    let key: string
    if (n === 5) {
      key = `${this.idOf(resources[0])}/${this.idOf(resources[1])}/${this.idOf(resources[2])}/${this.idOf(resources[3])}/${this.idOf(resources[4])}:${offset}`
    } else if (n === 6) {
      key = `${this.idOf(resources[0])}/${this.idOf(resources[1])}/${this.idOf(resources[2])}/${this.idOf(resources[3])}/${this.idOf(resources[4])}/${this.idOf(resources[5])}:${offset}`
    } else if (n === 1) {
      key = `${this.idOf(resources[0])}:${offset}`
    } else if (n === 2) {
      key = `${this.idOf(resources[0])}/${this.idOf(resources[1])}:${offset}`
    } else {
      key = ''
      for (let i = 0; i < n; i++) {
        if (i) key += '/'
        key += this.idOf(resources[i])
      }
      key += ':' + offset
    }
    const hit = this.groups.get(key)
    if (hit) {
      this.groups.delete(key); this.groups.set(key, hit); this.groupHits++; return hit
    }
    const group = create(); this.groupCreates++
    if (this.groups.size >= this.limit) this.groups.delete(this.groups.keys().next().value!)
    this.groups.set(key, group)
    return group
  }
}

test('hashed numeric binding keys and intrusive LRU match string-key semantics on a mixed hot path', () => {
  const layout = {}, uniform = {}, curves = {}
  const textures = Array.from({ length: 16 }, () => ({}))
  const masks = Array.from({ length: 8 }, () => ({}))
  const queues: readonly object[][] = [
    [layout, uniform, curves, textures[0], textures[1], textures[2]],
    [layout, uniform, curves, masks[0], textures[0], textures[1], textures[2], curves],
    [layout, uniform, curves, textures[3]],
    [layout, uniform],
  ]
  const sequence = Array.from({ length: 100_000 }, (_, i) => ({
    resources: queues[i % queues.length]!,
    offset: ((i * 17) % 32) * 1024,
  }))
  const legacy = new LegacyStringCache(2048), hashed = new GpuBindingCache(2048)
  const create = () => ({}) as GPUBindGroup
  for (let i = 0; i < 2000; i++) {
    legacy.group(sequence[i]!.resources, sequence[i]!.offset, create)
    hashed.group(sequence[i]!.resources, sequence[i]!.offset, create)
  }
  const legacySamples: number[] = [], hashedSamples: number[] = []
  for (let round = 0; round < 5; round++) {
    let start = performance.now()
    for (const { resources, offset } of sequence) legacy.group(resources, offset, create)
    legacySamples.push(performance.now() - start)
    start = performance.now()
    for (const { resources, offset } of sequence) hashed.group(resources, offset, create)
    hashedSamples.push(performance.now() - start)
  }
  legacySamples.sort((a, b) => a - b)
  hashedSamples.sort((a, b) => a - b)
  expect(hashed.groupHits).toBe(legacy.groupHits)
  expect(hashed.groupCreates).toBe(legacy.groupCreates)
  expect(hashed.size).toBe(32)
  const legacyMs = legacySamples[2]!, hashedMs = hashedSamples[2]!
  console.info(
    `[binding-cache bench] 100k mixed binds: legacy-string=${legacyMs.toFixed(2)}ms, hashed-lru=${hashedMs.toFixed(2)}ms, speedup=${(legacyMs / hashedMs).toFixed(1)}x`,
  )
})
