/** Surface residency estimates only: not a process/device/OS allocation cap.
 * Active sampling quality and the renderer working pool are not enlarged. */
export type RenderMemoryTier = 'conservative' | 'balanced' | 'expanded'
const MiB = 1024 * 1024
export const PAGE_MEMORY_POLICIES = Object.freeze({
  conservative: Object.freeze({ inactiveBytes: 32 * MiB, maxPages: 3 }),
  balanced: Object.freeze({ inactiveBytes: 96 * MiB, maxPages: 8 }),
  expanded: Object.freeze({ inactiveBytes: 192 * MiB, maxPages: 16 }),
})
export const DEFAULT_RENDER_MEMORY_TIER: RenderMemoryTier = 'balanced'
export function validRenderMemoryTier(value: unknown): value is RenderMemoryTier {
  return value === 'conservative' || value === 'balanced' || value === 'expanded'
}
export function pageResidencyBudget(activeBudget: number, tier: RenderMemoryTier) {
  if (!Number.isSafeInteger(activeBudget) || activeBudget < 0 || activeBudget > 512 * MiB)
    throw new Error('Invalid active surface budget')
  return Math.min(512 * MiB, activeBudget + PAGE_MEMORY_POLICIES[tier].inactiveBytes)
}
/** Shared typed-array buffers and bitmap/GPU handles are counted once. GPU
 * captures are non-HDR RGBA/BGRA8; managed canvas estimates use RGBA16F. Browser
 * backing-store, mip/driver overhead and pending deletion are not measured here. */
export function estimatedTileResidencyBytes(tiles: Iterable<{
  bytes: Uint8Array; linear?: Float32Array; width: number; height: number;
  color?: unknown; gpuTile?: number; bitmap?: ImageBitmap
}>) {
  const buffers = new Set<ArrayBufferLike>(), gpu = new Set<number>(), bitmaps = new Set<ImageBitmap>(), objects = new Set<object>()
  let bytes = 0
  for (const tile of tiles) {
    if (objects.has(tile)) continue
    objects.add(tile)
    const bytesData = tile.bytes
    if (bytesData?.byteLength && !buffers.has(bytesData.buffer)) {
      buffers.add(bytesData.buffer); bytes += bytesData.buffer.byteLength
    }
    const linear = tile.linear
    if (linear?.byteLength && !buffers.has(linear.buffer)) {
      buffers.add(linear.buffer); bytes += linear.buffer.byteLength
    }
    if (tile.gpuTile !== undefined) {
      if (!gpu.has(tile.gpuTile)) { gpu.add(tile.gpuTile); bytes += tile.width * tile.height * 4 }
    } else if (tile.bitmap) {
      if (!bitmaps.has(tile.bitmap)) { bitmaps.add(tile.bitmap); bytes += tile.width * tile.height * 4 }
      // The mounted display canvas is a distinct allocation from its bitmap.
      bytes += tile.width * tile.height * (tile.color ? 8 : 4)
    } else bytes += tile.width * tile.height * (tile.color ? 8 : 4)
  }
  return bytes
}

export type ResidentTile = Parameters<typeof estimatedTileResidencyBytes>[0] extends Iterable<infer T> ? T : never
type ResourceOwners = { first: number; firstSize: number; rest?: Map<number, number> }
/** Transaction-local accounting. A shared handle keeps the first remaining
 * owner's charge, exactly like the independent enumeration above. Duplicate
 * tile objects (including held display aliases) own one set of allocations. */
export class TileResidencyLedger {
  // Single-owner tickets/resources are the common case; allocate owner maps
  // and ticket sets only when shared handles or duplicate aliases need them.
  private objects = new Map<ResidentTile, number | Set<number>>()
  private sequence = 0
  private resources = new Map<object | number, ResourceOwners>()
  bytes = 0
  constructor(tiles: Iterable<ResidentTile>) { for (const tile of tiles) this.add(tile) }
  private addAllocation(key: object | number, size: number, ticket: number) {
    const owners = this.resources.get(key)
    if (!owners) {
      this.resources.set(key, { first: ticket, firstSize: size })
      this.bytes += size
    } else if (owners.rest) owners.rest.set(ticket, size)
    else owners.rest = new Map([[ticket, size]])
  }
  private removeAllocation(key: object | number, ticket: number) {
    const owners = this.resources.get(key)
    if (!owners) throw Error('Missing tile allocation')
    if (owners.first !== ticket) { owners.rest?.delete(ticket); return }
    const rest = owners.rest
    if (!rest?.size) {
      this.bytes -= owners.firstSize
      this.resources.delete(key)
      return
    }
    const next = rest.entries().next().value
    if (!next) throw Error('Missing shared tile owner')
    rest.delete(next[0])
    if (!rest.size) owners.rest = undefined
    this.bytes += next[1] - owners.firstSize
    owners.first = next[0]
    owners.firstSize = next[1]
  }
  add(tile: ResidentTile) {
    const ticket = ++this.sequence
    const current = this.objects.get(tile)
    if (current === undefined) this.objects.set(tile, ticket)
    else if (typeof current === 'number') this.objects.set(tile, new Set([current, ticket]))
    else current.add(ticket)
    const bytes = tile.bytes?.byteLength ? tile.bytes : undefined
    if (bytes) this.addAllocation(bytes.buffer, bytes.buffer.byteLength, ticket)
    const linear = tile.linear
    if (linear?.byteLength && linear.buffer !== bytes?.buffer)
      this.addAllocation(linear.buffer, linear.buffer.byteLength, ticket)
    if (tile.gpuTile !== undefined) {
      this.addAllocation(tile.gpuTile, tile.width * tile.height * 4, ticket)
    } else {
      if (tile.bitmap) this.addAllocation(tile.bitmap, tile.width * tile.height * 4, ticket)
      // Canvas storage belongs to this distinct mounted tile object.
      this.addAllocation(tile, tile.width * tile.height * (tile.color ? 8 : 4), ticket)
    }
  }
  remove(tile: ResidentTile) {
    const current = this.objects.get(tile)
    if (current === undefined) throw Error('Unknown tile residency owner')
    let ticket: number
    if (typeof current === 'number') {
      ticket = current
      this.objects.delete(tile)
    } else {
      const first = current.values().next().value
      if (first === undefined) throw Error('Missing alias ticket')
      ticket = first
      current.delete(ticket)
      if (!current.size) this.objects.delete(tile)
    }
    const bytes = tile.bytes?.byteLength ? tile.bytes : undefined
    if (bytes) this.removeAllocation(bytes.buffer, ticket)
    const linear = tile.linear
    if (linear?.byteLength && linear.buffer !== bytes?.buffer)
      this.removeAllocation(linear.buffer, ticket)
    if (tile.gpuTile !== undefined) {
      this.removeAllocation(tile.gpuTile, ticket)
    } else {
      if (tile.bitmap) this.removeAllocation(tile.bitmap, ticket)
      this.removeAllocation(tile, ticket)
    }
  }
}
