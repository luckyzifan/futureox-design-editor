import { DIRECT_IMAGE_UNITS, IMAGE_COLLECTION_FLOOR, ROW_MEDIA_BYTES } from './document-text-transfer'
import { isEmbeddedRasterUri } from './embedded-raster'
import type { DesignSystem } from './design-system'
import type { Paint } from './model'
import type { ImagePlan, InlineImage } from './prepared-inline-images'

type Styles = DesignSystem['styles']
const prefix = '"image":"'

// FD may sort strokes before value. Enumerate both in wire order without
// interpreting style names as paths or changing the source style objects.
function* stylePaints(styles: Styles) {
  for (const [row, id] of Object.keys(styles).entries()) {
    const style = styles[id]
    if (style.kind !== 'paint') continue
    for (const field of Object.keys(style)) {
      if (field !== 'value' && field !== 'strokes') continue
      const list = style[field]
      if (!Array.isArray(list)) continue
      for (let index = 0; index < list.length; index++) {
        const paint: Paint = field === 'value' ? list[index] : list[index]?.paint
        if (paint?.kind === 'image' && typeof paint.image === 'string') {
          yield { row, id, field, index, paint, image: paint.image }
        }
      }
    }
  }
}

// This is an upper bound for deciding which other tables to scan. Only
// the exact, unescaped spans returned by matchStyleImages can be sent.
export function measureStyleImages(styles: Styles | undefined) {
  if (!styles) return
  let large = 0, collection = 0
  for (const { image } of stylePaints(styles)) {
    // An existing empty image would be ambiguous with a placeholder.
    if (!image) return
    if (image.length > ROW_MEDIA_BYTES) large += image.length
    else if (image.length > IMAGE_COLLECTION_FLOOR) collection += image.length
  }
  if (large || collection) {
    const pairable = collection <= DIRECT_IMAGE_UNITS ? collection : 0
    return { styles, large, collection, pairable }
  }
}

export type StyleImageBudget = ReturnType<typeof measureStyleImages>

// Rows and styles must share one credited text fragment. An estimate may
// allow us to consider a smaller row plan, never to send it on its own.
export function planStyleImages(
  source: string[], budget: StyleImageBudget, rows: ImagePlan | undefined, remaining: number,
): ImagePlan | undefined {
  if (rows?.styles) return rows
  const rowUnits = rows?.slots.reduce((sum, slot) => sum + slot.length, 0) ?? 0
  const standalone = rowUnits > remaining ? rows : undefined
  if (!budget) return standalone
  const { styles, large, collection } = budget
  function match(inline: ImagePlan | undefined, limit: number) {
    // A thumbnail collection still qualifies independently. An escaped
    // thumbnail must not prevent isolation of larger style images.
    if (collection > DIRECT_IMAGE_UNITS) {
      const combined = matchStyleImages(source, styles, inline, IMAGE_COLLECTION_FLOOR)
      if (combined) return combined
    }
    if (large > limit) return matchStyleImages(source, styles, inline, ROW_MEDIA_BYTES)
  }
  const combined = match(rows, Math.max(0, remaining - rowUnits))
  if (combined || standalone || !rows) return combined ?? standalone
  // A raster gap can separate styles from the speculative rows. Keep the
  // existing standalone style stream if it qualifies without those rows.
  return match(undefined, remaining)
}

export function matchStyleImages(source: string[], styles: Styles, inline: ImagePlan | undefined, cutoff: number) {
  const parts = inline?.parts ?? source
  const first = inline?.isolated.start ?? 0
  const last = (inline?.isolated.end ?? parts.length) - 1
  const marker = '"styles":{'
  // Inline images already occupy all the middle pieces. Only the
  // leading and trailing JSON can contain a separate style table.
  const section = inline
    ? [first, last].find(index => parts[index].includes(marker))
    : parts.findIndex(part => part.includes(marker))
  if (section === undefined || section < 0) return
  const text = parts[section]
  const before = !inline || section === first
  const fragment = inline?.isolated.start ?? section
  const base = before ? 0 : source[fragment].length - text.length
  const slots: InlineImage[] = [], pieces: string[] = []
  const masked = { ...styles }
  let cursor = text.indexOf(marker) + marker.length, previous = 0
  for (const { row, id, field, index, paint, image } of stylePaints(styles)) {
    if (image.length <= cutoff) continue
    // Preserve the ordinary header for escaped or noncanonical values.
    // Search forward once. Do not stringify an entire style to locate it.
    let start: number
    do {
      const key = text.indexOf(prefix + 'data:image/', cursor)
      if (key < 0) return
      start = key + prefix.length
      cursor = text.indexOf('"', start)
      if (cursor < 0) return
    } while (cursor - start <= cutoff)
    if (cursor - start !== image.length || !text.startsWith(image, start) || !isEmbeddedRasterUri(image)) return
    slots.push({ style: true, row, field: field === 'value' ? 'fills' : 'strokes', index, start: base + start, length: image.length })
    pieces.push(text.slice(previous, start), image)
    previous = cursor
    if (masked[id] === styles[id]) masked[id] = { ...styles[id] }
    const style = masked[id]
    const placeholder = { ...paint, image: '' }
    if (field === 'value') {
      if (style.value === styles[id].value) style.value = (style.value as Paint[]).slice()
      const paints = style.value as Paint[]
      paints[index] = placeholder
    } else {
      if (!style.strokes) return
      if (style.strokes === styles[id].strokes) style.strokes = style.strokes.slice()
      style.strokes[index] = { ...style.strokes[index], paint: placeholder }
    }
  }
  pieces.push(text.slice(previous))
  const combined = parts.slice()
  combined.splice(section, 1, ...pieces)
  if (inline) {
    if (before) slots.push(...inline.slots)
    else slots.unshift(...inline.slots)
  }
  return {
    slots, parts: combined, rows: inline?.rows ?? new Map(), styles: masked,
    isolated: { start: fragment, end: fragment + 2 * slots.length + 1 },
  }
}

// Check every ordinal against an empty header slot before credit. Only
// fill the private header after the entire document has been received.
export function styleImageTargets(slots: InlineImage[], styles?: Styles) {
  const targets = new Map<number, Paint>()
  if (!slots.some(slot => slot.style)) return { targets, collection: 0 }
  const invalid = () => new Error('文档准备分批图片无效')
  if (!styles) throw invalid()
  const placeholders = stylePaints(styles)
  function nextEmpty() {
    for (let entry = placeholders.next(); !entry.done; entry = placeholders.next()) {
      if (!entry.value.image) return entry.value
    }
  }
  let collection = 0
  for (const [i, slot] of slots.entries()) {
    if (!slot.style) continue
    if (slot.length <= ROW_MEDIA_BYTES) collection += slot.length
    const target = nextEmpty()
    if (!target || slot.row !== target.row || slot.index !== target.index ||
        slot.field !== (target.field === 'value' ? 'fills' : 'strokes')) throw invalid()
    targets.set(i, target.paint)
  }
  if (nextEmpty()) throw invalid()
  return { targets, collection }
}
