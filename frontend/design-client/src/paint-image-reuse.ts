import { mediaStringSamples } from './media-string-samples'
import { EMBEDDED_RASTER_PREFIXES } from './embedded-raster'
import type { DesignSystem } from './design-system'
import type { DesignNode, Paint } from './model'

// Keep separate limits for sampling and comparing an immutable prior row.
export function paintImageReader(limit = Number.MAX_SAFE_INTEGER, priorLimit = limit) {
  const { samples, share } = mediaStringSamples(limit)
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
      const intern = format === 'sketch' ? mediaStringSamples(limit).share : share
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
