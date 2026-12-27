import { validColor } from './color'
import { CSS_NAMED_COLORS } from './css-color-names'
import { scene } from './geometry'
import type { DesignDocument, Paint } from './model'

/** sRGB field math for the color popover and the eyedropper readout.
 * Document colors stay `#rrggbb` or authored CSS. These helpers only format
 * the Mac-style Hex / RGB / HSL / HSB fields. */
export type ColorNotation = 'HEX' | 'RGB' | 'CSS' | 'HSB' | 'HSL' | 'OKLCH'
type ChannelNotation = Exclude<ColorNotation, 'HEX' | 'CSS'>
const HEX_COLOR = /^#[0-9a-f]{6}$/i

export type ColorEntry = Readonly<{ color: string; opacity?: string }>

/** Resolve an authored hex entry the way Figma/Sketch do: optional `#`,
 * 1/2/3/4/6/8 digits, an `#rrggbbaa` alpha byte split into a percent opacity,
 * and standard CSS color names. Documents still store only `#rrggbb`. */
export function parseColorInput(input: string): ColorEntry | null {
  const text = input.trim()
  if (!text) return null
  const namedKey = text.toLowerCase()
  if (Object.hasOwn(CSS_NAMED_COLORS, namedKey)) return { color: CSS_NAMED_COLORS[namedKey] }
  const digits = (text.startsWith('#') ? text.slice(1) : text).toLowerCase()
  if (!/^[0-9a-f]+$/.test(digits)) return null
  if (digits.length === 1) return { color: `#${digits.repeat(6)}` }
  if (digits.length === 2) return { color: `#${digits.repeat(3)}` }
  if (digits.length === 3) return { color: '#' + [...digits].map(digit => digit + digit).join('') }
  if (digits.length === 4) {
    const expanded = [...digits].map(digit => digit + digit).join('')
    return { color: `#${expanded.slice(0, 6)}`, opacity: hexAlphaOpacity(expanded.slice(6, 8)) }
  }
  if (digits.length === 6) return { color: `#${digits}` }
  if (digits.length === 8) return { color: `#${digits.slice(0, 6)}`, opacity: hexAlphaOpacity(digits.slice(6, 8)) }
  return null
}

function hexAlphaOpacity(byte: string) {
  const percent = Math.round((Number.parseInt(byte, 16) / 255) * 1000) / 10
  return String(Object.is(percent, -0) ? 0 : percent)
}

export function normalizePaintHex(input: string) {
  return parseColorInput(input)?.color ?? input
}

/** Canonical `#rrggbb` while keeping an authored alpha byte, so a deferred
 * field can validate and split it in one commit. */
export function normalizePaintEntry(input: string) {
  const entry = parseColorInput(input)
  if (!entry) return input
  if (entry.opacity === undefined) return entry.color
  const digits = (input.trim().startsWith('#') ? input.trim().slice(1) : input.trim()).toLowerCase()
  const alpha = digits.length === 8 ? digits.slice(6)
    : digits.length === 4 ? digits.slice(3).repeat(2) : ''
  return alpha ? entry.color + alpha : entry.color
}

export function parseHex(color: string): [number, number, number] | null {
  if (!HEX_COLOR.test(color)) return null
  return [1, 3, 5].map(at => Number.parseInt(color.slice(at, at + 2), 16)) as [number, number, number]
}

export function formatHex(rgb: readonly [number, number, number]): string {
  return '#' + rgb.map(value => Math.round(Math.max(0, Math.min(255, finite(value) ? value : 0))).toString(16).padStart(2, '0')).join('')
}

function hueOf(max: number, r: number, g: number, b: number, span: number) {
  if (span === 0) return 0
  const raw = max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4
  return (raw * 60 + 360) % 360
}

export function rgbToHsb(r: number, g: number, b: number) {
  const R = r / 255, G = g / 255, B = b / 255
  const max = Math.max(R, G, B), min = Math.min(R, G, B), span = max - min
  return { h: hueOf(max, R, G, B, span), s: max === 0 ? 0 : span / max, b: max }
}

export function rgbToHsl(r: number, g: number, b: number) {
  const R = r / 255, G = g / 255, B = b / 255
  const max = Math.max(R, G, B), min = Math.min(R, G, B), span = max - min, light = (max + min) / 2
  return { h: hueOf(max, R, G, B, span), s: span === 0 ? 0 : span / (1 - Math.abs(2 * light - 1)), l: light }
}

function sector(h: number, c: number, x: number): [number, number, number] {
  if (h < 60) return [c, x, 0]
  if (h < 120) return [x, c, 0]
  if (h < 180) return [0, c, x]
  if (h < 240) return [0, x, c]
  if (h < 300) return [x, 0, c]
  return [c, 0, x]
}

export function hsbToRgb(h: number, s: number, b: number): [number, number, number] {
  const H = ((h % 360) + 360) % 360
  const c = Math.max(0, Math.min(1, b)) * Math.max(0, Math.min(1, s))
  const x = c * (1 - Math.abs((H / 60) % 2 - 1))
  const m = Math.max(0, Math.min(1, b)) - c
  const [r, g, bl] = sector(H, c, x)
  return [(r + m) * 255, (g + m) * 255, (bl + m) * 255]
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const H = ((h % 360) + 360) % 360
  const light = Math.max(0, Math.min(1, l))
  const c = (1 - Math.abs(2 * light - 1)) * Math.max(0, Math.min(1, s))
  const x = c * (1 - Math.abs((H / 60) % 2 - 1))
  const m = light - c / 2
  const [r, g, b] = sector(H, c, x)
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255]
}

/** CSS Color 4 linear sRGB <-> OKLab <-> OKLCH conversions (Björn Ottosson). */
export function encodedRgbToOklch(rgb: readonly [number, number, number], space: PickerSpace = 'srgb'): { l: number; c: number; h: number } {
  const srgb = space === 'srgb' ? rgb : convertEncoded(rgb, 'display-p3', 'srgb')
  const [lr, lg, lb] = srgb.map(srgbDecode)
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  const C = Math.hypot(a, b)
  const H = C < 1e-6 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360
  return { l: Math.max(0, Math.min(1, L)), c: Math.max(0, C), h: H }
}

export function oklchToLinearSrgb(l: number, c: number, h: number): [number, number, number] {
  const L = Math.max(0, Math.min(1, l))
  const C = Math.max(0, c)
  const rad = ((((h % 360) + 360) % 360) * Math.PI) / 180
  const a = C * Math.cos(rad)
  const b = C * Math.sin(rad)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b
  const lc = l_ * l_ * l_
  const mc = m_ * m_ * m_
  const sc = s_ * s_ * s_
  return [
    +4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.7076147010 * sc,
  ]
}

export function oklchToEncodedRgb(l: number, c: number, h: number, space: PickerSpace = 'srgb'): [number, number, number] {
  const [lr, lg, lb] = oklchToLinearSrgb(l, c, h)
  const srgb: [number, number, number] = [srgbEncode(lr), srgbEncode(lg), srgbEncode(lb)]
  const target = space === 'srgb' ? srgb : convertEncoded(srgb, 'srgb', 'display-p3')
  return target.map(v => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))) as [number, number, number]
}

/** Parse OKLCH into the narrowest picker space that holds it without clipping.
 * Wide-gamut values need color management; unmanaged callers fail closed when
 * the color cannot be encoded in bounded sRGB. */
export function oklchToPickerColor(l: number, c: number, h: number): PickerColor {
  const [lr, lg, lb] = oklchToLinearSrgb(l, c, h)
  const srgb: [number, number, number] = [srgbEncode(lr), srgbEncode(lg), srgbEncode(lb)]
  if (srgb.every(channel => Number.isFinite(channel) && channel >= -1e-4 && channel <= 1 + 1e-4)) {
    const rgb = srgb.map(channel => Math.max(0, Math.min(1, channel))) as [number, number, number]
    return { space: 'srgb', rgb, editable: true }
  }
  const p3 = convertEncoded(srgb, 'srgb', 'display-p3')
  if (p3.every(channel => Number.isFinite(channel) && channel >= -1e-4 && channel <= 1 + 1e-4)) {
    const rgb = p3.map(channel => Math.max(0, Math.min(1, channel))) as [number, number, number]
    return { space: 'display-p3', rgb, editable: true }
  }
  const rgb = p3.map(channel => Number.isFinite(channel) ? channel : 0) as [number, number, number]
  return { space: 'display-p3', rgb, editable: false }
}

/** Compact readout used by the eyedropper tooltip. `#D9D9D9` is `HSB 0° 0 85`. */
export function eyedropperReadout(hex: string, notation: ColorNotation = 'HSB'): string {
  const rgb = parseHex(hex)
  if (!rgb) return hex.toUpperCase()
  if (notation === 'HEX') return hex.slice(1).toUpperCase()
  if (notation === 'RGB') return `RGB ${rgb.map(value => Math.round(value)).join(' ')}`
  if (notation === 'HSL') {
    const hsl = rgbToHsl(rgb[0], rgb[1], rgb[2])
    return `HSL ${Math.round(hsl.h)}° ${Math.round(hsl.s * 100)} ${Math.round(hsl.l * 100)}`
  }
  if (notation === 'OKLCH') {
    const oklch = encodedRgbToOklch([rgb[0] / 255, rgb[1] / 255, rgb[2] / 255])
    return `OKLCH ${Math.round(oklch.l * 100)}% ${Number(oklch.c.toFixed(3))} ${Math.round(oklch.h)}°`
  }
  const hsb = rgbToHsb(rgb[0], rgb[1], rgb[2])
  return `HSB ${Math.round(hsb.h)}° ${Math.round(hsb.s * 100)} ${Math.round(hsb.b * 100)}`
}

