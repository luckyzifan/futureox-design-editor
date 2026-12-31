import { DIRECT_IMAGE_UNITS, type DocumentText } from './document-text-transfer'
import { detachStandaloneBuffer } from './replace-root-document-id'

// Sketch keeps original archive members independently of paints. The whole
// compact table lies in one fragment, even when shared rasters are elided.
export type SketchImages = { fragment: number; start: number; lengths: Record<string, number> }
// startsWith may flatten the old string. Never flatten an unbounded
// archive member for a speculative comparison on the UI thread.
const maxReuseUnits = 8 * 1024 * 1024
const minSampleUnits = 64 * 1024
const marker = '"sketchAssetImageBytes":{'
const invalid = () => new Error('文档准备分批 Sketch 图片无效')
const table = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const member = (key: string) => key.startsWith('images/') && key.length <= 4096
const prefix = (key: string, first: boolean) => (first ? marker : '",') + JSON.stringify(key) + ':"'

function base64(piece: string, remaining: number) {
  const pad = piece.indexOf('=')
  return !/[^A-Za-z0-9+/=]/.test(piece) &&
    (pad < 0 || (remaining - pad <= 2 && /^=+$/.test(piece.slice(pad))))
}

// Compare against the validated source without stringifying the image data.
// Noncompact, reordered or otherwise different representations keep the
// ordinary header. Even individually small images can add up to a large table.
export function planSketchImages(source: string[], images: unknown, threshold: number): SketchImages | undefined {
  if (!table(images)) return
  const keys = Object.keys(images)
  let bytes = 0
  for (const key of keys) {
    const value = images[key]
    if (!member(key) || typeof value !== 'string' || !value.length || value.length % 4) return
    bytes += value.length
  }
  if (bytes <= threshold) return
  for (const [fragment, text] of source.entries()) {
    const start = text.indexOf(marker)
    if (start < 0) continue
    const lengths: Record<string, number> = Object.create(null)
    let at = start
    for (const key of keys) {
      const head = prefix(key, at === start)
      if (!text.startsWith(head, at)) return
      at += head.length
      const value = images[key] as string
      if (!text.startsWith(value, at) || !base64(value, value.length)) return
      lengths[key] = value.length
      at += value.length
    }
    if (text.startsWith('"}', at)) return { fragment, start, lengths }
    return
  }
}

// Equal-size assets often share file headers. Pick a short interior hint
// across block boundaries, never joining or hashing the full image. A hint
// selects at most one candidate. Every byte still has to match below.
const hintOffset = 8192
const hintLength = 8
function imageHint(blocks: string[]) {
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
// secondary index. Even a large group of equal sizes gets one lookup per URI.
export function sketchImageBlocks(direct?: unknown) {
  const samples = new Map<number, { first: string[]; variants?: Map<string, string[]> }>()
  // Reusing just the payload blocks still creates a fresh concatenated
  // string per paint. V8 can flatten every copy on first inspection. Share
  // the complete URI, scoped to this transfer and the exact MIME prefix.
  const uris = new WeakMap<string[], Map<string, string>>()
  function inlineUri(blocks: string[], header: string) {
    let byHeader = uris.get(blocks)
    if (!byHeader) uris.set(blocks, byHeader = new Map())
    const existing = byHeader.get(header)
    if (existing !== undefined) return existing
    let uri = header
    for (const block of blocks) uri += block
    byHeader.set(header, uri)
    return uri
  }
  function remember(size: number, blocks: string[]) {
    const group = samples.get(size)
    if (!group) { samples.set(size, { first: blocks }); return }
    const variants = group.variants ??= new Map([[imageHint(group.first), group.first]])
    const hint = imageHint(blocks)
    if (!variants.has(hint)) variants.set(hint, blocks)
  }
  // Short replies already own the original members in the cloned header.
  // A size hit is only a candidate. The raster reader still verifies every
  // incoming credit independently, including the final partial block.
  if (table(direct)) {
    for (const key in direct) {
      if (!Object.hasOwn(direct, key) || !member(key)) continue
      const value = direct[key]
      if (typeof value === 'string' && value.length >= minSampleUnits && value.length <= DIRECT_IMAGE_UNITS)
        remember(value.length, [value])
    }
  }
  return (length: number, header = '', mode: 'whole' | 'inline' | 'raster' = 'whole') => {
    const size = length - header.length
    // Ignore tiny archive entries.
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
      // A miss must publish only this image's own incoming bytes.
      if (mode === 'inline') return inlineUri(blocks, header)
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
      if (mode === 'inline') return inlineUri(sample, header)
      // Rebuild a rope only on an exact match. Never flatten an image-sized
      // string to compare it or slice a prefix off a previous document.
      let result = header
      for (const block of sample) result += block
      return result
    }
  }
}
export type SketchImageBlocks = ReturnType<typeof sketchImageBlocks>

