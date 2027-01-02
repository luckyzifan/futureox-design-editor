import { mediaPayloadHint } from './media-string-samples'
import { paintImageReader } from './paint-image-reuse'
import { matchStyleImages, styleImageTargets, type StyleImageBudget } from './prepared-style-images'
import { EMBEDDED_RASTER_PREFIXES, isEmbeddedRasterUri } from './embedded-raster'
import { sketchImageBlocks, type SketchImageBlocks } from './prepared-sketch-images'
import { DIRECT_IMAGE_UNITS, IMAGE_COLLECTION_FLOOR, ROW_MEDIA_BYTES } from './document-text-transfer'
import type { DesignDocument, DesignNode, Paint } from './model'

type Field = 'fills' | 'strokes'
export type InlineImage = { style?: true; row: number; override?: number; field: Field; index: number; start: number; length: number }
const prefix = '"image":"'
const marker = prefix + 'data:image/'
// Two images above half the row budget can never share a batch. On a
// streamed wire keep those payloads only in the text, isolated from Unicode.
const threshold = ROW_MEDIA_BYTES / 2
// V8 may flatten the previous URI on the first startsWith comparison.
const maxReuseUnits = 8 * 1024 * 1024

function collectionUnits(slots: InlineImage[]) {
  let units = 0
  for (const slot of slots) if (!slot.style && slot.length <= threshold) units += slot.length
  return units
}

// Keep independent streams unchanged. Only pair two otherwise
// ineligible collections, using their exact spans on both peers.
function pairThumbnails(rows: number, styles: number, archive: number) {
  return rows + archive <= DIRECT_IMAGE_UNITS && styles <= DIRECT_IMAGE_UNITS && rows + styles > DIRECT_IMAGE_UNITS
}

export type ImagePlan = NonNullable<ReturnType<typeof matchImages>> & {
  styles?: NonNullable<DesignDocument['designSystem']>['styles']
}

export function planInlineImages(
  source: string[], nodes: DesignDocument['nodes'], ids: string[], minimumUnits = 0, archiveUnits = 0,
  budget?: StyleImageBudget,
): ImagePlan | undefined {
  // A row collection can share its budget with a matched Sketch archive
  // or thumbnails in the same style fragment. Estimates only trigger a
  // scan. Neither large paints nor unmatched values count towards it.
  const styleUnits = budget?.pairable ?? 0
  const remaining = Math.max(0, DIRECT_IMAGE_UNITS - Math.max(archiveUnits, styleUnits))
  let possible = 0
  const ordinary = matchImages(source, nodes, ids, minimumUnits, threshold, size => { possible += size })
  if (possible <= remaining) return ordinary
  const combined = matchImages(source, nodes, ids, Math.max(0, minimumUnits - styleUnits), IMAGE_COLLECTION_FLOOR)
  if (!combined) return ordinary
  const smaller = collectionUnits(combined.slots)
  if (smaller <= remaining) return ordinary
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
  if (budget && pairThumbnails(smaller, styleUnits, archiveUnits)) {
    return matchStyleImages(source, budget.styles, combined, IMAGE_COLLECTION_FLOOR) ?? ordinary
  }
  return smaller + archiveUnits > DIRECT_IMAGE_UNITS ? combined : ordinary
}

