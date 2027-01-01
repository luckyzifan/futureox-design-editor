import type { DesignDocument } from './model'
import { base64Blocks } from './prepared-base64-blocks'
import { resourceLimits } from './resource-budget'
import { DIRECT_DOCUMENT_TEXT_UNITS, type DocumentText } from './document-text-transfer'

type Fonts = NonNullable<DesignDocument['fonts']>
export type InlineFont = { index: number; start: number; length: number; chunked?: true }
// Duplicating this much font data in the header and JSON alone would
// consume the direct reply allowance, even across several smaller faces.
export const DIRECT_FONT_UNITS = DIRECT_DOCUMENT_TEXT_UNITS / 2
const maxFontUnits = () => Math.ceil(resourceLimits().maxDocumentFontBytes / 3) * 4
const prefix = '"data":"'
const invalid = () => new Error('文档准备分批字体无效')

// The validated text already includes the font bytes. Keep small faces and
// noncanonical spellings on the usual clone path. Offsets refer to the text
// actually transmitted, excluding any shared rasters sent separately.
export function planInlineFonts(source: string[], fonts: Fonts, threshold: number, short = false) {
  const limit = maxFontUnits()
  const keys = Object.keys(fonts)
  if (short) {
    let possible = 0
    for (const key of keys) {
      const data = fonts[key].data
      if (typeof data !== 'string') continue
      const size = data.length
      if (size <= threshold || size > limit || size % 4) continue
      possible += size
      // Preserve the oversized-face path. A preceding escaped smaller
      // value must not consume its span in the forward-only search.
      if (size > DIRECT_FONT_UNITS) { threshold = DIRECT_FONT_UNITS; break }
    }
    if (possible <= DIRECT_FONT_UNITS) return
  }
  let units = 0
  const slots: InlineFont[] = []
  const payloads: string[] = []
  let masked: Fonts | undefined
  let fragment = 0, base = 0, cursor = 0
  for (const [index, key] of keys.entries()) {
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
      slots.push({ index, start: base + start, length: data.length })
      units += data.length
      payloads.push(data)
      masked ??= { ...fonts }
      masked[key] = { ...face, data: '' }
      break
    }
  }
  // Only exact, unescaped matches count. A short reply must still be
  // eligible after discarding unmatched faces.
  if (!masked || (short && units <= DIRECT_FONT_UNITS)) return
  if (units > DIRECT_FONT_UNITS) {
    for (const slot of slots) slot.chunked = true
  }
  return { fonts: masked, slots, payloads }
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
  let units = 0
  let fragment = 0, end = lengths[0], previous = -1, last = 0
  for (const slot of slots) {
    if (!slot || !Number.isSafeInteger(slot.length) || slot.length <= threshold || slot.length > limit || slot.length % 4) throw invalid()
    if (!Number.isSafeInteger(slot.index) ||
        slot.index <= previous || slot.index >= keys.length || fonts[keys[slot.index]]?.data !== '' ||
        !Number.isSafeInteger(slot.start) || slot.start - prefix.length < last) throw invalid()
    while (slot.start >= end && fragment + 1 < lengths.length) end += lengths[++fragment]
    if (slot.start - prefix.length < end - lengths[fragment] || slot.start + slot.length >= end) throw invalid()
    units += slot.length
    previous = slot.index
    last = slot.start + slot.length + 1
  }

  // Recompute the credit policy from disjoint, validated spans before
  // granting credit. A sender cannot opt a face out of chunking.
  const chunked = units > DIRECT_FONT_UNITS
  for (const slot of slots) {
    if (Object.keys(slot).length !== (chunked ? 4 : 3) || slot.chunked !== (chunked ? true : undefined)) throw invalid()
  }
  const restored = { ...fonts }
  // A TTC or OTC stores several face indices in a single file. Compare
  // only this transfer's verified payloads, keeping face metadata distinct.
  const catalogue = slots.length > 1 ? base64Blocks() : undefined
  let compare: ReturnType<NonNullable<typeof catalogue>>
  let next = 0, tail = '', closing = false, partial = '', before = ''
  let candidate: string | undefined
  return {
    hasChunkedFace: chunked,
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
      const id = keys[slot.index]
      // startsWith may flatten the old face. Never do that above the
      // direct wire limit, and never compare a whole new rope at once.
      if (!partial && slot.length <= DIRECT_DOCUMENT_TEXT_UNITS) {
        const table = prior?.deref()
        const old = table && Object.hasOwn(table, id) ? table[id]?.data : undefined
        if (typeof old === 'string' && old.length === slot.length) candidate = old
      }
      if (candidate && !candidate.startsWith(block, partial.length)) candidate = undefined
      if (!partial) compare = catalogue?.(slot.length, '', 'inline')
      const match = compare?.(block, block.length === remaining, candidate)
      // A smaller member of a chunked catalogue can finish in one credit.
      if (slot.chunked && !partial) before = part
      if (block.length < remaining && slot.chunked) {
        // Keep the incoming blocks independent until the final match. A
        // changed face must not pin its predecessor through prefix slices.
        partial += block
        return { block }
      }
      if (block.length !== remaining) throw invalid()
      next++
      closing = true
      tail = ''
      if (slot.chunked) {
        const padding = pad < 0 ? 0 : block.length - pad
        if (slot.length / 4 * 3 - padding > resourceLimits().maxDocumentFontBytes) throw invalid()
      }
      // Use one verified string in the model and the wire. Separate
      // ropes can retain two payloads once the font is read.
      const data = candidate ?? match ?? (partial + block)
      compare = undefined
      candidate = undefined
      restored[id] = { ...restored[id], data }
      if (!slot.chunked) return { block: data }
      const joined = before + data
      before = partial = ''
      return { block, joined }
    },
    finish() {
      if (closing || next !== slots.length) throw invalid()
      return restored
    },
  }
}
