import type { Bounds } from './model'
import type { SceneEntry } from './geometry'

/** Exact cell range of `b`, or null when it must not be enumerated. The
 * predicate checks run directly on the four numbers: this is called once per
 * scene entry on every index rebuild and once per query, so the previous
 * array-plus-`every` form allocated two arrays and two closures per call. */
function boundedCellRange(b: Bounds, limit: number) {
  const left = b.x, top = b.y, w = b.width, h = b.height
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w < 0 ||
    h < 0
  )
    return null
  const x = Math.floor(left / 256),
    right = Math.floor((left + w) / 256),
    y = Math.floor(top / 256),
    bottom = Math.floor((top + h) / 256)
  // Finite composed transforms can exceed integer precision even when a tiny
  // shape rounds to a single cell. Iterating that world cell with x++ can stall.
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(right) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(bottom)
  )
    return null
  const width = right - x + 1,
    height = bottom - y + 1
  if (
    width < 1 ||
    height < 1 ||
    width > limit ||
    height > limit ||
    width * height > limit
  )
    return null
  return { x, y, width, height }
}
const CELL_KEY_BIAS = 33554432
const CELL_KEY_STRIDE = 67108864
const MAX_OVERLAY_DEPTH = 16

/** Pack integer grid cell coordinates into an exact IEEE-754 integer key
 * (avoids per-cell template string allocation on every drag & hit-test query). */
function spatialCellKey(cx: number, cy: number): number | string {
  const bx = cx + CELL_KEY_BIAS
  const by = cy + CELL_KEY_BIAS
  if (bx >= 0 && bx < CELL_KEY_STRIDE && by >= 0 && by < CELL_KEY_STRIDE) {
    return bx * CELL_KEY_STRIDE + by
  }
  return `${cx},${cy}`
}

type Entry = Pick<SceneEntry, 'id' | 'bounds' | 'hitBounds'>
type Key = number | string
type SpatialGrid = {
  cells: Map<Key, number[]>
  depth: number
  parent?: SpatialGrid
}

// One allocation per block of up to 256 paint ranks. Each block contains
// contiguous minX, minY, maxX and maxY columns. Keep the original Float64
// additions (including overflow) used by intersects, without narrowing to
// float32 even when the scene is destined for an ordinary SDR display.
const BLOCK_SHIFT = 8
const BLOCK_SIZE = 1 << BLOCK_SHIFT
const BLOCK_MASK = BLOCK_SIZE - 1

class HitColumns {
  private readonly blocks: Float64Array[]

  constructor(count: number, previous?: HitColumns) {
    this.blocks = previous ? previous.blocks.slice() : []
    if (!previous) {
      for (let i = 0; i < count; i += BLOCK_SIZE)
        this.blocks.push(new Float64Array(4 * Math.min(BLOCK_SIZE, count - i)))
    }
  }

  write(rank: number, b: Bounds, previous?: HitColumns) {
    const block = rank >>> BLOCK_SHIFT, row = rank & BLOCK_MASK
    let values = this.blocks[block]
    const stride = values.length >>> 2
    const right = b.x + b.width, bottom = b.y + b.height
    if (previous && previous.blocks[block] === values) {
      if (Object.is(values[row], b.x) && Object.is(values[stride + row], b.y) &&
          Object.is(values[2 * stride + row], right) && Object.is(values[3 * stride + row], bottom)) return
      values = this.blocks[block] = values.slice()
    }
    values[row] = b.x
    values[stride + row] = b.y
    values[2 * stride + row] = right
    values[3 * stride + row] = bottom
  }

  scan<T>(entries: readonly T[], hits: T[], left: number, top: number, right: number, bottom: number) {
    for (let block = 0; block < this.blocks.length; block++) {
      const values = this.blocks[block], stride = values.length >>> 2, base = block * BLOCK_SIZE
      for (let i = 0; i < stride; i++) {
        if (values[i] <= right && values[2 * stride + i] >= left &&
            values[stride + i] <= bottom && values[3 * stride + i] >= top) hits.push(entries[base + i])
      }
    }
    return hits
  }

  intersects(rank: number, left: number, top: number, right: number, bottom: number) {
    const values = this.blocks[rank >>> BLOCK_SHIFT], row = rank & BLOCK_MASK, stride = values.length >>> 2
    return values[row] <= right && values[2 * stride + row] >= left &&
      values[stride + row] <= bottom && values[3 * stride + row] >= top
  }
}

