import {
  defaultTextStyle, parseGridTrackTemplate,
  type Constraints, type GridTrack, type Stroke, type StrokeMarker, type TextCase, type TextStyle,
} from '../../model'
import { PluginApiError } from './errors'
import { finite, record } from './value-guards'

export type StrokeStylePrefs = {
  weight?: number
  align?: Stroke['align']
  cap?: Stroke['cap']
  endMarker?: StrokeMarker
  figmaCap?: string
  join?: Stroke['join']
  dash?: string
}

const FIGMA_TEXT_CASE_TO_MODEL: Record<string, TextCase> = {
  ORIGINAL: 'original',
  UPPER: 'upper',
  LOWER: 'lower',
  TITLE: 'title',
  SMALL_CAPS: 'smallCaps',
  SMALL_CAPS_FORCED: 'smallCapsForced',
}

export function toFigmaTextCase(value: TextCase | undefined): string {
  switch (value) {
    case 'upper': return 'UPPER'
    case 'lower': return 'LOWER'
    case 'title': return 'TITLE'
    case 'smallCaps': return 'SMALL_CAPS'
    case 'smallCapsForced': return 'SMALL_CAPS_FORCED'
    default: return 'ORIGINAL'
  }
}

export function parseFigmaTextCase(value: unknown): TextCase {
  if (typeof value !== 'string') throw new PluginApiError('invalid_value', 'textCase must be a string')
  const mapped = Object.hasOwn(FIGMA_TEXT_CASE_TO_MODEL, value) ? FIGMA_TEXT_CASE_TO_MODEL[value] : undefined
  if (!mapped) throw new PluginApiError('unsupported_api', `textCase ${value} is not available`)
  return mapped
}

export const FIGMA_ARROW_STROKE_CAPS: Record<string, { cap: Stroke['cap']; endMarker: StrokeMarker; figmaCap?: string }> = {
  NONE: { cap: 'butt', endMarker: 'none' },
  BUTT: { cap: 'butt', endMarker: 'none' },
  ROUND: { cap: 'round', endMarker: 'none' },
  SQUARE: { cap: 'square', endMarker: 'none' },
  ARROW_LINES: { cap: 'butt', endMarker: 'arrow', figmaCap: 'ARROW_LINES' },
  ARROW_EQUILATERAL: { cap: 'butt', endMarker: 'triangle', figmaCap: 'ARROW_EQUILATERAL' },
  TRIANGLE_FILLED: { cap: 'butt', endMarker: 'triangle', figmaCap: 'TRIANGLE_FILLED' },
  REVERSED_TRIANGLE: { cap: 'butt', endMarker: 'reversed-triangle', figmaCap: 'REVERSED_TRIANGLE' },
  DIAMOND_FILLED: { cap: 'butt', endMarker: 'diamond', figmaCap: 'DIAMOND_FILLED' },
  CIRCLE_FILLED: { cap: 'butt', endMarker: 'circle', figmaCap: 'CIRCLE_FILLED' },
  CIRCLE_OPEN: { cap: 'butt', endMarker: 'open-circle', figmaCap: 'CIRCLE_OPEN' },
  SQUARE_FILLED: { cap: 'butt', endMarker: 'square', figmaCap: 'SQUARE_FILLED' },
  SQUARE_OPEN: { cap: 'butt', endMarker: 'open-square', figmaCap: 'SQUARE_OPEN' },
}

export function toFigmaStrokeCap(stroke: Stroke | undefined, prefs: StrokeStylePrefs | undefined): string {
  const marker = stroke?.endMarker ?? prefs?.endMarker
  if (marker && marker !== 'none') {
    if (marker === 'arrow') return 'ARROW_LINES'
    if (marker === 'triangle') return prefs?.figmaCap === 'TRIANGLE_FILLED' ? 'TRIANGLE_FILLED' : 'ARROW_EQUILATERAL'
    if (marker === 'reversed-triangle') return 'REVERSED_TRIANGLE'
    if (marker === 'diamond') return 'DIAMOND_FILLED'
    if (marker === 'circle') return 'CIRCLE_FILLED'
    if (marker === 'open-circle') return 'CIRCLE_OPEN'
    if (marker === 'square') return 'SQUARE_FILLED'
    if (marker === 'open-square') return 'SQUARE_OPEN'
  }
  return ({ butt: 'NONE', round: 'ROUND', square: 'SQUARE' } as Record<string, string>)[stroke?.cap ?? prefs?.cap ?? 'butt'] ?? 'NONE'
}

