// Host-owned Windows font fallback policy. The native kernel never infers
// document fonts from the machine; the desktop host names the trusted
// directories and the ordered families it wants used for uncovered glyphs.
// The order is a preference, not a per-script mapping: for each uncovered
// glyph cluster the first family that actually covers it supplies the face,
// so a face listed earlier never shadows a later one that lacks the glyph.
// Simplified Chinese, Traditional Chinese, Japanese, Korean and symbol/emoji
// families come first; the UI text face stays last so it only fills gaps.
const WINDOWS_FAMILIES = [
  'Microsoft YaHei UI',
  'Microsoft JhengHei UI',
  'Yu Gothic UI',
  'Malgun Gothic',
  'Segoe UI Symbol',
  'Segoe UI Emoji',
  'Segoe UI',
]

export function platformFontFallbackSpec({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return undefined
  const dirs = []
  const windir = env.WINDIR || env.windir
  if (windir) dirs.push(`${windir}\\Fonts`)
  if (env.LOCALAPPDATA) dirs.push(`${env.LOCALAPPDATA}\\Microsoft\\Windows\\Fonts`)
  if (dirs.length === 0) return undefined
  return JSON.stringify({ dirs, families: WINDOWS_FAMILIES })
}