export function notationChannels(hex: string, notation: ChannelNotation): [number, number, number] {
  const rgb = parseHex(hex) ?? [0, 0, 0]
  if (notation === 'RGB') return [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])]
  if (notation === 'HSB') {
    const hsb = rgbToHsb(rgb[0], rgb[1], rgb[2])
    return [Math.round(hsb.h), Math.round(hsb.s * 100), Math.round(hsb.b * 100)]
  }
  if (notation === 'OKLCH') {
    const oklch = encodedRgbToOklch([rgb[0] / 255, rgb[1] / 255, rgb[2] / 255])
    return [Math.round(oklch.l * 100), Number(oklch.c.toFixed(3)), Math.round(oklch.h)]
  }
  const hsl = rgbToHsl(rgb[0], rgb[1], rgb[2])
  return [Math.round(hsl.h), Math.round(hsl.s * 100), Math.round(hsl.l * 100)]
}

export function applyNotationChannel(hex: string, notation: ChannelNotation, index: number, raw: number): string {
  if (!finite(raw) || index < 0 || index > 2) return hex
  const channels = notationChannels(hex, notation)
  // An unchanged channel must return the authored value verbatim. Round-tripping
  // through HSB/HSL/OKLCH and back can otherwise shift the last hex digit.
  if (Math.abs(channels[index] - raw) < 1e-9) return hex
  if (notation === 'OKLCH') {
    const limits = [100, 0.4, 360] as const
    channels[index] = Math.max(0, Math.min(limits[index], raw))
    const encoded = oklchToEncodedRgb(channels[0] / 100, channels[1], channels[2], 'srgb')
    return formatHex([encoded[0] * 255, encoded[1] * 255, encoded[2] * 255])
  }
  const max = notation === 'RGB' ? 255 : index === 0 ? 360 : 100
  channels[index] = Math.max(0, Math.min(max, Math.round(raw)))
  if (notation === 'RGB') return formatHex(channels)
  if (notation === 'HSB') return formatHex(hsbToRgb(channels[0], channels[1] / 100, channels[2] / 100))
  return formatHex(hslToRgb(channels[0], channels[1] / 100, channels[2] / 100))
}

export type PickerSpace = 'srgb' | 'display-p3'
export type ChannelDepth = 8 | 16
export type PickerColor = {
  space: PickerSpace
  /** Encoded channels in the color's own space. */
  rgb: [number, number, number]
  alpha?: number
  /** Unit-cube channels the saturation square can represent. */
  editable: boolean
}

const UNIT = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`
const PICKER_COLOR = new RegExp(
  `^color\\(\\s*(srgb|display-p3)\\s+(${UNIT})\\s+(${UNIT})\\s+(${UNIT})(?:\\s*/\\s*(${UNIT}))?\\s*\\)$`,
  'i',
)

type Matrix = [[number, number, number], [number, number, number], [number, number, number]]
// CSS Color 4 matrices shared with the kernel. The picker and document retag
// use them only to author color() tags. Export and compositing stay in Rust.
const SRGB_TO_XYZ: Matrix = [
  [0.4123907992659595, 0.357584339383878, 0.1804807884018343],
  [0.2126390058715104, 0.715168678767756, 0.0721923153607337],
  [0.0193308187155919, 0.119194779794626, 0.9505321522496607],
]
const P3_TO_XYZ: Matrix = [
  [0.4865709486482162, 0.2656676931690931, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.0451133818589026, 1.043944368900976],
]

function multiply(matrix: Matrix, value: readonly [number, number, number]): [number, number, number] {
  return matrix.map(row => row[0] * value[0] + row[1] * value[1] + row[2] * value[2]) as [number, number, number]
}
function invert(matrix: Matrix): Matrix {
  const [[a, b, c], [d, e, f], [g, h, i]] = matrix
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  const cofactor: Matrix = [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ]
  return cofactor.map(row => row.map(value => value / det)) as Matrix
}
const XYZ_TO_SRGB = invert(SRGB_TO_XYZ)
const XYZ_TO_P3 = invert(P3_TO_XYZ)

function signed(value: number) {
  return value < 0 || Object.is(value, -0) ? -1 : 1
}
function srgbDecode(value: number) {
  const magnitude = Math.abs(value)
  return signed(value) * (magnitude <= 0.04045 ? magnitude / 12.92 : ((magnitude + 0.055) / 1.055) ** 2.4)
}
function srgbEncode(value: number) {
  const magnitude = Math.abs(value)
  return signed(value) * (magnitude <= 0.0031308 ? 12.92 * magnitude : 1.055 * magnitude ** (1 / 2.4) - 0.055)
}

export function convertEncoded(rgb: readonly [number, number, number], from: PickerSpace, to: PickerSpace): [number, number, number] {
  if (from === to) return [rgb[0], rgb[1], rgb[2]]
  const linear = rgb.map(srgbDecode) as [number, number, number]
  const xyz = multiply(from === 'srgb' ? SRGB_TO_XYZ : P3_TO_XYZ, linear)
  return multiply(to === 'srgb' ? XYZ_TO_SRGB : XYZ_TO_P3, xyz).map(srgbEncode) as [number, number, number]
}

export function outsideSrgb(rgb: readonly [number, number, number], space: PickerSpace) {
  const encoded = space === 'srgb' ? rgb : convertEncoded(rgb, 'display-p3', 'srgb')
  return encoded.some(channel => channel < -1e-4 || channel > 1 + 1e-4)
}

function finite(value: number) {
  return Number.isFinite(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Untagged #rrggbb follows the document profile. Explicit color() keeps its own space. */
export function documentPickerColor(color: string, documentSpace: string | undefined): PickerColor | null {
  const parsed = parsePickerColor(color)
  if (!parsed) return null
  if (documentSpace === 'display-p3' && HEX_COLOR.test(color.trim())) {
    return { ...parsed, space: documentSpace }
  }
  return parsed
}

export function parsePickerColor(value: string): PickerColor | null {
  const text = value.trim()
  const hex = parseHex(text)
  if (hex) return { space: 'srgb', rgb: [hex[0] / 255, hex[1] / 255, hex[2] / 255], editable: true }
  const match = PICKER_COLOR.exec(text)
  if (!match) return null
  const rgb = [Number(match[2]), Number(match[3]), Number(match[4])] as [number, number, number]
  if (rgb.some(channel => !finite(channel) || Math.abs(channel) > 65504)) return null
  const alpha = match[5] === undefined ? undefined : Number(match[5])
  if (alpha !== undefined && (!finite(alpha) || alpha < 0 || alpha > 1)) return null
  return { space: match[1].toLowerCase() as PickerSpace, rgb, alpha, editable: rgb.every(channel => channel >= 0 && channel <= 1) }
}

/** Convert a picker color (hex, named, `color(srgb …)`) to an opaque #rrggbb.
 * Consumers without an alpha channel (Sketch grids, overlay tints) use this
 * instead of slicing the authored string. */
export function opaqueHexColor(value: string): string | null {
  const entry = parseColorInput(value)
  if (entry) return entry.color
  const parsed = parsePickerColor(value)
  if (!parsed) return null
  const srgb = parsed.space === 'srgb' ? parsed.rgb : convertEncoded(parsed.rgb, parsed.space, 'srgb')
  // Picker channels are normalized 0..1; formatHex expects 0..255 bytes.
  return formatHex(srgb.map(channel => Math.max(0, Math.min(1, Number.isFinite(channel) ? channel : 0)) * 255) as [number, number, number])
}

export function inferChannelDepth(rgb: readonly [number, number, number]): ChannelDepth {
  return rgb.every(channel => channel >= -1e-6 && channel <= 1 + 1e-6 && Math.abs(channel * 255 - Math.round(channel * 255)) <= 1e-4) ? 8 : 16
}

function quantizeUnit(value: number, depth: ChannelDepth) {
  const steps = depth === 8 ? 255 : 65535
  return Math.round(Math.min(1, Math.max(0, value)) * steps) / steps
}

export function formatUnit(value: number) {
  if (!finite(value)) return '0'
  const text = (Math.round(value * 1e8) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
  return text === '-0' ? '0' : text
}

export function formatPickerColor(space: PickerSpace, rgb: readonly [number, number, number], depth: ChannelDepth | 'full', alpha?: number, documentSpace = 'srgb') {
  const channels = (depth === 'full'
    ? rgb.map(channel => finite(channel) ? Math.min(1, Math.max(0, channel)) : 0)
    : rgb.map(channel => quantizeUnit(finite(channel) ? channel : 0, depth))) as [number, number, number]
  const safeAlpha = alpha === undefined ? undefined : finite(alpha) ? Math.min(1, Math.max(0, alpha)) : undefined
  if (space === 'srgb' && documentSpace === 'srgb' && depth === 8 && safeAlpha === undefined) {
    return formatHex([channels[0] * 255, channels[1] * 255, channels[2] * 255])
  }
  const text = channels.map(formatUnit).join(' ')
  return safeAlpha === undefined ? `color(${space} ${text})` : `color(${space} ${text} / ${formatUnit(safeAlpha)})`
}

/** Full-precision color() formatter without clamping extended-range channels. */
function formatExtendedPickerColor(space: PickerSpace, rgb: readonly [number, number, number], alpha?: number) {
  const text = rgb.map(formatUnit).join(' ')
  const safeAlpha = alpha === undefined ? undefined : finite(alpha) ? Math.min(1, Math.max(0, alpha)) : undefined
  return safeAlpha === undefined ? `color(${space} ${text})` : `color(${space} ${text} / ${formatUnit(safeAlpha)})`
}

export function pickerCss(parsed: PickerColor) {
  if (!parsed.editable || parsed.space === 'display-p3' || parsed.alpha !== undefined || inferChannelDepth(parsed.rgb) === 16) {
    const channels = parsed.rgb.map(formatUnit).join(' ')
    return parsed.alpha === undefined
      ? `color(${parsed.space} ${channels})`
      : `color(${parsed.space} ${channels} / ${formatUnit(parsed.alpha)})`
  }
  return formatHex([parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255])
}

export function swatchPaint(value: string, documentSpace?: string) {
  if (documentSpace !== 'display-p3' && HEX_COLOR.test(value)) return value
  const parsed = documentPickerColor(value, documentSpace)
  if (parsed) return pickerCss(parsed)
  return /^color\(/i.test(value.trim()) ? value.trim() : null
}

function isOpaqueAlpha(alpha: number | undefined) {
  return alpha === undefined || Math.abs(alpha - 1) <= 1e-6
}

export type GamutMark = { space: PickerSpace | 'hdr'; label: 'P3' | 'sRGB' | 'HDR'; out: boolean }
export function gamutMark(color: string, documentSpace?: string): GamutMark | null {
  if (documentSpace !== 'display-p3' && HEX_COLOR.test(color)) return null
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed) {
    const trimmed = color.trim()
    return /^color\(/i.test(trimmed) && validColor(trimmed, true)
      ? { space: 'hdr', label: 'HDR', out: false }
      : null
  }
  if (!parsed.editable) return { space: 'hdr', label: 'HDR', out: false }
  const hexLike = parsed.space === 'srgb' && isOpaqueAlpha(parsed.alpha) && inferChannelDepth(parsed.rgb) === 8
  if (hexLike) return null
  return {
    space: parsed.space,
    label: parsed.space === 'display-p3' ? 'P3' : 'sRGB',
    out: parsed.space === 'display-p3' && outsideSrgb(parsed.rgb, 'display-p3'),
  }
}

export function paintReadout(color: string) {
  const text = color.trim()
  if (HEX_COLOR.test(text)) return text.slice(1).toUpperCase()
  const parsed = parsePickerColor(color)
  if (!parsed) return color.startsWith('#') ? color.slice(1).toUpperCase() : color
  if (parsed.space === 'srgb' && isOpaqueAlpha(parsed.alpha) && inferChannelDepth(parsed.rgb) === 8) {
    return formatHex([parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255]).slice(1).toUpperCase()
  }
  return parsed.rgb.map(channel => String(Number(channel.toFixed(3)))).join(' ')
}

export function commitPaintReadout(text: string, previous: string, documentSpace?: string) {
  const trimmed = text.trim()
  const entry = parseColorInput(trimmed)
  const hexRgb = entry ? parseHex(entry.color) : null
  const prior = documentPickerColor(previous, documentSpace)
  if (entry && hexRgb) {
    if (prior && /^color\(/i.test(previous.trim())) {
      const srgb: [number, number, number] = [hexRgb[0] / 255, hexRgb[1] / 255, hexRgb[2] / 255]
      const encoded = prior.space === 'srgb' ? srgb : convertEncoded(srgb, 'srgb', prior.space)
      const depth = prior.space === 'srgb' ? 8 : 'full'
      return formatPickerColor(prior.space, encoded, depth, prior.alpha, documentSpace)
    }
    return entry.color
  }
  if (/^color\(/i.test(trimmed)) {
    const wideGamutAllowed = !!documentSpace && documentSpace !== 'srgb'
    if (validColor(trimmed, wideGamutAllowed)) return trimmed
    const parsed = parseCssFunctionColor(trimmed)
    if (parsed) {
      if (!wideGamutAllowed && (parsed.space !== 'srgb' || !parsed.editable)) {
        return previous
      }
      return parsed.editable
        ? formatPickerColor(parsed.space, parsed.rgb, inferChannelDepth(parsed.rgb), parsed.alpha, documentSpace)
        : formatExtendedPickerColor(parsed.space, parsed.rgb, parsed.alpha)
    }
    return previous
  }
  const parts = trimmed.split(/[\s,]+/)
  if (parts.length === 3 && parts.every(part => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(part))) {
    const rgb = parts.map(Number) as [number, number, number]
    if (rgb.some(channel => !finite(channel) || channel < 0 || channel > 1)) return trimmed
    return formatPickerColor(prior?.space ?? 'srgb', rgb, inferChannelDepth(rgb), prior?.alpha, documentSpace)
  }
  return trimmed
}

/** Hex/name entry that may also carry an `#rrggbbaa` alpha byte. Opacity is a
 * 0–1 paint opacity so one commit writes color and alpha together. */
