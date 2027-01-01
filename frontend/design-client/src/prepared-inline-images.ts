import { styleImageTargets } from './prepared-style-images'
import { EMBEDDED_RASTER_PREFIXES, isEmbeddedRasterUri } from './embedded-raster'
import { sketchImageBlocks, type SketchImageBlocks } from './prepared-sketch-images'
import { DIRECT_IMAGE_UNITS, ROW_MEDIA_BYTES } from './document-text-transfer'
import type { DesignDocument, DesignNode, Paint } from './model'

type Field = 'fills' | 'strokes'
export type InlineImage = { style?: true; row: number; override?: number; field: Field; index: number; start: number; length: number }
const prefix = '"image":"'
const marker = prefix + 'data:image/'
// Two images above half the row budget can never share a batch. On a
// streamed wire keep those payloads only in the text, isolated from Unicode.
const threshold = ROW_MEDIA_BYTES / 2
// Keep descriptor and credit counts bounded even for thumbnail-heavy files.
// Four images in this band cannot fit in one ordinary row batch.
const collectionFloor = ROW_MEDIA_BYTES / 4
// V8 may flatten the previous URI on the first startsWith comparison.
const maxReuseUnits = 8 * 1024 * 1024

// FD sorts object keys, so a paint may move to another ordinal on save.
// Sample the first credit near the URI prefix and beyond common image
// headers. Numeric hints cannot pin the incoming block. A hit still needs
// the exact length and a comparison of every byte before publication.
function imageHint(length: number, first: string) {
  let hint = length
  for (const start of [20, Math.min(8192, length - 8)]) {
    for (let i = start; i < start + 8; i++) hint = (Math.imul(31, hint) + first.charCodeAt(i)) | 0
  }
  return hint
}

function collectionUnits(slots: InlineImage[]) {
  let units = 0
  for (const slot of slots) if (slot.length <= threshold) units += slot.length
  return units
}

export function planInlineImages(
  source: string[], nodes: DesignDocument['nodes'], ids: string[], minimumUnits = 0, archiveUnits = 0,
) {
  // Count possible small paints while planning the ordinary transfer. Only
  // pay for another scan if they and the matched Sketch archive can
  // cross the limit. Larger row paints cannot qualify smaller ones.
  const remaining = Math.max(0, DIRECT_IMAGE_UNITS - archiveUnits)
  let possible = 0
  const ordinary = matchImages(source, nodes, ids, minimumUnits, threshold, size => { possible += size })
  if (possible <= remaining) return ordinary
  const combined = matchImages(source, nodes, ids, minimumUnits, collectionFloor)
  if (!combined || collectionUnits(combined.slots) <= remaining) return ordinary
  // A reordered or escaped small paint can obscure a later large one. Never
  // put a previously isolated large payload back in a structured clone.
  if (ordinary) {
    if (combined.isolated.start !== ordinary.isolated.start) return ordinary
    let at = 0
    for (const previous of ordinary.slots) {
      while (at < combined.slots.length && combined.slots[at].start < previous.start) at++
      const next = combined.slots[at]
      if (!next || previous.start !== next.start || previous.row !== next.row ||
          previous.override !== next.override || previous.field !== next.field || previous.index !== next.index) return ordinary
      at++
    }
  }
  return combined
}

