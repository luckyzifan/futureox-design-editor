import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate'
import type { DocumentText } from './resident-document-encoder'

export type WorkspacePageText = {
  bytes: number
  read(): DocumentText | Promise<DocumentText>
  /** Optional raw UTF-16 JSON or already-deflated bytes for synchronous zswap page-out. */
  swapSource?: { kind: 'json'; json: string } | { kind: 'deflate'; bytes: Uint8Array }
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

function makeSwapText(slot: SwapSlot): WorkspacePageText {
  const compressed = slot.compressed
  if (slot.format === 'zlib-passthrough') {
    const bytes = compressed
    return {
      bytes: bytes.byteLength,
      read: () => ({ json: '', documentDeflate: bytes }),
      swapSource: { kind: 'deflate', bytes },
    }
  }
  return {
    bytes: slot.uncompressedBytes,
    read: () => decodeSwapText(compressed),
    swapSource: { kind: 'deflate', bytes: compressed },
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
      this.deleteSwap(id)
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
      bytes: swapped.compressed.byteLength,
      snapshot: makeSwapText(swapped),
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
    if (source.kind === 'deflate') {
      compressed = source.bytes
      format = 'zlib-passthrough'
      uncompressedBytes = entry.snapshot.bytes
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
      compressed,
      format,
      uncompressedBytes,
    })
    this.swapBytesValue += compressedBytes
    this.swapUncompressedBytesValue += uncompressedBytes
    this.swapPageOuts += 1
  }
}
