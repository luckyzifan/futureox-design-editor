/// <reference types="@webgpu/types" />
/** Bounded MAP_READ reuse for exact readbacks. A lease is single-use:
 * acquire -> copy -> map -> unmapped copy-out -> release(lease, true). A lease
 * whose map/copy failed passes false and is destroyed instead of pooled.
 * Sizes are exact byte counts (no size-class rounding), so a pooled buffer can
 * never alias a request of another width/stride. */
export const READBACK_STAGING_MAX_BUFFERS = 16
export const READBACK_STAGING_MAX_BYTES = 64 * 1024 * 1024

export interface ReadbackStagingLease {
  readonly buffer: GPUBuffer
  readonly bytes: number
}
type LeaseRecord = ReadbackStagingLease & { epoch: number; released: boolean; destroyedByPool?: boolean }

export class ReadbackStagingPool {
  private idle = new Map<number, GPUBuffer[]>()
  private leased = new Set<LeaseRecord>()
  private idleBytes = 0
  private idleBuffers = 0
  private epoch = 0
  private hits = 0
  private misses = 0
  constructor(private readonly enabled = true) {
    if (!Number.isSafeInteger(READBACK_STAGING_MAX_BYTES) || READBACK_STAGING_MAX_BYTES <= 0)
      throw new Error('Invalid readback staging cap')
  }
  get pooledBuffers() { return this.idleBuffers }
  get pooledBytes() { return this.idleBytes }
  get leasedBuffers() { return this.leased.size }
  stats() { return { readbackPoolHits: this.hits, readbackPoolMisses: this.misses } }
  acquire(device: GPUDevice, bytes: number): ReadbackStagingLease {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes % 4 !== 0)
      throw new Error('Invalid readback staging size')
    if (this.enabled) {
      const free = this.idle.get(bytes)
      const buffer = free?.pop()
      if (buffer) {
        if (!free!.length) this.idle.delete(bytes)
        this.idleBuffers--
        this.idleBytes -= bytes
        this.hits++
        return this.track(buffer, bytes)
      }
    }
    this.misses++
    const buffer = device.createBuffer({
      size: bytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
    return this.track(buffer, bytes)
  }
  /** reusable=false destroys the buffer (map failed or a fence threw before the
   * read); reusable=true returns it to the bounded idle pool. */
  release(lease: ReadbackStagingLease, reusable: boolean) {
    const record = lease as LeaseRecord
    if (record.released) throw new Error('readback staging lease released twice')
    if (record.destroyedByPool) {
      record.released = true
      return
    }
    if (!this.leased.delete(record)) throw new Error('readback staging lease released twice')
    record.released = true
    if (!reusable || !this.enabled || record.epoch !== this.epoch) {
      lease.buffer.destroy()
      return
    }
    // A buffer handed back by a healthy caller is already unmapped; unmap is a
    // no-op on an unmapped buffer and keeps a late caller bug from pooling a
    // mapped buffer that could never be written again.
    try { lease.buffer.unmap() } catch { lease.buffer.destroy(); return }
    if (this.idleBuffers >= READBACK_STAGING_MAX_BUFFERS ||
        this.idleBytes + lease.bytes > READBACK_STAGING_MAX_BYTES ||
        lease.buffer.size !== lease.bytes) {
      lease.buffer.destroy()
      return
    }
    const list = this.idle.get(lease.bytes)
    if (list) list.push(lease.buffer)
    else this.idle.set(lease.bytes, [lease.buffer])
    this.idleBuffers++
    this.idleBytes += lease.bytes
  }
  /** Idle memory reclaim: destroy only free pooled buffers and stamp out
   * pre-reclaim leases so they are destroyed on release, never re-pooled. */
  clearIdle() {
    this.epoch++
    for (const list of this.idle.values()) for (const buffer of list) buffer.destroy()
    this.idle.clear()
    this.idleBuffers = 0
    this.idleBytes = 0
  }
  /** Device loss / driver teardown: destroy both idle and currently leased
   * staging buffers and refuse to repool pre-teardown leases. Later acquires
   * pool normally. */
  destroy() {
    this.clearIdle()
    for (const record of this.leased) {
      record.destroyedByPool = true
      record.buffer.destroy()
    }
    this.leased.clear()
  }
  private track(buffer: GPUBuffer, bytes: number): LeaseRecord {
    const record: LeaseRecord = { buffer, bytes, epoch: this.epoch, released: false }
    this.leased.add(record)
    return record
  }
}