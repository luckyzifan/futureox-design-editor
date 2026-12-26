// Host-owned Windows and Linux font fallback policy. The native kernel never
// infers document fonts from the machine; the desktop host names the trusted
// directories and the ordered families it wants used for uncovered glyphs.
// On Windows, both the host and the Rust shaping engine prioritize families by
// Unicode script (DirectWrite model) and rank Segoe UI Emoji ahead of
// Segoe UI Symbol for emoji presentation, while retaining all installed
// fallback families in tail order. macOS resolves its system fallback faces
// internally and returns undefined.
//
// The host only supplies the trusted standard directories. The Rust font
// catalog already reads the per-machine and per-user font registry keys with
// Win32 APIs and merges those bounded roots before scanning. Do not launch a
// registry-query subprocess here as well: this module runs in both the main
// process and the preparation worker, so duplicated discovery blocked those
// event loops.
import { statSync } from 'node:fs'

export const WINDOWS_FAMILIES = Object.freeze([
  'Microsoft YaHei UI',
  'Microsoft JhengHei UI',
  'Yu Gothic UI',
  'Malgun Gothic',
  'Nirmala UI',
  'Leelawadee UI',
  'Myanmar Text',
  'Khmer UI',
  'Lao UI',
  'Javanese Text',
  'Ebrima',
  'Gadugi',
  'Segoe UI Historic',
  'Segoe UI Emoji',
  'Segoe UI Symbol',
  'Segoe UI',
  'Tahoma',
])

export const LINUX_FAMILIES = Object.freeze([
  'Noto Sans CJK SC',
  'Noto Sans CJK TC',
  'Noto Sans CJK JP',
  'Noto Sans CJK KR',
  'Noto Color Emoji',
  'DejaVu Sans',
])

export const MACOS_FAMILIES = Object.freeze([
  'Geeza Pro',
  'SF Arabic',
  'Apple Symbols',
  'Noto Color Emoji',
  'Arial',
  'Thonburi',
  'Kohinoor Devanagari',
  'AppleGothic',
])

export const WINDOWS_SCRIPT_FALLBACKS = Object.freeze({
  emoji: Object.freeze(['Segoe UI Emoji', 'Segoe UI Symbol']),
  symbol: Object.freeze(['Segoe UI Symbol', 'Segoe UI', 'Tahoma', 'Segoe UI Emoji']),
  indic: Object.freeze(['Nirmala UI']),
  thai: Object.freeze(['Leelawadee UI', 'Tahoma']),
  lao: Object.freeze(['Leelawadee UI', 'Lao UI']),
  khmer: Object.freeze(['Leelawadee UI', 'Khmer UI']),
  myanmar: Object.freeze(['Myanmar Text']),
  javanese: Object.freeze(['Javanese Text']),
  african: Object.freeze(['Ebrima']),
  syllabicsCherokee: Object.freeze(['Gadugi']),
  historic: Object.freeze(['Segoe UI Historic']),
  arabicHebrew: Object.freeze(['Segoe UI', 'Tahoma']),
  european: Object.freeze(['Segoe UI', 'Tahoma']),
  hangul: Object.freeze(['Malgun Gothic']),
  kana: Object.freeze(['Yu Gothic UI']),
  cjkHan: Object.freeze(['Microsoft YaHei UI', 'Microsoft JhengHei UI', 'Yu Gothic UI', 'Malgun Gothic']),
})

const MAX_FALLBACK_DIRS = 8
const MAX_REGISTRY_VALUES = 4096
const MAX_REGISTRY_PATH_CHARS = 512
const FONT_EXT_RE = /\.(?:ttf|otf|ttc|otc)$/i

export function isRootedWindowsPath(value) {
  if (typeof value !== 'string') return false
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  if (/^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(value)) return true
  return false
}