type Change<T> = { removed: readonly T[]; added: readonly T[] }
type CellChange = { removed: Set<number>; added: number[] }
const paintOrder = (a: number, b: number) => a - b
const changedCell = (base: number[], change: CellChange) =>
  base.filter(rank => !change.removed.has(rank)).concat(change.added).sort(paintOrder)

/** One immutable scene projection. Only numeric paint ranks enter the grid
 * and overlay chain, so an old cell never retains a retired scene entry. */
export class SpatialIndex<T extends Entry = SceneEntry> {
  private grid: SpatialGrid = { cells: new Map(), depth: 0 }
  private large: number[] = []
  private readonly ranks: ReadonlyMap<string, number>
  private readonly columns: HitColumns
  private queryMarks = new Uint32Array(0)
  private queryGeneration = 0
  private readonly matches: number[] = []

  private lookupCell(key: Key): number[] | undefined {
    let cur: SpatialGrid | undefined = this.grid
    while (cur) {
      const hit = cur.cells.get(key)
      if (hit !== undefined) return hit.length ? hit : undefined
      cur = cur.parent
    }
    return undefined
  }

  private materializeCells(): Map<Key, number[]> {
    const chain: SpatialGrid[] = []
    let cur: SpatialGrid | undefined = this.grid
    while (cur) {
      chain.push(cur)
      cur = cur.parent
    }
    const flat = new Map<Key, number[]>()
    for (let i = chain.length - 1; i >= 0; i--) {
      for (const [key, list] of chain[i].cells) {
        if (list.length) flat.set(key, list)
        else flat.delete(key)
      }
    }
    return flat
  }

  constructor(public readonly entries: T[], previous?: SpatialIndex<T>, unchangedOrder?: Change<T>,
    sceneRanks?: ReadonlyMap<string, number>) {
    // The scene producer certifies untouched ranks. A changed order or an
    // incompatible delta needs a cold rank table, including cells whose
    // geometry stayed in place but whose numeric paint order changed.
    if (previous && unchangedOrder) {
      const changed = previous.changedRanks(entries, unchangedOrder)
      if (changed) {
        this.ranks = previous.ranks
        this.columns = new HitColumns(entries.length, previous.columns)
        this.patch(previous, unchangedOrder, changed)
        return
      }
    }
    // The canvas has already numbered the same scene. Standalone indexes
    // also accept repeated keys and must preserve their legacy tie rules.
    const ownRanks = sceneRanks ? undefined : new Map<string, number>()
    this.ranks = ownRanks ?? sceneRanks ?? new Map()
    this.columns = new HitColumns(entries.length)
    for (let rank = 0; rank < entries.length; rank++) {
      const entry = entries[rank], box = entry.hitBounds ?? entry.bounds
      ownRanks?.set(entry.id, rank)
      this.columns.write(rank, box)
      const range = boundedCellRange(box, 256)
      if (!range) {
        this.large.push(rank)
        continue
      }
      for (let x = 0; x < range.width; x++) {
        const cx = range.x + x
        for (let y = 0; y < range.height; y++) {
          const key = spatialCellKey(cx, range.y + y)
          let cell = this.grid.cells.get(key)
          if (!cell) {
            cell = []
            this.grid.cells.set(key, cell)
          }
          cell.push(rank)
        }
      }
    }
  }

  private changedRanks(entries: T[], { removed, added }: Change<T>) {
    if (entries.length !== this.entries.length || removed.length !== added.length ||
        this.ranks.size !== this.entries.length) return
    const seen = removed.length > 1 ? new Set<number>() : undefined
    const changed: number[] = []
    for (let i = 0; i < removed.length; i++) {
      const rank = this.ranks.get(removed[i].id)
      if (rank === undefined || this.entries[rank] !== removed[i] || entries[rank] !== added[i] ||
          added[i].id !== removed[i].id || seen?.has(rank)) return
      seen?.add(rank)
      changed.push(rank)
    }
    return changed
  }

