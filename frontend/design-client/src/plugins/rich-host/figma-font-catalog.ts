import { PLUGIN_LIMITS } from './limits'
import type { PluginSystemFontFace } from './session-jobs'
import { WEIGHT_NAMES, formatFontStyle, parseFontStyle } from './system-font-style'

export type FigmaFontName = { family: string; style: string }
export type FigmaFontListEntry = { fontName: FigmaFontName }

function cleanLabel(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  return text || null
}

/** Normalize the host-owned desktop catalog into loadable Figma family/style
 * pairs. Face identity stays private to the host; the guest only ever sees
 * bounded names. Style strings that the matcher can parse map to canonical
 * Figma weights while preserving the original collection read index. */
export function normalizeSystemFontFaces(
  faces: readonly PluginSystemFontFace[] | null | undefined,
  limit = PLUGIN_LIMITS.fontCatalogEntries,
): PluginSystemFontFace[] {
  if (!faces || typeof faces !== 'object' || typeof faces.length !== 'number') return []
  const out: PluginSystemFontFace[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  for (let index = 0; index < faces.length && out.length < limit; index++) {
    const raw = faces[index]
    if (!raw || typeof raw !== 'object') continue
    if (typeof raw.id !== 'string' || !raw.id || raw.id.length > 256) continue
    const family = cleanLabel(raw.family, 200)
    const rawStyle = cleanLabel(raw.style, 80)
    if (!family || !rawStyle) continue
    const parsed = parseFontStyle(rawStyle)
    const weight =
      typeof raw.weight === 'number' && Number.isFinite(raw.weight) && raw.weight >= 1 && raw.weight <= 1000
        ? Math.round(raw.weight)
        : parsed?.weight ?? 400
    const italic = typeof raw.italic === 'boolean' ? raw.italic : parsed?.italic ?? false
    const style = formatFontStyle(weight, italic)
    const nameKey = `${family.toLowerCase()}\0${style.toLowerCase()}`
    if (seenIds.has(raw.id) || seenNames.has(nameKey)) continue
    const faceIndex =
      Number.isSafeInteger(raw.index) && raw.index >= 0 && raw.index <= 255 ? raw.index : 0
    const rawSourceIndex = raw.sourceIndex
    const sourceIndex =
      Number.isSafeInteger(rawSourceIndex) && rawSourceIndex !== undefined && rawSourceIndex >= 0 && rawSourceIndex <= 65535
        ? rawSourceIndex
        : faceIndex
    seenIds.add(raw.id)
    seenNames.add(nameKey)
    out.push({ id: raw.id, family, style, index: faceIndex, sourceIndex, weight, italic })
  }
  return out
}

/** Build the bounded, deduplicated Figma listAvailableFontsAsync catalog:
 * built-in Noto Sans SC styles, embedded document families, then host-supplied
 * installed desktop faces, grouped contiguously by family so plugins scanning
 * adjacent entries (#4635, #4652) never split one family across groups. */
export function availableFontEntries(
  families: Record<string, { family: string }>,
  systemFaces: readonly PluginSystemFontFace[] | null | undefined,
  limit = PLUGIN_LIMITS.fontCatalogEntries,
): FigmaFontListEntry[] {
  const byFamily = new Map<string, FigmaFontListEntry[]>()
  const seen = new Set<string>()
  let count = 0
  const add = (family: string, style: string) => {
    if (count >= limit) return
    const familyKey = family.toLowerCase()
    const nameKey = `${familyKey}\0${style.toLowerCase()}`
    if (seen.has(nameKey)) return
    seen.add(nameKey)
    let bucket = byFamily.get(familyKey)
    if (!bucket) {
      bucket = []
      byFamily.set(familyKey, bucket)
    }
    bucket.push({ fontName: { family, style } })
    count += 1
  }
  for (const [weight] of WEIGHT_NAMES) {
    add('Noto Sans SC', formatFontStyle(weight, false))
    add('Noto Sans SC', formatFontStyle(weight, true))
  }
  for (const font of Object.values(families ?? {})) {
    const family = cleanLabel(font?.family, 200)
    if (!family) continue
    add(family, 'Regular')
    add(family, 'Italic')
  }
  for (const face of normalizeSystemFontFaces(systemFaces, limit)) add(face.family, face.style)
  const out: FigmaFontListEntry[] = []
  for (const entries of byFamily.values()) out.push(...entries)
  return out
}
