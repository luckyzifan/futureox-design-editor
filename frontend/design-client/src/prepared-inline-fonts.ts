import type { DesignDocument } from './model'
import { resourceLimits } from './resource-budget'
import type { DocumentText } from './document-text-transfer'

type Fonts = NonNullable<DesignDocument['fonts']>
export type InlineFont = { index: number; start: number; length: number; chunked?: true }
// Larger embedded faces must never be admitted as one credited clone.
export const MAX_SINGLE_FONT_UNITS = 16 * 1024 * 1024
const maxFontUnits = () => Math.ceil(resourceLimits().maxDocumentFontBytes / 3) * 4
const prefix = '"data":"'
const invalid = () => new Error('文档准备分批字体无效')

// The validated text already includes the font bytes. Keep small faces and
// noncanonical spellings on the usual clone path. Offsets refer to the text
// actually transmitted, excluding any shared rasters sent separately.
export function planInlineFonts(source: string[], fonts: Fonts, threshold: number) {
  const limit = maxFontUnits()
  const slots: InlineFont[] = []
  const payloads: string[] = []
  let masked: Fonts | undefined
  let fragment = 0, base = 0, cursor = 0
  for (const [index, key] of Object.keys(fonts).entries()) {
    const face = fonts[key], data = face.data
    if (typeof data !== 'string' || data.length <= threshold || data.length > limit || data.length % 4) continue
    while (fragment < source.length) {
      const text = source[fragment]
      const match = text.indexOf(prefix, cursor)
      if (match < 0) {
        base += text.length
        fragment++
        cursor = 0
        continue
      }
      const start = match + prefix.length
      const end = text.indexOf('"', start)
      if (end < 0) return
      cursor = end + 1
      if (end - start !== data.length || !text.startsWith(data, start)) continue
      const slot: InlineFont = { index, start: base + start, length: data.length }
      if (data.length > MAX_SINGLE_FONT_UNITS) slot.chunked = true
      slots.push(slot)
      payloads.push(data)
      masked ??= { ...fonts }
      masked[key] = { ...face, data: '' }
      break
    }
  }
  if (masked) return { fonts: masked, slots, payloads }
}

// Font offsets cannot span the omitted raster values. Check the face and
// its placeholder before any credit, and both JSON boundaries on receipt.
export function inlineFontReader(
  slots: InlineFont[], fonts: Fonts | undefined, text: DocumentText | undefined, threshold: number,
  prior?: WeakRef<Fonts>,
) {
  if (!text || !fonts || !Array.isArray(slots) || !slots.length || slots.length > text.length / threshold) throw invalid()
  const keys = Object.keys(fonts), limit = maxFontUnits()
  const lengths = text.fragments ?? [text.length]
  let hasChunkedFace = false
  let fragment = 0, end = lengths[0], previous = -1, last = 0
  for (const slot of slots) {
    if (!slot || !Number.isSafeInteger(slot.length) || slot.length <= threshold || slot.length > limit || slot.length % 4) throw invalid()
    const chunked = slot.length > MAX_SINGLE_FONT_UNITS
    if (Object.keys(slot).length !== (chunked ? 4 : 3) ||
        slot.chunked !== (chunked ? true : undefined) || !Number.isSafeInteger(slot.index) ||
        slot.index <= previous || slot.index >= keys.length || fonts[keys[slot.index]]?.data !== '' ||
        !Number.isSafeInteger(slot.start) || slot.start - prefix.length < last) throw invalid()
    while (slot.start >= end && fragment + 1 < lengths.length) end += lengths[++fragment]
    if (slot.start - prefix.length < end - lengths[fragment] || slot.start + slot.length >= end) throw invalid()
    hasChunkedFace ||= chunked
    previous = slot.index
    last = slot.start + slot.length + 1
  }

  const restored = { ...fonts }
  let next = 0, tail = '', closing = false, partial = '', before = ''
  return {
    hasChunkedFace,
    current: () => slots[next],
    read(block: string, face: boolean, part = ''): { block: string; joined?: string } {
      if (closing && block[0] !== '"') throw invalid()
      closing = false
      if (!face) {
        if (partial) throw invalid()
        if (next < slots.length) tail = (tail + block.slice(-prefix.length)).slice(-prefix.length)
        return { block }
      }
      const slot = slots[next]
      if (tail !== prefix || !slot || /[^A-Za-z0-9+/=]/.test(block)) throw invalid()
      const remaining = slot.length - partial.length
      const pad = block.indexOf('=')
      if (pad >= 0 && (pad < remaining - 2 || !/^=+$/.test(block.slice(pad)))) throw invalid()
      if (block.length < remaining && slot.chunked) {
        if (!partial) before = part
        partial += block
        return { block }
      }
      if (block.length !== remaining) throw invalid()
      const id = keys[slot.index]
      next++
      closing = true
      tail = ''
      if (slot.chunked) {
        const padding = pad < 0 ? 0 : block.length - pad
        if (slot.length / 4 * 3 - padding > resourceLimits().maxDocumentFontBytes) throw invalid()
        // Join the wire to the same string as the face. Separate ropes
        // over identical blocks retain two copies once a font is read.
        const data = partial + block
        const joined = before + data
        restored[id] = { ...restored[id], data }
        before = partial = ''
        return { block, joined }
      }
      // Share only byte-identical data with the preceding frozen catalogue.
      // Both the reconstructed JSON and the new face must use the same string.
      const table = prior?.deref()
      const candidate = table && Object.hasOwn(table, id) ? table[id]?.data : undefined
      const data = candidate === block ? candidate : block
      restored[id] = { ...restored[id], data }
      return { block: data }
    },
    finish() {
      if (closing || next !== slots.length) throw invalid()
      return restored
    },
  }
}
