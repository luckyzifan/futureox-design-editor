import type { DesignDocument, DesignNode } from './model'
import { variableValue } from './design-system'

export type OklabColor = Readonly<{ l: number; a: number; b: number }>

export type PaletteSwatch = Readonly<{
  hex: string
  lab: OklabColor
  source: 'token' | 'document' | 'tailwind'
  name?: string
}>

export type ColorSnapResult = Readonly<{
  color: string
  original: string
  snapped: boolean
  deltaE: number
  source?: PaletteSwatch['source']
  name?: string
}>

export type ColorSnapOptions = Readonly<{
  /** Perceptual OKLab Euclidean threshold (`0.045` ≈ noticeable JND tolerance). */
  threshold?: number
  /** Prefer design-token variables when two candidates are within `tokenBias` ΔE. */
  tokenBias?: number
  /** Include Tailwind v4 neutral/accent reference swatches as secondary fallback. */
  includeTailwindPalette?: boolean
}>

const HEX6_RE = /^#([0-9a-f]{6})$/i
const HEX3_RE = /^#([0-9a-f]{3})$/i

/** Default OKLab perceptual snap threshold (`ΔE_OK <= 0.045`). */
export const DEFAULT_COLOR_SNAP_THRESHOLD = 0.045
const DEFAULT_TOKEN_BIAS = 0.008

const documentPaletteCache = new WeakMap<DesignDocument, readonly PaletteSwatch[]>()