function getEnvCaseInsensitive(env, ...names) {
  if (!env || typeof env !== 'object') return ''
  for (const name of names) {
    if (typeof env[name] === 'string' && env[name].trim()) return env[name].trim()
  }
  const wanted = new Set(names.map(n => n.toLowerCase()))
  for (const [k, v] of Object.entries(env)) {
    if (wanted.has(k.toLowerCase()) && typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function trimTrailingSlashes(p) {
  return p.replace(/[\\/]+$/, '')
}

function expandWindowsFontEnv(raw, { windir, localAppData, userProfile }) {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed || trimmed.length > MAX_REGISTRY_PATH_CHARS) return undefined
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return undefined
  }
  let expanded = trimmed
  if (trimmed.startsWith('%')) {
    const close = trimmed.indexOf('%', 1)
    if (close <= 1) return undefined
    const varName = trimmed.slice(1, close).toLowerCase()
    const rest = trimmed.slice(close + 1).replace(/^[\\/]+/, '')
    let base = ''
    if (varName === 'windir' || varName === 'systemroot') base = windir
    else if (varName === 'localappdata') base = localAppData
    else if (varName === 'userprofile') base = userProfile
    else return undefined
    if (!isRootedWindowsPath(base)) return undefined
    const cleanBase = trimTrailingSlashes(base)
    expanded = rest ? `${cleanBase}\\${rest}` : cleanBase
  }
  if (expanded.includes('%')) return undefined
  return expanded
}

export function parseWindowsRegistryQueryOutput(stdout) {
  if (typeof stdout !== 'string' || !stdout) return []
  const values = []
  for (const line of stdout.split(/\r?\n/)) {
    if (values.length >= MAX_REGISTRY_VALUES) break
    const match = /^\s+.+?\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(line)
    if (match && match[1]) values.push(match[1])
  }
  return values
}

function defaultIsDir(candidate) {
  try {
    return statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

export function windowsRegistryFontDirectories({
  values = [],
  baseFontDir,
  windir = '',
  localAppData = '',
  userProfile = '',
  limit = MAX_FALLBACK_DIRS,
  isDir = defaultIsDir,
} = {}) {
  const dirs = []
  const seen = new Set()
  const baseTrimmed = isRootedWindowsPath(baseFontDir) ? trimTrailingSlashes(baseFontDir) : ''
  for (const raw of values) {
    if (dirs.length >= limit) break
    const expanded = expandWindowsFontEnv(raw, { windir, localAppData, userProfile })
    if (!expanded) continue
    const fullPath = isRootedWindowsPath(expanded)
      ? expanded
      : (baseTrimmed ? `${baseTrimmed}\\${expanded.replace(/^[\\/]+/, '')}` : '')
    if (!fullPath || /\p{Cc}/u.test(fullPath) || fullPath.split(/[\\/]/).includes('..')) continue
    const cleaned = trimTrailingSlashes(fullPath)
    if (!FONT_EXT_RE.test(cleaned)) continue
    const sep = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'))
    if (sep <= 0) continue
    const parent = cleaned.slice(0, sep)
    if (!parent || /^[A-Za-z]:$/.test(parent)) continue
    if ((parent.startsWith('\\\\') || parent.startsWith('//')) && (parent.match(/[\\/]/g) || []).length < 3) continue
    const key = parent.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (!isDir(parent)) continue
    dirs.push(parent)
  }
  return dirs
}

function classifyScriptKey(text) {
  if (typeof text !== 'string' || !text) return undefined
  if (text.includes('\uFE0E')) return 'symbol'
  if (text.includes('\uFE0F') || text.includes('\u20E3')) return 'emoji'
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (cp === undefined || cp <= 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x00ad || cp === 0xfeff || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) continue
    if ((cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x231a && cp <= 0x231b) || cp === 0x2728 || cp === 0x2705 || cp === 0x274c || (cp >= 0x2600 && cp <= 0x27bf)) return 'emoji'
    if ((cp >= 0x0900 && cp <= 0x0dff) || (cp >= 0x1cd0 && cp <= 0x1cff) || (cp >= 0xa8e0 && cp <= 0xa8ff)) return 'indic'
    if (cp >= 0x0e00 && cp <= 0x0e7f) return 'thai'
    if (cp >= 0x0e80 && cp <= 0x0eff) return 'lao'
    if ((cp >= 0x1780 && cp <= 0x17ff) || (cp >= 0x19e0 && cp <= 0x19ff)) return 'khmer'
    if ((cp >= 0x1000 && cp <= 0x109f) || (cp >= 0xa9e0 && cp <= 0xa9ff) || (cp >= 0xaa60 && cp <= 0xaa7f)) return 'myanmar'
    if (cp >= 0xa980 && cp <= 0xa9df) return 'javanese'
    if ((cp >= 0x07c0 && cp <= 0x07ff) || (cp >= 0x1200 && cp <= 0x139f) || (cp >= 0x2d30 && cp <= 0x2ddf) || (cp >= 0x1e900 && cp <= 0x1e95f)) return 'african'
    if ((cp >= 0x13a0 && cp <= 0x167f) || (cp >= 0x18b0 && cp <= 0x18ff) || (cp >= 0xab70 && cp <= 0xabbf)) return 'syllabicsCherokee'
    if ((cp >= 0x10300 && cp <= 0x1047f) || (cp >= 0x10800 && cp <= 0x10bff) || (cp >= 0x12000 && cp <= 0x1254f) || (cp >= 0x13000 && cp <= 0x1342f)) return 'historic'
    if ((cp >= 0x0590 && cp <= 0x07bf) || (cp >= 0x08a0 && cp <= 0x08ff) || (cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfefe)) return 'arabicHebrew'
    if ((cp >= 0x0041 && cp <= 0x005a) || (cp >= 0x0061 && cp <= 0x007a) || (cp >= 0x00c0 && cp <= 0x058f) || (cp >= 0x10a0 && cp <= 0x10ff) || (cp >= 0x1d00 && cp <= 0x1fff)) return 'european'
    if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xac00 && cp <= 0xd7ff)) return 'hangul'
    if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff) || (cp >= 0xff65 && cp <= 0xff9f)) return 'kana'
    if ((cp >= 0x2e80 && cp <= 0x303f) || (cp >= 0x3400 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x20000 && cp <= 0x323af)) return 'cjkHan'
  }
  return undefined
}