// Match delimiters and names across arbitrary credit boundaries. Keep only
// slices of individual decoded blocks, never a slice of a flattened document.
export function sketchImageReader(
  plan: SketchImages, placeholder: unknown, text: DocumentText | undefined, threshold: number,
  prior?: WeakRef<Record<string, string>>, shared?: SketchImageBlocks,
) {
  if (!text || !plan || Object.keys(plan).length !== 3 || !table(placeholder) || Object.keys(placeholder).length ||
      !table(plan.lengths) || !Number.isSafeInteger(plan.fragment) || plan.fragment < 0 ||
      !Number.isSafeInteger(plan.start) || plan.start < 0) throw invalid()
  const sizes = text.fragments ?? [text.length]
  if (plan.fragment >= sizes.length) throw invalid()
  const keys = Object.keys(plan.lengths)
  let bytes = 0, end = plan.start + 2
  for (const [i, key] of keys.entries()) {
    const size = plan.lengths[key]
    if (!member(key) || !Number.isSafeInteger(size) || size <= 0 || size % 4) throw invalid()
    bytes += size
    end += prefix(key, i === 0).length + size
    if (end > sizes[plan.fragment]) throw invalid()
  }
  if (bytes <= threshold) throw invalid()
  const images: Record<string, string> = {}
  let at = plan.start
  for (let i = 0; i < plan.fragment; i++) at += sizes[i]
  let index = 0, head = prefix(keys[0], true), value = '', padding = false
  let before = '', candidate: string | undefined
  let compare: ReturnType<SketchImageBlocks>
  const encoder = new TextEncoder(), decoder = new TextDecoder()
  return {
    imageUnits: bytes,
    fragment: plan.fragment, start: plan.start, end,
    read(offset: number, block: string, part = '') {
      if ((!head && index === keys.length) || at >= offset + block.length) return part + block
      if (at < offset) throw invalid()
      part += block.slice(0, at - offset)
      let wide: boolean | undefined
      while (head || index < keys.length) {
        const from = at - offset
        if (from === block.length) return part
        if (head) {
          const count = Math.min(head.length, block.length - from)
          const matched = head.slice(0, count)
          if (!block.startsWith(matched, from)) throw invalid()
          part += matched
          head = head.slice(count)
          at += count
          continue
        }
        const key = keys[index], remaining = plan.lengths[key] - value.length
        const piece = block.slice(from, from + remaining)
        if (!base64(piece, remaining) || (padding && piece !== '=')) throw invalid()
        padding = piece.endsWith('=')
        // Rebuild only the current member, keeping its prefix separate.
        // Both the model and the wire must own the same verified string.
        if (!value.length) {
          before = part
          compare = shared?.(remaining)
          const table = remaining <= maxReuseUnits ? prior?.deref() : undefined
          const priorValue = table && Object.hasOwn(table, key) ? table[key] : undefined
          if (priorValue?.length === remaining) candidate = priorValue
        }
        if (candidate && !candidate.startsWith(piece, value.length)) candidate = undefined
        at += piece.length
        // A short shared image can pin a whole text block after a neighbour
        // flattens on reopen. Give those members their own ASCII storage.
        // Also keep Unicode names from widening an image across blocks.
        let ascii = piece
        const size = plan.lengths[key]
        const small = shared && size >= minSampleUnits && size <= threshold
        if (piece.length !== block.length && (!candidate || piece.length < remaining) &&
            (small || (piece.length < size && (wide ??= /[^\x00-\xff]/.test(block))))) {
          const encoded = encoder.encode(piece)
          try { ascii = decoder.decode(encoded) }
          finally { detachStandaloneBuffer(encoded) }
        }
        value += ascii
        const match = compare?.(ascii, piece.length === remaining, candidate)
        if (piece.length === remaining) {
          images[key] = candidate ?? match ?? value
          compare = undefined
          part = before + images[key]
          before = value = ''
          candidate = undefined
          padding = false
          head = ++index < keys.length ? prefix(keys[index], false) : '"}'
        } else part = before + value
      }
      return part + block.slice(at - offset)
    },
    finish() {
      if (head || index !== keys.length) throw invalid()
      return images
    },
  }
}