export function normalizeHex6(color: string): string | null {
  const trimmed = color.trim()
  const m6 = HEX6_RE.exec(trimmed)
  if (m6) return `#${m6[1].toLowerCase()}`
  const m3 = HEX3_RE.exec(trimmed)
  if (m3) {
    const [r, g, b] = m3[1].toLowerCase()
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return null
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** Exact Björn Ottosson sRGB-to-OKLab conversion (perceptually uniform Euclidean ΔE). */
export function hexToOklab(hex: string): OklabColor | null {
  const norm = normalizeHex6(hex)
  if (!norm) return null
  const r = srgbChannelToLinear(parseInt(norm.slice(1, 3), 16) / 255)
  const g = srgbChannelToLinear(parseInt(norm.slice(3, 5), 16) / 255)
  const b = srgbChannelToLinear(parseInt(norm.slice(5, 7), 16) / 255)

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)

  return {
    l: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  }
}

export function oklabDistance(x: OklabColor, y: OklabColor): number {
  const dl = x.l - y.l
  const da = x.a - y.a
  const db = x.b - y.b
  return Math.sqrt(dl * dl + da * da + db * db)
}

const TAILWIND_CORE_SWATCHES: readonly PaletteSwatch[] = (
  [
    ['white', '#ffffff'],
    ['black', '#000000'],
    ['slate-50', '#f8fafc'],
    ['slate-200', '#e2e8f0'],
    ['slate-500', '#64748b'],
    ['slate-900', '#0f172a'],
    ['gray-100', '#f3f4f6'],
    ['gray-500', '#6b7280'],
    ['gray-900', '#111827'],
    ['red-500', '#ef4444'],
    ['orange-500', '#f97316'],
    ['amber-500', '#f59e0b'],
    ['emerald-500', '#10b981'],
    ['teal-500', '#14b8a6'],
    ['sky-500', '#0ea5e9'],
    ['blue-500', '#3b82f6'],
    ['blue-600', '#2563eb'],
    ['indigo-500', '#6366f1'],
    ['violet-500', '#8b5cf6'],
    ['pink-500', '#ec4899'],
  ] as const
).flatMap(([name, hex]) => {
  const lab = hexToOklab(hex)
  return lab ? [{ hex, lab, source: 'tailwind' as const, name }] : []
})

function collectNodeColors(node: DesignNode, seenHex: Set<string>, out: PaletteSwatch[]): void {
  const pushDocument = (raw: string) => {
    if (out.length >= 512) return
    const norm = normalizeHex6(raw)
    if (!norm || seenHex.has(norm)) return
    const lab = hexToOklab(norm)
    if (lab) {
      seenHex.add(norm)
      out.push({ hex: norm, lab, source: 'document' })
    }
  }
  for (const fill of node.fills) {
    if (!fill.visible) continue
    pushDocument(fill.color)
    for (const stop of fill.stops) pushDocument(stop.color)
  }
  for (const stroke of node.strokes) {
    if (!stroke.visible || !stroke.paint.visible) continue
    pushDocument(stroke.paint.color)
  }
}

/**
 * Extract and memoize a document's color palette (color variables/tokens first,
 * including resolved alias tokens, then unique visible solid/gradient/stroke
 * swatches) in OKLab space.
 * Bounded to 512 unique entries so snapping stays O(1) microsecond-fast on huge documents.
 */
export function buildDocumentColorPalette(doc: DesignDocument): readonly PaletteSwatch[] {
  const cached = documentPaletteCache.get(doc)
  if (cached) return cached

  const entries: PaletteSwatch[] = []
  const seenHex = new Set<string>()
  const seenTokens = new Set<string>()
  const ds = doc.designSystem
  if (ds?.variables) {
    for (const [id, variable] of Object.entries(ds.variables)) {
      if (entries.length >= 512) break
      if (variable.kind !== 'color') continue
      let raw: string | number | boolean | undefined
      try {
        raw = variableValue(ds, id, ds.activeModes, new Set(), variable.collection)
      } catch (error) {
        void error
        const col = ds.collections[variable.collection]
        const modeId = ds.activeModes[variable.collection] ?? col?.defaultMode ?? col?.modes[0]
        const direct = modeId ? variable.values[modeId] : Object.values(variable.values)[0]
        raw = typeof direct === 'string' ? direct : undefined
      }
      if (typeof raw !== 'string') continue
      const norm = normalizeHex6(raw)
      if (!norm) continue
      const tokenKey = `${norm}\0${variable.name}`
      if (seenTokens.has(tokenKey)) continue
      const lab = hexToOklab(norm)
      if (lab) {
        seenTokens.add(tokenKey)
        seenHex.add(norm)
        entries.push({ hex: norm, lab, source: 'token', name: variable.name })
      }
    }
  }

  for (const node of Object.values(doc.nodes)) {
    if (entries.length >= 512) break
    collectNodeColors(node, seenHex, entries)
  }

  const palette = Object.freeze(entries)
  documentPaletteCache.set(doc, palette)
  return palette
}

/**
 * Snap a sampled color to the perceptually closest palette entry in OKLab space
 * when within `threshold` (`ΔE_OK`). Fails closed by returning the original
 * color unchanged whenever no swatch falls within threshold or the color is non-hex.
 */
export function snapColorToPalette(
  color: string,
  palette: readonly PaletteSwatch[],
  options: ColorSnapOptions = {},
): ColorSnapResult {
  const norm = normalizeHex6(color)
  if (!norm) {
    return { color, original: color, snapped: false, deltaE: Number.POSITIVE_INFINITY }
  }
  const targetLab = hexToOklab(norm)
  if (!targetLab) {
    return { color, original: color, snapped: false, deltaE: Number.POSITIVE_INFINITY }
  }

  const threshold = options.threshold ?? DEFAULT_COLOR_SNAP_THRESHOLD
  const tokenBias = options.tokenBias ?? DEFAULT_TOKEN_BIAS
  let best: PaletteSwatch | undefined
  let bestScore = Number.POSITIVE_INFINITY
  let bestDelta = Number.POSITIVE_INFINITY

  const scan = (swatches: readonly PaletteSwatch[]) => {
    for (const swatch of swatches) {
      if (swatch.hex === norm) {
        best = swatch
        bestScore = 0
        bestDelta = 0
        if (swatch.source === 'token') return true
        continue
      }
      const delta = oklabDistance(targetLab, swatch.lab)
      if (delta > threshold) continue
      const score = swatch.source === 'token' ? Math.max(0, delta - tokenBias) : delta
      if (score < bestScore) {
        best = swatch
        bestScore = score
        bestDelta = delta
      }
    }
    return false
  }

  const exactToken = scan(palette)
  if (!exactToken && options.includeTailwindPalette) {
    scan(TAILWIND_CORE_SWATCHES)
  }

  if (!best || bestDelta > threshold) {
    return { color: norm, original: norm, snapped: false, deltaE: bestDelta }
  }
  return {
    color: best.hex,
    original: norm,
    snapped: true,
    deltaE: bestDelta,
    source: best.source,
    name: best.name,
  }
}

export function snapColorForDocument(
  doc: DesignDocument,
  color: string,
  options: ColorSnapOptions = {},
): ColorSnapResult {
  return snapColorToPalette(color, buildDocumentColorPalette(doc), options)
}
