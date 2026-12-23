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
  // Keep ordinary coordinates in the signed 31-bit integer range. These
  // keys cannot collide with the wider nonnegative or string domains.
  if (cx >= -16384 && cx < 16384 && cy >= -16384 && cy < 16384)
    return -1 - ((cx + 16384) * 32768 + cy + 16384)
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

// One allocation per block of up to 128 paint ranks. Each block contains
// contiguous minX, minY, maxX and maxY columns. Keep the original Float64
// additions (including overflow) used by intersects, without narrowing to
// float32 even when the scene is destined for an ordinary SDR display.
const BLOCK_SHIFT = 7
const EMPTY_MARKS = new Uint32Array(0)
const BLOCK_SIZE = 1 << BLOCK_SHIFT
const BLOCK_MASK = BLOCK_SIZE - 1

// For frequently sampled dense cells, keep one bit per paint position
// in each 32px X/Y band of the 256px grid. Only a shortlist: all candidate
// hits still pass the very same binary64 rectangle intersection.
const BANDS = 8
const MIN_DENSE_CELL = 32
const MAX_BAND_BYTES = 256 * 1024
const band = (coord: number, origin: number) => Math.max(0, Math.min(BANDS - 1, Math.floor(coord / 32) - origin))

class HitColumns {
  private readonly blocks: Float64Array[]
  private scanBounds?: Float64Array
  private scanned = false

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

  // Wide queries can exceed the enumeration budget. After the first scan,
  // cache a conservative interval per 128 ranks on this snapshot. Include
  // both endpoints so reversed boxes keep their original comparison rules;
  // any NaN forces examination of the affected axis.
  private blockExtents() {
    const out = new Float64Array(this.blocks.length * 4)
    for (let block = 0; block < this.blocks.length; block++) {
      const values = this.blocks[block], stride = values.length >>> 2
      let x = Infinity, y = Infinity, endX = -Infinity, endY = -Infinity
      for (let i = 0; i < stride; i++) {
        x = Math.min(x, values[i], values[2 * stride + i])
        y = Math.min(y, values[stride + i], values[3 * stride + i])
        endX = Math.max(endX, values[i], values[2 * stride + i])
        endY = Math.max(endY, values[stride + i], values[3 * stride + i])
      }
      out[4 * block] = x
      out[4 * block + 1] = y
      out[4 * block + 2] = endX
      out[4 * block + 3] = endY
    }
    return out
  }

  scan<T>(entries: readonly T[], hits: T[], left: number, top: number, right: number, bottom: number) {
    if (this.scanned && this.blocks.length > 1) this.scanBounds ??= this.blockExtents()
    this.scanned = true
    const bounds = this.scanBounds
    for (let block = 0; block < this.blocks.length; block++) {
      const values = this.blocks[block], stride = values.length >>> 2, base = block * BLOCK_SIZE
      if (bounds) {
        const offset = 4 * block
        const x = bounds[offset], y = bounds[offset + 1], endX = bounds[offset + 2], endY = bounds[offset + 3]
        if (right < x || left > endX || bottom < y || top > endY) continue
        if (left <= x && top <= y && right >= endX && bottom >= endY) {
          for (let i = 0; i < stride; i++) hits.push(entries[base + i])
          continue
        }
      }
      for (let i = 0; i < stride; i++) {
        if (values[i] <= right && values[2 * stride + i] >= left &&
            values[stride + i] <= bottom && values[3 * stride + i] >= top) hits.push(entries[base + i])
      }
    }
    return hits
  }

  bands(cell: number[], x: number, y: number, words: number) {
    const masks = new Uint32Array(2 * BANDS * words)
    for (let i = 0; i < cell.length; i++) {
      const rank = cell[i], values = this.blocks[rank >>> BLOCK_SHIFT], row = rank & BLOCK_MASK
      const stride = values.length >>> 2, word = i >>> 5, bit = 1 << (i & 31)
      const left = band(values[row], x), right = band(values[2 * stride + row], x)
      const top = band(values[stride + row], y), bottom = band(values[3 * stride + row], y)
      for (let j = left; j <= right; j++) masks[j * words + word] |= bit
      for (let j = top; j <= bottom; j++) masks[(j + BANDS) * words + word] |= bit
    }
    return masks
  }

