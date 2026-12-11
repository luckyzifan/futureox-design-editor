const MIN_SPARSE_WORDS = 16 * 1024
const MIN_GAP_WORDS = 1024
const MAX_WRITES = 8

/** Split around large clean gaps. Stop planning when data is dense or fragmented.
 * No mirror words are changed until the whole plan has been chosen. */
function sparseRanges(previous: Uint32Array, next: Uint32Array) {
  const ranges: [number, number][] = []
  let first = -1, last = -1, dirty = 0
  for (let i = 0; i < next.length; i++) {
    if (previous[i] === next[i]) continue
    if (++dirty > next.length / 4) return
    if (first < 0) first = i
    else if (i - last > MIN_GAP_WORDS) {
      ranges.push([first, last + 1])
      if (ranges.length >= MAX_WRITES) return
      first = i
    }
    last = i
  }
  if (first >= 0) ranges.push([first, last + 1])
  return ranges
}

/** CPU mirror of one device-owned geometry buffer. Compare IEEE-754 words,
 * not approximate floats; only changed bytes are uploaded. Reallocation/loss
 * explicitly invalidates the mirror before the next use. */
export class ResidentGeometry {
  private words = new Uint32Array(0)
  private length = 0
  get bytes() { return this.words.byteLength }
  reset() { this.words = new Uint32Array(0); this.length = 0 }
  upload(values: Float32Array, sparse: boolean,
    write: (offset: number, data: Uint32Array<ArrayBuffer>) => void): number {
    try {
      if (sparse && values.length >= MIN_SPARSE_WORDS && values.length === this.length) {
        const next = new Uint32Array(values.buffer, values.byteOffset, values.length)
        const ranges = sparseRanges(this.words, next)
        if (ranges) {
          let bytes = 0
          for (const [start, end] of ranges) {
            this.words.set(next.subarray(start, end), start)
            const data = this.words.subarray(start, end)
            write(start * 4, data)
            bytes += data.byteLength
          }
          return bytes
        }
      }
      const update = this.update(values)
      if (!update) return 0
      write(update.offset, update.data)
      return update.data.byteLength
    } catch (error) {
      // The device may have accepted a prefix. Re-upload everything next time.
      this.reset()
      throw error
    }
  }
  update(values: Float32Array, startWord = 0): { offset: number; data: Uint32Array<ArrayBuffer> } | undefined {
    const next = new Uint32Array(values.buffer, values.byteOffset, values.length)
    let first = Math.max(0, Math.min(startWord, this.length, next.length))
    while (first < Math.min(this.length, next.length) && this.words[first] === next[first]) first++
    if (first === next.length) { this.length = next.length; return }
    let end = next.length
    while (end > first && end <= this.length && this.words[end - 1] === next[end - 1]) end--
    if (next.length > this.words.length) {
      const resized = new Uint32Array(Math.max(4, 2 ** Math.ceil(Math.log2(next.length))))
      resized.set(this.words); this.words = resized
    }
    this.words.set(next.subarray(first, end), first); this.length = next.length
    return { offset: first * 4, data: this.words.subarray(first, end) }
  }
}
