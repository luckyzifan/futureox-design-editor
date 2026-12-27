import { convertEncoded } from '../../color-field'
import { PluginApiError } from './errors'

export type FigmaRgb = { r: number; g: number; b: number; a?: number }
export type FigmaColorSpace = 'srgb' | 'display-p3'

function channel(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
    throw new PluginApiError('invalid_value', `${name} must be a number from 0 to 1`)
  return Math.round(value * 255)
}

function unitChannel(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new PluginApiError('invalid_value', `${name} must be a number from 0 to 1`)
  if (value < 0 && value >= -1e-9) return 0
  if (value > 1 && value <= 1 + 1e-9) return 1
  if (value < 0 || value > 1)
    throw new PluginApiError('invalid_value', `${name} must be a number from 0 to 1`)
  return value
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value < 0 ? 0 : value > 1 ? 1 : value
}

function roundChannel(value: number): string {
  const rounded = Math.round(clamp01(value) * 1_000_000) / 1_000_000
  return String(rounded === 0 ? 0 : rounded)
}

function formatP3Channel(value: number): string {
  const clamped = clamp01(value)
  return String(clamped === 0 ? 0 : clamped)
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function srgbEncodeSigned(value: number): number {
  const sign = value < 0 || Object.is(value, -0) ? -1 : 1
  const magnitude = Math.abs(value)
  return sign * (magnitude <= 0.0031308 ? 12.92 * magnitude : 1.055 * Math.pow(magnitude, 1 / 2.4) - 0.055)
}

function linearToSrgb(c: number): number {
  const clamped = clamp01(c)
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055
}

/** Convert linear Display P3 (D65) to sRGB companded [0, 1] channels. */
function displayP3LinearToSrgb(r: number, g: number, b: number): [number, number, number] {
  const sr = 1.2249401763 * r - 0.2249401763 * g
  const sg = -0.0420569547 * r + 1.0420569547 * g
  const sb = -0.0196375546 * r - 0.0786360456 * g + 1.0982736002 * b
  return [linearToSrgb(sr), linearToSrgb(sg), linearToSrgb(sb)]
}

/** Figma RGB 0–1 to a document hex color. Alpha is returned separately. */
export function figmaColorToHex(color: unknown): { hex: string; alpha: number; r: number; g: number; b: number } {
  if (!color || typeof color !== 'object') throw new PluginApiError('invalid_value', 'Expected a color {r, g, b}')
  const record = color as Record<string, unknown>
  const r = unitChannel(record.r, 'color.r')
  const g = unitChannel(record.g, 'color.g')
  const b = unitChannel(record.b, 'color.b')
  const red = channel(r, 'color.r')
  const green = channel(g, 'color.g')
  const blue = channel(b, 'color.b')
  const alpha = record.a == null ? 1 : unitChannel(record.a, 'color.a')
  const hex = `#${red.toString(16).padStart(2, '0')}${green.toString(16).padStart(2, '0')}${blue.toString(16).padStart(2, '0')}`
  return { hex, alpha, r, g, b }
}

/** Opaque document color string for a Figma RGB/RGBA object in the target space. */
export function figmaColorToOpaqueColor(
  color: unknown,
  space: FigmaColorSpace = 'srgb',
): { color: string; alpha: number; r: number; g: number; b: number } {
  const parsed = figmaColorToHex(color)
  if (space === 'srgb') return { color: parsed.hex, alpha: parsed.alpha, r: parsed.r, g: parsed.g, b: parsed.b }
  const rgb = `${formatP3Channel(parsed.r)} ${formatP3Channel(parsed.g)} ${formatP3Channel(parsed.b)}`
  return { color: `color(display-p3 ${rgb})`, alpha: parsed.alpha, r: parsed.r, g: parsed.g, b: parsed.b }
}

/** Format a Figma RGB/RGBA color as a document color string in the target profile space. */
export function figmaColorToDocumentColor(color: unknown, space: FigmaColorSpace = 'srgb'): string {
  const parsed = figmaColorToHex(color)
  if (space === 'srgb') {
    if (parsed.alpha >= 1) return parsed.hex
    return `color(srgb ${roundChannel(parsed.r)} ${roundChannel(parsed.g)} ${roundChannel(parsed.b)} / ${roundChannel(parsed.alpha)})`
  }
  const rgb = `${formatP3Channel(parsed.r)} ${formatP3Channel(parsed.g)} ${formatP3Channel(parsed.b)}`
  if (parsed.alpha >= 1) return `color(display-p3 ${rgb})`
  return `color(display-p3 ${rgb} / ${formatP3Channel(parsed.alpha)})`
}

const CSS_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i

function parseCssComponent(token: string): number {
  if (!token) return Number.NaN
  if (token.endsWith('%')) {
    const raw = token.slice(0, -1)
    if (!CSS_NUMBER_PATTERN.test(raw)) return Number.NaN
    const pct = Number(raw)
    return Number.isFinite(pct) ? pct / 100 : Number.NaN
  }
  if (!CSS_NUMBER_PATTERN.test(token)) return Number.NaN
  const value = Number(token)
  return Number.isFinite(value) ? value : Number.NaN
}

function srgbToTargetSpace(r: number, g: number, b: number, a: number, targetSpace: FigmaColorSpace): FigmaRgb {
  if (targetSpace === 'display-p3') {
    const [pr, pg, pb] = convertEncoded([r, g, b], 'srgb', 'display-p3')
    return { r: clamp01(pr), g: clamp01(pg), b: clamp01(pb), a: clamp01(a) }
  }
  return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(a) }
}

