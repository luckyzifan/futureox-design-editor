/** Optional decoded-image residency. Eviction releases only the cache's
 * reference; a renderer borrowing the immutable pixels remains their owner. */
export type DecodedImage = { width: number; height: number; data: Uint8Array | Float32Array }
export const DECODED_IMAGE_CACHE_BYTES = 64 * 1024 * 1024

declare const decodedImageOwner: unique symbol
export type DecodedImageOwner = { readonly [decodedImageOwner]: true }
const ownerIds = new WeakMap<DecodedImageOwner, number>()
let nextOwnerId = 0
/** Private worker residency identity, never a document ID supplied by a file.
 * A synchronized interaction fork may borrow its canvas owner's exact pixels. */
export function createDecodedImageOwner(): DecodedImageOwner {
  const owner = Object.freeze({}) as DecodedImageOwner
  ownerIds.set(owner, ++nextOwnerId)
  return owner
}
export function decodedImageScope(owner: DecodedImageOwner, settings: string): string {
  const id = ownerIds.get(owner)
  if (id === undefined) throw Error('Unknown decoded image owner')
  // Full settings, not a hash or selected color fields. URI (including embedded
  // ICC/orientation bytes) and byte/linear variant are the per-entry key.
  return JSON.stringify([id, settings])
}

export function validDecodedImage(value: unknown): value is DecodedImage {
  if (!value || typeof value !== 'object') return false
  const { width, height, data } = value as DecodedImage
  const samples = width * height * 4
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 &&
    Number.isSafeInteger(samples) && (data instanceof Uint8Array || data instanceof Float32Array) &&
    data.length === samples
}

type DecodedImageEntry = { image: DecodedImage; bytes: number; seq: number }
type ScopeBucket = {
  scope: string
  reserved: number
  scratch: Map<string, DecodedImageEntry>
  decoded: Map<string, DecodedImageEntry>
  heapPos: number
}
/** Transient derived planes are cheaper to rebuild than decoded image mips. */
function isScratchKey(key: string) {
  return key.startsWith('window:') || key.startsWith('grid:') ||
    key.startsWith('straight-srgb8:') || key.startsWith('png-band:') || key.startsWith('gaussian:')
}

