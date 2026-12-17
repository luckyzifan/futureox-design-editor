/** Device-local descriptors. Resource identity (including the uniform buffer
 * and offset) is part of every key; pixel/uniform contents are never cached.
 * The bounded group map cannot retain unlimited retired texture descriptors.
 * Keys are hashed numeric ids instead of per-call strings, and hit reuse is
 * O(1) with an intrusive LRU list over the bounded entries. */
type CacheEntry = {
  hash: number
  ids: number[]
  offset: number
  group: GPUBindGroup
  prev: CacheEntry | null
  next: CacheEntry | null
}

export class GpuBindingCache {
  private ids = new WeakMap<object, number>()
  private next = 0
  private views = new WeakMap<GPUTexture, GPUTextureView>()
  private buckets = new Map<number, CacheEntry[]>()
  private head: CacheEntry | null = null
  private tail: CacheEntry | null = null
  private count = 0
  private key: number[] = []
  viewCreates = 0
  groupCreates = 0
  groupHits = 0
  constructor(readonly limit = 2048) {}
  begin() { this.viewCreates = this.groupCreates = this.groupHits = 0 }
  clear() {
    this.buckets.clear()
    this.head = this.tail = null
    this.count = 0
    this.views = new WeakMap()
    this.ids = new WeakMap()
    this.next = 0
  }
  get size() { return this.count }
  view(texture: GPUTexture) {
    let view = this.views.get(texture)
    if (!view) { view = texture.createView(); this.views.set(texture, view); this.viewCreates++ }
    return view
  }
  group(resources: readonly object[], offset: number, create: () => GPUBindGroup) {
    const n = resources.length, key = this.key
    key.length = n
    let hash = 0x811c9dc5
    for (let i = 0; i < n; i++) {
      const resource = resources[i]!
      let id = this.ids.get(resource)
      if (id === undefined) { id = ++this.next; this.ids.set(resource, id) }
      key[i] = id
      hash = Math.imul(hash ^ id, 0x01000193)
    }
    hash = Math.imul(hash ^ (offset | 0), 0x9e3779b1)
    hash ^= hash >>> 16
    let entry: CacheEntry | undefined
    const bucket = this.buckets.get(hash)
    if (bucket) {
      for (let i = bucket.length - 1; i >= 0; i--) {
        const candidate = bucket[i]!
        if (candidate.ids.length !== n) continue
        if (!(candidate.offset === offset || (offset !== offset && candidate.offset !== candidate.offset))) continue
        let same = true
        for (let j = 0; j < n; j++) {
          if (candidate.ids[j] !== key[j]) { same = false; break }
        }
        if (same) { entry = candidate; break }
      }
    }
    if (entry) {
      if (entry !== this.head) {
        const prev = entry.prev!, next = entry.next
        prev.next = next
        if (next) next.prev = prev
        else this.tail = prev
        entry.prev = null
        entry.next = this.head
        this.head!.prev = entry
        this.head = entry
      }
      this.groupHits++
      return entry.group
    }
    const ids = key.slice(0, n)
    const group = create()
    this.groupCreates++
    if (this.count >= this.limit && this.tail) {
      // Recycle the least-recently-used entry instead of allocating a new one
      // or leaving garbage on a rotating working set.
      entry = this.tail
      const old = this.buckets.get(entry.hash)!
      const at = old.indexOf(entry)
      if (at === old.length - 1) old.pop()
      else { old[at] = old.pop()! }
      if (!old.length) this.buckets.delete(entry.hash)
      const prev = entry.prev
      if (prev) prev.next = null
      else this.head = null
      this.tail = prev
      this.count--
      entry.hash = hash
      entry.ids = ids
      entry.offset = offset
      entry.group = group
    } else {
      entry = { hash, ids, offset, group, prev: null, next: null }
    }
    entry.prev = null
    entry.next = this.head
    if (this.head) this.head.prev = entry
    else this.tail = entry
    this.head = entry
    this.count++
    const list = this.buckets.get(hash)
    if (list) list.push(entry)
    else this.buckets.set(hash, [entry])
    return group
  }
}