export function commitPaintEntry(text: string, previous: string, documentSpace?: string): { color: string; opacity?: number } | null {
  const entry = parseColorInput(text.trim())
  if (!entry) return null
  const color = commitPaintReadout(text, previous, documentSpace)
  return entry.opacity === undefined ? { color } : { color, opacity: Number(entry.opacity) / 100 }
}

export function reencodeParsed(parsed: PickerColor, space: PickerSpace, depth: ChannelDepth, documentSpace?: string) {
  if (!parsed.editable) return null
  const converted = convertEncoded(parsed.rgb, parsed.space, space)
  const clipped = converted.some(channel => channel < -1e-4 || channel > 1 + 1e-4)
  const rgb = converted.map(channel => Math.min(1, Math.max(0, channel))) as [number, number, number]
  return { color: formatPickerColor(space, rgb, depth, parsed.alpha, documentSpace), clipped }
}

export function rgbChannelText(channel: number, depth: ChannelDepth) {
  return depth === 8 ? String(Math.round(Math.min(1, Math.max(0, channel)) * 255)) : formatUnit(Math.min(1, Math.max(0, channel)))
}

export function notationReadout(color: string, notation: ChannelNotation, depth: ChannelDepth, fallbackHue?: number, documentSpace?: string): [string, string, string] {
  const parsed = documentPickerColor(color, documentSpace)
  const rgb = parsed?.rgb ?? [0, 0, 0]
  if (notation === 'RGB') return rgb.map(channel => rgbChannelText(channel, depth)) as [string, string, string]
  if (notation === 'OKLCH') {
    const oklch = encodedRgbToOklch(rgb, parsed?.space ?? 'srgb')
    const hue = oklch.c < 1e-4 && fallbackHue !== undefined ? fallbackHue : oklch.h
    return [String(Math.round(oklch.l * 100)), String(Number(oklch.c.toFixed(3))), String(Math.round(hue))]
  }
  if (notation === 'HSB') {
    const hsb = rgbToHsb(rgb[0] * 255, rgb[1] * 255, rgb[2] * 255)
    const hue = hsb.s <= 0.001 && fallbackHue !== undefined ? fallbackHue : hsb.h
    return [String(Math.round(hue)), String(Math.round(hsb.s * 100)), String(Math.round(hsb.b * 100))]
  }
  const hsl = rgbToHsl(rgb[0] * 255, rgb[1] * 255, rgb[2] * 255)
  const hue = hsl.s <= 0.001 && fallbackHue !== undefined ? fallbackHue : hsl.h
  return [String(Math.round(hue)), String(Math.round(hsl.s * 100)), String(Math.round(hsl.l * 100))]
}

export function colorWithRgbChannel(color: string, index: number, raw: number, depth: ChannelDepth, documentSpace?: string) {
  if (!finite(raw) || index < 0 || index > 2) return color
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed?.editable) return color
  const rgb = [...parsed.rgb] as [number, number, number]
  rgb[index] = depth === 8 ? Math.min(255, Math.max(0, Math.round(raw))) / 255 : Math.min(1, Math.max(0, raw))
  return formatPickerColor(parsed.space, rgb, depth, parsed.alpha, documentSpace)
}

export function colorWithNotation(color: string, notation: Exclude<ChannelNotation, 'RGB'>, index: number, raw: number, depth: ChannelDepth, documentSpace?: string, fallbackHue?: number) {
  if (!finite(raw) || index < 0 || index > 2) return color
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed?.editable) return color
  if (notation === 'OKLCH') {
    const oklch = encodedRgbToOklch(parsed.rgb, parsed.space)
    const limits = [100, 0.4, 360] as const
    const channels = [oklch.l * 100, oklch.c, oklch.c < 1e-4 && fallbackHue !== undefined ? fallbackHue : oklch.h]
    channels[index] = Math.max(0, Math.min(limits[index], raw))
    const encoded = oklchToEncodedRgb(channels[0] / 100, channels[1], channels[2], parsed.space)
    return formatPickerColor(parsed.space, encoded, depth, parsed.alpha, documentSpace)
  }
  const limit = index === 0 ? 360 : 100
  const next = Math.max(0, Math.min(limit, raw))
  if (notation === 'HSB') {
    const hsb = rgbToHsb(parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255)
    const channels = [hsb.s <= 0.001 && fallbackHue !== undefined ? fallbackHue : hsb.h, hsb.s * 100, hsb.b * 100]
    channels[index] = next
    const encoded = hsbToRgb(channels[0], channels[1] / 100, channels[2] / 100)
    return formatPickerColor(parsed.space, [encoded[0] / 255, encoded[1] / 255, encoded[2] / 255], depth, parsed.alpha, documentSpace)
  }
  const hsl = rgbToHsl(parsed.rgb[0] * 255, parsed.rgb[1] * 255, parsed.rgb[2] * 255)
  const channels = [hsl.s <= 0.001 && fallbackHue !== undefined ? fallbackHue : hsl.h, hsl.s * 100, hsl.l * 100]
  channels[index] = next
  const encoded = hslToRgb(channels[0], channels[1] / 100, channels[2] / 100)
  return formatPickerColor(parsed.space, [encoded[0] / 255, encoded[1] / 255, encoded[2] / 255], depth, parsed.alpha, documentSpace)
}