export function parseFigmaGridTracks(value: unknown, field: string): GridTrack[] | undefined {
  if (value === null) return undefined
  if (typeof value === 'string') {
    if (!value.trim()) return undefined
    const parsed = parseGridTrackTemplate(value)
    if (!parsed) throw new PluginApiError('invalid_value', `${field} template is invalid`)
    return parsed
  }
  if (!Array.isArray(value)) throw new PluginApiError('invalid_value', `${field} must be an array of grid tracks or a template string`)
  if (value.length === 0) return undefined
  if (value.length > 64) throw new PluginApiError('invalid_value', `${field} supports at most 64 tracks`)
  return value.map((entry, index) => {
    const item = record(entry, `${field}[${index}]`)
    const rawKindSource = item.type !== undefined ? item.type : item.mode
    if (typeof rawKindSource !== 'string') {
      throw new PluginApiError('invalid_value', `${field}[${index}] track type must be a string`)
    }
    const rawKind = rawKindSource.toUpperCase()
    if (rawKind === 'HUG' || rawKind === 'AUTO') return { mode: 'hug' }
    if (rawKind === 'FIXED') return { mode: 'fixed', value: finite(item.value, `${field}[${index}].value`, 0, 1e5) }
    if (rawKind === 'FLEX') return { mode: 'flex', value: finite(item.value ?? 1, `${field}[${index}].value`, 0.01, 1e5) }
    throw new PluginApiError('invalid_value', `${field}[${index}] track type must be FIXED, FLEX, or HUG`)
  })
}

export function toFigmaGridTracks(tracks: GridTrack[] | undefined): Array<{ type: 'FIXED' | 'FLEX'; value: number } | { type: 'HUG' }> {
  if (!tracks?.length) return []
  return tracks.map(track =>
    track.mode === 'hug'
      ? { type: 'HUG' }
      : { type: track.mode === 'fixed' ? 'FIXED' : 'FLEX', value: track.value },
  )
}

export function resizeTrackList(existing: GridTrack[] | undefined, count: number): GridTrack[] {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 64) {
    throw new PluginApiError('invalid_value', 'Grid track count must be an integer between 0 and 64')
  }
  const next = existing ? existing.slice(0, count).map(t => ({ ...t })) : []
  while (next.length < count) next.push({ mode: 'flex', value: 1 })
  return next
}

export function solveConstrainedAxis(
  pos: number,
  size: number,
  oldParent: number,
  newParent: number,
  anchor: Constraints['horizontal'],
): { pos: number; size: number } {
  const delta = newParent - oldParent
  switch (anchor) {
    case 'end':
      return { pos: pos + delta, size }
    case 'center':
      return { pos: pos + delta / 2, size }
    case 'stretch':
      return { pos, size: Math.max(0.01, size + delta) }
    case 'scale': {
      const ratio = oldParent > 0 ? newParent / oldParent : 1
      return { pos: pos * ratio, size: Math.max(0.01, size * ratio) }
    }
    case 'start':
    default:
      return { pos, size }
  }
}

export function clampSize(value: number, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    throw new PluginApiError('invalid_value', 'Size value and bounds must be finite numbers')
  }
  return Math.min(max, Math.max(min, value))
}

export function lineHeightOf(value: unknown, fontSize: number): { auto: boolean; multiplier: number; pixels?: number } {
  const spec = record(value, 'lineHeight')
  if (typeof spec.unit !== 'string') {
    throw new PluginApiError('invalid_value', 'lineHeight.unit must be a string')
  }
  const unit = spec.unit
  if (unit === 'AUTO') return { auto: true, multiplier: 1.35 }
  const amount = finite(spec.value, 'lineHeight.value', 0.1, 10000)
  const multiplier = unit === 'PERCENT' ? amount / 100 : unit === 'PIXELS' ? amount / Math.max(fontSize, 1) : NaN
  if (!Number.isFinite(multiplier) || multiplier < 0.1 || multiplier > 10)
    throw new PluginApiError('invalid_value', 'lineHeight must be PERCENT, PIXELS, or AUTO within the document range')
  return { auto: false, multiplier, ...(unit === 'PIXELS' ? { pixels: amount } : {}) }
}

export function applyLineHeightStyle(style: TextStyle, value: unknown, fontSize: number) {
  const parsed = lineHeightOf(value, fontSize)
  if (parsed.auto) {
    style.lineHeightAuto = true
    style.lineHeight = style.lineHeight || 1.35
    delete style.lineHeightPixels
  } else {
    style.lineHeightAuto = false
    style.lineHeight = parsed.multiplier
    if (parsed.pixels !== undefined) style.lineHeightPixels = parsed.pixels
    else delete style.lineHeightPixels
  }
}

export function figmaLineHeight(style: TextStyle | null | undefined) {
  const resolved = style ?? defaultTextStyle()
  if (resolved.lineHeightAuto) return { unit: 'AUTO' as const }
  if (resolved.lineHeightPixels !== undefined)
    return { unit: 'PIXELS' as const, value: Math.round(resolved.lineHeightPixels * 1000) / 1000 }
  return { unit: 'PERCENT' as const, value: Math.round((resolved.lineHeight ?? 1.35) * 1000) / 10 }
}

export function letterSpacingOf(value: unknown, fontSize: number): number {
  const spec = record(value, 'letterSpacing')
  if (typeof spec.unit !== 'string') {
    throw new PluginApiError('invalid_value', 'letterSpacing.unit must be a string')
  }
  const amount = finite(spec.value, 'letterSpacing.value', -10000, 10000)
  const unit = spec.unit
  const pixels = unit === 'PIXELS' ? amount : unit === 'PERCENT' ? amount / 100 * fontSize : NaN
  return finite(pixels, 'letterSpacing', -1000, 1000)
}
