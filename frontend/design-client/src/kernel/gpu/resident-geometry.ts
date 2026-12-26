const MIN_SPARSE_WORDS = 16 * 1024
const MIN_GAP_WORDS = 1024
const MAX_WRITES = 8
export const CURVE_PAGE_WORDS = 1024

function pageHasDirtyWords(
  previous: Uint32Array,
  prevLen: number,
  next: Uint32Array,
  start: number,
  end: number,
): boolean {
  if (end > prevLen) return true
  for (let i = start; i < end; i++) {
    if (previous[i] !== next[i]) return true
  }
  return false
}

/** Coalesce dirty fixed-size word pages and trim unchanged boundary words.
 * Pure planner: never mutates `previous` or `next`, and compares exact IEEE-754
 * 32-bit patterns (including signed zeros and NaN payloads). */
export function diffWordPages(
  previous: Uint32Array,
  prevLen: number,
  next: Uint32Array,
  startWord = 0,
  pageWords = CURVE_PAGE_WORDS,
): [number, number][] {
  const step = Math.max(1, pageWords | 0)
  const scanStart = Math.max(0, Math.min(startWord | 0, prevLen, next.length))
  const spans: [number, number][] = []
  let runStart = -1
  let runEnd = -1
  const flush = (rStart: number, rEnd: number) => {
    let first = rStart
    while (first < rEnd && first < prevLen && previous[first] === next[first]) first++
    if (first >= rEnd) return
    let end = rEnd
    if (end <= prevLen) {
      while (end > first && previous[end - 1] === next[end - 1]) end--
    }
    if (end > first) spans.push([first, end])
  }
  for (let pStart = scanStart; pStart < next.length; pStart += step) {
    const pEnd = Math.min(next.length, pStart + step)
    if (pageHasDirtyWords(previous, prevLen, next, pStart, pEnd)) {
      if (runStart < 0) runStart = pStart
      runEnd = pEnd
    } else if (runStart >= 0) {
      flush(runStart, runEnd)
      runStart = -1
    }
  }
  if (runStart >= 0) flush(runStart, runEnd)
  return spans
}

/** Keep the largest clean gaps under the queue write cap. A ninth dirty
 * island should not force an upload of the entire span between two edits. */
function sparseRanges(previous: Uint32Array, next: Uint32Array) {
  const ranges: [number, number][] = []
  let first = -1, last = -1, dirty = 0
  for (let i = 0; i < next.length; i++) {
    if (previous[i] === next[i]) continue
    if (++dirty > next.length / 4) return
    if (first < 0) first = i
    else if (i - last > MIN_GAP_WORDS) {
      ranges.push([first, last + 1])
      if (ranges.length === MAX_WRITES) {
        let smallest = i - last, merge = -1
        for (let j = 1; j < ranges.length; j++) {
          const gap = ranges[j][0] - ranges[j - 1][1] + 1
          if (gap < smallest) {
            smallest = gap
            merge = j
          }
        }
        if (merge < 0) {
          ranges.pop()
          last = i
          continue
        }
        ranges[merge - 1][1] = ranges[merge][1]
        ranges.splice(merge, 1)
      }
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
  matches(values: Float32Array) {
    if (values.length !== this.length) return false
    const next = new Uint32Array(values.buffer, values.byteOffset, values.length)
    return !pageHasDirtyWords(this.words, this.length, next, 0, next.length)
  }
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
  /** Upload only dirty 4 KiB pages (coalesced across adjacent dirty pages and
   * trimmed to exact differing boundary words). Preserves every IEEE-754 bit. */
  uploadPages(
    values: Float32Array | Uint32Array,
    write: (offset: number, data: Uint32Array<ArrayBuffer>) => void,
    startWord = 0,
    pageWords = CURVE_PAGE_WORDS,
  ): number {
    try {
      const next = values instanceof Uint32Array
        ? values
        : new Uint32Array(values.buffer, values.byteOffset, values.length)
      const spans = diffWordPages(this.words, this.length, next, startWord, pageWords)
      if (!spans.length) {
        this.length = next.length
        return 0
      }
      if (next.length > this.words.length) {
        const resized = new Uint32Array(Math.max(4, 2 ** Math.ceil(Math.log2(next.length))))
        resized.set(this.words.subarray(0, this.length))
        this.words = resized
      }
      let uploaded = 0
      for (const [first, end] of spans) {
        this.words.set(next.subarray(first, end), first)
        const slice = this.words.subarray(first, end)
        write(first * 4, slice)
        uploaded += slice.byteLength
      }
      this.length = next.length
      return uploaded
    } catch (error) {
      this.reset()
      throw error
    }
  }
}
