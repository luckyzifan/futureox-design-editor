import { notationChannels } from './color-field'
import { colorFields } from './sketch-assets'

export type DevColorFormat =
  | 'hex'
  | 'rgb'
  | 'hsl'
  | 'nscolor-objc'
  | 'nscolor-swift'
  | 'uicolor-objc'
  | 'uicolor-swift'

export const DEV_COLOR_FORMAT_OPTIONS: readonly { value: DevColorFormat; label: string }[] = [
  { value: 'hex', label: 'HEX' },
  { value: 'rgb', label: 'RGB' },
  { value: 'hsl', label: 'HSL' },
  { value: 'nscolor-objc', label: 'NSColor (Obj-C)' },
  { value: 'nscolor-swift', label: 'NSColor (Swift)' },
  { value: 'uicolor-objc', label: 'UIColor (Obj-C)' },
  { value: 'uicolor-swift', label: 'UIColor (Swift)' },
]

const STORAGE_KEY = 'forma.dev-color-format.v1'
const OPTION_VALUES = new Set(DEV_COLOR_FORMAT_OPTIONS.map(option => option.value))

export function readDevColorFormat(): DevColorFormat {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
    return raw && OPTION_VALUES.has(raw as DevColorFormat) ? raw as DevColorFormat : 'hex'
  } catch {
    return 'hex'
  }
}

export function writeDevColorFormat(format: DevColorFormat): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(STORAGE_KEY, format)
    return true
  } catch {
    return false
  }
}

export function formatDevColor(
  color: string,
  opacity: number,
  format: DevColorFormat,
  documentSpace = 'srgb',
): string {
  const fields = colorFields(color, documentSpace)
  if (!fields) return color
  const alpha = Math.max(0, Math.min(1, fields.alpha * opacity))
  const alphaText = +alpha.toFixed(6)
  const { hex, space, channels, bytes } = fields
  const [h, s, l] = notationChannels(`#${hex}`, 'HSL')
  const [r, g, b] = channels.map(n => +n.toFixed(6))
  const p3 = space === 'display-p3'
  const alphaByte = Math.round(alpha * 255)
  const hexAlpha = alphaByte >= 255 ? '' : alphaByte.toString(16).toUpperCase().padStart(2, '0')
  switch (format) {
    case 'hex':
      return `#${hex}${hexAlpha}`
    case 'rgb':
      return p3
        ? `color(display-p3 ${r} ${g} ${b} / ${alphaText})`
        : `rgba(${[...bytes, alphaText].join(', ')})`
    case 'hsl':
      return `hsla(${h}, ${s}%, ${l}%, ${alphaText})`
    case 'nscolor-objc': {
      const selector = p3 ? 'DisplayP3Red' : 'SRGBRed'
      return `[NSColor colorWith${selector}:${r} green:${g} blue:${b} alpha:${alphaText}]`
    }
    case 'nscolor-swift': {
      const prefix = p3 ? 'displayP3Red' : 'srgbRed'
      return `NSColor(${prefix}: ${r}, green: ${g}, blue: ${b}, alpha: ${alphaText})`
    }
    case 'uicolor-objc': {
      const selector = p3 ? 'DisplayP3Red' : 'Red'
      return `[UIColor colorWith${selector}:${r} green:${g} blue:${b} alpha:${alphaText}]`
    }
    case 'uicolor-swift': {
      const prefix = p3 ? 'displayP3Red' : 'red'
      return `UIColor(${prefix}: ${r}, green: ${g}, blue: ${b}, alpha: ${alphaText})`
    }
  }
}
