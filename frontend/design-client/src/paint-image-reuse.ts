import { EMBEDDED_RASTER_PREFIXES } from './embedded-raster'
import type { DesignSystem } from './design-system'
import type { DesignNode, Paint } from './model'

// FD sorts object keys, so a paint may move to another ordinal on save.
// Sample the first credit near the URI prefix and beyond common image
// headers. Numeric hints cannot pin the incoming block. A hit still needs
// the exact length and a comparison of every byte before publication.
export function imageHint(length: number, first: string) {
  let hint = length
  for (const start of [20, Math.min(8192, length - 8)]) {
    for (let i = start; i < start + 8; i++) hint = (Math.imul(31, hint) + first.charCodeAt(i)) | 0
  }
  return hint
}

// One private transfer or parsed snapshot owns this bounded index. A
// collision can miss reuse but never substitutes one image for another.
function stringSamples(limit: number) {
  const buckets = 1024
  const samples: string[] = []
  function share(value: string) {
    if (value.length < 28 || value.length > limit) return value
    const index = imageHint(value.length, value) & (buckets - 1)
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

// Keep separate limits for sampling and comparing an immutable prior row.
export function paintImageReader(limit = Number.MAX_SAFE_INTEGER, priorLimit = limit) {
  const { samples, share } = stringSamples(limit)
  function match(paint?: Paint, before?: Paint) {
    const uri = paint?.image
    if (paint?.kind !== 'image' || typeof uri !== 'string' || uri.length > priorLimit ||
        (uri.length > limit && before?.kind !== 'image') || !uri.startsWith('data:image/')) return
    paint.image = share(before?.kind === 'image' && before.image === uri ? before.image : uri)
  }
  function visit(fills: unknown, strokes: unknown, old?: Record<string, unknown>) {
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
      visit(row.fills, row.strokes, prior)
      const overrides = row.instance?.overrides, previous = prior?.instance?.overrides
      if (overrides && typeof overrides === 'object') for (const key of Object.keys(overrides)) {
        const fields = overrides[key]
        if (fields) visit(fields.fills, fields.strokes, previous && Object.hasOwn(previous, key) ? previous[key] : undefined)
      }
    },
    reuseStyle(style: DesignSystem['styles'][string]) {
      if (style?.kind === 'paint') visit(style.value, style.strokes)
    },
    reuseTable(table: unknown, format: 'raster' | 'sketch') {
      if (!table || typeof table !== 'object' || Array.isArray(table)) return
      // A parsed Sketch member lacks the MIME prefix of its paint or FD
      // raster. Seed a separate bounded index with slices of those individual
      // URIs, never slices of the full JSON. share() still checks every byte.
      const intern = format === 'sketch' ? stringSamples(limit).share : share
      if (format === 'sketch') for (const uri of samples) {
        if (typeof uri !== 'string') continue
        const prefix = EMBEDDED_RASTER_PREFIXES.find(value => uri.startsWith(value))
        if (prefix) intern(uri.slice(prefix.length))
      }
      const images = table as Record<string, unknown>
      for (const key in images) {
        if (!Object.hasOwn(images, key)) continue
        const data = images[key]
        if (typeof data === 'string') images[key] = intern(data)
      }
    },
    clear() { samples.length = 0 },
  }
}
