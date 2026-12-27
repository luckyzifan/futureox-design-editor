import { BitmapRetirement } from './bitmap-retirement'
import { touchCompositeContributors } from './composite-cache-use'
import { estimatedTileResidencyBytes, TileResidencyLedger } from './page-memory-policy'
import { TILE_SIDE } from './tile-cache'

type Payload = Parameters<typeof estimatedTileResidencyBytes>[0] extends Iterable<infer T> ? T : never
export type AdmissionTile = Payload & { key: string; prefetch?: true }
export type TileAdmissionDiagnostic = Readonly<{ proposedBytes: number; budgetBytes: number; heldCount: number;
  usedCount: number; pinnedCount: number; incomingBytes: number; reserveBytes: number }>
export class TileAdmissionBudgetError extends Error {
  constructor(readonly diagnostic: TileAdmissionDiagnostic) { super('显示瓦片缓存预算超限') }
}
/** The surface settled this delivery's ownership: it either retained the
 * admitted payload or disposed the rejected one. Transport must still reject
 * the request, without disposing its payload a second time. */
export class HandledTileDeliveryError extends Error {
  constructor(readonly cause: unknown, readonly cleanupError?: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
  }
}
export function isTileAdmissionBudgetError(error: unknown): boolean {
  return error instanceof TileAdmissionBudgetError ||
    error instanceof HandledTileDeliveryError && isTileAdmissionBudgetError(error.cause)
}
export function tileAdmissionDiagnostic(error: unknown): TileAdmissionDiagnostic | undefined {
  return error instanceof TileAdmissionBudgetError ? error.diagnostic :
    error instanceof HandledTileDeliveryError ? tileAdmissionDiagnostic(error.cause) : undefined
}

/** One replacement frame may borrow existing inactive-page headroom. The cap
 * is recomputed, never added to prior reservations; history/prefetch cannot
 * borrow. Partial pan columns/rows and filtering gutters are included. */
export function replacementTileBudget(steady: number, total: number,
  viewport: { width: number; height: number; dpr: number; bytesPerPixel: number }, foreground: boolean) {
  const valid = [steady, total].every(value => Number.isSafeInteger(value) && value >= 0) && total >= steady &&
    [viewport.width, viewport.height, viewport.dpr, viewport.bytesPerPixel].every(value => Number.isFinite(value) && value > 0)
  const frameBytes = valid ? (Math.ceil(viewport.width * viewport.dpr / TILE_SIDE) + 1) *
    (Math.ceil(viewport.height * viewport.dpr / TILE_SIDE) + 1) * (TILE_SIDE + 2) ** 2 * viewport.bytesPerPixel : 0
  const reserveBytes = foreground && valid && Number.isSafeInteger(frameBytes)
    ? Math.max(0, Math.min(frameBytes, Math.floor(steady / 3), total - steady)) : 0
  return { reserveBytes, budgetBytes: steady + reserveBytes }
}

export type TileAdmissionOptions<T extends AdmissionTile> = {
  budget: number; reserveBytes?: number; used: ReadonlySet<T>; held: Iterable<T>;
  pinned: (key: string, tile: T) => boolean; tracker?: TileAdmissionTracker<T>
}
export type TileAdmissionPlan<T extends AdmissionTile> = {
  map: Map<string, T>; retired: Set<T>; bytes: number; held: T[]; diagnostic: TileAdmissionDiagnostic
}
type TrackerTicket<T extends AdmissionTile> = {
  tile: T; order: number; nodes: TrackerNode<T>[]
}
type TrackerNode<T extends AdmissionTile> = {
  resource: object | number; size: number; ticket: TrackerTicket<T>;
  prev?: TrackerNode<T>; next?: TrackerNode<T>
}
type TrackerResource<T extends AdmissionTile> = { head: TrackerNode<T>; tail: TrackerNode<T> }
type TrackerEntry<T extends AdmissionTile> = { tile: T; ticket: TrackerTicket<T> }

/** Concatenate resident iterables without materializing intermediate arrays. */
export function* residentTiles<T>(...groups: Iterable<T>[]): Generator<T> {
  for (const group of groups) yield* group
}

