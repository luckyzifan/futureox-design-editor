const interiorOffset = 8192

// FD sorts object keys, so a paint may move to another ordinal on save.
// Sample the first credit near the URI prefix and beyond common file
// headers. Numeric hints cannot pin the incoming block. A hit still needs
// the exact length and a comparison of every byte before publication.
export function mediaPayloadHint(length: number, first: string) {
  let hint = length
  for (const start of [20, Math.min(interiorOffset, length - 8)]) {
    for (let i = start; i < start + 8; i++) hint = (Math.imul(31, hint) + first.charCodeAt(i)) | 0
  }
  return hint
}

// Equal-size panels may share the entire first credit. Once all blocks
// are available, sample the interior and trailer without joining them.
// Callers still verify the full string or every block on a hit.
export function mediaBodyHint(length: number, blocks: readonly string[]) {
  let hint = length, index = 0, start = 0
  for (const offset of [Math.floor(length / 4), Math.floor(length / 2), Math.floor(length * 3 / 4), length - 32]) {
    for (let i = offset; i < offset + 8; i++) {
      while (index < blocks.length && i >= start + blocks[index].length) {
        start += blocks[index].length
        index++
      }
      if (index === blocks.length) return hint
      hint = Math.imul(hint ^ blocks[index].charCodeAt(i - start), 16777619)
    }
  }
  return hint ^ (hint >>> 16)
}

// One private transfer or parsed snapshot owns this bounded index. A
// collision can miss reuse but never substitutes one payload for another.
export function mediaStringSamples(limit = Number.MAX_SAFE_INTEGER) {
  const buckets = 1024
  const samples: string[] = []
  function share(value: string) {
    if (value.length < 28 || value.length > limit) return value
    let hint = mediaPayloadHint(value.length, value)
    if (value.length > 4 * interiorOffset) hint ^= mediaBodyHint(value.length, [value])
    const index = hint & (buckets - 1)
    const candidate = samples[index]
    if (candidate === value) return candidate
    // Two versions of the same asset can alternate throughout a document.
    // Keep one extra exact candidate per slot, never an unbounded chain.
    if (candidate !== undefined) {
      const other = samples[index + buckets]
      if (other === value) return other
      samples[index + buckets] = candidate
    }
    samples[index] = value
    return value
  }
  return { samples, share }
}