export class DecodedImageCache {
  private scope?: string
  private active?: ScopeBucket
  private buckets = new Map<string, ScopeBucket>()
  private heap: ScopeBucket[] = []
  private reserved = 0
  private nextSeq = 0
  bytes = 0
  constructor(readonly limit = DECODED_IMAGE_CACHE_BYTES) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw Error('Invalid decoded image cache budget')
  }
  begin(scope: string) {
    if (scope === this.scope) return
    const existing = this.buckets.get(scope)
    this.deactivate()
    if (existing) {
      if (existing.heapPos >= 0) this.heapRemove(existing)
      this.active = existing
      this.scope = scope
      this.reserved = existing.reserved
      return
    }
    const reserved = scope.length * 2 + 128
    if (reserved > this.limit) return
    while (this.bytes + reserved > this.limit) {
      if (!this.evictInactive()) break
    }
    if (this.bytes + reserved > this.limit) return
    this.active = this.createBucket(scope, reserved)
    this.scope = scope
    this.reserved = reserved
  }
  get(scope: string, key: string): DecodedImage | undefined {
    if (scope !== this.scope) return
    const bucket = this.active
    if (!bucket) return
    let entries = bucket.scratch
    let entry = entries.get(key)
    if (!entry) { entries = bucket.decoded; entry = entries.get(key) }
    if (!entry) return
    entries.delete(key)
    entry.seq = ++this.nextSeq
    entries.set(key, entry)
    return entry.image
  }
  set(scope: string, key: string, image: DecodedImage): boolean {
    if (scope !== this.scope || !validDecodedImage(image)) return false
    const bucket = this.active
    if (!bucket) return false
    const entries = isScratchKey(key) ? bucket.scratch : bucket.decoded
    const previous = entries.get(key)
    // A short typed-array view can retain a much larger allocation.
    const bytes = image.data.buffer.byteLength + key.length * 2 + 128
    if (bytes > this.limit - bucket.reserved) {
      if (previous) { entries.delete(key); this.bytes -= previous.bytes }
      return false
    }
    if (previous) { entries.delete(key); this.bytes -= previous.bytes }
    while (this.bytes + bytes > this.limit) {
      if (this.evictInactive()) continue
      const victims = bucket.scratch.size ? bucket.scratch : bucket.decoded
      const first = victims.entries().next()
      if (first.done) break
      victims.delete(first.value[0])
      this.bytes -= first.value[1].bytes
    }
    entries.set(key, { image, bytes, seq: ++this.nextSeq })
    this.bytes += bytes
    return true
  }
  clear() {
    this.buckets.clear()
    this.heap = []
    this.active = undefined
    this.scope = undefined
    this.reserved = 0
    this.bytes = 0
    this.nextSeq = 0
  }
  get size() {
    const bucket = this.active
    return bucket ? bucket.scratch.size + bucket.decoded.size : 0
  }
  private createBucket(scope: string, reserved: number): ScopeBucket {
    const bucket: ScopeBucket = { scope, reserved, scratch: new Map(), decoded: new Map(), heapPos: -1 }
    this.buckets.set(scope, bucket)
    this.bytes += reserved
    return bucket
  }
  private deactivate() {
    const active = this.active
    if (!active) return
    this.active = undefined
    this.scope = undefined
    this.reserved = 0
    if (active.scratch.size || active.decoded.size) this.heapPush(active)
    else this.destroyEmptyBucket(active)
  }
  private destroyEmptyBucket(bucket: ScopeBucket) {
    if (bucket.heapPos >= 0) this.heapRemove(bucket)
    if (this.buckets.get(bucket.scope) !== bucket) return
    this.buckets.delete(bucket.scope)
    this.bytes -= bucket.reserved
  }
  private oldestEntry(bucket: ScopeBucket):
    { entries: Map<string, DecodedImageEntry>; key: string; entry: DecodedImageEntry } | undefined {
    const scratch = bucket.scratch.entries().next()
    if (!scratch.done) return { entries: bucket.scratch, key: scratch.value[0], entry: scratch.value[1] }
    const decoded = bucket.decoded.entries().next()
    if (!decoded.done) return { entries: bucket.decoded, key: decoded.value[0], entry: decoded.value[1] }
    return
  }
  private evictInactive(): boolean {
    while (this.heap.length > 0) {
      const bucket = this.heapPop()
      if (!bucket) continue
      if (bucket === this.active || this.buckets.get(bucket.scope) !== bucket) continue
      const oldest = this.oldestEntry(bucket)
      if (!oldest) { this.destroyEmptyBucket(bucket); continue }
      oldest.entries.delete(oldest.key)
      this.bytes -= oldest.entry.bytes
      if (bucket.scratch.size || bucket.decoded.size) this.heapPush(bucket)
      else this.destroyEmptyBucket(bucket)
      return true
    }
    return false
  }
  private bucketPriority(bucket: ScopeBucket): { hasScratch: boolean; seq: number } {
    const scratch = bucket.scratch.entries().next()
    if (!scratch.done) return { hasScratch: true, seq: scratch.value[1].seq }
    const decoded = bucket.decoded.entries().next()
    if (!decoded.done) return { hasScratch: false, seq: decoded.value[1].seq }
    return { hasScratch: false, seq: Infinity }
  }
  private bucketBefore(a: ScopeBucket, b: ScopeBucket): boolean {
    const pa = this.bucketPriority(a)
    const pb = this.bucketPriority(b)
    if (pa.hasScratch !== pb.hasScratch) return pa.hasScratch
    return pa.seq < pb.seq
  }
  private heapPush(bucket: ScopeBucket) {
    if (bucket.heapPos >= 0) return
    bucket.heapPos = this.heap.length
    this.heap.push(bucket)
    this.heapSiftUp(bucket.heapPos)
  }
  private heapPop(): ScopeBucket | undefined {
    const root = this.heap[0]
    if (!root) return
    const last = this.heap.pop()
    if (!last) return
    root.heapPos = -1
    if (last !== root) {
      this.heap[0] = last
      last.heapPos = 0
      this.heapSiftDown(0)
    }
    return root
  }
  private heapRemove(bucket: ScopeBucket) {
    const index = bucket.heapPos
    if (index < 0) return
    bucket.heapPos = -1
    const last = this.heap.pop()
    if (!last || last === bucket) return
    this.heap[index] = last
    last.heapPos = index
    this.heapSiftDown(index)
    this.heapSiftUp(last.heapPos)
  }
  private heapSiftUp(index: number) {
    const bucket = this.heap[index]
    if (!bucket) return
    while (index > 0) {
      const parentIndex = (index - 1) >> 1
      const parent = this.heap[parentIndex]
      if (!parent || !this.bucketBefore(bucket, parent)) break
      this.heap[index] = parent
      parent.heapPos = index
      index = parentIndex
    }
    this.heap[index] = bucket
    bucket.heapPos = index
  }
  private heapSiftDown(index: number) {
    const length = this.heap.length
    let current = index
    for (;;) {
      const left = current * 2 + 1
      const right = left + 1
      let smallest = current
      const currentBucket = this.heap[smallest]
      if (!currentBucket) return
      if (left < length) {
        const leftBucket = this.heap[left]
        if (leftBucket && this.bucketBefore(leftBucket, currentBucket)) smallest = left
      }
      const smallestBucket = this.heap[smallest]
      if (right < length) {
        const rightBucket = this.heap[right]
        if (rightBucket && smallestBucket && this.bucketBefore(rightBucket, smallestBucket)) smallest = right
      }
      if (smallest === current) return
      const a = this.heap[smallest]
      const b = this.heap[current]
      if (!a || !b) return
      this.heap[current] = a
      this.heap[smallest] = b
      a.heapPos = current
      b.heapPos = smallest
      current = smallest
    }
  }
}

export type ImageCacheMetadata<Key> = { key: Key; bytes: number; lastUsed: number }
/** Metadata only: deciding victims must not retain every decoded pixel buffer. */
export function imageCacheVictims<Key>(entries: ImageCacheMetadata<Key>[], budget: number): Key[] {
  if (!Number.isSafeInteger(budget) || budget < 0) throw Error('Invalid image store budget')
  const budgetBytes = BigInt(budget)
  let remaining = 0n
  const invalid: Key[] = [], valid: ImageCacheMetadata<Key>[] = []
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !Number.isFinite(entry.lastUsed)) invalid.push(entry.key)
    else { remaining += BigInt(entry.bytes); valid.push(entry) }
  }
  if (remaining <= budgetBytes) return invalid
  const target = (budgetBytes * 3n) / 4n
  valid.sort((a, b) => a.lastUsed - b.lastUsed)
  for (const entry of valid) {
    if (remaining <= target) break
    invalid.push(entry.key); remaining -= BigInt(entry.bytes)
  }
  return invalid
}
