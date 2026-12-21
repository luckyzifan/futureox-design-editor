/** Shared, lazily constructed Intl text helpers.
 *
 * Grapheme segmentation is deliberately restricted to a printable-ASCII fast
 * path: every UTF-16 code unit in U+0020..U+007E breaks from its neighbours
 * under Unicode extended grapheme clusters, so every index is a boundary.
 * Tabs, CR/LF and other controls, combining marks, emoji and all non-ASCII
 * text still use Intl.Segmenter so cluster semantics stay exact (for example
 * CRLF is one cluster).
 */

const PRINTABLE_ASCII_MIN = 0x20
const PRINTABLE_ASCII_MAX = 0x7e
const MAX_BOUNDARY_BITMAP_CODE_UNITS = 100_000

/** True only when every UTF-16 code unit is printable ASCII (0x20..0x7E). */
export function isPrintableAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < PRINTABLE_ASCII_MIN || code > PRINTABLE_ASCII_MAX) return false
  }
  return true
}

export function hasIntlSegmenter(): boolean {
  return typeof Intl !== 'undefined' && 'Segmenter' in Intl
}

let graphemeSegmenter: Intl.Segmenter | undefined
let wordSegmenter: Intl.Segmenter | undefined

/** Shared grapheme segmenter; constructed lazily once per realm. */
export function getGraphemeSegmenter(): Intl.Segmenter {
  return (graphemeSegmenter ??= new Intl.Segmenter('und', { granularity: 'grapheme' }))
}

/** Shared word segmenter; constructed lazily once per realm. */
export function getWordSegmenter(): Intl.Segmenter {
  return (wordSegmenter ??= new Intl.Segmenter('und', { granularity: 'word' }))
}

const numberFormats = new Map<string, Intl.NumberFormat>()
const dateTimeFormats = new Map<string, Intl.DateTimeFormat>()

function formatterKey(locale: string, options: object | undefined): string {
  if (!options) return locale
  const keys = Object.keys(options).sort()
  return `${locale}\u0000${keys.map(key => `${key}=${JSON.stringify((options as Record<string, unknown>)[key])}`).join('\u0001')}`
}

/** Shared NumberFormat cache keyed by locale and canonicalized options. */
export function getNumberFormat(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = formatterKey(locale, options)
  let formatter = numberFormats.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options)
    numberFormats.set(key, formatter)
  }
  return formatter
}

/** Shared DateTimeFormat cache keyed by locale and canonicalized options. */
export function getDateTimeFormat(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = formatterKey(locale, options)
  let formatter = dateTimeFormats.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    dateTimeFormats.set(key, formatter)
  }
  return formatter
}

/** Ascending grapheme boundaries of `text`, including 0 and `text.length`. */
export function graphemeBoundaries(text: string): number[] {
  if (isPrintableAscii(text)) {
    const out = new Array<number>(text.length + 1)
    for (let i = 0; i <= text.length; i++) out[i] = i
    return out
  }
  const out = [0]
  for (const part of getGraphemeSegmenter().segment(text)) if (part.index) out.push(part.index)
  if (text.length) out.push(text.length)
  return out
}

// Text edits repeatedly ask for boundaries of the previous and next string, so
// reuse recent immutable boundary sets instead of re-segmenting on every
// keystroke. Callers only query membership; bound the cache to avoid retaining
// every intermediate draft text in a long editing session.
const BOUNDARY_SET_CACHE_LIMIT = 64
const boundarySetCache = new Map<string, Set<number>>()

/** Grapheme boundary set of `text`, including 0 and `text.length`. */
export function graphemeBoundarySet(text: string): Set<number> {
  const cached = boundarySetCache.get(text)
  if (cached) return cached
  const boundaries = new Set<number>([0, text.length])
  if (isPrintableAscii(text)) {
    for (let i = 1; i < text.length; i++) boundaries.add(i)
  } else {
    for (const part of getGraphemeSegmenter().segment(text)) boundaries.add(part.index)
  }
  if (boundarySetCache.size >= BOUNDARY_SET_CACHE_LIMIT) {
    const oldest = boundarySetCache.keys().next().value
    if (oldest !== undefined) boundarySetCache.delete(oldest)
  }
  boundarySetCache.set(text, boundaries)
  return boundaries
}

/** Boundary predicate for repeated checks against one immutable string. */
export function graphemeBoundaryChecker(text: string): (offset: unknown) => boolean {
  const textLength = text.length
  if (isPrintableAscii(text)) {
    return offset => typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 && offset <= textLength
  }
  if (textLength > MAX_BOUNDARY_BITMAP_CODE_UNITS) {
    const boundaries = new Set<number>([0, textLength])
    for (const part of getGraphemeSegmenter().segment(text)) boundaries.add(part.index)
    return offset => boundaries.has(offset as number)
  }
  const boundaries = new Uint8Array(textLength + 1)
  boundaries[0] = 1
  boundaries[textLength] = 1
  for (const part of getGraphemeSegmenter().segment(text)) boundaries[part.index] = 1
  return offset => typeof offset === 'number' && boundaries[offset] === 1
}

/** Previous grapheme boundary at or before a UTF-16 offset, clamped to text. */
export function graphemeBoundarySnapDown(text: string): (position: number) => number {
  const boundaries = !isPrintableAscii(text) && hasIntlSegmenter() ? graphemeBoundaries(text) : undefined
  return position => {
    const pos = Math.min(position, text.length)
    if (pos !== pos) return 0
    if (!boundaries) return Math.max(0, Math.floor(pos))
    let low = 0
    let high = boundaries.length - 1
    let best = 0
    while (low <= high) {
      const mid = (low + high) >> 1
      if (boundaries[mid] <= pos) {
        best = boundaries[mid]
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return best
  }
}

/** End offset of the grapheme cluster starting at `index`, if `index` is a
 * boundary inside `text` (before `text.length`). */
export function graphemeEndAt(text: string, index: number): number | undefined {
  if (index < 0 || index >= text.length) return undefined
  if (isPrintableAscii(text)) return Number.isInteger(index) ? index + 1 : undefined
  for (const part of getGraphemeSegmenter().segment(text)) {
    if (part.index === index) return part.index + part.segment.length
    if (part.index > index) return undefined
  }
  return undefined
}

/** True when `index` is a grapheme boundary, including 0 and `text.length`. */
export function isGraphemeBoundaryAt(text: string, index: number): boolean {
  if (index === 0 || index === text.length) return true
  if (isPrintableAscii(text)) return Number.isInteger(index) && index > 0 && index < text.length
  for (const part of getGraphemeSegmenter().segment(text)) {
    if (part.index === index) return true
  }
  return false
}
