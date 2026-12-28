import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'
import { createDeflateDocumentText, validZlibEnvelope, type DocumentText } from './resident-document-encoder'

export type WorkspaceSwapSource =
  | { kind: 'json'; json: string }
  | { kind: 'zlib'; bytes: Uint8Array }
  | { kind: 'deflate'; bytes: Uint8Array }
  | { kind: 'raw-deflate'; bytes: Uint8Array; uncompressedBytes: number }

export type WorkspacePageText = {
  bytes: number
  read(): DocumentText | Promise<DocumentText>
  /** Optional raw UTF-16 JSON or already-compressed bytes for synchronous zswap page-out. */
  swapSource?: WorkspaceSwapSource
}

export type WorkspacePageEntry<P = unknown> = {
  revision: number
  name: string
  hash: string
  updatedAt: number
  bytes: number
  snapshot: WorkspacePageText
  prepared?: P
}

export type WorkspacePagerStats = Readonly<{
  ramEntries: number
  ramBytes: number
  swapEntries: number
  swapBytes: number
  swapUncompressedBytes: number
  ghostEntries: number
  ramHits: number
  swapPageIns: number
  swapPageOuts: number
  evictions: number
}>

type RamSlot<P> = {
  entry: WorkspacePageEntry<P>
  /** 2-bit S3-FIFO / Second-Chance CLOCK frequency counter (0..3). */
  refs: number
}

type SwapSlot = {
  revision: number
  name: string
  hash: string
  updatedAt: number
  compressed: Uint8Array
  /** Whether `compressed` is raw deflate (`fflate.deflateSync`) vs passthrough `documentDeflate`. */
  format: 'raw-deflate' | 'zlib-passthrough'
  uncompressedBytes: number
  /** Set while an off-main-thread deflate worker owns the swap payload. */
  pending?: Promise<Uint8Array>
}

export type WorkspacePagerOptions = Readonly<{
  ramMaxEntries: number
  ramMaxBytes: number
  swapMaxEntries: number
  swapMaxBytes: number
  ghostMaxEntries?: number
  minSwapCompressBytes?: number
}>

const MAX_REFS = 3
const DEFAULT_GHOST_MAX_ENTRIES = 32
const DEFAULT_MIN_SWAP_COMPRESS_BYTES = 1024

function hasLoneSurrogate(text: string): boolean {
  const native = (text as string & { isWellFormed?: () => boolean }).isWellFormed
  if (typeof native === 'function') {
    try { return !native.call(text) } catch (error) { void error }
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true
      const next = text.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function hasLoneSurrogateOrBom(text: string): boolean {
  if (text.length > 0 && text.charCodeAt(0) === 0xfeff) return true
  return hasLoneSurrogate(text)
}

async function inflateSwapJson(stream: ReadableStream<Uint8Array>): Promise<DocumentText> {
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let json = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) json += decoder.decode(value, { stream: true })
    }
    json += decoder.decode()
  } finally {
    reader.releaseLock()
  }
  if (!json) throw Error('Invalid swapped workspace snapshot')
  return { json }
}

type DecompressionStreamConstructor = new (format: 'deflate-raw') => TransformStream<Uint8Array, Uint8Array>

function decodeSwapText(compressed: Uint8Array): DocumentText | Promise<DocumentText> {
  const Decompression = (globalThis as typeof globalThis & { DecompressionStream?: DecompressionStreamConstructor }).DecompressionStream
  if (typeof Decompression === 'function' && typeof Blob === 'function') {
    try {
      // The bytes always have an ordinary ArrayBuffer backing from fflate.
      const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new Decompression('deflate-raw'))
      return inflateSwapJson(stream)
    } catch (error) { void error }
  }
  return { json: strFromU8(inflateSync(compressed)) }
}

// The swap pool charges the view length. A short subarray must not keep
// its entire parent allocation alive after the RAM entry has been evicted.
function compactSwapBytes(bytes: Uint8Array): Uint8Array {
  return bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes)
}