// The full JSON already crosses the port in bounded blocks. For compact
// spellings, send a paint's data only there, never a second time in a row.
// Search forward only. Escaped or reordered values can keep the normal clone.
function matchImages(
  source: string[], nodes: DesignDocument['nodes'], ids: string[], minimumUnits: number,
  cutoff: number, skipped?: (size: number) => void,
) {
  // All node paints are outside designSystem.rasterAssets, so they
  // occupy one retained fragment. Pick it only on an exact URI match.
  let fragment = 0, json = source[0]
  const slots: InlineImage[] = []
  const rows = new Map<string, DesignNode>()
  const parts: string[] = []
  let cursor = 0
  let pending: { key: number; end: number } | undefined
  for (let row = 0; row < ids.length && cursor < json.length; row++) {
    const id = ids[row], node = nodes[id]
    function visit(paint: Paint | undefined, field: Field, index: number, override?: number) {
      const image = paint?.image
      if (paint?.kind !== 'image' || typeof image !== 'string' || image.length <= collectionFloor) return
      if (image.length <= cutoff) {
        skipped?.(image.length)
        return
      }
      if (!isEmbeddedRasterUri(image)) return
      if (!fragment && !cursor) {
        // FD sorts designSystem before nodes. A style image can otherwise
        // pin pending to an unrelated URI, even across a raster gap. The
        // first table is only a search hint. Still require exact matches.
        const nodeTable = /"nodes"\s*:\s*\{/
        for (let i = 0; i < source.length; i++) {
          const start = source[i].search(nodeTable)
          if (start < 0) continue
          fragment = i
          json = source[i]
          cursor = start
          break
        }
      }
      while (cursor < json.length) {
        const key = pending?.key ?? json.indexOf(marker, cursor)
        if (key < 0) {
          if (slots.length || fragment + 1 === source.length) { cursor = json.length; return }
          json = source[++fragment]
          cursor = 0
          continue
        }
        const start = key + prefix.length
        const end = pending?.end ?? json.indexOf('"', start)
        pending = undefined
        if (end < 0) { cursor = json.length; return }
        cursor = end + 1
        if (end - start !== image.length || !json.startsWith(image, start)) {
          // An escaped medium image or reordered override must not consume
          // a later large paint's span. Leave the candidate for that paint.
          if (end - start > cutoff && (override !== undefined || image.length <= ROW_MEDIA_BYTES)) {
            pending = { key, end }
            return
          }
          continue
        }
        const last = slots.at(-1)
        parts.push(json.slice(last ? last.start + last.length : 0, start), image)
        slots.push({ row, ...(override === undefined ? {} : { override }), field, index, start, length: image.length })
        return { ...paint, image: '' }
      }
    }
    // Instance fields can include unrelated extension data. Only replace
    // matched paints, copying each changed array and parent once.
    function mask(fills: unknown, strokes: unknown, override?: number) {
      let nextFills: Paint[] | undefined, nextStrokes: DesignNode['strokes'] | undefined
      if (Array.isArray(fills)) fills.forEach((fill, index) => {
        const placeholder = visit(fill, 'fills', index, override)
        if (placeholder) (nextFills ??= fills.slice())[index] = placeholder
      })
      if (Array.isArray(strokes)) strokes.forEach((stroke, index) => {
        const placeholder = visit(stroke?.paint, 'strokes', index, override)
        if (placeholder) (nextStrokes ??= strokes.slice())[index] = { ...stroke, paint: placeholder }
      })
      if (nextFills || nextStrokes) return {
        ...(nextFills && { fills: nextFills }), ...(nextStrokes && { strokes: nextStrokes }),
      }
    }
    const masked = mask(node.fills, node.strokes)
    let copy = masked && { ...node, ...masked }
    const instance = node.instance
    if (instance?.overrides) {
      let overrides: typeof instance.overrides | undefined
      for (const [ordinal, key] of Object.keys(instance.overrides).entries()) {
        const fields = instance.overrides[key]
        const changes = mask(fields?.fills, fields?.strokes, ordinal)
        if (changes) (overrides ??= { ...instance.overrides })[key] = { ...fields, ...changes }
      }
      if (overrides) copy = { ...(copy ?? node), instance: { ...instance, overrides } }
    }
    if (copy) rows.set(id, copy)
  }
  const last = slots.at(-1)
  // Count only exact matches, never escaped values or unrelated media.
  if (!last || (minimumUnits && slots.reduce((sum, slot) => sum + slot.length, 0) <= minimumUnits)) return
  parts.push(json.slice(last.start + last.length))
  const isolated = { start: fragment, end: fragment + parts.length }
  if (source.length === 1) return { slots, rows, parts, isolated }
  const pieces = source.slice()
  pieces.splice(fragment, 1, ...parts)
  return { slots, rows, parts: pieces, isolated }
}

const invalid = () => new Error('文档准备分批图片无效')

// Partition the decoded text as it arrives. Slicing a finished multi-byte
// document would flatten it and retain the entire string behind each image.
export function inlineImageReader(
  slots: InlineImage[], length: number, count: number, fragment: number,
  prior?: (ordinal: number, hint: number) => string | undefined, archiveUnits = 0, shared?: SketchImageBlocks,
  styles?: NonNullable<DesignDocument['designSystem']>['styles'],
) {
  if (!Number.isSafeInteger(length) || !Array.isArray(slots) || !slots.length || slots.length > length / collectionFloor) throw invalid()
  const lengths: number[] = []
  let end = 0
  let previous: InlineImage | undefined
  for (const slot of slots) {
    if (!slot || Object.keys(slot).length !== (slot.override === undefined && !slot.style ? 5 : 6) ||
        (slot.style !== undefined && (slot.style !== true || slot.override !== undefined || slot.length <= ROW_MEDIA_BYTES)) ||
        (slot.override !== undefined && (!Number.isSafeInteger(slot.override) || slot.override < 0)) ||
        !Number.isSafeInteger(slot.row) || slot.row < 0 || (!slot.style && slot.row >= count) ||
        (slot.field !== 'fills' && slot.field !== 'strokes') || !Number.isSafeInteger(slot.index) || slot.index < 0 ||
        !Number.isSafeInteger(slot.start) || slot.start <= end ||
        !Number.isSafeInteger(slot.length) || slot.length <= collectionFloor || slot.start + slot.length >= length) throw invalid()
    lengths.push(slot.start - end, slot.length)
    end = slot.start + slot.length
    if (slot.style) continue
    if (previous && slot.row < previous.row) throw invalid()
    if (previous && slot.row === previous.row) {
      const before = previous.override ?? -1, current = slot.override ?? -1
      if (current < before || (current === before &&
          (slot.field === previous.field ? slot.index <= previous.index : slot.field === 'fills'))) throw invalid()
    }
    previous = slot
  }
  // Only the checked Sketch table shares this allowance. The text reader
  // rejects any overlap with its span before granting the first credit.
  const smaller = collectionUnits(slots)
  if (smaller && smaller + archiveUnits <= DIRECT_IMAGE_UNITS) throw invalid()
  lengths.push(length - end)
  const targets = styleImageTargets(slots, styles)
  const images: string[] = []
  // Repeated paints in an FD can share bytes even without a Sketch
  // archive. Keep this index local to the current transfer.
  const blocks = shared ?? (slots.length > 1 ? sketchImageBlocks() : undefined)
  const byHint = new Map<number, number>()
  let candidate: string | undefined
  let compare: ReturnType<SketchImageBlocks>
  let next = 0, tail = ''
  return {
    fragment, lengths, reuse: { images, byHint },
    // Validate before granting the next credit. Running a regex or indexing
    // the finished parts here would flatten multi-megabyte ropes in V8.
    validateBlock(index: number, offset: number, text: string) {
      if (index % 2) {
        if (offset ? !/^[A-Za-z0-9+/=]+$/.test(text) : !isEmbeddedRasterUri(text)) throw invalid()
        // Position is only a hint. A reordered or changed paint always
        // keeps the incoming data unless every validated block matches.
        let payload = text
        if (!offset) {
          if (lengths[index] <= maxReuseUnits) {
            const ordinal = (index - 1) / 2
            const hint = imageHint(lengths[index], text)
            // An ambiguous hint falls back to transport order. Never scan
            // other images or compare more than one previous URI.
            byHint.set(hint, byHint.has(hint) ? -1 : ordinal)
            const old = prior?.(ordinal, hint)
            candidate = old?.length === lengths[index] ? old : undefined
          }
          // Use a constant header. A slice could retain the incoming first
          // block even when all payload bytes have already been received.
          const header = blocks && EMBEDDED_RASTER_PREFIXES.find(value => text.startsWith(value))
          if (blocks && header) {
            compare = blocks(lengths[index], header, 'inline')
            payload = text.slice(header.length)
          }
        }
        if (candidate && !candidate.startsWith(text, offset)) candidate = undefined
        const last = offset + text.length === lengths[index]
        const match = compare?.(payload, last, candidate)
        if (last) {
          const result = candidate ?? match
          compare = undefined
          candidate = undefined
          return result
        }
        return
      }
      if (index && !offset && text[0] !== '"') throw invalid()
      if (index === lengths.length - 1) return
      // The key immediately before an image may straddle a block boundary.
      tail = ((offset ? tail : '') + text.slice(-prefix.length)).slice(-prefix.length)
      if (offset + text.length === lengths[index] && tail !== prefix) throw invalid()
    },
    assemble(parts: string[]) {
      let json = parts[fragment]
      for (let i = fragment + 1; i < fragment + lengths.length; i += 2) {
        const image = parts[i]
        images.push(image)
        json += image + parts[i + 1]
      }
      parts.splice(fragment, lengths.length, json)
    },
    publishStyles() {
      for (const [index, paint] of targets) paint.image = images[index]
    },
    restore(node: DesignNode, ordinal: number) {
      // Structured clone preserves own-key order. Use an ordinal within
      // this row so the transport never needs authored property paths.
      let overrides: Record<string, unknown>[] | undefined
      while (next < slots.length) {
        if (slots[next].style) { next++; continue }
        if (slots[next].row !== ordinal) break
        const { field, index, override } = slots[next]
        if (override !== undefined) overrides ??= Object.values(node.instance?.overrides ?? {})
        const entries = override === undefined ? node[field] : overrides?.[override]?.[field]
        if (!Array.isArray(entries)) throw invalid()
        const paint = field === 'fills' ? entries[index] : entries[index]?.paint
        if (paint?.kind !== 'image' || paint.image !== '' || !images[next]) throw invalid()
        paint.image = images[next++]
      }
    },
  }
}

// Ordinary structured clones can repeat a thumbnail in many batches. Keep
// at most 1024 references to strings already owned by the received rows.
// A collision costs a missed reuse, never a scan or a paint substitution.
export function rowImageReader(streamed: boolean) {
  const samples: string[] = []
  // Streamed paints already share their blocks. Don't flatten them just
  // to look for further matches in the current transfer.
  const limit = streamed ? collectionFloor : ROW_MEDIA_BYTES
  function match(paint?: Paint, before?: Paint) {
    const uri = paint?.image
    if (paint?.kind !== 'image' || typeof uri !== 'string' || uri.length > ROW_MEDIA_BYTES ||
        (uri.length > limit && before?.kind !== 'image') || !uri.startsWith('data:image/')) return
    const value = before?.kind === 'image' && before.image === uri ? before.image : uri
    if (uri.length >= 28 && uri.length <= limit) {
      const index = imageHint(uri.length, uri) & 1023
      const candidate = samples[index]
      if (candidate === uri) { paint.image = candidate; return }
      samples[index] = value
    }
    paint.image = value
  }
  function visit(fields: Record<string, unknown>, old?: Record<string, unknown>) {
    const { fills, strokes } = fields
    if (Array.isArray(fills)) {
      const previous = Array.isArray(old?.fills) ? old.fills : undefined
      for (let i = 0; i < fills.length; i++) match(fills[i], previous?.[i])
    }
    if (Array.isArray(strokes)) {
      const previous = Array.isArray(old?.strokes) ? old.strokes : undefined
      for (let i = 0; i < strokes.length; i++) match(strokes[i]?.paint, previous?.[i]?.paint)
    }
  }
  return {
    reuse(row: DesignNode, prior?: DesignNode) {
      visit(row, prior)
      const overrides = row.instance?.overrides, previous = prior?.instance?.overrides
      if (overrides) for (const key of Object.keys(overrides)) {
        if (overrides[key]) visit(overrides[key], previous && Object.hasOwn(previous, key) ? previous[key] : undefined)
      }
    },
    clear() { samples.length = 0 },
  }
}
