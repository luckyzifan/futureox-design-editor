// Host-owned Windows font fallback policy. The native kernel never infers
// document fonts from the machine; the desktop host names the trusted
// directories and the ordered families it wants used for uncovered glyphs.
const WINDOWS_FAMILIES = [
  'Microsoft YaHei UI',
  'Segoe UI Symbol',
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