export function hueCss(space: PickerSpace, hue: number) {
  const rgb = hsbToRgb(hue, 1, 1)
  if (space === 'display-p3') return `color(display-p3 ${rgb.map(channel => formatUnit(channel / 255)).join(' ')})`
  return `hsl(${hue} 100% 50%)`
}

export function formatCssColor(color: string, opacityPercent: string, documentSpace?: string) {
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed?.editable) return color
  const opacity = Number(opacityPercent)
  const layerAlpha = finite(opacity) ? Math.min(1, Math.max(0, opacity / 100)) : 1
  const alpha = (parsed.alpha ?? 1) * layerAlpha
  if (parsed.alpha !== undefined) return `color(${parsed.space} ${parsed.rgb.map(formatUnit).join(' ')} / ${formatUnit(alpha)})`
  if (parsed.space === 'srgb' && inferChannelDepth(parsed.rgb) === 8) {
    const [r, g, b] = parsed.rgb.map(channel => Math.round(channel * 255))
    return `rgba(${r}, ${g}, ${b}, ${formatUnit(alpha)})`
  }
  return `color(${parsed.space} ${parsed.rgb.map(formatUnit).join(' ')} / ${formatUnit(alpha)})`
}

/** Opacity field text for an existing color; colors without alpha start at 100%. */
export function pickerOpacityPercent(color: string, documentSpace?: string) {
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed || parsed.alpha === undefined) return '100'
  return String(parsed.alpha * 100)
}

/** Fold the picker opacity into the color string so gradient stops and other
 * plain color fields keep per-stop transparency instead of dropping it. */
export function withPickerOpacity(color: string, opacityPercent: string, documentSpace?: string) {
  const parsed = documentPickerColor(color, documentSpace)
  if (!parsed?.editable) return color
  const opacity = Number(opacityPercent)
  if (!finite(opacity)) return color
  const alpha = Math.min(1, Math.max(0, opacity / 100))
  if (parsed.alpha === undefined ? alpha >= 1 : Math.abs(parsed.alpha - alpha) < 1e-6) return color
  return formatPickerColor(parsed.space, parsed.rgb, inferChannelDepth(parsed.rgb), alpha, documentSpace)
}

const CSS_NUMBER = new RegExp(`^${UNIT}$`, 'i')

function cssNumber(text: string): number | undefined {
  if (!CSS_NUMBER.test(text)) return undefined
  const value = Number(text)
  return finite(value) ? value : undefined
}

function cssScaled(token: string, percentScale: number): number | undefined {
  const percent = token.endsWith('%')
  const value = cssNumber(percent ? token.slice(0, -1) : token)
  if (value === undefined) return undefined
  return percent ? value * percentScale : value
}

function cssAlpha(token: string | undefined): number | undefined {
  if (token === undefined) return undefined
  const text = token.trim()
  if (!text) return undefined
  const percent = text.endsWith('%')
  const value = cssNumber(percent ? text.slice(0, -1) : text)
  if (value === undefined) return undefined
  const alpha = percent ? value / 100 : value
  return finite(alpha) && alpha >= 0 && alpha <= 1 ? alpha : undefined
}

function cssAngleDegrees(token: string): number | undefined {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/i.exec(token)
  if (!match) return undefined
  const value = cssNumber(match[1])
  if (value === undefined) return undefined
  const unit = match[2]?.toLowerCase()
  if (!unit || unit === 'deg') return value
  if (unit === 'turn') return value * 360
  if (unit === 'grad') return value * 0.9
  return value * (180 / Math.PI)
}

function exactHexAlpha(text: string): number | undefined {
  const digits = (text.startsWith('#') ? text.slice(1) : text).toLowerCase()
  if (!/^[0-9a-f]+$/.test(digits)) return undefined
  if (digits.length === 4) return Number.parseInt(digits[3] + digits[3], 16) / 255
  if (digits.length === 8) return Number.parseInt(digits.slice(6, 8), 16) / 255
  return undefined
}

/** CSS Color 4 function syntax (`rgb()`, `hsl()`, `oklch()`) in both legacy
 * comma form and modern space/slash form. Returns encoded sRGB when the value
 * is representable; `color(srgb …)` HDR values keep their authored channels. */
export function parseCssFunctionColor(text: string): PickerColor | null {
  const match = /^(rgba?|hsla?|oklch|color)\(([^)]*)\)$/i.exec(text)
  if (!match) return null
  const fn = match[1].toLowerCase(), body = match[2].trim()
  const slash = body.indexOf('/')
  const hasComma = body.includes(',')
  if (slash >= 0 && hasComma) return null
  const alpha = cssAlpha(slash >= 0 ? body.slice(slash + 1) : undefined)
  if (slash >= 0 && alpha === undefined) return null
  const main = (slash >= 0 ? body.slice(0, slash) : body).trim()
  if (!main) return null
  if (fn === 'color') {
    if (hasComma) return null
    const tokens = main.split(/\s+/).filter(Boolean)
    if (tokens.length !== 4 || !['srgb', 'display-p3'].includes(tokens[0].toLowerCase())) return null
    const channels = tokens.slice(1).map(token => cssScaled(token, 0.01))
    if (channels.some(channel => channel === undefined || Math.abs(channel) > 65504)) return null
    const rgb = channels as [number, number, number]
    return { space: tokens[0].toLowerCase() as PickerSpace, rgb, alpha, editable: rgb.every(channel => channel >= 0 && channel <= 1) }
  }
  if (fn === 'oklch') {
    if (hasComma) return null
    const tokens = main.split(/\s+/).filter(Boolean)
    // oklch(L C H): L is 0..1 or a percentage, C is 0..0.4 or a percentage of
    // that reference range (CSS Color 4: 100% chroma = 0.4), H is an angle.
    if (tokens.length !== 3) return null
    const lightness = cssScaled(tokens[0], 0.01)
    const chroma = cssScaled(tokens[1], 0.4 / 100)
    const hue = cssAngleDegrees(tokens[2])
    if (lightness === undefined || chroma === undefined || hue === undefined || chroma < 0) return null
    const linear = oklchToLinearSrgb(lightness, chroma, hue)
    if (!linear.every(finite)) return null
    const picked = oklchToPickerColor(lightness, chroma, hue)
    if (!picked.rgb.every(channel => finite(channel) && Math.abs(channel) <= 65504)) return null
    return { ...picked, alpha }
  }
  // rgb/rgba/hsl/hsla: either legacy comma-separated (3 or 4 args, no `/`)
  // or modern space-separated (3 args, optional `/ alpha`, no `,`).
  let tokens: string[]
  if (hasComma) {
    tokens = main.split(',').map(part => part.trim())
    if ((tokens.length !== 3 && tokens.length !== 4) || tokens.some(token => !token || /\s/.test(token))) return null
  } else {
    tokens = main.split(/\s+/).filter(Boolean)
    if (tokens.length !== 3) return null
  }
  const legacyAlpha = tokens.length === 4 ? cssAlpha(tokens[3]) : alpha
  if (tokens.length === 4 && legacyAlpha === undefined) return null
  if (fn === 'rgb' || fn === 'rgba') {
    const rgb = tokens.slice(0, 3).map(token => cssScaled(token, 2.55))
    if (rgb.some(channel => channel === undefined || channel < 0 || channel > 255)) return null
    return {
      space: 'srgb',
      rgb: (rgb as [number, number, number]).map(channel => channel / 255) as [number, number, number],
      alpha: legacyAlpha,
      editable: true,
    }
  }
  const hue = cssAngleDegrees(tokens[0])
  const saturation = cssScaled(tokens[1], 1)
  const lightness = cssScaled(tokens[2], 1)
  if (hue === undefined || saturation === undefined || lightness === undefined) return null
  const rgb = hslToRgb(hue, saturation / 100, lightness / 100).map(channel => channel / 255) as [number, number, number]
  return { space: 'srgb', rgb, alpha: legacyAlpha, editable: true }
}