function hasValidTileDimensions(tile: Payload): boolean {
  return typeof tile.width === 'number' && typeof tile.height === 'number' &&
    Number.isFinite(tile.width) && Number.isFinite(tile.height) &&
    tile.width >= 0 && tile.height >= 0 &&
    Number.isFinite(tile.width * tile.height * 8)
}

function tileResidencyBytes(tile: Payload) {
  if (!hasValidTileDimensions(tile)) return Number.POSITIVE_INFINITY
  let bytes = 0
  let buffer: ArrayBufferLike | undefined
  if (tile.bytes?.byteLength) { buffer = tile.bytes.buffer; bytes += buffer.byteLength }
  if (tile.linear?.byteLength && tile.linear.buffer !== buffer) bytes += tile.linear.buffer.byteLength
  if (tile.gpuTile !== undefined) bytes += tile.width * tile.height * 4
  else {
    if (tile.bitmap) bytes += tile.width * tile.height * 4
    bytes += tile.width * tile.height * (tile.color ? 8 : 4)
  }
  return bytes
}

function tileAllocations(tile: Payload): [object | number, number][] {
  if (!hasValidTileDimensions(tile)) throw new RangeError('Invalid tile dimensions')
  const allocations: [object | number, number][] = []
  const buffer = tile.bytes?.byteLength ? tile.bytes.buffer : undefined
  if (buffer) allocations.push([buffer, buffer.byteLength])
  if (tile.linear?.byteLength && tile.linear.buffer !== buffer)
    allocations.push([tile.linear.buffer, tile.linear.buffer.byteLength])
  if (tile.gpuTile !== undefined) allocations.push([tile.gpuTile, tile.width * tile.height * 4])
  else {
    if (tile.bitmap) allocations.push([tile.bitmap, tile.width * tile.height * 4])
    allocations.push([tile, tile.width * tile.height * (tile.color ? 8 : 4)])
  }
  return allocations
}

/** Persistent admission ledger for repeated surface deliveries. Callers pass
 * the last returned map back unchanged; any other map rebuilds once. Call
 * refresh() after mutating residency-affecting fields of a resident tile. */
export class TileAdmissionTracker<T extends AdmissionTile> {
  private mapRef: ReadonlyMap<string, T> | undefined
  private mapSize = 0
  private entries = new Map<string, TrackerEntry<T>>()
  private heldTickets: TrackerTicket<T>[] = []
  private ticketByTile = new Map<Payload, TrackerTicket<T>>()
  private resources = new Map<object | number, TrackerResource<T>>()
  private residenceBytes = 0
  private minOrder = 0
  private maxOrder = -1
  // Keep only the admitted map and held owners until a second delivery
  // actually reuses them. A pan often touches LRU order between deliveries.
  private untracked?: { map: ReadonlyMap<string, T>; held: TileAdmissionPlan<T>['held'] }
  private untrackedDirty = false

  get bytes() {
    if (this.untracked && this.untrackedDirty) {
      const { map, held } = this.untracked
      this.residenceBytes = estimatedTileResidencyBytes(residentTiles(map.values(), held))
      this.untrackedDirty = false
    }
    return this.residenceBytes
  }

  reset() {
    this.untracked = undefined
    this.untrackedDirty = false
    this.residenceBytes = 0
    if (!this.mapRef && !this.entries.size && !this.resources.size) return
    this.mapRef = undefined; this.mapSize = 0; this.entries.clear(); this.heldTickets = []
    this.ticketByTile.clear(); this.resources.clear()
    this.minOrder = 0; this.maxOrder = -1
  }

