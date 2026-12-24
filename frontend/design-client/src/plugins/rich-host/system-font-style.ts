export const WEIGHTS: Record<string, number> = {
  thin: 100,
  'extra light': 200, extralight: 200, 'ultra light': 200, ultralight: 200,
  light: 300,
  regular: 400, normal: 400, book: 400, plain: 400, roman: 400,
  medium: 500,
  'semi bold': 600, semibold: 600, 'demi bold': 600, demibold: 600,
  bold: 700,
  'extra bold': 800, extrabold: 800, 'ultra bold': 800, ultrabold: 800,
  black: 900, heavy: 900,
}
export const WEIGHT_NAMES: [number, string][] = [
  [100, 'Thin'], [200, 'Extra Light'], [300, 'Light'], [400, 'Regular'], [500, 'Medium'],
  [600, 'Semi Bold'], [700, 'Bold'], [800, 'Extra Bold'], [900, 'Black'],
]

export function styleName(weight: number): string {
  let best = WEIGHT_NAMES[3]
  for (const entry of WEIGHT_NAMES) if (Math.abs(entry[0] - weight) < Math.abs(best[0] - weight)) best = entry
  return best[1]
}

/** Parse a Figma font style string such as "Regular", "Bold", "Italic", "Bold Italic", or "Semi Bold Oblique". */
export function parseFontStyle(style: string): { weight: number; italic: boolean } | null {
  const trimmed = style.trim().toLowerCase()
  if (!trimmed) return null
  const italic = /\b(?:italic|oblique)\b/i.test(trimmed)
  const base = trimmed.replace(/\b(?:italic|oblique)\b/gi, '').replace(/\s+/g, ' ').trim()
  if (!base && italic) return { weight: 400, italic: true }
  const weight = Object.hasOwn(WEIGHTS, base) ? WEIGHTS[base] : undefined
  if (!weight) return null
  return { weight, italic }
}

export function formatFontStyle(weight: number, italic: boolean): string {
  const base = styleName(weight)
  if (!italic) return base
  return base === 'Regular' ? 'Italic' : `${base} Italic`
}

export function matchSystemFont<T extends { family: string; style: string; weight?: number; italic?: boolean }>(
  faces: readonly T[], family: string, style: string,
): T | null {
  const parsed = parseFontStyle(style)
  if (!parsed) return null
  const wanted = family.trim().toLowerCase()
  const familyFaces = faces.filter(face => face.family.trim().toLowerCase() === wanted)
  if (!familyFaces.length) return null
  const slantMatches = familyFaces.filter(face => Boolean(face.italic) === parsed.italic)
  const candidates = slantMatches.length ? slantMatches : familyFaces
  const named = style.trim().toLowerCase()
  return candidates.find(face => face.style.trim().toLowerCase() === named)
    ?? candidates.find(face => (face.weight ?? 400) === parsed.weight)
    ?? candidates.reduce((best, face) => Math.abs((face.weight ?? 400) - parsed.weight) < Math.abs((best.weight ?? 400) - parsed.weight) ? face : best)
}