export function parseCssColorEntry(text: string, previous: string, depth: ChannelDepth, documentSpace?: string) {
  const trimmed = text.trim()
  if (!trimmed) return null
  const prior = parsePickerColor(previous)
  const transparent = /^transparent$/i.test(trimmed)
  const namedOrHex = transparent ? null : parseColorInput(trimmed)
  if (namedOrHex) {
    const bytes = parseHex(namedOrHex.color)
    if (!bytes) return null
    const rgb: [number, number, number] = [bytes[0] / 255, bytes[1] / 255, bytes[2] / 255]
    const hexAlpha = exactHexAlpha(trimmed)
    if (hexAlpha !== undefined && prior?.alpha !== undefined) {
      return { color: formatPickerColor('srgb', rgb, depth, hexAlpha, documentSpace) }
    }
    return {
      color: formatPickerColor('srgb', rgb, depth, undefined, documentSpace),
      ...(namedOrHex.opacity !== undefined ? { opacity: namedOrHex.opacity } : {}),
    }
  }
  if (transparent) {
    return prior?.alpha !== undefined
      ? { color: formatPickerColor('srgb', [0, 0, 0], depth, 0, documentSpace) }
      : { color: '#000000', opacity: '0' }
  }
  const parsed = parsePickerColor(trimmed) ?? parseCssFunctionColor(trimmed)
  if (!parsed) return null
  // HDR/out-of-gamut channels cannot be re-encoded by the 8/16-bit picker
  // without clipping; preserve the authored color() channels verbatim, but
  // strip inline alpha when splitting it into the separate opacity field.
  if (!parsed.editable) {
    if (parsed.alpha !== undefined && prior?.alpha === undefined) {
      return {
        color: pickerCss({ ...parsed, alpha: undefined }),
        opacity: String(parsed.alpha * 100),
      }
    }
    return { color: pickerCss(parsed) }
  }
  if (parsed.alpha !== undefined && prior?.alpha === undefined) {
    return { color: formatPickerColor(parsed.space, parsed.rgb, depth, undefined, documentSpace), opacity: String(parsed.alpha * 100) }
  }
  return { color: formatPickerColor(parsed.space, parsed.rgb, depth, parsed.alpha, documentSpace) }
}