  /** Keep the persistent ledger synced across external LRU map reorders without
   * rebuilding all tickets/nodes. Fails closed to reset() on any structural mismatch. */
  touch(prevMap: ReadonlyMap<string, T>, nextMap: ReadonlyMap<string, T>,
    touched: Iterable<string | T>, preserveRelativeOrder = false) {
    if (this.untracked) {
      if (this.untracked.map === prevMap && nextMap.size === prevMap.size) this.untracked.map = nextMap
      else this.reset()
      return
    }
    if (this.mapRef === undefined) return
    if (this.mapRef !== prevMap || this.mapSize !== nextMap.size) { this.reset(); return }
    if (preserveRelativeOrder) {
      const matched: TrackerTicket<T>[] = [], seen = new Set<TrackerTicket<T>>()
      for (const item of touched) {
        const key = typeof item === 'string' ? item : item.key
        const entry = this.entries.get(key)
        if (!entry) continue
        if (nextMap.get(key) !== entry.tile) { this.reset(); return }
        if ((typeof item === 'string' || entry.tile === item) && !seen.has(entry.ticket)) {
          seen.add(entry.ticket); matched.push(entry.ticket)
        }
      }
      matched.sort((left, right) => left.order - right.order)
      for (const ticket of matched) this.moveTicketToTail(ticket, ++this.maxOrder)
    } else {
      for (const item of touched) {
        const key = typeof item === 'string' ? item : item.key
        const entry = this.entries.get(key)
        if (!entry) continue
        if (nextMap.get(key) !== entry.tile) { this.reset(); return }
        if (typeof item === 'string' || entry.tile === item)
          this.moveTicketToTail(entry.ticket, ++this.maxOrder)
      }
    }
    if (this.heldTickets.length)
      for (const ticket of this.heldTickets) this.moveTicketToTail(ticket, ++this.maxOrder)
    this.mapRef = nextMap
  }

  private addNode(node: TrackerNode<T>, front: boolean) {
    const resource = this.resources.get(node.resource)
    if (!resource) {
      this.resources.set(node.resource, { head: node, tail: node })
      this.residenceBytes += node.size
      return
    }
    if (front) {
      const oldHead = resource.head
      node.next = oldHead; oldHead.prev = node; resource.head = node
      this.residenceBytes += node.size - oldHead.size
      return
    }
    const oldTail = resource.tail
    oldTail.next = node; node.prev = oldTail; resource.tail = node
  }

  private removeNode(node: TrackerNode<T>) {
    const resource = this.resources.get(node.resource)
    if (!resource) throw Error('Unknown tile residency allocation')
    const prev = node.prev, next = node.next
    if (prev === undefined && next === undefined) {
      this.resources.delete(node.resource)
      this.residenceBytes -= node.size
    } else if (prev === undefined) {
      if (next !== undefined) {
        next.prev = undefined; resource.head = next
        this.residenceBytes += next.size - node.size
      }
    } else if (next === undefined) {
      prev.next = undefined; resource.tail = prev
    } else {
      prev.next = next; next.prev = prev
    }
    node.prev = undefined; node.next = undefined
  }

  private moveNodeToTail(node: TrackerNode<T>) {
    const resource = this.resources.get(node.resource)
    if (!resource) throw Error('Unknown tile residency allocation')
    if (resource.tail === node) return
    const prev = node.prev, next = node.next
    if (prev === undefined) {
      if (next === undefined) return
      next.prev = undefined; resource.head = next
      this.residenceBytes += next.size - node.size
    } else if (next === undefined) return
    else { prev.next = next; next.prev = prev }
    const tail = resource.tail
    tail.next = node; node.prev = tail; node.next = undefined; resource.tail = node
  }

  private insertNodeOrdered(node: TrackerNode<T>) {
    const resource = this.resources.get(node.resource)
    if (!resource) {
      this.resources.set(node.resource, { head: node, tail: node })
      this.residenceBytes += node.size
      return
    }
    let before: TrackerNode<T> | undefined = resource.head
    while (before !== undefined && before.ticket.order < node.ticket.order) before = before.next
    if (before === undefined) {
      const tail = resource.tail
      tail.next = node; node.prev = tail; resource.tail = node
      return
    }
    const previous = before.prev
    if (previous === undefined) {
      node.next = before; before.prev = node; resource.head = node
      this.residenceBytes += node.size - before.size
      return
    }
    previous.next = node; node.prev = previous; node.next = before; before.prev = node
  }

  private addTicket(tile: T, order: number, front: boolean) {
    const ticket: TrackerTicket<T> = { tile, order, nodes: [] }
    for (const [resource, size] of tileAllocations(tile)) {
      const node: TrackerNode<T> = { resource, size, ticket }
      ticket.nodes.push(node)
      this.addNode(node, front)
    }
    this.ticketByTile.set(tile, ticket)
    return ticket
  }