/** Serialize a solid paint color (already mapped in the document space) for a text run. */
export function figmaTextRunColor(color: string, opacity: number, space: FigmaColorSpace = 'srgb'): string {
  const alpha = clamp01(opacity)
  if (alpha === 1) return color
  if (space === 'srgb') {
    const { r, g, b } = hexToFigmaColor(color)
    return `color(srgb ${formatP3Channel(r)} ${formatP3Channel(g)} ${formatP3Channel(b)} / ${formatP3Channel(alpha)})`
  }
  const c = hexToFigmaColor(color, 'display-p3')
  return `color(display-p3 ${formatP3Channel(c.r)} ${formatP3Channel(c.g)} ${formatP3Channel(c.b)} / ${formatP3Channel(alpha)})`
}

export function hexToFigmaColor(color: string, targetSpace: FigmaColorSpace = 'srgb'): FigmaRgb {
  const trimmed = color.trim()
  const hex6 = /^#([0-9a-f]{6})$/i.exec(trimmed)
  if (hex6) {
    const value = Number.parseInt(hex6[1], 16)
    return srgbToTargetSpace(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1, targetSpace)
  }
  const hex8 = /^#([0-9a-f]{8})$/i.exec(trimmed)
  if (hex8) {
    const value = Number.parseInt(hex8[1].slice(0, 6), 16)
    const alpha = Number.parseInt(hex8[1].slice(6, 8), 16) / 255
    return srgbToTargetSpace(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, alpha, targetSpace)
  }
  const hex4 = /^#([0-9a-f]{4})$/i.exec(trimmed)
  if (hex4) {
    const h = hex4[1]
    return srgbToTargetSpace(
      Number.parseInt(h[0] + h[0], 16) / 255,
      Number.parseInt(h[1] + h[1], 16) / 255,
      Number.parseInt(h[2] + h[2], 16) / 255,
      Number.parseInt(h[3] + h[3], 16) / 255,
      targetSpace,
    )
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed)
  if (hex3) {
    const h = hex3[1]
    return srgbToTargetSpace(
      Number.parseInt(h[0] + h[0], 16) / 255,
      Number.parseInt(h[1] + h[1], 16) / 255,
      Number.parseInt(h[2] + h[2], 16) / 255,
      1,
      targetSpace,
    )
  }
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const tokens = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (tokens.length === 4 || (tokens.length === 6 && tokens[4] === '/')) {
      const space = tokens[0].toLowerCase()
      const c0 = parseCssComponent(tokens[1])
      const c1 = parseCssComponent(tokens[2])
      const c2 = parseCssComponent(tokens[3])
      const rawAlpha = tokens.length === 6 ? parseCssComponent(tokens[5]) : 1
      if ([c0, c1, c2, rawAlpha].every(Number.isFinite)) {
        const a = clamp01(rawAlpha)
        if (targetSpace === 'display-p3') {
          if (space === 'srgb') {
            const [r, g, b] = convertEncoded([c0, c1, c2], 'srgb', 'display-p3')
            return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a }
          }
          if (space === 'srgb-linear') {
            const encoded: [number, number, number] = [srgbEncodeSigned(c0), srgbEncodeSigned(c1), srgbEncodeSigned(c2)]
            const [r, g, b] = convertEncoded(encoded, 'srgb', 'display-p3')
            return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a }
          }
          if (space === 'display-p3') return { r: clamp01(c0), g: clamp01(c1), b: clamp01(c2), a }
          if (space === 'display-p3-linear')
            return { r: clamp01(srgbEncodeSigned(c0)), g: clamp01(srgbEncodeSigned(c1)), b: clamp01(srgbEncodeSigned(c2)), a }
        } else {
          if (space === 'srgb') return { r: clamp01(c0), g: clamp01(c1), b: clamp01(c2), a }
          if (space === 'srgb-linear') return { r: linearToSrgb(c0), g: linearToSrgb(c1), b: linearToSrgb(c2), a }
          if (space === 'display-p3') {
            const [r, g, b] = displayP3LinearToSrgb(srgbToLinear(c0), srgbToLinear(c1), srgbToLinear(c2))
            return { r, g, b, a }
          }
          if (space === 'display-p3-linear') {
            const [r, g, b] = displayP3LinearToSrgb(c0, c1, c2)
            return { r, g, b, a }
          }
        }
      }
    }
  }
  return { r: 0, g: 0, b: 0, a: 1 }
}
