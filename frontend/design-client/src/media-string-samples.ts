// FD sorts object keys, so a paint may move to another ordinal on save.
// Sample the first credit near the URI prefix and beyond common file
// headers. Numeric hints cannot pin the incoming block. A hit still needs
// the exact length and a comparison of every byte before publication.
export function mediaPayloadHint(length: number, first: string) {
  let hint = length
  for (const start of [20, Math.min(8192, length - 8)]) {
    for (let i = start; i < start + 8; i++) hint = (Math.imul(31, hint) + first.charCodeAt(i)) | 0
  }
  return hint
}

// One private transfer or parsed snapshot owns this bounded index. A
// collision can miss reuse but never substitutes one payload for another.
export function mediaStringSamples(limit = Number.MAX_SAFE_INTEGER) {
  const buckets = 1024
  const samples: string[] = []
  function share(value: string) {
    if (value.length < 28 || value.length > limit) return value
    const index = mediaPayloadHint(value.length, value) & (buckets - 1)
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