  private patch(previous: SpatialIndex<T>, { removed, added }: Change<T>, ranks: number[]) {
    const touched = new Map<Key, CellChange>()
    const large: CellChange = { removed: new Set(), added: [] }
    const update = (rank: number, range: ReturnType<typeof boundedCellRange>, add: boolean) => {
      if (!range) {
        if (add) large.added.push(rank)
        else large.removed.add(rank)
        return
      }
      for (let x = 0; x < range.width; x++) {
        const cx = range.x + x
        for (let y = 0; y < range.height; y++) {
          const key = spatialCellKey(cx, range.y + y)
          let change = touched.get(key)
          if (!change) {
            change = { removed: new Set(), added: [] }
            touched.set(key, change)
          }
          if (add) change.added.push(rank)
          else change.removed.add(rank)
        }
      }
    }
    for (let i = 0; i < removed.length; i++) {
      const old = removed[i], next = added[i]
      const rank = ranks[i]
      const box = next.hitBounds ?? next.bounds
      this.columns.write(rank, box, previous.columns)
      const before = boundedCellRange(old.hitBounds ?? old.bounds, 256)
      const after = boundedCellRange(box, 256)
      // Numeric ranks are stable, so in-cell drags only change the columns.
      if (!before && !after || before && after && before.x === after.x && before.y === after.y &&
          before.width === after.width && before.height === after.height) continue
      update(rank, before, false)
      update(rank, after, true)
    }
    this.large = large.removed.size || large.added.length ? changedCell(previous.large, large) : previous.large
    if (!touched.size) {
      this.grid = previous.grid
      return
    }
    const compact = previous.grid.depth >= MAX_OVERLAY_DEPTH
    if (compact) this.grid.cells = previous.materializeCells()
    else {
      this.grid.parent = previous.grid
      this.grid.depth = previous.grid.depth + 1
    }
    for (const [key, change] of touched) {
      const cell = changedCell(previous.lookupCell(key) ?? [], change)
      if (compact && !cell.length) this.grid.cells.delete(key)
      else this.grid.cells.set(key, cell) // Empty buckets shadow parent cells.
    }
  }

  // Legacy standalone material lists can carry duplicate ids. A single-cell
  // lookup retains all matches in stable last-id rank order, while multi-cell
  // lookups visit only the first occurrence of each id in grid traversal.
  private queryAliases(b: Bounds, range: NonNullable<ReturnType<typeof boundedCellRange>>) {
    const found: T[] = [], seen = range.width === 1 && range.height === 1 && !this.large.length
      ? undefined : new Set<string>()
    const visit = (rank: number) => {
      const entry = this.entries[rank]
      if (seen?.has(entry.id)) return
      seen?.add(entry.id)
      if (this.columns.intersects(rank, b.x, b.y, b.x + b.width, b.y + b.height)) found.push(entry)
    }
    for (let x = 0; x < range.width; x++) for (let y = 0; y < range.height; y++) {
      const cell = this.lookupCell(spatialCellKey(range.x + x, range.y + y))
      if (cell) cell.forEach(visit)
    }
    this.large.forEach(visit)
    return found.sort((a, b) => (this.ranks.get(a.id) ?? -1) - (this.ranks.get(b.id) ?? -1))
  }

  query(b: Bounds): T[] {
    const range = boundedCellRange(b, 4096)
    const left = b.x, top = b.y, right = left + b.width, bottom = top + b.height
    const hits: T[] = []
    if (!range) return this.columns.scan(this.entries, hits, left, top, right, bottom)
    if (this.ranks.size !== this.entries.length) return this.queryAliases(b, range)
    if (range.width === 1 && range.height === 1 && !this.large.length) {
      const cell = this.lookupCell(spatialCellKey(range.x, range.y))
      if (!cell) return hits
      for (let i = 0; i < cell.length; i++) {
        const rank = cell[i]
        if (this.columns.intersects(rank, left, top, right, bottom)) hits.push(this.entries[rank])
      }
      return hits
    }
    if (this.queryMarks.length < this.entries.length) {
      this.queryMarks = new Uint32Array(this.entries.length)
      this.queryGeneration = 0
    }
    this.queryGeneration = (this.queryGeneration + 1) >>> 0
    if (this.queryGeneration === 0) {
      this.queryMarks.fill(0)
      this.queryGeneration = 1
    }
    const generation = this.queryGeneration, marks = this.queryMarks, found = this.matches
    found.length = 0
    let lastRank = -1, ordered = true
    for (let x = 0; x < range.width; x++) {
      const cx = range.x + x
      for (let y = 0; y < range.height; y++) {
        const cell = this.lookupCell(spatialCellKey(cx, range.y + y))
        if (!cell) continue
        for (const rank of cell) {
          if (marks[rank] === generation) continue
          marks[rank] = generation
          if (!this.columns.intersects(rank, left, top, right, bottom)) continue
          if (rank < lastRank) ordered = false
          lastRank = rank
          found.push(rank)
        }
      }
    }
    for (const rank of this.large) {
      if (!this.columns.intersects(rank, left, top, right, bottom)) continue
      if (rank < lastRank) ordered = false
      lastRank = rank
      found.push(rank)
    }
    if (!ordered) found.sort(paintOrder)
    for (const rank of found) hits.push(this.entries[rank])
    return hits
  }
}
