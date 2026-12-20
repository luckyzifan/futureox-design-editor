/** Payload retirement is distinct from GPU presentation retirement. Shared
 * ImageBitmaps close only after the last known live tile owner is gone. */
export class BitmapRetirement {
  private closed = new WeakSet<ImageBitmap>()
  retire<T extends { bitmap?: ImageBitmap }>(victims: Iterable<T>, survivors: Iterable<T>) {
    // Most GPU-only retirements have no bitmap. Delay walking every
    // resident until a victim actually owns a closeable resource.
    let live: Set<T> | undefined
    let protectedBitmaps: Set<ImageBitmap> | undefined
    for (const tile of victims) {
      const bitmap = tile.bitmap
      if (!bitmap) continue
      if (!live || !protectedBitmaps) {
        live = new Set()
        protectedBitmaps = new Set()
        for (const owner of survivors) {
          live.add(owner)
          if (owner.bitmap) protectedBitmaps.add(owner.bitmap)
        }
      }
      if (live.has(tile)) continue
      tile.bitmap = undefined
      if (!protectedBitmaps.has(bitmap) && !this.closed.has(bitmap)) {
        this.closed.add(bitmap); bitmap.close()
      }
    }
  }
}