  intersects(rank: number, left: number, top: number, right: number, bottom: number) {
    const values = this.blocks[rank >>> BLOCK_SHIFT], row = rank & BLOCK_MASK, stride = values.length >>> 2
    return values[row] <= right && values[2 * stride + row] >= left &&
      values[stride + row] <= bottom && values[3 * stride + row] >= top
  }
}

type Change<T> = { removed: readonly T[]; added: readonly T[] }
type CellChange = { removed: Set<number>; added: number[] }
type GridChange = { touched: Map<Key, CellChange>; large: CellChange }
const paintOrder = (a: number, b: number) => a - b
const changedCell = (base: number[], change: CellChange) =>
  base.filter(rank => !change.removed.has(rank)).concat(change.added).sort(paintOrder)

function recordChange({ touched, large }: GridChange,
  rank: number, range: ReturnType<typeof boundedCellRange>, add: boolean) {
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

/** One immutable scene projection. Only numeric paint ranks enter the grid
 * and overlay chain, so an old cell never retains a retired scene entry. */
export class SpatialIndex<T extends Entry = SceneEntry> {
  private readonly grid: SpatialGrid
  private large: number[] = []
  private readonly ranks: ReadonlyMap<string, number>
  private readonly columns: HitColumns
  private matchedRanks = EMPTY_MARKS
  private readonly matchedWords: number[] = []
  // Per-snapshot only. In-cell pose deltas can share the same grid array
  // with a different set of band memberships.
  private masks?: Map<number[], Uint32Array>
  private maskBytes = 0
  private smallQueries = 0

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
        this.grid = this.patch(previous, unchangedOrder, changed)
        return
      }
    }
    // The canvas has already numbered the same scene. Standalone indexes
    // also accept repeated keys and must preserve their legacy tie rules.
    const ownRanks = sceneRanks ? undefined : new Map<string, number>()
    this.ranks = ownRanks ?? sceneRanks ?? new Map()
    this.columns = new HitColumns(entries.length)
    this.grid = { cells: new Map(), depth: 0 }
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
    // A same-cell pose updates columns only. Do not allocate a new grid,
    // a changes map or oversized-row sets until membership actually changes.
    let edits: GridChange | undefined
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
      edits ??= { touched: new Map(), large: { removed: new Set(), added: [] } }
      recordChange(edits, rank, before, false)
      recordChange(edits, rank, after, true)
    }
    if (!edits) {
      this.large = previous.large
      return previous.grid
    }
    const { touched, large } = edits
    this.large = large.removed.size || large.added.length ? changedCell(previous.large, large) : previous.large
    const compact = previous.grid.depth >= MAX_OVERLAY_DEPTH
    const grid: SpatialGrid = compact ? { cells: previous.materializeCells(), depth: 0 }
      : { cells: new Map(), parent: previous.grid, depth: previous.grid.depth + 1 }
    for (const [key, change] of touched) {
      const cell = changedCell(previous.lookupCell(key) ?? [], change)
      if (compact && !cell.length) grid.cells.delete(key)
      else grid.cells.set(key, cell) // Empty buckets shadow parent cells.
    }
    return grid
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

  /** Read-only O(1) entry lookup. Duplicate ids keep their last entry in
   * `entries`, matching a Map built from `entries.map((entry, rank) => ...)`. */
  entryFor(id: string): T | undefined {
    const rank = this.ranks.get(id)
    return rank === undefined ? undefined : this.entries[rank]
  }

  /** Read-only O(1) paint rank, with the same last-wins rule for duplicate ids. */
  rankFor(id: string): number | undefined {
    return this.ranks.get(id)
  }

  /** Buckets can overlap. Track ranks in a bitset, sorting only nonempty
   * word addresses rather than all hits. Ascending set bits restore painter
   * order and prevent the same tile-spanning node from appearing twice. */
  private record(rank: number) {
    const word = rank >>> 5
    if (!this.matchedRanks[word]) this.matchedWords.push(word)
    this.matchedRanks[word] |= 1 << (rank & 31)
  }

  private collectSmall(cell: number[], x: number, y: number,
    left: number, top: number, right: number, bottom: number, hits?: T[]) {
    const words = Math.ceil(cell.length / 32)
    let masks = this.masks?.get(cell)
    if (!masks && this.maskBytes + words * 2 * BANDS * 4 <= MAX_BAND_BYTES) {
      masks = this.columns.bands(cell, x, y, words)
      this.masks ??= new Map()
      this.masks.set(cell, masks)
      this.maskBytes += masks.byteLength
    }
    if (!masks) return false
    const i0 = band(left, x), i1 = band(right, x), j0 = band(top, y), j1 = band(bottom, y)
    // With very large coordinates, rounding the high endpoint can span
    // more than two bands even if the input width was <= 32.
    if (i1 - i0 > 1 || j1 - j0 > 1) return false
    const a = i0 * words, b = i1 * words, c = (BANDS + j0) * words, d = (BANDS + j1) * words
    for (let i = 0; i < words; i++) {
      let bits = (masks[a + i] | masks[b + i]) & (masks[c + i] | masks[d + i])
      while (bits) {
        const rank = cell[i * 32 + 31 - Math.clz32(bits & -bits)]
        bits &= bits - 1
        if (!this.columns.intersects(rank, left, top, right, bottom)) continue
        if (hits) hits.push(this.entries[rank])
        else this.record(rank)
      }
    }
    return true
  }

  query(b: Bounds): T[] {
    const range = boundedCellRange(b, 4096)
    const left = b.x, top = b.y, right = left + b.width, bottom = top + b.height
    const hits: T[] = []
    if (!range) return this.columns.scan(this.entries, hits, left, top, right, bottom)
    if (this.ranks.size !== this.entries.length) return this.queryAliases(b, range)
    // One-shot indexes and newly moved poses pay no band construction cost.
    const small = b.width <= 32 && b.height <= 32
    const narrow = small && this.smallQueries >= 8
    if (small && !narrow) this.smallQueries++
    if (range.width === 1 && range.height === 1 && !this.large.length) {
      const cell = this.lookupCell(spatialCellKey(range.x, range.y))
      if (!cell) return hits
      if (narrow && cell.length >= MIN_DENSE_CELL &&
          this.collectSmall(cell, range.x * BANDS, range.y * BANDS, left, top, right, bottom, hits)) return hits
      for (let i = 0; i < cell.length; i++) {
        const rank = cell[i]
        if (this.columns.intersects(rank, left, top, right, bottom)) hits.push(this.entries[rank])
      }
      return hits
    }
    const wordCount = Math.ceil(this.entries.length / 32)
    if (this.matchedRanks.length < wordCount) this.matchedRanks = new Uint32Array(wordCount)
    const marks = this.matchedRanks, words = this.matchedWords
    for (let x = 0; x < range.width; x++) {
      const cx = range.x + x
      for (let y = 0; y < range.height; y++) {
        const cy = range.y + y, cell = this.lookupCell(spatialCellKey(cx, cy))
        if (!cell) continue
        if (narrow && cell.length >= MIN_DENSE_CELL &&
            this.collectSmall(cell, cx * BANDS, cy * BANDS, left, top, right, bottom)) continue
        for (const rank of cell) {
          if (marks[rank >>> 5] & (1 << (rank & 31))) continue
          if (this.columns.intersects(rank, left, top, right, bottom)) this.record(rank)
        }
      }
    }
    for (const rank of this.large)
      if (this.columns.intersects(rank, left, top, right, bottom)) this.record(rank)
    try {
      if (words.length > 1) words.sort(paintOrder)
      for (const word of words) {
        let bits = marks[word]
        while (bits) {
          const rank = word * 32 + 31 - Math.clz32(bits & -bits)
          bits &= bits - 1
          hits.push(this.entries[rank])
        }
      }
      return hits
    } finally {
      // Also clear scratch when reading a caller-owned row throws.
      for (const word of words) marks[word] = 0
      words.length = 0
    }
  }
}