function srgbChannelLuminance(channel: number) {
  const value = Math.min(1, Math.max(0, channel))
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

export function srgbLuminance(r: number, g: number, b: number) {
  const linearR = srgbChannelLuminance(r)
  const linearG = srgbChannelLuminance(g)
  const linearB = srgbChannelLuminance(b)
  return 0.2126 * linearR + 0.7152 * linearG + 0.0722 * linearB
}

function contrastFromLuminance(foregroundLuminance: number, backgroundLuminance: number) {
  const lighter = Math.max(foregroundLuminance, backgroundLuminance)
  const darker = Math.min(foregroundLuminance, backgroundLuminance)
  return (lighter + 0.05) / (darker + 0.05)
}

export function contrastRatio(foreground: readonly [number, number, number], background: readonly [number, number, number]) {
  return contrastFromLuminance(
    srgbLuminance(foreground[0], foreground[1], foreground[2]),
    srgbLuminance(background[0], background[1], background[2]),
  )
}

export type ContrastGradeToken = 'aaa' | 'aa' | 'aa-large' | 'fail'

export function contrastGrade(ratio: number) {
  if (ratio >= 7) return 'AAA'
  if (ratio >= 4.5) return 'AA'
  if (ratio >= 3) return 'AA 大字'
  return '不足'
}

export function contrastGradeToken(ratio: number): ContrastGradeToken {
  if (ratio >= 7) return 'aaa'
  if (ratio >= 4.5) return 'aa'
  if (ratio >= 3) return 'aa-large'
  return 'fail'
}

function srgbOf(parsed: PickerColor): [number, number, number] {
  const encoded = parsed.space === 'srgb' ? parsed.rgb : convertEncoded(parsed.rgb, 'display-p3', 'srgb')
  return encoded.map(channel => Math.min(1, Math.max(0, channel))) as [number, number, number]
}

export function pageBackgroundRgb(background: string, documentSpace?: string) {
  const parsed = documentPickerColor(background, documentSpace)
  return parsed?.editable ? srgbOf(parsed) : null
}

function paintSampleRgb(paint: Paint, documentSpace?: string): { rgb: [number, number, number]; alpha: number } | null {
  if (!paint.visible || paint.opacity <= 0) return null
  if (paint.kind === 'solid') {
    const parsed = documentPickerColor(paint.color, documentSpace)
    if (!parsed?.editable) return null
    const alpha = Math.max(0, Math.min(1, (parsed.alpha ?? 1) * paint.opacity))
    return alpha > 0.001 ? { rgb: srgbOf(parsed), alpha } : null
  }
  if ((paint.kind === 'linear' || paint.kind === 'radial' || paint.kind === 'angular' || paint.kind === 'diamond') && paint.stops?.length) {
    let r = 0, g = 0, b = 0, a = 0, count = 0
    for (const stop of paint.stops) {
      const parsed = documentPickerColor(stop.color, documentSpace)
      if (!parsed?.editable) continue
      const rgb = srgbOf(parsed)
      r += rgb[0]; g += rgb[1]; b += rgb[2]; a += parsed.alpha ?? 1; count++
    }
    if (!count) return null
    const alpha = Math.max(0, Math.min(1, (a / count) * paint.opacity))
    return alpha > 0.001 ? { rgb: [r / count, g / count, b / count], alpha } : null
  }
  return null
}

/** Composite the effective visual backdrop behind `targetNodeId` along the
 * painter's order stack (page background -> covering ancestors/underlying
 * layers -> lower fills on the same node), returning whether an actual layer
 * backdrop contributed so WCAG contrast matches on-canvas contrast (#4648). */
export function effectiveContrastBackgroundRgb(
  doc: DesignDocument | undefined,
  pageId: string | undefined,
  targetNodeId?: string,
  fillIndex?: number,
  documentSpace?: string,
): { rgb: [number, number, number]; againstLayer: boolean } | null {
  if (!doc || !pageId) return null
  const page = doc.pages.find(item => item.id === pageId)
  const base = pageBackgroundRgb(page?.background ?? '', documentSpace)
  if (!base) return null
  if (!targetNodeId || !doc.nodes[targetNodeId]) return { rgb: base, againstLayer: false }
  const entries = scene(doc, pageId)
  const targetIdx = entries.findIndex(entry => entry.id === targetNodeId)
  if (targetIdx < 0) return { rgb: base, againstLayer: false }
  const targetEntry = entries[targetIdx]
  const cx = targetEntry.bounds.x + targetEntry.bounds.width / 2
  const cy = targetEntry.bounds.y + targetEntry.bounds.height / 2
  const entryById = new Map(entries.map(entry => [entry.id, entry]))
  let bg: [number, number, number] = [base[0], base[1], base[2]]
  let againstLayer = false
  const composite = (paint: Paint, layerOpacity: number) => {
    const sample = paintSampleRgb(paint, documentSpace)
    if (!sample) return
    const alpha = Math.max(0, Math.min(1, sample.alpha * layerOpacity))
    if (alpha <= 0.001) return
    bg = [
      sample.rgb[0] * alpha + bg[0] * (1 - alpha),
      sample.rgb[1] * alpha + bg[1] * (1 - alpha),
      sample.rgb[2] * alpha + bg[2] * (1 - alpha),
    ]
    againstLayer = true
  }
  const containsCenter = (b: { x: number; y: number; width: number; height: number }) =>
    b.width > 0 && b.height > 0 && cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height
  for (let i = 0; i < targetIdx; i++) {
    const entry = entries[i]
    if (entry.hidden) continue
    const node = doc.nodes[entry.id]
    if (!node || !node.visible || node.mask || node.opacity <= 0 || node.kind === 'slice') continue
    if (entry.ancestors.some(ancestorId => doc.nodes[ancestorId]?.mask)) continue
    if (!node.fills.length || !containsCenter(entry.bounds)) continue
    const clippedOut = entry.ancestors.some(ancestorId => {
      const ancestor = doc.nodes[ancestorId]
      if (!ancestor?.clip) return false
      const ancestorEntry = entryById.get(ancestorId)
      return ancestorEntry ? !containsCenter(ancestorEntry.bounds) : false
    })
    if (clippedOut) continue
    let effectiveOpacity = node.opacity
    for (const ancestorId of entry.ancestors) {
      effectiveOpacity *= doc.nodes[ancestorId]?.opacity ?? 1
    }
    if (effectiveOpacity <= 0.001) continue
    for (const fill of node.fills) composite(fill, effectiveOpacity)
  }
  if (fillIndex !== undefined && fillIndex > 0) {
    const targetNode = doc.nodes[targetNodeId]
    if (targetNode) {
      let effectiveOpacity = targetNode.opacity
      for (const ancestorId of targetEntry.ancestors) {
        effectiveOpacity *= doc.nodes[ancestorId]?.opacity ?? 1
      }
      for (let i = 0; i < Math.min(fillIndex, targetNode.fills.length); i++) {
        composite(targetNode.fills[i], effectiveOpacity)
      }
    }
  }
  return { rgb: bg, againstLayer }
}

export function contrastAgainst(parsed: PickerColor, background: readonly [number, number, number]) {
  // WCAG contrast uses the actual primaries of the authored space. Rounding a
  // Display P3 color through sRGB truncates its luminance (P3 red Y=0.22897
  // vs sRGB Y=0.2126). Composite translucent foregrounds over the background
  // in their own authored space before measuring instead of treating 10%
  // black as opaque black.
  let color: PickerColor = parsed
  if (parsed.alpha !== undefined && parsed.alpha < 1) {
    const alpha = Math.max(0, Math.min(1, parsed.alpha))
    if (parsed.space === 'srgb') {
      color = {
        ...parsed,
        alpha: undefined,
        rgb: parsed.rgb.map((channel, index) => channel * alpha + background[index] * (1 - alpha)) as [number, number, number],
      }
    } else {
      const backgroundP3 = convertEncoded(background, 'srgb', 'display-p3')
      color = {
        ...parsed,
        alpha: undefined,
        rgb: parsed.rgb.map((channel, index) => channel * alpha + backgroundP3[index] * (1 - alpha)) as [number, number, number],
      }
    }
  }
  const linear = color.rgb.map(channel => {
    const value = Math.max(0, channel)
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const matrix = color.space === 'display-p3' ? P3_TO_XYZ : SRGB_TO_XYZ
  const luminance = Math.max(0, matrix[1][0] * linear[0] + matrix[1][1] * linear[1] + matrix[1][2] * linear[2])
  const backgroundLuminance = srgbLuminance(background[0], background[1], background[2])
  const lighter = Math.max(luminance, backgroundLuminance), darker = Math.min(luminance, backgroundLuminance)
  const ratio = (lighter + 0.05) / (darker + 0.05)
  return { ratio, grade: contrastGrade(ratio), gradeToken: contrastGradeToken(ratio) }
}


export type ContrastStandard = 'wcag' | 'apca'
export type ContrastCategory = 'normal' | 'large' | 'graphics'
export type ContrastLevel = 'AA' | 'AAA'

const WCAG_THRESHOLDS: Record<ContrastCategory, Record<ContrastLevel, number>> = {
  normal: { AA: 4.5, AAA: 7 },
  large: { AA: 3, AAA: 4.5 },
  graphics: { AA: 3, AAA: 4.5 },
}
const APCA_THRESHOLDS: Record<ContrastCategory, Record<ContrastLevel, number>> = {
  normal: { AA: 60, AAA: 75 },
  large: { AA: 45, AAA: 60 },
  graphics: { AA: 30, AAA: 45 },
}

/** WCAG ratio or APCA Lc threshold for the active checker configuration. */
export function contrastThreshold(standard: ContrastStandard, level: ContrastLevel, category: ContrastCategory): number {
  return (standard === 'apca' ? APCA_THRESHOLDS : WCAG_THRESHOLDS)[category][level]
}

function contrastInput(parsed: PickerColor, background: readonly [number, number, number]) {
  let color: PickerColor = parsed
  if (parsed.alpha !== undefined && parsed.alpha < 1) {
    const alpha = Math.max(0, Math.min(1, parsed.alpha))
    if (parsed.space === 'srgb') {
      color = {
        ...parsed,
        alpha: undefined,
        rgb: parsed.rgb.map((channel, index) => channel * alpha + background[index] * (1 - alpha)) as [number, number, number],
      }
    } else {
      const backgroundP3 = convertEncoded(background, 'srgb', 'display-p3')
      color = {
        ...parsed,
        alpha: undefined,
        rgb: parsed.rgb.map((channel, index) => channel * alpha + backgroundP3[index] * (1 - alpha)) as [number, number, number],
      }
    }
  }
  return color
}

function apcaYForSpace(rgb: readonly [number, number, number], space: PickerSpace) {
  const channel = (value: number) => Math.pow(Math.max(0, value), 2.4)
  if (space === 'display-p3') {
    return channel(rgb[0]) * P3_TO_XYZ[1][0] + channel(rgb[1]) * P3_TO_XYZ[1][1] + channel(rgb[2]) * P3_TO_XYZ[1][2]
  }
  return channel(rgb[0]) * 0.2126729 + channel(rgb[1]) * 0.7151522 + channel(rgb[2]) * 0.0721750
}

function apcaContrastFromY(txtY: number, bgY: number): number {
  if (!Number.isFinite(txtY) || !Number.isFinite(bgY)) return 0
  const blkThrs = 0.022, blkClmp = 1.414, deltaYmin = 0.0005
  const scale = 1.14, offset = 0.027, loClip = 0.1
  const clamp = (y: number) => y > blkThrs ? y : y + Math.pow(blkThrs - y, blkClmp)
  const Ytxt = clamp(txtY), Ybg = clamp(bgY)
  if (Math.abs(Ybg - Ytxt) < deltaYmin) return 0
  if (Ybg > Ytxt) {
    const sapc = (Math.pow(Ybg, 0.56) - Math.pow(Ytxt, 0.57)) * scale
    return (sapc < loClip ? 0 : sapc - offset) * 100
  }
  const sapc = (Math.pow(Ybg, 0.65) - Math.pow(Ytxt, 0.62)) * scale
  return (sapc > -loClip ? 0 : sapc + offset) * 100
}

/** APCA-W3 0.0.98G-4g signed Lc. Positive means dark text on light background. */
export function apcaContrast(foreground: readonly [number, number, number], background: readonly [number, number, number]): number {
  return apcaContrastFromY(apcaYForSpace(foreground, 'srgb'), apcaYForSpace(background, 'srgb'))
}

function apcaContrastForColor(parsed: PickerColor, background: readonly [number, number, number]): number {
  const color = contrastInput(parsed, background)
  const clamped = color.rgb.map(channel => Math.max(0, Math.min(1, channel))) as [number, number, number]
  return apcaContrastFromY(apcaYForSpace(clamped, color.space), apcaYForSpace(background, 'srgb'))
}

export type ContrastMeasurement = {
  ratio: number
  score: number
  threshold: number
  passes: boolean
  grade: string
  gradeToken: ContrastGradeToken
}

export function measureContrast(
  parsed: PickerColor,
  background: readonly [number, number, number],
  standard: ContrastStandard = 'wcag',
  level: ContrastLevel = 'AA',
  category: ContrastCategory = 'normal',
): ContrastMeasurement {
  const threshold = contrastThreshold(standard, level, category)
  const wcag = contrastAgainst(parsed, background)
  const score = Math.abs(apcaContrastForColor(parsed, background))
  if (standard === 'apca') {
    const passes = score >= threshold
    const grade = passes ? level : '不足'
    return { ratio: wcag.ratio, score, threshold, passes, grade, gradeToken: passes ? (level === 'AAA' ? 'aaa' : 'aa') : 'fail' }
  }
  const passes = wcag.ratio >= threshold
  // The selected target determines pass/fail. Report the best WCAG level
  // actually reached, including AAA when checking against the AA minimum.
  const grade = wcag.ratio >= contrastThreshold(standard, 'AAA', category) ? 'AAA' : passes ? 'AA' : '不足'
  return { ratio: wcag.ratio, score, threshold, passes, grade, gradeToken: grade === 'AAA' ? 'aaa' : passes ? 'aa' : 'fail' }
}

const contrastBoundaryCache = new Map<string, string>()
export function contrastBoundary(
  hue: number,
  space: PickerSpace,
  background: readonly [number, number, number],
  standard: ContrastStandard = 'wcag',
  level: ContrastLevel = 'AA',
  category: ContrastCategory = 'normal',
): string {
  const threshold = contrastThreshold(standard, level, category)
  if (standard === 'wcag') return aaBoundary(hue, space, background, threshold)
  const key = `apca|${hue}|${space}|${background[0]},${background[1]},${background[2]}|${threshold}`
  const cached = contrastBoundaryCache.get(key)
  if (cached !== undefined) return cached
  const H = ((hue % 360) + 360) % 360
  const bgY = apcaYForSpace(background, 'srgb')
  const at = (saturation: number, brightness: number) => {
    const clampedBrightness = Math.max(0, Math.min(1, brightness))
    const c = clampedBrightness * Math.max(0, Math.min(1, saturation))
    const x = c * (1 - Math.abs((H / 60) % 2 - 1))
    const m = clampedBrightness - c
    let r = 0, g = 0, b = 0
    if (H < 60) { r = c; g = x }
    else if (H < 120) { r = x; g = c }
    else if (H < 180) { g = c; b = x }
    else if (H < 240) { g = x; b = c }
    else if (H < 300) { r = x; b = c }
    else { r = c; b = x }
    return Math.abs(apcaContrastFromY(apcaYForSpace([r + m, g + m, b + m], space), bgY))
  }
  const points: string[] = []
  for (let step = 0; step <= 24; step++) {
    const brightness = step / 24
    const low = at(0, brightness), high = at(1, brightness)
    if ((low - threshold) * (high - threshold) > 0) continue
    let start = 0, end = 1
    for (let pass = 0; pass < 12; pass++) {
      const mid = (start + end) / 2
      if ((at(mid, brightness) >= threshold) === (high >= threshold)) end = mid
      else start = mid
    }
    points.push(`${((start + end) / 2 * 100).toFixed(2)},${((1 - brightness) * 100).toFixed(2)}`)
  }
  const result = points.join(' ')
  contrastBoundaryCache.set(key, result)
  while (contrastBoundaryCache.size > 64) {
    const oldest = contrastBoundaryCache.keys().next().value
    if (oldest === undefined) break
    contrastBoundaryCache.delete(oldest)
  }
  return result
}

/** Smallest-delta adjustment toward black or white that clears the active threshold. */
export function fixContrastColor(
  parsed: PickerColor,
  background: readonly [number, number, number],
  standard: ContrastStandard = 'wcag',
  level: ContrastLevel = 'AA',
  category: ContrastCategory = 'normal',
): PickerColor | null {
  const threshold = contrastThreshold(standard, level, category)
  const passes = (candidate: PickerColor) => {
    if (standard === 'apca') return Math.abs(apcaContrastForColor(candidate, background)) >= threshold
    return contrastAgainst(candidate, background).ratio >= threshold
  }
  if (passes(parsed)) return parsed
  const targets: [number, number, number][] = [[0, 0, 0], [1, 1, 1]]
  let best: { rgb: [number, number, number]; t: number } | null = null
  for (const target of targets) {
    const at = (t: number): PickerColor => ({
      ...parsed,
      rgb: parsed.rgb.map((channel, index) => channel + (target[index] - channel) * t) as [number, number, number],
    })
    if (!passes(at(1))) continue
    let low = 0, high = 1
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2
      if (passes(at(mid))) high = mid
      else low = mid
    }
    if (!best || high < best.t) best = { rgb: at(high).rgb, t: high }
  }
  return best ? { ...parsed, rgb: best.rgb } : null
}

function displayP3Luminance(r: number, g: number, b: number) {
  // Use the actual Display P3 primaries directly instead of round-tripping
  // through a clipped sRGB encoding, matching contrastAgainst's P3 branch.
  const linear = [r, g, b].map(channel => {
    const value = Math.max(0, channel)
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return Math.max(0, P3_TO_XYZ[1][0] * linear[0] + P3_TO_XYZ[1][1] * linear[1] + P3_TO_XYZ[1][2] * linear[2])
}

const AA_BOUNDARY_CACHE_LIMIT = 64
const aaBoundaryCache = new Map<string, string>()

export function aaBoundary(hue: number, space: PickerSpace, background: readonly [number, number, number], target = 4.5) {
  const key = `${hue}|${space}|${background[0]},${background[1]},${background[2]}|${target}`
  const cached = aaBoundaryCache.get(key)
  if (cached !== undefined) {
    aaBoundaryCache.delete(key)
    aaBoundaryCache.set(key, cached)
    return cached
  }
  const points: string[] = []
  const backgroundLuminance = srgbLuminance(background[0], background[1], background[2])
  const H = ((hue % 360) + 360) % 360
  const at = (saturation: number, brightness: number) => {
    const clampedBrightness = Math.max(0, Math.min(1, brightness))
    const c = clampedBrightness * Math.max(0, Math.min(1, saturation))
    const x = c * (1 - Math.abs((H / 60) % 2 - 1))
    const m = clampedBrightness - c
    let r = 0, g = 0, b = 0
    if (H < 60) { r = c; g = x }
    else if (H < 120) { r = x; g = c }
    else if (H < 180) { g = c; b = x }
    else if (H < 240) { g = x; b = c }
    else if (H < 300) { r = x; b = c }
    else { r = c; b = x }
    const encodedR = (r + m) * 255 / 255
    const encodedG = (g + m) * 255 / 255
    const encodedB = (b + m) * 255 / 255
    const foregroundLuminance = space === 'srgb'
      ? srgbLuminance(encodedR, encodedG, encodedB)
      : displayP3Luminance(encodedR, encodedG, encodedB)
    return contrastFromLuminance(foregroundLuminance, backgroundLuminance)
  }
  for (let step = 0; step <= 24; step++) {
    const brightness = step / 24
    const low = at(0, brightness)
    const high = at(1, brightness)
    if ((low - target) * (high - target) > 0) continue
    let start = 0
    let end = 1
    for (let pass = 0; pass < 10; pass++) {
      const mid = (start + end) / 2
      if ((at(mid, brightness) >= target) === (high >= target)) end = mid
      else start = mid
    }
    points.push(`${((start + end) / 2 * 100).toFixed(2)},${((1 - brightness) * 100).toFixed(2)}`)
  }
  const result = points.join(' ')
  aaBoundaryCache.set(key, result)
  while (aaBoundaryCache.size > AA_BOUNDARY_CACHE_LIMIT) {
    const oldest = aaBoundaryCache.keys().next().value
    if (oldest === undefined) break
    aaBoundaryCache.delete(oldest)
  }
  return result
}

function convertedColorString(value: string, from: PickerSpace, to: PickerSpace, mode: 'convert' | 'assign'): string {
  const trimmed = value.trim()
  if (mode === 'assign') {
    // Untagged hex already carries bare numeric coordinates; the profile
    // reinterpretation happens by changing documentSpace.
    if (HEX_COLOR.test(trimmed)) return value
    const parsed = parsePickerColor(trimmed)
    if (!parsed || parsed.space !== from || parsed.space === to) return value
    if (parsed.alpha === undefined && inferChannelDepth(parsed.rgb) === 8) {
      return formatPickerColor(to, parsed.rgb, 8, undefined, to)
    }
    return formatExtendedPickerColor(to, parsed.rgb, parsed.alpha)
  }
  if (HEX_COLOR.test(trimmed)) {
    const bytes = parseHex(trimmed)
    if (!bytes) return value
    const unit = [bytes[0] / 255, bytes[1] / 255, bytes[2] / 255] as [number, number, number]
    if (from === to) return value
    const converted = convertEncoded(unit, from, to)
    if (to === 'srgb' && !converted.some(channel => channel < -1e-4 || channel > 1 + 1e-4) &&
        inferChannelDepth(converted) === 8) return formatPickerColor('srgb', converted, 8)
    // Out-of-gamut and non-8-bit values keep their exact target-space numbers
    // as an explicit color(<target> ...) instead of silently clipping or
    // falling back to the source profile tag.
    return formatExtendedPickerColor(to, converted)
  }
  const parsed = parsePickerColor(trimmed)
  if (!parsed || parsed.space === to) return value
  const rawConverted = convertEncoded(parsed.rgb, parsed.space, to)
  // Clean up sub-1e-6 matrix roundtrip noise on [0, 1] boundaries when
  // converting back to sRGB so an sRGB -> Display P3 -> sRGB toggle roundtrips
  // cleanly to 8-bit hex and remains valid in unmanaged sRGB documents (#5025).
  const converted = to === 'srgb'
    ? rawConverted.map(channel =>
        Math.abs(channel) <= 1e-6 ? 0 : Math.abs(channel - 1) <= 1e-6 ? 1 : channel,
      ) as [number, number, number]
    : rawConverted
  if (to === 'srgb' && parsed.alpha === undefined &&
      !converted.some(channel => channel < -1e-4 || channel > 1 + 1e-4) &&
      inferChannelDepth(converted) === 8) {
    return formatPickerColor('srgb', converted, 8)
  }
  return formatExtendedPickerColor(to, converted, parsed.alpha)
}

const DOCUMENT_COLOR_KEYS = new Set(['color', 'background', 'backgroundColor', 'secondaryColor', 'tintColor'])

function isAuthoredColorString(value: unknown): value is string {
  return typeof value === 'string' && (HEX_COLOR.test(value.trim()) || /^color\(/i.test(value.trim()))
}

function isOverlayPositionRecord(record: Record<string, unknown>): boolean {
  return typeof record.origin === 'string' && 'padding' in record
}

function collectColorVariableIds(root: unknown): { hasTable: boolean; ids: Set<string> } {
  const ids = new Set<string>()
  let hasTable = false
  const scan = (node: unknown) => {
    if (!isRecord(node)) return
    if (isRecord(node.variables)) {
      hasTable = true
      for (const [id, variable] of Object.entries(node.variables)) {
        if (isRecord(variable) && variable.kind === 'color') ids.add(id)
      }
    }
    if (isRecord(node.designSystem)) scan(node.designSystem)
  }
  scan(root)
  return { hasTable, ids }
}

function setVariableTargetId(record: Record<string, unknown>): string | undefined {
  if (typeof record.targetVariable === 'string') return record.targetVariable
  if (isRecord(record.targetVariableData) && typeof record.targetVariableData.id === 'string') {
    return record.targetVariableData.id
  }
  return typeof record.target === 'string' ? record.target : undefined
}

function visitPrototypeColorExpr(
  expr: unknown,
  isColorVar: (id: unknown) => boolean,
  expectColor: boolean,
  onColor: (holder: Record<string, unknown>, key: string) => boolean,
): boolean {
  if (!isRecord(expr) || typeof expr.kind !== 'string') return true
  if (expr.kind === 'literal') {
    return expectColor ? onColor(expr, 'value') : true
  }
  if (expr.kind === 'unary') {
    return visitPrototypeColorExpr(expr.arg, isColorVar, false, onColor)
  }
  if (expr.kind === 'ternary') {
    return (
      visitPrototypeColorExpr(expr.cond, isColorVar, false, onColor) &&
      visitPrototypeColorExpr(expr.thenExpr, isColorVar, expectColor, onColor) &&
      visitPrototypeColorExpr(expr.elseExpr, isColorVar, expectColor, onColor)
    )
  }
  if (expr.kind === 'binary') {
    const eqOp = expr.op === 'eq' || expr.op === 'ne'
    const leftIsColor = isRecord(expr.left) && expr.left.kind === 'variable' && isColorVar(expr.left.id)
    const rightIsColor = isRecord(expr.right) && expr.right.kind === 'variable' && isColorVar(expr.right.id)
    return (
      visitPrototypeColorExpr(expr.left, isColorVar, eqOp && rightIsColor, onColor) &&
      visitPrototypeColorExpr(expr.right, isColorVar, eqOp && leftIsColor, onColor)
    )
  }
  return true
}

/** Convert or assign all authored color fields when the document profile
 * changes. Explicit color() spaces convert to the target profile; untagged hex
 * is interpreted in the source profile for convert and stays bare for assign. */
export function rewriteDocumentColorsForSpace(
  root: unknown,
  from: PickerSpace,
  to: PickerSpace,
  mode: 'convert' | 'assign',
) {
  if (from === to) return
  const colorVars = collectColorVariableIds(root)
  const isColorVar = (id: unknown) => typeof id === 'string' && (colorVars.hasTable ? colorVars.ids.has(id) : true)
  const convertColorValue = (value: unknown): unknown =>
    isAuthoredColorString(value) ? convertedColorString(value, from, to, mode) : value
  const rewriteField = (holder: Record<string, unknown>, key: string): boolean => {
    if (isAuthoredColorString(holder[key])) holder[key] = convertedColorString(holder[key], from, to, mode)
    return true
  }
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(visit); return }
    const record = node as Record<string, unknown>
    if (record.kind === 'color' && record.values && typeof record.values === 'object' && !Array.isArray(record.values)) {
      const values = record.values as Record<string, unknown>
      for (const [modeName, value] of Object.entries(values)) {
        if (isAuthoredColorString(value)) {
          values[modeName] = convertedColorString(value, from, to, mode)
        }
      }
    }
    if (record.kind === 'set-variable') {
      const targetVarId = setVariableTargetId(record)
      if (isColorVar(targetVarId)) {
        rewriteField(record, 'value')
        if (record.expression !== undefined) visitPrototypeColorExpr(record.expression, isColorVar, true, rewriteField)
      } else if (record.expression !== undefined) {
        visitPrototypeColorExpr(record.expression, isColorVar, false, rewriteField)
      }
    } else if (record.expression !== undefined && isRecord(record.expression)) {
      visitPrototypeColorExpr(record.expression, isColorVar, false, rewriteField)
    }
    if (typeof record.variable === 'string' && 'equals' in record && isColorVar(record.variable)) {
      rewriteField(record, 'equals')
    }
    // Extended collections store sparse per-variable mode overrides outside
    // the variable record's own values map.
    if (record.variables && record.collections && typeof record.variables === 'object' && typeof record.collections === 'object') {
      const variables = record.variables as Record<string, unknown>
      const colorVariables = new Set(Object.entries(variables)
        .filter(([, variable]) => isRecord(variable) && variable.kind === 'color')
        .map(([variableId]) => variableId))
      for (const collection of Object.values(record.collections as Record<string, unknown>)) {
        if (!isRecord(collection) || !isRecord(collection.overrides)) continue
        for (const [variableId, modes] of Object.entries(collection.overrides)) {
          if (!colorVariables.has(variableId) || !isRecord(modes)) continue
          for (const modeName of Object.keys(modes)) modes[modeName] = convertColorValue(modes[modeName])
        }
      }
    }
    for (const [key, value] of Object.entries(record)) {
      if (key === 'values' && record.kind === 'color') continue
      if (key === 'backgroundColor' && isOverlayPositionRecord(record) && typeof value === 'string' && HEX_COLOR.test(value.trim())) {
        continue
      }
      if (DOCUMENT_COLOR_KEYS.has(key) && isAuthoredColorString(value)) {
        record[key] = convertedColorString(value, from, to, mode)
      } else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(root)
}

/** Returns true when every authored color string in `root` is valid in an
 * unmanaged (bounded sRGB) document, allowing reversible P3 -> sRGB toggle. */
export function documentFitsUnmanagedSrgb(root: unknown): boolean {
  const colorVars = collectColorVariableIds(root)
  const isColorVar = (id: unknown) => typeof id === 'string' && (colorVars.hasTable ? colorVars.ids.has(id) : true)
  const check = (value: unknown): boolean =>
    !isAuthoredColorString(value) || validColor(value, false)
  const checkField = (holder: Record<string, unknown>, key: string): boolean => check(holder[key])
  const visit = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return true
    if (Array.isArray(node)) return node.every(visit)
    const record = node as Record<string, unknown>
    if (record.kind === 'color' && record.values && typeof record.values === 'object' && !Array.isArray(record.values)) {
      for (const value of Object.values(record.values as Record<string, unknown>)) {
        if (!check(value)) return false
      }
    }
    if (record.kind === 'set-variable') {
      const targetVarId = setVariableTargetId(record)
      if (isColorVar(targetVarId)) {
        if (!check(record.value)) return false
        if (record.expression !== undefined && !visitPrototypeColorExpr(record.expression, isColorVar, true, checkField)) {
          return false
        }
      } else if (record.expression !== undefined && !visitPrototypeColorExpr(record.expression, isColorVar, false, checkField)) {
        return false
      }
    } else if (record.expression !== undefined && isRecord(record.expression)) {
      if (!visitPrototypeColorExpr(record.expression, isColorVar, false, checkField)) return false
    }
    if (typeof record.variable === 'string' && 'equals' in record && isColorVar(record.variable)) {
      if (!check(record.equals)) return false
    }
    if (record.variables && record.collections && typeof record.variables === 'object' && typeof record.collections === 'object') {
      const variables = record.variables as Record<string, unknown>
      const colorVariables = new Set(Object.entries(variables)
        .filter(([, variable]) => isRecord(variable) && variable.kind === 'color')
        .map(([variableId]) => variableId))
      for (const collection of Object.values(record.collections as Record<string, unknown>)) {
        if (!isRecord(collection) || !isRecord(collection.overrides)) continue
        for (const [variableId, modes] of Object.entries(collection.overrides)) {
          if (!colorVariables.has(variableId) || !isRecord(modes)) continue
          for (const value of Object.values(modes)) {
            if (!check(value)) return false
          }
        }
      }
    }
    for (const [key, value] of Object.entries(record)) {
      if (key === 'values' && record.kind === 'color') continue
      if (typeof value === 'string' && DOCUMENT_COLOR_KEYS.has(key)) {
        if (!check(value)) return false
      } else if (value && typeof value === 'object') {
        if (!visit(value)) return false
      }
    }
    return true
  }
  return visit(root)
}

/** Backwards-compatible convert entry point for untagged hex + explicit tags. */
export function rewriteUntaggedHex(root: unknown, from: PickerSpace, to: PickerSpace) {
  rewriteDocumentColorsForSpace(root, from, to, 'convert')
}

/** Convert a wide-gamut/HDR color to a string valid in an unmanaged (bounded
 * sRGB) document, clipping only the channel coordinates which that document
 * cannot encode. Returns the input unchanged when it is already valid. */
export function downgradeColorForDocument(value: string, managed: boolean): string {
  if (managed || validColor(value, false)) return value
  const parsed = parsePickerColor(value)
  if (!parsed) return value
  const converted = parsed.space === 'srgb'
    ? parsed.rgb
    : convertEncoded(parsed.rgb, parsed.space, 'srgb')
  const clamped = converted.map(channel => Math.max(0, Math.min(1, Number.isFinite(channel) ? channel : 0))) as [number, number, number]
  if (parsed.alpha !== undefined && parsed.alpha < 1) {
    return `color(srgb ${clamped.map(formatUnit).join(' ')} / ${formatUnit(Math.max(0, Math.min(1, parsed.alpha)))})`
  }
  return formatHex([clamped[0] * 255, clamped[1] * 255, clamped[2] * 255])
}

export function nearestStopIndex(stops: readonly { offset: number }[], offset: number) {
  let best = 0, distance = Number.POSITIVE_INFINITY
  stops.forEach((stop, index) => {
    const next = Math.abs(stop.offset - offset)
    if (next < distance) { distance = next; best = index }
  })
  return best
}

type SwatchNode = {
  fills?: readonly { kind?: string; color?: string; visible?: boolean }[]
  strokes?: readonly { visible?: boolean; paint?: { kind?: string; color?: string; visible?: boolean } }[]
  children?: readonly string[]
}

/** Local file colors only: shared paint styles, then solid fills and strokes on this page. */
export function collectFileColors(doc: {
  colorManagement?: unknown
  designSystem?: { styles?: Record<string, { name: string; kind: string; value: unknown }> }
  pages: readonly { id: string; children: readonly string[] }[]
  nodes: Record<string, SwatchNode | undefined>
}, pageId: string): { styles: { id: string; name: string; color: string }[]; colors: string[] } {
  const styles: { id: string; name: string; color: string }[] = []
  for (const [id, style] of Object.entries(doc.designSystem?.styles ?? {}).reverse()) {
    if (style.kind !== 'paint' || !Array.isArray(style.value)) continue
    const solid = style.value.find(paint => paint?.kind === 'solid' && typeof paint.color === 'string' &&
      validColor(paint.color, !!doc.colorManagement)) as { color: string } | undefined
    if (solid) styles.push({ id, name: style.name, color: solid.color })
    if (styles.length >= 24) break
  }
  const colors: string[] = []
  const seen = new Set<string>()
  const visit = new Set<string>()
  const walk = (id: string, depth: number) => {
    if (depth > 12 || visit.has(id) || colors.length >= 32) return
    visit.add(id)
    const node = doc.nodes[id]
    if (!node) return
    const record = (raw: string | undefined) => {
      if (!raw || !validColor(raw, !!doc.colorManagement) || colors.length >= 32) return
      const trimmed = raw.trim()
      const key = HEX_COLOR.test(trimmed) ? trimmed.toLowerCase() : trimmed
      if (seen.has(key)) return
      seen.add(key); colors.push(HEX_COLOR.test(trimmed) ? trimmed.toUpperCase() : trimmed)
    }
    const collectPaint = (paint: { visible?: boolean; kind?: string; color?: string; stops?: readonly { color?: string }[] } | undefined) => {
      if (!paint || paint.visible === false) return
      if (paint.kind === 'solid') record(paint.color)
      else if (Array.isArray(paint.stops)) {
        for (const stop of paint.stops) record(stop?.color)
      }
    }
    for (const paint of node.fills ?? []) collectPaint(paint)
    for (const stroke of node.strokes ?? []) {
      if (stroke.visible === false) continue
      collectPaint(stroke.paint)
    }
    for (const child of node.children ?? []) walk(child, depth + 1)
  }
  const page = doc.pages.find(item => item.id === pageId)
  for (const id of page?.children ?? []) walk(id, 0)
  return { styles, colors }
}