// FD sorts instance before strokes. Fresh editor rows usually append
// instance last. Follow the admitted row's key order in the forward scan.
function overridesBeforeStrokes(node: DesignNode) {
  if (!node.instance?.overrides || !node.strokes?.length) return false
  const keys = Object.keys(node)
  return keys.indexOf('instance') < keys.indexOf('strokes')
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
      if (paint?.kind !== 'image' || typeof image !== 'string' || image.length <= IMAGE_COLLECTION_FLOOR) return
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
    const trailingStrokes = overridesBeforeStrokes(node)
    const masked = mask(node.fills, trailingStrokes ? undefined : node.strokes)
    const instance = node.instance
    let overrides: NonNullable<typeof instance>['overrides'] | undefined
    if (instance?.overrides) {
      for (const [ordinal, key] of Object.keys(instance.overrides).entries()) {
        const fields = instance.overrides[key]
        const changes = mask(fields?.fills, fields?.strokes, ordinal)
        if (changes) (overrides ??= { ...instance.overrides })[key] = { ...fields, ...changes }
      }
    }
    const strokes = trailingStrokes ? mask(undefined, node.strokes) : undefined
    if (masked || overrides || strokes) {
      rows.set(id, { ...node, ...masked, ...strokes, ...(instance && overrides && { instance: { ...instance, overrides } }) })
    }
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

// Direct fills always lead. The first override or direct stroke fixes
// their order for this row. Neither group can resume after the other.
function paintGroup(slot: InlineImage, overridesFirst: boolean | undefined) {
  return slot.override ?? (overridesFirst && slot.field === 'strokes' ? Infinity : -1)
}

// Partition the decoded text as it arrives. Slicing a finished multi-byte
// document would flatten it and retain the entire string behind each image.
export function inlineImageReader(
  slots: InlineImage[], length: number, count: number, fragment: number,
  prior?: (ordinal: number, hint: number) => string | undefined, archiveUnits = 0, shared?: SketchImageBlocks,
  styles?: NonNullable<DesignDocument['designSystem']>['styles'],
) {
  if (!Number.isSafeInteger(length) || !Array.isArray(slots) || !slots.length || slots.length > length / IMAGE_COLLECTION_FLOOR) throw invalid()
  const lengths: number[] = []
  let end = 0
  let previous: InlineImage | undefined
  let overridesFirst: boolean | undefined
  for (const slot of slots) {
    if (!slot || Object.keys(slot).length !== (slot.override === undefined && !slot.style ? 5 : 6) ||
        (slot.style !== undefined && (slot.style !== true || slot.override !== undefined)) ||
        (slot.override !== undefined && (!Number.isSafeInteger(slot.override) || slot.override < 0)) ||
        !Number.isSafeInteger(slot.row) || slot.row < 0 || (!slot.style && slot.row >= count) ||
        (slot.field !== 'fills' && slot.field !== 'strokes') || !Number.isSafeInteger(slot.index) || slot.index < 0 ||
        !Number.isSafeInteger(slot.start) || slot.start <= end ||
        !Number.isSafeInteger(slot.length) || slot.length <= IMAGE_COLLECTION_FLOOR || slot.start + slot.length >= length) throw invalid()
    lengths.push(slot.start - end, slot.length)
    end = slot.start + slot.length
    if (slot.style) continue
    if (previous && slot.row < previous.row) throw invalid()
    if (slot.row !== previous?.row) overridesFirst = undefined
    if (slot.override !== undefined || slot.field === 'strokes') overridesFirst ??= slot.override !== undefined
    if (previous && slot.row === previous.row) {
      const before = paintGroup(previous, overridesFirst), current = paintGroup(slot, overridesFirst)
      if (current < before || (current === before &&
          (slot.field === previous.field ? slot.index <= previous.index : slot.field === 'fills'))) throw invalid()
    }
    previous = slot
  }
  // Only a checked Sketch archive can supplement rows independently.
  // Validate any joint allowance before granting the first credit.
  const smaller = collectionUnits(slots)
  const { targets, collection } = styleImageTargets(slots, styles)
  if (!pairThumbnails(smaller, collection, archiveUnits)) {
    if (smaller && smaller + archiveUnits <= DIRECT_IMAGE_UNITS) throw invalid()
    if (collection && collection <= DIRECT_IMAGE_UNITS) throw invalid()
  }
  lengths.push(length - end)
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
            const hint = mediaPayloadHint(lengths[index], text)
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
        else if (overrides) {
          if (!overridesBeforeStrokes(node)) throw invalid()
          overrides = undefined // Only direct strokes can follow this transition.
        }
        const entries = override === undefined ? node[field] : overrides?.[override]?.[field]
        if (!Array.isArray(entries)) throw invalid()
        const paint = field === 'fills' ? entries[index] : entries[index]?.paint
        if (paint?.kind !== 'image' || paint.image !== '' || !images[next]) throw invalid()
        paint.image = images[next++]
      }
    },
  }
}

// Streamed paints already share their blocks. Do not flatten them just
// to look for further matches within a batch of structured-cloned rows.
export function rowImageReader(streamed: boolean) {
  return paintImageReader(streamed ? IMAGE_COLLECTION_FLOOR : ROW_MEDIA_BYTES, ROW_MEDIA_BYTES)
}
