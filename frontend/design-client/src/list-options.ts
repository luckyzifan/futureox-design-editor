/** List marker options shared by validation, UI previews and kernel-backed tests. */
export const TEXT_LIST_NUMBER_STYLES = [
  'decimal',
  'alpha-lower',
  'alpha-upper',
  'roman-lower',
  'roman-upper',
] as const
export type TextListNumberStyle = (typeof TEXT_LIST_NUMBER_STYLES)[number]
export const MAX_LIST_START = 999_999
export const MAX_LIST_AFFIX = 32
export const MAX_LIST_BULLET = 8

function validTextRun(value: unknown, max: number, min: number): value is string {
  if (typeof value !== 'string') return false
  const chars = [...value]
  if (chars.length < min || chars.length > max) return false
  return !chars.some(char => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

export function validListAffix(value: unknown): value is string {
  return validTextRun(value, MAX_LIST_AFFIX, 0)
}
export function validListBullet(value: unknown): value is string {
  return validTextRun(value, MAX_LIST_BULLET, 1)
}
export function validListStart(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_LIST_START
}
export function validListNumberStyle(value: unknown): value is TextListNumberStyle {
  return typeof value === 'string' && (TEXT_LIST_NUMBER_STYLES as readonly string[]).includes(value)
}

export function toAlphaLower(value: number): string {
  if (value <= 0) return '0'
  let n = value
  const chars: string[] = []
  while (n > 0) {
    n -= 1
    chars.push(String.fromCharCode(97 + (n % 26)))
    n = Math.floor(n / 26)
  }
  return chars.reverse().join('')
}
export function toRomanLower(value: number): string {
  if (value <= 0) return '0'
  if (value > 3999) return String(value)
  const table: [number, string][] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
    [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ]
  let n = value
  let out = ''
  for (const [amount, symbol] of table) {
    while (n >= amount) {
      out += symbol
      n -= amount
    }
  }
  return out
}

export function formatOrderedListCore(
  level: number,
  ordinal: number,
  style?: TextListNumberStyle,
): string {
  switch (style) {
    case 'decimal': return `${ordinal}`
    case 'alpha-lower': return toAlphaLower(ordinal)
    case 'alpha-upper': return toAlphaLower(ordinal).toUpperCase()
    case 'roman-lower': return toRomanLower(ordinal)
    case 'roman-upper': return toRomanLower(ordinal).toUpperCase()
    default: {
      const next = ((Math.floor(level) % 3) + 3) % 3
      if (next === 1) return toAlphaLower(ordinal)
      if (next === 2) return toRomanLower(ordinal)
      return `${ordinal}`
    }
  }
}

export function formatOrderedListMarker(
  level: number,
  ordinal: number,
  style?: TextListNumberStyle,
  suffix?: string,
): string {
  const core = formatOrderedListCore(level, ordinal, style)
  return `${core}${suffix || '.'}`
}

const BULLET_MARKERS = ['\u2022', '\u25e6', '\u25aa', '\u25b8', '\u2013'] as const

export function formatListMarker(kind: 'bullet' | 'ordered', level: number, ordinal: number, options: {
  bullet?: string
  numberStyle?: TextListNumberStyle
  prefix?: string
  suffix?: string
} = {}): string {
  if (kind === 'bullet') {
    const index = Math.max(0, Math.min(BULLET_MARKERS.length - 1, Math.floor(level)))
    const core = options.bullet || BULLET_MARKERS[index]
    return `${options.prefix ?? ''}${core}${options.suffix ?? ''}`
  }
  const marker = formatOrderedListMarker(level, ordinal, options.numberStyle, options.suffix)
  return `${options.prefix ?? ''}${marker}`
}