  private removeTicket(ticket: TrackerTicket<T>) {
    for (const node of ticket.nodes) this.removeNode(node)
    ticket.nodes = []
    if (this.ticketByTile.get(ticket.tile) === ticket) this.ticketByTile.delete(ticket.tile)
  }

  private moveTicketToTail(ticket: TrackerTicket<T>, order: number) {
    for (const node of ticket.nodes) this.moveNodeToTail(node)
    ticket.order = order
  }

  private initialize(live: ReadonlyMap<string, T>): boolean {
    this.reset()
    for (const [key, tile] of live) {
      if (key !== tile.key || !hasValidTileDimensions(tile)) { this.reset(); return false }
      const ticket = this.addTicket(tile, ++this.maxOrder, false)
      this.entries.set(key, { tile, ticket })
    }
    this.mapRef = live; this.mapSize = live.size
    return true
  }

  /** Update one resident tile after its bytes/linear/bitmap/gpuTile/color or
   * geometry changed in place. Cost is bounded by that tile's allocations. */
  refresh(tile: T) {
    if (this.untracked) {
      this.untrackedDirty = true
      return
    }
    const ticket = this.ticketByTile.get(tile)
    if (!ticket) return
    const nextAllocations = tileAllocations(tile)
    for (const node of ticket.nodes) this.removeNode(node)
    ticket.nodes = []
    for (const [resource, size] of nextAllocations) {
      const node: TrackerNode<T> = { resource, size, ticket }
      ticket.nodes.push(node)
      this.insertNodeOrdered(node)
    }
  }

  /** Exact union bytes of the current residents followed by extra iterables,
   * without enumerating or allocating nodes for the current residents. */
  bytesWith(...groups: Iterable<Payload>[]): number {
    if (this.untracked) {
      const { map, held } = this.untracked
      return estimatedTileResidencyBytes(residentTiles<Payload>(map.values(), held, ...groups))
    }
    if (this.mapRef === undefined) {
      return estimatedTileResidencyBytes(residentTiles<Payload>(...groups))
    }
    let bytes = this.residenceBytes
    const objects = new Set<Payload>(), resources = new Set<object | number>()
    for (const group of groups) for (const tile of group) {
      if (this.ticketByTile.has(tile) || objects.has(tile)) continue
      objects.add(tile)
      for (const [resource, size] of tileAllocations(tile)) {
        if (this.resources.has(resource) || resources.has(resource)) continue
        resources.add(resource); bytes += size
      }
    }
    return bytes
  }

