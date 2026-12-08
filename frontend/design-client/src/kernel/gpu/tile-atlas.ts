/** 1px replicated-border GPU TileAtlas packer (Penpot `TileAtlas` pattern).
 *
 * Packing uniform or shelf-aligned tiles into one GPU texture atlas with a 1px
 * replicated border prevents linear-filter edge bleeding across neighboring
 * slots while collapsing N texture binds per frame into 1. */

export const TILE_ATLAS_BORDER = 1

export interface AtlasSlot {
  readonly serial: number
  /** Outer pixel origin inside the atlas (includes the 1px border). */
  readonly x: number
  readonly y: number
  /** Inner tile pixel dimensions (excluding border). */
  readonly width: number
  readonly height: number
  /** Inner UV box `[u0, v0, uSpan, vSpan]` mapping `[0, 1]^2` onto the tile's
   * interior texels so bilinear taps at tile edges stay within the replicated border. */
  readonly uvBox: readonly [number, number, number, number]
}

interface Shelf {
  readonly y: number
  readonly height: number
  nextX: number
  freeSpans: { x: number; width: number }[]
}

/** Pure host-bounded shelf packer with 1px replicated borders per tile. */
export class TileAtlasPacker {
  private readonly shelves: Shelf[] = []
  private readonly slots = new Map<number, { slot: AtlasSlot; shelfIndex: number }>()
  private nextY = 0

  constructor(
    readonly width: number,
    readonly height: number,
    readonly border = TILE_ATLAS_BORDER,
  ) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 4 || height < 4) {
      throw new Error('Invalid TileAtlas dimensions')
    }
  }

  get size(): number {
    return this.slots.size
  }

  get bytes(): number {
    return this.width * this.height * 4
  }

  get(serial: number): AtlasSlot | undefined {
    return this.slots.get(serial)?.slot
  }

  allocate(serial: number, tileW: number, tileH: number): AtlasSlot | undefined {
    const existing = this.slots.get(serial)
    if (existing) return existing.slot
    if (tileW <= 0 || tileH <= 0) return undefined
    const paddedW = tileW + this.border * 2
    const paddedH = tileH + this.border * 2
    if (paddedW > this.width || paddedH > this.height) return undefined

    // 1. Try reusing a free span or remaining tail on a matching-height shelf.
    for (let sIdx = 0; sIdx < this.shelves.length; sIdx++) {
      const shelf = this.shelves[sIdx]
      if (shelf.height < paddedH || shelf.height > paddedH + 64) continue
      const freeIdx = shelf.freeSpans.findIndex(span => span.width >= paddedW)
      if (freeIdx >= 0) {
        const span = shelf.freeSpans[freeIdx]
        const x = span.x
        if (span.width === paddedW) shelf.freeSpans.splice(freeIdx, 1)
        else {
          span.x += paddedW
          span.width -= paddedW
        }
        return this.commit(serial, x, shelf.y, tileW, tileH, sIdx)
      }
      if (shelf.nextX + paddedW <= this.width) {
        const x = shelf.nextX
        shelf.nextX += paddedW
        return this.commit(serial, x, shelf.y, tileW, tileH, sIdx)
      }
    }

    // 2. Open a new shelf if vertical capacity allows.
    if (this.nextY + paddedH > this.height) return undefined
    const sIdx = this.shelves.length
    const y = this.nextY
    this.nextY += paddedH
    this.shelves.push({ y, height: paddedH, nextX: paddedW, freeSpans: [] })
    return this.commit(serial, 0, y, tileW, tileH, sIdx)
  }

  free(serial: number): boolean {
    const entry = this.slots.get(serial)
    if (!entry) return false
    this.slots.delete(serial)
    const shelf = this.shelves[entry.shelfIndex]
    if (shelf) {
      const paddedW = entry.slot.width + this.border * 2
      shelf.freeSpans.push({ x: entry.slot.x, width: paddedW })
      shelf.freeSpans.sort((a, b) => a.x - b.x)
      // Coalesce adjacent free spans on the shelf.
      for (let i = 0; i + 1 < shelf.freeSpans.length;) {
        const cur = shelf.freeSpans[i]
        const nxt = shelf.freeSpans[i + 1]
        if (cur.x + cur.width === nxt.x) {
          cur.width += nxt.width
          shelf.freeSpans.splice(i + 1, 1)
        } else {
          i++
        }
      }
    }
    return true
  }

  clear() {
    this.slots.clear()
    this.shelves.length = 0
    this.nextY = 0
  }

  private commit(serial: number, x: number, y: number, width: number, height: number, shelfIndex: number): AtlasSlot {
    const uvBox: readonly [number, number, number, number] = [
      (x + this.border) / this.width,
      (y + this.border) / this.height,
      width / this.width,
      height / this.height,
    ]
    const slot: AtlasSlot = { serial, x, y, width, height, uvBox }
    this.slots.set(serial, { slot, shelfIndex })
    return slot
  }
}

/** Produce an RGBA8 `(w + 2) * (h + 2)` buffer whose 1px perimeter replicates
 * the nearest edge/corner texels of `src` (`w * h * 4`). Prevents bilinear
 * filter bleed across adjacent TileAtlas slots without modifying interior bits. */
export function replicateTileBorderRGBA(src: Uint8Array, w: number, h: number): Uint8Array {
  if (w <= 0 || h <= 0 || src.byteLength !== w * h * 4) {
    throw new Error('Invalid RGBA tile buffer for border replication')
  }
  const pw = w + 2
  const ph = h + 2
  const out = new Uint8Array(pw * ph * 4)
  const rowBytes = w * 4
  const dstRowBytes = pw * 4

  for (let y = 0; y < h; y++) {
    const srcOff = y * rowBytes
    const dstOff = (y + 1) * dstRowBytes
    // Left replicated border pixel
    out.set(src.subarray(srcOff, srcOff + 4), dstOff)
    // Interior scanline
    out.set(src.subarray(srcOff, srcOff + rowBytes), dstOff + 4)
    // Right replicated border pixel
    out.set(src.subarray(srcOff + rowBytes - 4, srcOff + rowBytes), dstOff + 4 + rowBytes)
  }
  // Top border row = copy of first interior row (including replicated corners)
  out.set(out.subarray(dstRowBytes, dstRowBytes * 2), 0)
  // Bottom border row = copy of last interior row (including replicated corners)
  out.set(out.subarray(h * dstRowBytes, (h + 1) * dstRowBytes), (h + 1) * dstRowBytes)
  return out
}
