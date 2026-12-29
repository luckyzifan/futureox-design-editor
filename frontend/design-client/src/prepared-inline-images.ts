import { isEmbeddedRasterUri } from './embedded-raster'
import type { DesignDocument, DesignNode, Paint } from './model'

type Field = 'fills' | 'strokes'
export type InlineImage = { row: number; field: Field; index: number; start: number; length: number }
const prefix = '"image":"'
const marker = prefix + 'data:image/'

// The full JSON already crosses the port in bounded blocks. For compact
// spellings, send a paint's data only there, never a second time in a row.
// Search forward only. Escaped or reordered values can keep the normal clone.
export function planInlineImages(source: string[], nodes: DesignDocument['nodes'], ids: string[], threshold: number) {
  // All node paints are outside designSystem.rasterAssets, so they
  // occupy one retained fragment. Pick it only on an exact URI match.
  let fragment = 0, json = source[0]
  const slots: InlineImage[] = []
  const rows = new Map<string, DesignNode>()
  const parts: string[] = []
  let cursor = 0
  for (let row = 0; row < ids.length && cursor < json.length; row++) {
    const id = ids[row], node = nodes[id]
    let copy: DesignNode | undefined
    function visit(paint: Paint | undefined, field: Field, index: number) {
      const image = paint?.image
      if (paint?.kind !== 'image' || typeof image !== 'string' || image.length <= threshold ||
          !isEmbeddedRasterUri(image)) return
      while (cursor < json.length) {
        const key = json.indexOf(marker, cursor)
        if (key < 0) {
          if (slots.length || fragment + 1 === source.length) { cursor = json.length; return }
          json = source[++fragment]
          cursor = 0
          continue
        }
        const start = key + prefix.length
        const end = json.indexOf('"', start)
        if (end < 0) { cursor = json.length; return }
        cursor = end + 1
        if (end - start !== image.length || !json.startsWith(image, start)) continue
        const last = slots.at(-1)
        parts.push(json.slice(last ? last.start + last.length : 0, start), image)
        slots.push({ row, field, index, start, length: image.length })
        copy ??= { ...node }
        const placeholder = { ...paint, image: '' }
        if (field === 'fills') {
          if (copy.fills === node.fills) copy.fills = node.fills.slice()
          copy.fills[index] = placeholder
        } else {
          if (copy.strokes === node.strokes) copy.strokes = node.strokes.slice()
          copy.strokes[index] = { ...node.strokes[index], paint: placeholder }
        }
        return
      }
    }
    node.fills?.forEach((fill, index) => visit(fill, 'fills', index))
    node.strokes?.forEach((stroke, index) => visit(stroke.paint, 'strokes', index))
    if (copy) rows.set(id, copy)
  }
  const last = slots.at(-1)
  if (!last) return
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
export function inlineImageReader(slots: InlineImage[], length: number, count: number, threshold: number, fragment: number) {
  if (!Number.isSafeInteger(length) || !Array.isArray(slots) || !slots.length || slots.length > length / threshold) throw invalid()
  const lengths: number[] = []
  let end = 0
  let previous: InlineImage | undefined
  for (const slot of slots) {
    if (!slot || Object.keys(slot).length !== 5 || !Number.isSafeInteger(slot.row) || slot.row < 0 || slot.row >= count ||
        (slot.field !== 'fills' && slot.field !== 'strokes') || !Number.isSafeInteger(slot.index) || slot.index < 0 ||
        !Number.isSafeInteger(slot.start) || slot.start <= end ||
        !Number.isSafeInteger(slot.length) || slot.length <= threshold || slot.start + slot.length >= length) throw invalid()
    if (previous && slot.row < previous.row) throw invalid()
    if (previous && slot.row === previous.row &&
        (slot.field === previous.field ? slot.index <= previous.index : slot.field === 'fills')) throw invalid()
    lengths.push(slot.start - end, slot.length)
    end = slot.start + slot.length
    previous = slot
  }
  lengths.push(length - end)
  const images: string[] = []
  let next = 0, tail = ''
  return {
    fragment, lengths,
    // Validate before granting the next credit. Running a regex or indexing
    // the finished parts here would flatten multi-megabyte ropes in V8.
    validateBlock(index: number, offset: number, text: string) {
      if (index % 2) {
        if (offset ? !/^[A-Za-z0-9+/=]+$/.test(text) : !isEmbeddedRasterUri(text)) throw invalid()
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
    restore(node: DesignNode, ordinal: number) {
      while (next < slots.length && slots[next].row === ordinal) {
        const { field, index } = slots[next]
        const paint = field === 'fills' ? node.fills?.[index] : node.strokes?.[index]?.paint
        if (paint?.kind !== 'image' || paint.image !== '' || !images[next]) throw invalid()
        paint.image = images[next++]
      }
    },
  }
}
