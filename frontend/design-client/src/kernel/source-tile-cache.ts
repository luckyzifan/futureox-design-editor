/** Soft history budget. Required coverage and in-flight submissions still
 * belong to the presenter and its independent hard admission ledger. */
type Tile = {
  gpuTile?: number; bitmap?: ImageBitmap; bytes?: Uint8Array; linear?: Float32Array
  width: number; height: number; lastSubmission: number
}
type Owner = { count: number; bytes: number; fence: number }

export class SourceTileCache<T extends Tile> extends Map<string, T> {
  private readonly owners = new Map<object | number, Owner>()
  private charged = 0
  private target?: number
  constructor(private readonly limit: number) {
    super()
    if (!Number.isSafeInteger(limit) || limit <= 0) throw Error('Invalid source tile budget')
  }

  get bytes() { return this.charged }
  get underPressure() { return this.target !== undefined }

  pressure() {
    if (this.charged > this.limit / 4) this.target = this.limit / 4
    return this.underPressure
  }
  owns(resource: number | ImageBitmap) { return this.owners.has(resource) }

  private charge(key: object | number, bytes: number) {
    const owner = this.owners.get(key)
    if (owner) {
      owner.count++
      this.charged += Math.max(0, bytes - owner.bytes)
      owner.bytes = Math.max(bytes, owner.bytes)
    } else {
      this.charged += bytes
      this.owners.set(key, { count: 1, bytes, fence: 0 })
    }
  }

  private drop(key: object | number, last = 0) {
    const owner = this.owners.get(key)
    if (!owner) throw Error('Source tile owner missing')
    owner.fence = Math.max(last, owner.fence)
    if (--owner.count === 0) {
      this.charged -= owner.bytes
      this.owners.delete(key)
    }
    return owner.fence
  }

  private unbind(tile: T) {
    if (tile.gpuTile !== undefined)
      tile.lastSubmission = this.drop(tile.gpuTile, tile.lastSubmission)
    if (tile.bitmap) this.drop(tile.bitmap)
    if (tile.bytes?.byteLength) this.drop(tile.bytes.buffer)
    if (tile.linear?.byteLength && (!tile.bytes?.byteLength || tile.linear.buffer !== tile.bytes.buffer)) this.drop(tile.linear.buffer)
  }

  override set(key: string, tile: T) {
    // Charge first so replacement by another alias never loses its fence.
    const old = this.get(key)
    const bytes = tile.width * tile.height * 4
    if (tile.gpuTile !== undefined) this.charge(tile.gpuTile, bytes)
    if (tile.bitmap) this.charge(tile.bitmap, bytes)
    if (tile.bytes?.byteLength) this.charge(tile.bytes.buffer, tile.bytes.buffer.byteLength)
    if (tile.linear?.byteLength && (!tile.bytes?.byteLength || tile.linear.buffer !== tile.bytes.buffer))
      this.charge(tile.linear.buffer, tile.linear.buffer.byteLength)
    if (old) this.unbind(old)
    if (this.charged > this.limit) this.target ??= this.limit * .75
    else if (this.target !== undefined && this.charged <= this.target) this.target = undefined
    return super.set(key, tile)
  }

  override delete(key: string) {
    const tile = this.get(key)
    if (!tile) return false
    this.unbind(tile)
    if (this.target !== undefined && this.charged <= this.target) this.target = undefined
    return super.delete(key)
  }

  override clear() {
    this.owners.clear()
    this.charged = 0
    this.target = undefined
    super.clear()
  }
}
