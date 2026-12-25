export const colorSpaces = [
  'srgb',
  'srgb-linear',
  'display-p3',
  'display-p3-linear',
  'rec2020',
  'rec2100-linear',
  'rec2100-pq',
  'rec2100-hlg',
  'a98-rgb',
  'prophoto-rgb',
  'xyz-d50',
  'xyz-d65',
] as const
export type ColorSpace = (typeof colorSpaces)[number]
/** Profile names shown in the color panel. Values stay the document slugs. */
export const colorSpaceNames: Record<ColorSpace, string> = {
  srgb: 'sRGB IEC61966-2.1',
  'srgb-linear': 'Linear sRGB',
  'display-p3': 'Display P3',
  'display-p3-linear': 'Linear Display P3',
  rec2020: 'Rec.2020',
  'rec2100-linear': 'Rec.2100 Linear',
  'rec2100-pq': 'Rec.2100 PQ',
  'rec2100-hlg': 'Rec.2100 HLG',
  'a98-rgb': 'Adobe RGB (1998)',
  'prophoto-rgb': 'ProPhoto RGB',
  'xyz-d50': 'CIE XYZ D50',
  'xyz-d65': 'CIE XYZ D65',
}
export const colorSpaceName = (space: string) =>
  colorSpaceNames[space as ColorSpace] ?? space
export type ColorSettings = {
  documentSpace: ColorSpace
  referenceWhiteNits: number
  peakLuminanceNits: number
  compositingSpace?: 'display-p3' | null
}
export type ColorOutput = { space: ColorSpace; toneMap: 'clip' | 'reinhard' | 'none'; bitDepth?: 8 | 16 }
export const defaultColorSettings = (): ColorSettings => ({
  documentSpace: 'srgb',
  referenceWhiteNits: 203,
  peakLuminanceNits: 1000,
})
/** Assign the document space while keeping its compositing space coherent.
 * Display P3 documents composite in encoded Display P3 like new Sketch P3
 * documents; leaving sRGB/non-P3 spaces drops the P3 compositing override. */
export function withDocumentSpace(current: ColorSettings | undefined, documentSpace: ColorSpace): ColorSettings {
  const next: ColorSettings = { ...(current || defaultColorSettings()), documentSpace }
  if (documentSpace === 'display-p3') next.compositingSpace = 'display-p3'
  else delete next.compositingSpace
  return next
}
export function validColorSettings(v: ColorSettings) {
  return (
    !!v &&
    colorSpaces.includes(v.documentSpace) &&
    (v.compositingSpace == null ||
      (v.compositingSpace === 'display-p3' && v.documentSpace === 'display-p3')) &&
    Number.isFinite(v.referenceWhiteNits) &&
    v.referenceWhiteNits >= 1 &&
    v.referenceWhiteNits <= 1000 &&
    Number.isFinite(v.peakLuminanceNits) &&
    v.peakLuminanceNits >= v.referenceWhiteNits &&
    v.peakLuminanceNits <= 10000 &&
    1.2 + 0.42 * Math.log10(v.peakLuminanceNits / 1000) > 0 &&
    Object.keys(v).every((k) =>
      ['documentSpace', 'referenceWhiteNits', 'peakLuminanceNits', 'compositingSpace'].includes(k),
    )
  )
}
// Transport/schema validation only. Rust owns all numeric color transforms and
// the definitive finite working-range check when the document is installed.
export function validColor(value: unknown, managed = false): boolean {
  if (typeof value !== 'string' || value.length > 256) return false
  if (/^#[0-9a-f]{6}$/i.test(value)) return true
  if (!value.startsWith('color(') || !value.endsWith(')')) return false
  const p = value.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
  if (
    (p.length !== 4 && (p.length !== 6 || p[4] !== '/')) ||
    !colorSpaces.includes(p[0] as ColorSpace)
  )
    return false
  const numbers = [...p.slice(1, 4), ...(p.length === 6 ? [p[5]] : [])]
  if (
    !numbers.every(
      (v) =>
        /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v) &&
        Number.isFinite(Number(v)) &&
        Math.abs(Number(v)) <= 65504,
    )
  )
    return false
  if (p.length === 6 && !(Number(p[5]) >= 0 && Number(p[5]) <= 1)) return false
  // Unmanaged SDR may carry explicit sRGB alpha without changing the entire
  // document to linear-light compositing. Other spaces still require management.
  if (!managed) return p[0] === 'srgb' && p.slice(1, 4).every(v => Number(v) >= 0 && Number(v) <= 1)
  return (
    !['rec2100-pq', 'rec2100-hlg'].includes(p[0]) ||
    p.slice(1, 4).every((v) => Number(v) >= 0 && Number(v) <= 1)
  )
}

/** Opaque page fill stored in an 8-bit sRGB canvas clear. `#rrggbb` and opaque
 * `color(srgb …)` become unorm bytes. Anything else stays unset so the
 * compositor does not invent a linear or wide-gamut clear. */
export function opaquePageClear(background: string | undefined): [number, number, number, number] | undefined {
  if (!background) return
  const hex = displayColorHex(background)
  if (!hex) return
  const channel = (index: number) => parseInt(hex.slice(index, index + 2), 16) / 255
  return [channel(1), channel(3), channel(5), 1]
}

/** Opaque sRGB and #rrggbb for the inspector swatch. Other spaces stay stored as-is. */
export function displayColorHex(value: string): string | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) return `#${hex[1].toUpperCase()}`
  const match = /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+))?\s*\)$/i.exec(value)
  if (!match) return null
  const alpha = match[4] === undefined ? 1 : Number(match[4])
  if (!(alpha >= 0.999)) return null
  const channels = [match[1], match[2], match[3]].map(Number)
  if (channels.some(n => !Number.isFinite(n) || n < 0 || n > 1)) return null
  const byte = (n: number) => Math.round(n * 255).toString(16).padStart(2, '0').toUpperCase()
  return `#${channels.map(byte).join('')}`
}
