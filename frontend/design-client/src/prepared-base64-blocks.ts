export const minSampleUnits = 64 * 1024

// Equal-size assets often share file headers. Pick a short interior hint
// across block boundaries, never joining or hashing the full payload. A hint
// selects at most one candidate. Every byte still has to match below.
const hintOffset = 8192
const hintLength = 8
function payloadHint(blocks: string[]) {
  let skip = hintOffset, hint = ''
  for (const block of blocks) {
    if (skip >= block.length) { skip -= block.length; continue }
    hint += block.slice(skip, skip + hintLength - hint.length)
    if (hint.length === hintLength) break
    skip = 0
  }
  return hint
}

// Index only blocks already owned by this transfer. Most lengths need no
// secondary index. Even a large group of equal sizes gets one lookup per payload.
export function base64Blocks(initial?: Iterable<string>) {
  const samples = new Map<number, { first: string[]; variants?: Map<string, string[]> }>()
  // V8 can flatten each concatenation independently on first inspection.
  // Share the assembled string per transfer and exact MIME prefix. Bare
  // archive members and font files use the empty prefix.
  const strings = new WeakMap<string[], Map<string, string>>()
  function payloadString(blocks: string[], header: string) {
    let byHeader = strings.get(blocks)
    if (!byHeader) strings.set(blocks, byHeader = new Map())
    const existing = byHeader.get(header)
    if (existing !== undefined) return existing
    let value = header
    for (const block of blocks) value += block
    byHeader.set(header, value)
    return value
  }
  function remember(size: number, blocks: string[]) {
    const group = samples.get(size)
    if (!group) { samples.set(size, { first: blocks }); return }
    const variants = group.variants ??= new Map([[payloadHint(group.first), group.first]])
    const hint = payloadHint(blocks)
    if (!variants.has(hint)) variants.set(hint, blocks)
  }
  if (initial) for (const value of initial) remember(value.length, [value])
  return (length: number, header = '', mode: 'whole' | 'inline' | 'raster' = 'whole') => {
    const size = length - header.length
    // Ignore tiny payloads.
    if (size < minSampleUnits) return
    const group = samples.get(size)
    // Rasters arrive after the text. Never index a second table.
    if (!group && mode === 'raster') return
    const blocks: string[] | undefined = mode === 'raster' ? undefined : []
    let sample: string[] | undefined
    let index = 0, offset = 0, matched = !!group
    const miss = (last: boolean) => {
      matched = false
      if (!last || !blocks) return
      remember(size, blocks)
      // A miss must publish only the current payload's own bytes.
      if (mode === 'inline') return payloadString(blocks, header)
    }
    return (piece: string, last: boolean, prior?: string) => {
      blocks?.push(piece)
      if (last && prior) {
        // A reused paint includes its MIME prefix and cannot stand in for
        // a bare member. Only index the bytes actually kept by this document.
        if (!header && prior.length === size) remember(size, [prior])
        return
      }
      if (!sample && group) {
        // A short first credit can still try the original length candidate.
        sample = group.variants?.get(piece.slice(hintOffset, hintOffset + hintLength)) ?? group.first
      }
      if (!matched || !sample) return miss(last)
      let credit = index || offset ? '' : header
      for (let at = 0; at < piece.length;) {
        const block = sample[index]
        if (!block) return miss(last)
        const count = Math.min(block.length - offset, piece.length - at)
        if (!block.startsWith(piece.slice(at, at + count), offset)) return miss(last)
        // Every verified slice belongs to the current document. Reuse it
        // immediately so a late edit never requires copying the prefix.
        if (mode === 'raster') credit += block.slice(offset, offset + count)
        at += count
        offset += count
        if (offset === block.length) { index++; offset = 0 }
      }
      if (mode === 'raster') return credit
      if (!last || index !== sample.length || offset) return
      return payloadString(sample, header)
    }
  }
}
