import { PluginApiError } from './errors'

export type FigmaRgb = { r: number; g: number; b: number; a?: number }

function channel(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
    throw new PluginApiError('invalid_value', `${name} must be a number from 0 to 1`)
  return Math.round(value * 255)
}

function unitChannel(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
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

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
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
  const alpha = record.a === undefined ? 1 : unitChannel(record.a, 'color.a')
  const hex = `#${red.toString(16).padStart(2, '0')}${green.toString(16).padStart(2, '0')}${blue.toString(16).padStart(2, '0')}`
  return { hex, alpha, r, g, b }
}

/** Format a Figma RGB/RGBA color as a document color string, preserving alpha via color(srgb ... / a). */
export function figmaColorToDocumentColor(color: unknown): string {
  const parsed = figmaColorToHex(color)
  if (parsed.alpha >= 1) return parsed.hex
  return `color(srgb ${roundChannel(parsed.r)} ${roundChannel(parsed.g)} ${roundChannel(parsed.b)} / ${roundChannel(parsed.alpha)})`
}

export function hexToFigmaColor(color: string): FigmaRgb {
  const trimmed = color.trim()
  const hex6 = /^#([0-9a-f]{6})$/i.exec(trimmed)
  if (hex6) {
    const value = Number.parseInt(hex6[1], 16)
    return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255, a: 1 }
  }
  const hex8 = /^#([0-9a-f]{8})$/i.exec(trimmed)
  if (hex8) {
    const value = Number.parseInt(hex8[1].slice(0, 6), 16)
    const alpha = Number.parseInt(hex8[1].slice(6, 8), 16) / 255
    return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255, a: alpha }
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed)
  if (hex3) {
    const h = hex3[1]
    return {
      r: Number.parseInt(h[0] + h[0], 16) / 255,
      g: Number.parseInt(h[1] + h[1], 16) / 255,
      b: Number.parseInt(h[2] + h[2], 16) / 255,
      a: 1,
    }
  }
  if (trimmed.startsWith('color(') && trimmed.endsWith(')')) {
    const tokens = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
    if (tokens.length === 4 || (tokens.length === 6 && tokens[4] === '/')) {
      const space = tokens[0].toLowerCase()
      const c0 = Number(tokens[1])
      const c1 = Number(tokens[2])
      const c2 = Number(tokens[3])
      const a = tokens.length === 6 ? clamp01(Number(tokens[5])) : 1
      if ([c0, c1, c2, a].every(Number.isFinite)) {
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
  return { r: 0, g: 0, b: 0, a: 1 }
}