function makeSwapText(slot: SwapSlot, onCorrupt?: () => void): WorkspacePageText {
  const compressed = slot.compressed
  if (slot.format === 'zlib-passthrough') {
    const bytes = compressed.buffer instanceof ArrayBuffer
      ? new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength) : compressed.slice()
    return {
      bytes: bytes.byteLength,
      read: () => {
        try {
          return createDeflateDocumentText(bytes, onCorrupt)
        } catch (error) {
          onCorrupt?.()
          throw error
        }
      },
      swapSource: { kind: 'zlib', bytes },
    }
  }
  if (slot.pending) {
    const pending = slot.pending
    return {
      bytes: slot.uncompressedBytes,
      read: async () => {
        try {
          return await decodeSwapText(await pending)
        } catch (error) {
          onCorrupt?.()
          throw error
        }
      },
    }
  }
  return {
    bytes: slot.uncompressedBytes,
    read: () => {
      try {
        const decoded = decodeSwapText(compressed)
        return decoded instanceof Promise
          ? decoded.catch(error => {
              onCorrupt?.()
              throw error
            })
          : decoded
      } catch (error) {
        onCorrupt?.()
        throw error
      }
    },
    swapSource: { kind: 'raw-deflate', bytes: compressed, uncompressedBytes: slot.uncompressedBytes },
  }
}

