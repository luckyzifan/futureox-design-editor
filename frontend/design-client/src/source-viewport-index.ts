import type { CanvasCamera } from './canvas-camera'
import type { SourceCanvasItem } from './desktop'

type Items = readonly SourceCanvasItem[]
type Branch = {
  start: number; end: number
  x: number; y: number; right: number; bottom: number
  maxX: number; maxY: number; width: number; height: number
  children?: [Branch, Branch]
}
const catalogues = new WeakMap<Items, Catalogue>()

/** Register only an owned, complete native catalogue. Streaming prefixes
 * and caller-created arrays keep the scan path. Image updates reuse the
 * same immutable placements without retaining any thumbnail or pixel. */
export function publishCatalogue(items: SourceCanvasItem[]) {
  if (items.length < 128) return items
  for (const item of items) {
    Object.freeze(item.placed)
    Object.freeze(item.source)
    Object.freeze(item)
  }
  Object.freeze(items)
  catalogues.set(items, new Catalogue(items))
  return items
}

export const catalogueIndex = (items: Items) => catalogues.get(items)

type PageShard = { ranks: Uint32Array; tree: Branch }
const PAGE_SHARD_MIN_ITEMS = 64

class Catalogue {
  private readonly ranks: Uint32Array
  private readonly tree: Branch
  private readonly positions = new Map<string, number>()
  private readonly pages = new Map<string, number>()
  private readonly pageIndices = new Map<string, number[]>()
  private readonly pageShards = new Map<string, PageShard | null>()
  baseSide?: number
  constructor(private readonly items: Items) {
    this.ranks = new Uint32Array(items.length)
    for (let i = 0; i < items.length; i++) {
      const row = items[i]
      this.ranks[i] = i
      this.positions.set(row.key, i)
      this.pages.set(row.pageId, (this.pages.get(row.pageId) ?? 0) + 1)
      const indices = this.pageIndices.get(row.pageId)
      if (indices) indices.push(i)
      else this.pageIndices.set(row.pageId, [i])
    }
    this.tree = this.branch(this.ranks, 0, items.length)
  }

  count(pageId?: string) { return pageId ? this.pages.get(pageId) ?? 0 : this.items.length }

  selected(keys: readonly string[]) {
    if (this.positions.size !== this.items.length) return this.items
    const result: number[] = []
    for (const key of new Set(keys)) {
      const i = this.positions.get(key)
      if (i !== undefined) result.push(i)
    }
    return result.sort((a,b) => a-b).map(i => this.items[i])
  }

  private branch(ranks: Uint32Array, start: number, end: number): Branch {
    let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity
    let width = 0, height = 0, right = -Infinity, bottom = -Infinity
    for (let i = start; i < end; i++) {
      const b = this.items[ranks[i]].placed
      x = Math.min(x, b.x); y = Math.min(y, b.y)
      right = Math.max(right, b.x + b.width); bottom = Math.max(bottom, b.y + b.height)
      maxX = Math.max(maxX, b.x); maxY = Math.max(maxY, b.y)
      width = Math.max(width, b.width); height = Math.max(height, b.height)
    }
    const branch: Branch = {start,end,x,y,maxX,maxY,right,bottom,width,height}
    if (end-start > 32) {
      const axis = maxX-x >= maxY-y ? 'x' : 'y'
      // Partition in place. Sorting every subtree makes opening a large
      // catalogue expensive. Clamp pathological splits to bound recursion
      // even for coincident cards or a single remote outlier.
      const pivot = axis === 'x' ? x/2 + maxX/2 : y/2 + maxY/2
      let mid = start
      for (let i = start; i < end; i++) {
        const rank = ranks[i]
        if (this.items[rank].placed[axis] < pivot) {
          ranks[i] = ranks[mid]
          ranks[mid++] = rank
        }
      }
      const guard = Math.ceil((end-start)/8)
      if (mid-start < guard || end-mid < guard) mid = start + Math.floor((end-start)/2)
      branch.children = [this.branch(ranks,start,mid),this.branch(ranks,mid,end)]
    }
    return branch
  }

  private pageShard(pageId: string): PageShard | null {
    let shard = this.pageShards.get(pageId)
    if (shard !== undefined) return shard
    const indices = this.pageIndices.get(pageId)
    if (!indices || indices.length < PAGE_SHARD_MIN_ITEMS || indices.length === this.items.length) {
      this.pageShards.set(pageId, null)
      return null
    }
    const ranks = Uint32Array.from(indices)
    shard = { ranks, tree: this.branch(ranks, 0, ranks.length) }
    this.pageShards.set(pageId, shard)
    return shard
  }

  private query(intersects: (b: Branch) => boolean, ranks = this.ranks, tree = this.tree) {
    const result: number[] = []
    const visit = (b: Branch) => {
      if (!intersects(b)) return
      if (b.children) { visit(b.children[0]); visit(b.children[1]) }
      else for (let i=b.start; i<b.end; i++) result.push(ranks[i])
    }
    visit(tree)
    return result.sort((a,b) => a-b)
  }

  // Keep the screen-space arithmetic order. Dividing the camera to build
  // inverse world bounds can drop an edge at extreme affine coordinates.
  // Page-scoped queries use a lazily built per-page shard when the page is a
  // large partition of a multi-page catalogue; the global sorted-rank order is
  // preserved because shard ranks are authored catalogue indices.
  candidates(v: CanvasCamera, width:number, height:number, pageId?: string) {
    const intersects = (b: Branch) => !(b.x*v.zoom+v.x >= width || b.y*v.zoom+v.y >= height ||
      b.maxX*v.zoom+v.x+b.width*v.zoom <= 0 || b.maxY*v.zoom+v.y+b.height*v.zoom <= 0)
    const shard = pageId !== undefined ? this.pageShard(pageId) : null
    if (shard) return this.query(intersects, shard.ranks, shard.tree)
    return this.query(intersects)
  }

  window(left:number, top:number, right:number, bottom:number, pageId?:string) {
    const intersects = (b: Branch) => b.right > left && b.bottom > top && b.x < right && b.y < bottom
    const shard = pageId !== undefined ? this.pageShard(pageId) : null
    const ranks = shard ? this.query(intersects, shard.ranks, shard.tree)
      : this.query(intersects)
    return ranks.filter(i => {
      const item = this.items[i], b = item.placed
      return (!pageId || pageId===item.pageId) && b.x+b.width>left && b.y+b.height>top && b.x<right && b.y<bottom
    }).map(index => ({index,item:this.items[index]}))
  }
}