  plan(live: ReadonlyMap<string, T>, incoming: T, options: TileAdmissionOptions<T>): TileAdmissionPlan<T> {
    if (!hasValidTileDimensions(incoming)) {
      const diagnostic = Object.freeze({
        proposedBytes: Number.POSITIVE_INFINITY,
        budgetBytes: options.budget,
        heldCount: 0,
        usedCount: options.used.size,
        pinnedCount: 0,
        incomingBytes: Number.POSITIVE_INFINITY,
        reserveBytes: options.reserveBytes || 0,
      })
      throw new TileAdmissionBudgetError(diagnostic)
    }
    try {
      if (this.mapRef !== live || this.mapSize !== live.size) {
        // Index only a stable map once large enough to amortize node allocation.
        const reusable = live.size >= 16 && this.untracked?.map === live
        if (!reusable || !this.initialize(live)) {
          if (!reusable) this.reset()
          const plan = planTileAdmissionUntracked(live, incoming, options)
          this.untracked = { map: plan.map, held: plan.held }
          this.untrackedDirty = false
          this.residenceBytes = plan.bytes
          return plan
        }
      }
      for (const ticket of this.heldTickets) this.removeTicket(ticket)
      this.heldTickets = []
      const retired = new Set<T>()
      const selected: { key: string; tile: T; ticket: TrackerTicket<T> }[] = []
      for (const tile of options.used) {
        const entry = this.entries.get(tile.key)
        if (entry && entry.tile === tile) selected.push({ key: tile.key, tile, ticket: entry.ticket })
      }
      selected.sort((left, right) => left.ticket.order - right.ticket.order)
      const reorder = selected.length > 0 && selected.length !== live.size
      let map: Map<string, T>
      if (incoming.prefetch) {
        map = new Map()
        map.set(incoming.key, incoming)
        for (const [key, tile] of live) {
          if (key === incoming.key || options.used.has(tile)) continue
          map.set(key, tile)
        }
        for (const entry of selected) {
          if (entry.key === incoming.key) continue
          map.set(entry.key, entry.tile)
        }
        if (reorder) for (const entry of selected)
          this.moveTicketToTail(entry.ticket, ++this.maxOrder)
        const replaced = this.entries.get(incoming.key)
        if (replaced) {
          retired.add(replaced.tile); this.removeTicket(replaced.ticket); this.entries.delete(incoming.key)
        }
        const ticket = this.addTicket(incoming, --this.minOrder, true)
        this.entries.set(incoming.key, { tile: incoming, ticket })
      } else {
        map = new Map(live)
        if (reorder) for (const entry of selected) {
          map.delete(entry.key); map.set(entry.key, entry.tile)
          this.moveTicketToTail(entry.ticket, ++this.maxOrder)
        }
        const replaced = this.entries.get(incoming.key)
        if (replaced) {
          retired.add(replaced.tile); this.removeTicket(replaced.ticket); this.entries.delete(incoming.key)
          map.delete(incoming.key)
        }
        const ticket = this.addTicket(incoming, ++this.maxOrder, false)
        this.entries.set(incoming.key, { tile: incoming, ticket })
        map.set(incoming.key, incoming)
      }
      const seenHeld = new Set<T>(), held: T[] = []
      let invalidHeld = false
      for (const tile of options.held) {
        if (seenHeld.has(tile)) continue
        seenHeld.add(tile)
        if (map.get(tile.key) === tile) continue
        held.push(tile)
        if (!hasValidTileDimensions(tile)) invalidHeld = true
      }
      if (invalidHeld) {
        let pinnedCount = 0
        for (const [key, tile] of map) if (options.pinned(key, tile)) pinnedCount++
        const diagnostic = Object.freeze({
          proposedBytes: Number.POSITIVE_INFINITY,
          budgetBytes: options.budget,
          heldCount: held.length,
          usedCount: options.used.size,
          pinnedCount,
          incomingBytes: tileResidencyBytes(incoming),
          reserveBytes: options.reserveBytes || 0,
        })
        throw new TileAdmissionBudgetError(diagnostic)
      }
      for (const tile of held) {
        this.heldTickets.push(this.addTicket(tile, ++this.maxOrder, false))
      }
      const bytes = this.residenceBytes
      const pinned = (!Number.isFinite(bytes) || bytes < 0 || bytes > options.budget) ? new Set<string>() : undefined
      let pinnedCount = 0
      for (const [key, tile] of map) if (options.pinned(key, tile)) {
        pinnedCount++
        if (pinned) pinned.add(key)
      }
      if (pinned) {
        for (const [key, tile] of map) {
          if (Number.isFinite(this.residenceBytes) && this.residenceBytes >= 0 && this.residenceBytes <= options.budget) break
          if (key === incoming.key || tile === incoming || pinned.has(key) || options.used.has(tile)) continue
          map.delete(key); retired.add(tile)
          const entry = this.entries.get(key)
          if (entry) { this.removeTicket(entry.ticket); this.entries.delete(key) }
        }
      }
      const finalBytes = this.residenceBytes
      const diagnostic = Object.freeze({ proposedBytes: finalBytes, budgetBytes: options.budget,
        heldCount: held.length, usedCount: options.used.size, pinnedCount,
        incomingBytes: tileResidencyBytes(incoming), reserveBytes: options.reserveBytes || 0 })
      if (!Number.isSafeInteger(options.budget) || options.budget < 0 || !Number.isFinite(finalBytes) || finalBytes < 0 || finalBytes > options.budget)
        throw new TileAdmissionBudgetError(diagnostic)
      this.mapRef = map; this.mapSize = map.size
      return { map, retired, bytes: finalBytes, held, diagnostic }
    } catch (error) {
      this.reset()
      throw error
    }
  }
}