let swapWorkerSequence = 0
const SWAP_WORKER_IDLE_MS = 5_000
type SwapJob = {
  resolve: (bytes: Uint8Array) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
let pooledSwapWorker: Worker | null = null
let pooledSwapWorkerCtor: typeof Worker | null = null
let pooledSwapIdleTimer: ReturnType<typeof setTimeout> | null = null
const pendingSwapJobs = new Map<string, SwapJob>()

function teardownSwapWorker(error?: Error) {
  if (pooledSwapIdleTimer !== null) {
    clearTimeout(pooledSwapIdleTimer)
    pooledSwapIdleTimer = null
  }
  const worker = pooledSwapWorker
  pooledSwapWorker = null
  pooledSwapWorkerCtor = null
  if (worker) {
    worker.onmessage = null
    worker.onerror = null
    worker.onmessageerror = null
    try { worker.terminate() } catch (terminateError) { void terminateError }
  }
  if (error && pendingSwapJobs.size) {
    const jobs = [...pendingSwapJobs.values()]
    pendingSwapJobs.clear()
    for (const job of jobs) {
      clearTimeout(job.timer)
      job.reject(error)
    }
  }
}

function scheduleSwapWorkerIdleTeardown() {
  if (pooledSwapIdleTimer !== null) {
    clearTimeout(pooledSwapIdleTimer)
    pooledSwapIdleTimer = null
  }
  if (pendingSwapJobs.size > 0 || !pooledSwapWorker) return
  pooledSwapIdleTimer = setTimeout(() => {
    pooledSwapIdleTimer = null
    if (pendingSwapJobs.size === 0) teardownSwapWorker()
  }, SWAP_WORKER_IDLE_MS)
  if (typeof (pooledSwapIdleTimer as { unref?: () => void }).unref === 'function') {
    ;(pooledSwapIdleTimer as { unref: () => void }).unref()
  }
}

function acquireSwapWorker(): Worker | undefined {
  if (typeof Worker !== 'function') return undefined
  if (pooledSwapWorker && pooledSwapWorkerCtor !== Worker) teardownSwapWorker()
  if (!pooledSwapWorker) {
    const worker = new Worker(new URL('./workspace-swap-worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = event => {
      const reply = event.data as { id?: string; bytes?: Uint8Array | ArrayBuffer; error?: string }
      if (!reply || typeof reply.id !== 'string') return
      const job = pendingSwapJobs.get(reply.id)
      if (!job) return
      pendingSwapJobs.delete(reply.id)
      clearTimeout(job.timer)
      if (reply.error !== undefined || !reply.bytes) {
        job.reject(new Error(reply.error || 'Workspace swap compression failed'))
      } else {
        job.resolve(reply.bytes instanceof Uint8Array ? reply.bytes : new Uint8Array(reply.bytes))
      }
      scheduleSwapWorkerIdleTeardown()
    }
    worker.onerror = event => {
      event.preventDefault()
      teardownSwapWorker(new Error('Workspace swap worker failed'))
    }
    worker.onmessageerror = () => {
      teardownSwapWorker(new Error('Workspace swap worker reply unreadable'))
    }
    pooledSwapWorker = worker
    pooledSwapWorkerCtor = Worker
  }
  if (pooledSwapIdleTimer !== null) {
    clearTimeout(pooledSwapIdleTimer)
    pooledSwapIdleTimer = null
  }
  return pooledSwapWorker
}

/** Compress the page-out JSON on a pooled worker when the host has Workers.
 * Returns undefined for hosts/tests without one so the caller keeps the
 * synchronous fallback contract. */
function compressOffThread(utf8: Uint8Array): Promise<Uint8Array> | undefined {
  if (typeof Worker !== 'function') return undefined
  try {
    const worker = acquireSwapWorker()
    if (!worker) return undefined
    return new Promise<Uint8Array>((resolve, reject) => {
      const id = `swap-${++swapWorkerSequence}-${Date.now()}`
      const timer = setTimeout(() => {
        if (!pendingSwapJobs.delete(id)) return
        teardownSwapWorker(new Error('Workspace swap compression timed out'))
        reject(new Error('Workspace swap compression timed out'))
      }, 60_000)
      pendingSwapJobs.set(id, { resolve, reject, timer })
      try {
        const owned = utf8.byteOffset === 0 && utf8.byteLength === utf8.buffer.byteLength && utf8.buffer instanceof ArrayBuffer
          ? utf8 : utf8.slice()
        worker.postMessage({ id, utf8: owned }, { transfer: [owned.buffer as ArrayBuffer] })
      } catch (error) {
        pendingSwapJobs.delete(id)
        clearTimeout(timer)
        const failure = error instanceof Error ? error : new Error(String(error))
        teardownSwapWorker(failure)
        reject(failure)
      }
    })
  } catch (error) {
    void error
    return undefined
  }
}

/**
 * Two-tier Linux-style virtual memory pager for multi-project workspace tabs:
 * - Tier 0 (RAM): bounded active page frames with 2-bit S3-FIFO/CLOCK-Pro frequency protection.
 * - Tier 1 (Zswap): bounded compressed swap pool (`fflate` level-1 deflate) holding paged-out
 *   cold projects at ~1/6th RAM so switching back across >8 tabs avoids cold SQLite JSON reads.
 * - Tier 2 (Ghost): metadata-only S3-FIFO ghost queue that boosts re-admitted cold projects.
 */
export class WorkspacePager<P = unknown> {
  private readonly ram = new Map<string, WorkspacePageEntry<P>>()
  private readonly ramMeta = new Map<string, RamSlot<P>>()
  private readonly swap = new Map<string, SwapSlot>()
  private readonly ghost = new Set<string>()
  private ramBytesValue = 0
  private swapBytesValue = 0
  private swapUncompressedBytesValue = 0
  private ramHits = 0
  private swapPageIns = 0
  private swapPageOuts = 0
  private evictions = 0
  private readonly ghostMaxEntries: number
  private readonly minSwapCompressBytes: number

  constructor(private readonly options: WorkspacePagerOptions) {
    this.ghostMaxEntries = options.ghostMaxEntries ?? DEFAULT_GHOST_MAX_ENTRIES
    this.minSwapCompressBytes = options.minSwapCompressBytes ?? DEFAULT_MIN_SWAP_COMPRESS_BYTES
  }

  /** Read-only view of resident Tier-0 RAM frames (compatible with existing cache inspection). */
  get ramEntries(): ReadonlyMap<string, WorkspacePageEntry<P>> {
    return this.ram
  }

  get ramBytes(): number {
    return this.ramBytesValue
  }

  get swapBytes(): number {
    return this.swapBytesValue
  }

  stats(): WorkspacePagerStats {
    return {
      ramEntries: this.ram.size,
      ramBytes: this.ramBytesValue,
      swapEntries: this.swap.size,
      swapBytes: this.swapBytesValue,
      swapUncompressedBytes: this.swapUncompressedBytesValue,
      ghostEntries: this.ghost.size,
      ramHits: this.ramHits,
      swapPageIns: this.swapPageIns,
      swapPageOuts: this.swapPageOuts,
      evictions: this.evictions,
    }
  }

  /** Lookup across Tier-0 RAM and Tier-1 Zswap without losing S3-FIFO/CLOCK recency. */
  get(id: string, expectedRevision?: number): WorkspacePageEntry<P> | undefined {
    const slot = this.ramMeta.get(id)
    if (slot) {
      if (expectedRevision !== undefined && slot.entry.revision !== expectedRevision) return undefined
      if (slot.refs < MAX_REFS) slot.refs += 1
      this.ramHits += 1
      return slot.entry
    }
    const swapped = this.swap.get(id)
    if (!swapped) return undefined
    if (expectedRevision !== undefined && swapped.revision !== expectedRevision) {
      return undefined
    }
    // Demand page-in from compressed zswap back into a lightweight entry.
    // Keep the compressed slot until the caller adopts and re-remembers or
    // promote directly on read without duplicating RAM unnecessarily.
    this.swapPageIns += 1
    this.touchSwap(id, swapped)
    return {
      revision: swapped.revision,
      name: swapped.name,
      hash: swapped.hash,
      updatedAt: swapped.updatedAt,
      bytes: swapped.compressed.byteLength > 0 ? swapped.compressed.byteLength : swapped.uncompressedBytes,
      snapshot: makeSwapText(swapped, () => {
        if (this.swap.get(id) === swapped) this.deleteSwap(id)
      }),
    }
  }

  /** Insert or update a resident Tier-0 RAM frame, paging cold victims into Tier-1 Zswap. */
  put(id: string, entry: WorkspacePageEntry<P>, pinnedId?: string): boolean {
    this.forget(id)
    if (!entry.bytes || entry.bytes > this.options.ramMaxBytes) return false
    const promotedFromGhost = this.ghost.delete(id)
    while (
      this.ram.size >= this.options.ramMaxEntries ||
      this.ramBytesValue + entry.bytes > this.options.ramMaxBytes
    ) {
      const victimId = this.selectRamVictim(pinnedId)
      if (!victimId) break
      const victim = this.ramMeta.get(victimId)
      this.deleteRam(victimId)
      if (victim) this.pageOutToSwap(victimId, victim.entry)
    }
    if (this.ram.size >= this.options.ramMaxEntries || this.ramBytesValue + entry.bytes > this.options.ramMaxBytes) {
      return false
    }
    this.ram.set(id, entry)
    this.ramMeta.set(id, { entry, refs: promotedFromGhost ? 1 : 0 })
    this.ramBytesValue += entry.bytes
    return true
  }

  forget(id: string): void {
    this.deleteRam(id)
    this.deleteSwap(id)
  }

  clear(): void {
    this.ram.clear()
    this.ramMeta.clear()
    this.swap.clear()
    this.ghost.clear()
    this.ramBytesValue = 0
    this.swapBytesValue = 0
    this.swapUncompressedBytesValue = 0
  }

  private deleteRam(id: string): void {
    const existing = this.ram.get(id)
    if (existing && this.ram.delete(id)) {
      this.ramBytesValue -= existing.bytes
    }
    this.ramMeta.delete(id)
  }

  private deleteSwap(id: string): void {
    const existing = this.swap.get(id)
    if (existing && this.swap.delete(id)) {
      this.swapBytesValue -= existing.compressed.byteLength
      this.swapUncompressedBytesValue -= existing.uncompressedBytes
    }
  }

  private touchSwap(id: string, slot: SwapSlot): void {
    this.swap.delete(id)
    this.swap.set(id, slot)
  }

  private recordGhost(id: string): void {
    if (this.ghostMaxEntries <= 0) return
    this.ghost.delete(id)
    this.ghost.add(id)
    while (this.ghost.size > this.ghostMaxEntries) {
      const oldest = this.ghost.values().next().value
      if (oldest === undefined) break
      this.ghost.delete(oldest)
    }
  }

  /**
   * Second-chance CLOCK / S3-FIFO victim selection over Tier-0 RAM frames.
   * Entries with `refs === 0` are selected in FIFO order; entries with `refs > 0`
   * decrement their counter and rotate to the back so hot projects survive tab scans.
   */
  private selectRamVictim(pinnedId?: string): string | undefined {
    const maxPasses = this.ram.size * (MAX_REFS + 2)
    for (let step = 0; step < maxPasses; step++) {
      const firstId = this.ram.keys().next().value
      if (firstId === undefined) return undefined
      const slot = this.ramMeta.get(firstId)
      if (!slot) return firstId
      const isPinned = pinnedId !== undefined && firstId === pinnedId && this.ram.size > 1
      if (isPinned || slot.refs > 0) {
        if (!isPinned && slot.refs > 0) slot.refs -= 1
        this.ram.delete(firstId)
        this.ram.set(firstId, slot.entry)
        continue
      }
      return firstId
    }
    return this.ram.keys().next().value
  }

  private pageOutToSwap(id: string, entry: WorkspacePageEntry<P>): void {
    this.recordGhost(id)
    if (this.options.swapMaxEntries <= 0 || this.options.swapMaxBytes <= 0) {
      this.evictions += 1
      return
    }
    const source = entry.snapshot.swapSource
    if (!source) {
      this.evictions += 1
      return
    }
    let compressed: Uint8Array
    let format: SwapSlot['format']
    let uncompressedBytes: number
    if (source.kind === 'zlib' || source.kind === 'deflate') {
      if (!validZlibEnvelope(source.bytes)) {
        this.evictions += 1
        return
      }
      compressed = source.bytes
      format = 'zlib-passthrough'
      uncompressedBytes = entry.snapshot.bytes || compressed.byteLength
    } else if (source.kind === 'raw-deflate') {
      compressed = source.bytes
      format = 'raw-deflate'
      uncompressedBytes = source.uncompressedBytes > 0 ? source.uncompressedBytes : entry.snapshot.bytes
    } else {
      const json = source.json
      if (hasLoneSurrogateOrBom(json)) {
        this.evictions += 1
        return
      }
      const utf8 = strToU8(json)
      uncompressedBytes = utf8.byteLength
      if (uncompressedBytes < this.minSwapCompressBytes) {
        this.evictions += 1
        return
      }
      const pending = compressOffThread(utf8)
      if (pending) {
        this.pageOutPendingToSwap(id, entry, pending, uncompressedBytes)
        return
      }
      compressed = deflateSync(utf8, { level: 1 })
      // Only keep compressed swap pages that actually save memory.
      if (compressed.byteLength >= uncompressedBytes) {
        this.evictions += 1
        return
      }
      format = 'raw-deflate'
    }
    const compressedBytes = compressed.byteLength
    if (compressedBytes === 0 || compressedBytes > this.options.swapMaxBytes) {
      this.evictions += 1
      return
    }
    this.deleteSwap(id)
    while (
      this.swap.size >= this.options.swapMaxEntries ||
      this.swapBytesValue + compressedBytes > this.options.swapMaxBytes
    ) {
      const oldest = this.swap.keys().next().value
      if (oldest === undefined) break
      this.deleteSwap(oldest)
      this.evictions += 1
    }
    this.swap.set(id, {
      revision: entry.revision,
      name: entry.name,
      hash: entry.hash,
      updatedAt: entry.updatedAt,
      compressed: compactSwapBytes(compressed),
      format,
      uncompressedBytes,
    })
    this.swapBytesValue += compressedBytes
    this.swapUncompressedBytesValue += uncompressedBytes
    this.swapPageOuts += 1
  }

  private pageOutPendingToSwap(id: string, entry: WorkspacePageEntry<P>, pending: Promise<Uint8Array>, uncompressedBytes: number): void {
    this.deleteSwap(id)
    while (this.swap.size >= this.options.swapMaxEntries) {
      const oldest = this.swap.keys().next().value
      if (oldest === undefined) break
      this.deleteSwap(oldest)
      this.evictions += 1
    }
    const slot: SwapSlot = {
      revision: entry.revision,
      name: entry.name,
      hash: entry.hash,
      updatedAt: entry.updatedAt,
      compressed: new Uint8Array(0),
      format: 'raw-deflate',
      uncompressedBytes,
      pending,
    }
    this.swap.set(id, slot)
    this.swapUncompressedBytesValue += uncompressedBytes
    this.swapPageOuts += 1
    void pending.then(compressed => {
      if (this.swap.get(id) !== slot || slot.pending !== pending) return
      slot.pending = undefined
      if (!compressed.byteLength || compressed.byteLength > this.options.swapMaxBytes ||
          compressed.byteLength >= uncompressedBytes) {
        this.deleteSwap(id)
        this.evictions += 1
        return
      }
      slot.compressed = compactSwapBytes(compressed)
      this.swapBytesValue += compressed.byteLength
      while (this.swap.size > this.options.swapMaxEntries ||
             this.swapBytesValue > this.options.swapMaxBytes) {
        const oldest = this.swap.keys().next().value
        if (oldest === undefined) break
        this.deleteSwap(oldest)
        this.evictions += 1
      }
    }, error => {
      if (this.swap.get(id) !== slot || slot.pending !== pending) return
      void error
      this.deleteSwap(id)
      this.evictions += 1
    })
  }
}