export function windowsFallbackFamiliesForText(text) {
  const scriptKey = classifyScriptKey(text)
  const preferred = scriptKey ? WINDOWS_SCRIPT_FALLBACKS[scriptKey] ?? [] : []
  const ordered = [...preferred]
  for (const family of WINDOWS_FAMILIES) {
    if (!ordered.includes(family)) ordered.push(family)
  }
  return ordered
}

export function platformFontFallbackSpec({
  platform = process.platform,
  env = process.env,
  registryValues,
  readRegistry,
  isDir,
} = {}) {
  if (platform === 'win32') {
    const dirs = []
    const seen = new Set()
    const pushDir = candidate => {
      if (!isRootedWindowsPath(candidate) || /\p{Cc}/u.test(candidate) || candidate.split(/[\\/]/).includes('..') || dirs.length >= MAX_FALLBACK_DIRS) return
      const cleaned = trimTrailingSlashes(candidate)
      const key = cleaned.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        dirs.push(cleaned)
      }
    }
    const windir = getEnvCaseInsensitive(env, 'WINDIR', 'SystemRoot')
    const userProfile = getEnvCaseInsensitive(env, 'USERPROFILE')
    const explicitLocal = getEnvCaseInsensitive(env, 'LOCALAPPDATA')
    const localAppData = isRootedWindowsPath(explicitLocal)
      ? explicitLocal
      : (isRootedWindowsPath(userProfile) ? `${trimTrailingSlashes(userProfile)}\\AppData\\Local` : '')
    const baseFontDir = isRootedWindowsPath(windir) ? `${trimTrailingSlashes(windir)}\\Fonts` : ''
    if (baseFontDir) pushDir(baseFontDir)
    if (localAppData) pushDir(`${trimTrailingSlashes(localAppData)}\\Microsoft\\Windows\\Fonts`)

    const regValues = Array.isArray(registryValues)
      ? registryValues
      : typeof readRegistry === 'function'
        ? readRegistry()
        : []
    if (Array.isArray(regValues) && regValues.length > 0 && dirs.length < MAX_FALLBACK_DIRS) {
      const regDirs = windowsRegistryFontDirectories({
        values: regValues,
        baseFontDir,
        windir,
        localAppData,
        userProfile,
        limit: MAX_FALLBACK_DIRS,
        ...(typeof isDir === 'function' ? { isDir } : {}),
      })
      for (const dir of regDirs) pushDir(dir)
    }

    if (dirs.length === 0) return undefined
    return JSON.stringify({ dirs, families: WINDOWS_FAMILIES })
  }
  if (platform === 'linux') {
    const dirs = ['/usr/share/fonts', '/usr/local/share/fonts']
    const home = typeof env.HOME === 'string' ? env.HOME.replace(/\/+$/, '') : ''
    if (home.startsWith('/') && !/\p{Cc}/u.test(home) && !home.split('/').includes('..')) dirs.push(`${home}/.local/share/fonts`)
    return JSON.stringify({ dirs, families: LINUX_FAMILIES })
  }
  if (platform === 'darwin') {
    const dirs = ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts']
    const home = typeof env.HOME === 'string' ? env.HOME.replace(/\/+$/, '') : ''
    if (home.startsWith('/') && !/\p{Cc}/u.test(home) && !home.split('/').includes('..')) dirs.push(`${home}/Library/Fonts`)
    return JSON.stringify({ dirs, families: MACOS_FAMILIES })
  }
  return undefined
}
