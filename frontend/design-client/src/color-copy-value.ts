import { colorFields } from './sketch-assets'
import { notationChannels } from './color-field'
import { desktopBridge } from './desktop'

export type ColorCopyValueFormat = 'hex' | 'rgb' | 'hsl' | 'swiftui' | 'nscolor' | 'uicolor'

export const colorCopyValueFormats: readonly { value: ColorCopyValueFormat; label: string }[] = [
  { value: 'hex', label: 'HEX' },
  { value: 'rgb', label: 'RGB' },
  { value: 'hsl', label: 'HSL' },
  { value: 'swiftui', label: 'SwiftUI' },
  { value: 'nscolor', label: 'NSColor' },
  { value: 'uicolor', label: 'UIColor' },
]

const STORAGE_KEY = 'forma.color-copy-value-format.v1'
const FORMAT_VALUES = new Set(colorCopyValueFormats.map(option => option.value))

export function readLastColorCopyFormat(): ColorCopyValueFormat {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
    return raw && FORMAT_VALUES.has(raw as ColorCopyValueFormat) ? raw as ColorCopyValueFormat : 'hex'
  } catch (error) { void error; return 'hex' }
}

export function rememberColorCopyFormat(format: ColorCopyValueFormat): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, format) } catch (error) { void error }
}

export function formatColorCopyValue(
  color: string,
  opacity: number,
  format: ColorCopyValueFormat,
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
    case 'swiftui':
      return `Color(.${p3 ? 'displayP3' : 'sRGB'}, red: ${r}, green: ${g}, blue: ${b}, opacity: ${alphaText})`
    case 'nscolor': {
      const selector = p3 ? 'DisplayP3Red' : 'SRGBRed'
      return `[NSColor colorWith${selector}:${r} green:${g} blue:${b} alpha:${alphaText}]`
    }
    case 'uicolor': {
      const selector = p3 ? 'DisplayP3Red' : 'Red'
      return `[UIColor colorWith${selector}:${r} green:${g} blue:${b} alpha:${alphaText}]`
    }
  }
}

export async function writeClipboardText(text: string): Promise<void> {
  const clipboard = desktopBridge()?.clipboard
  if (clipboard) {
    const result = await clipboard.write({ text })
    if (result.status === 'cancelled') throw new DOMException('Cancelled', 'AbortError')
    if (result.status !== 'ok') throw new Error(result.message)
    return
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  throw new Error('Clipboard unavailable')
}