function planTileAdmissionUntracked<T extends AdmissionTile>(live: ReadonlyMap<string, T>, incoming: T,
  options: TileAdmissionOptions<T>): TileAdmissionPlan<T> {
  if (!hasValidTileDimensions(incoming)) {
    const diagnostic = Object.freeze({
      proposedBytes: Number.POSITIVE_INFINITY,
      budgetBytes: options.budget,
      heldCount: 0,
      usedCount: options.used.size,
      pinnedCount: 0,
      incomingBytes: Number.POSITIVE_INFINITY,
      reserveBytes: options.reserveBytes || 0,
    })
    throw new TileAdmissionBudgetError(diagnostic)
  }
  const map = touchCompositeContributors(live, options.used), retired = new Set<T>()
  const replaced = map.get(incoming.key)
  if (replaced) retired.add(replaced)
  map.delete(incoming.key)
  if (incoming.prefetch) {
    const rest = [...map]
    map.clear(); map.set(incoming.key, incoming)
    for (const [key, value] of rest) map.set(key, value)
  } else map.set(incoming.key, incoming)
  const seenHeld = new Set<T>(), held: T[] = []
  for (const tile of options.held) {
    if (seenHeld.has(tile)) continue
    seenHeld.add(tile)
    if (map.get(tile.key) !== tile) held.push(tile)
  }
  const allValid = () => {
    for (const tile of residentTiles(map.values(), held)) {
      if (!hasValidTileDimensions(tile)) return false
    }
    return true
  }
  let bytes = allValid() ? estimatedTileResidencyBytes(residentTiles(map.values(), held)) : Number.POSITIVE_INFINITY
  // Most incoming tiles fit outright. Only eviction needs a removable ledger
  // that records every alias owner for each backing allocation.
  const pinned = (!Number.isFinite(bytes) || bytes < 0 || bytes > options.budget) ? new Set<string>() : undefined
  let pinnedCount = 0
  for (const [key, tile] of map) if (options.pinned(key, tile)) {
    pinnedCount++
    if (pinned) pinned.add(key)
  }
  if (pinned) {
    const ledger = new TileResidencyLedger(residentTiles(map.values(), held))
    for (const [key, tile] of map) {
      if (Number.isFinite(ledger.bytes) && ledger.bytes >= 0 && ledger.bytes <= options.budget) break
      if (key === incoming.key || tile === incoming || pinned.has(key) || options.used.has(tile)) continue
      map.delete(key); retired.add(tile); ledger.remove(tile)
    }
    bytes = allValid() ? ledger.bytes : Number.POSITIVE_INFINITY
  }
  const diagnostic = Object.freeze({ proposedBytes: bytes, budgetBytes: options.budget, heldCount: held.length,
    usedCount: options.used.size, pinnedCount, incomingBytes: tileResidencyBytes(incoming),
    reserveBytes: options.reserveBytes || 0 })
  if (!Number.isSafeInteger(options.budget) || options.budget < 0 || !Number.isFinite(bytes) || bytes < 0 || bytes > options.budget)
    throw new TileAdmissionBudgetError(diagnostic)
  return { map, retired, bytes, held, diagnostic }
}

/** Plan the complete admission before touching live readiness or payloads.
 * In particular, discovering that all remaining pixels are protected must
 * leave earlier eviction candidates and same-key residents usable. */
export function planTileAdmission<T extends AdmissionTile>(live: ReadonlyMap<string, T>, incoming: T,
  options: TileAdmissionOptions<T>): TileAdmissionPlan<T> {
  return options.tracker
    ? options.tracker.plan(live, incoming, options)
    : planTileAdmissionUntracked(live, incoming, options)
}

/** Failed admission transfers no live ownership. Aliased bitmaps/handles may
 * still belong to an earlier successful delivery or the held display. */
export function retireRejectedTile<T extends AdmissionTile>(incoming: T, survivors: Iterable<T>,
  retirement: BitmapRetirement, release: (ids: number[]) => void) {
  const live = [...survivors]
  try { retirement.retire([incoming], live) }
  finally {
    if (incoming.gpuTile !== undefined && !live.some(tile => tile.gpuTile === incoming.gpuTile)) release([incoming.gpuTile])
  }
}
