/** Host basename limits are UTF-8 byte counts, not UTF-16 code units, so a
 * 100-character CJK layer name cannot pass frontend validation and then fail
 * rename(2) with ENAMETOOLONG above NAME_MAX (255 bytes). */
export const MAX_EXPORT_FILENAME_LENGTH = 180
export const MAX_EXPORT_STEM_LENGTH = 172
export const MAX_ASSET_PATH_LENGTH = 200
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?= *(?:\.|$))/i
const WINDOWS_INVALID = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/
const WINDOWS_INVALID_GLOBAL = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g

/** Count UTF-8 bytes without allocating an encoded copy. Lone surrogates are
 * counted as the three-byte replacement sequence Node and browsers encode. */
export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

/** Slice to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function truncateUtf8(value: string, maxBytes: number): string {
  if (!(maxBytes > 0)) return ''
  let bytes = 0
  let end = 0
  for (let index = 0; index < value.length;) {
    const code = value.codePointAt(index)
    if (code === undefined) break
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code <= 0xffff ? 3 : 4
    if (bytes + size > maxBytes) break
    bytes += size
    index += code > 0xffff ? 2 : 1
    end = index
  }
  return value.slice(0, end)
}

function wellFormed(value: string): string {
  let out = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[index] + value[index + 1]
        index += 1
      } else {
        out += '_'
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '_'
    } else {
      out += value[index]
    }
  }
  return out
}

function trimDotsAndSpaces(value: string): string {
  return value.replace(/^[. ]+|[. ]+$/g, '')
}

function truncateStem(value: string, maxBytes: number): string {
  return truncateUtf8(value, maxBytes)
}

export function sanitizeWindowsReservedFilename(name: string) {
  return name.replace(WINDOWS_RESERVED, '$1_')
}

export function filename(name: string) {
  let cleaned = wellFormed(name)
    .replace(WINDOWS_INVALID_GLOBAL, '_')
    .replace(/\.{2,}/g, '.')
  cleaned = trimDotsAndSpaces(cleaned)
  cleaned = truncateStem(cleaned, MAX_EXPORT_STEM_LENGTH)
  cleaned = sanitizeWindowsReservedFilename(cleaned)
  cleaned = truncateStem(cleaned, MAX_EXPORT_STEM_LENGTH)
  cleaned = trimDotsAndSpaces(cleaned.replace(/\.{2,}/g, '.'))
  return cleaned || 'design'
}

export function assetPathSegments(name: string): string[] {
  return name.normalize('NFC').split('/')
    .map(segment => segment.trim())
    .filter(segment => segment.length > 0 && !/^\.+$/.test(segment))
    .map(segment => filename(segment))
}

export function assetPathKey(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

export function safeAssetRelativePath(path: string): boolean {
  if (!path || utf8ByteLength(path) > MAX_ASSET_PATH_LENGTH) return false
  const segments = path.split('/')
  return assetPathKey(segments[0]) !== 'manifest.json' && segments.every(segment =>
    !!segment && segment !== '.' && segment !== '..' && utf8ByteLength(segment) <= MAX_EXPORT_FILENAME_LENGTH &&
    !/[. ]$/.test(segment) && !WINDOWS_INVALID.test(segment) && !WINDOWS_RESERVED.test(segment))
}

export function conflictingAssetPaths(paths: readonly string[]): Set<string> {
  const files = new Map<string, number>()
  const directories = new Set<string>()
  const conflicted = new Set<string>()
  for (const path of paths) {
    const name = path.normalize('NFC')
    const file = assetPathKey(name)
    files.set(file, (files.get(file) ?? 0) + 1)
    for (let slash = name.indexOf('/'); slash >= 0; slash = name.indexOf('/', slash + 1)) {
      directories.add(assetPathKey(name.slice(0, slash)))
    }
  }
  for (const [file, count] of files) {
    if (count > 1 || directories.has(file)) conflicted.add(file)
  }
  const blocked = new Set<string>()
  for (const file of files.keys()) {
    if (conflicted.has(file)) blocked.add(file)
    for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {
      if (conflicted.has(file.slice(0, slash))) blocked.add(file)
    }
  }
  return blocked
}

/** Sanitize a stem and bound it to the requested UTF-8 byte count without
 * splitting a code point or leaving trailing dots/spaces. */
export function truncateExportStem(stem: string, maxBytes: number): string {
  const fitted = trimDotsAndSpaces(truncateStem(filename(stem), maxBytes))
  return fitted || 'design'
}

const SVG_EXTENSION_SUFFIX = /\.(?:svgz|svg)$/i

/** Strip trailing copies of an output extension without touching internal dots.
 * SVG and SVGZ are one family here so format/compression switches replace the
 * suffix instead of stacking `.svg.svgz` or `.svgz.svgz`. */
export function stripExportExtension(name: string, extension: string): string {
  const ext = extension.replace(/^\./, '').toLowerCase()
  if (!ext) return name
  if (ext === 'svg' || ext === 'svgz') {
    let next = name
    while (SVG_EXTENSION_SUFFIX.test(next)) next = next.replace(SVG_EXTENSION_SUFFIX, '')
    return next
  }
  const escaped = ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`\\.${escaped}$`, 'i')
  let next = name
  while (pattern.test(next)) next = next.replace(pattern, '')
  return next
}

/** Ensure a flat filename ends with exactly one canonical output extension. */
export function ensureExportExtension(name: string, extension: string): string {
  const ext = extension.replace(/^\./, '').toLowerCase()
  const stem = stripExportExtension(name, ext)
  return ext ? `${stem}.${ext}` : stem
}

/** Format-aware SVG/SVGZ export name: case-insensitive `.svg`/`.svgz` suffixes
 * are normalized instead of duplicated, while multi-dot stems such as
 * `v1.2.cover.svg` keep every internal dot. */
export function svgExportFileName(name: string, compressed = false): string {
  return ensureExportExtension(filename(name), compressed ? 'svgz' : 'svg')
}

/** Build a flat filename whose stem plus suffix and extension stay within the
 * host's 180-byte basename limit. */
export function exportFileName(base: string, extension: string, suffix = ''): string {
  const ext = extension.replace(/^\./, '').toLowerCase()
  const tail = `${suffix}.${ext}`
  const budget = Math.max(1, MAX_EXPORT_FILENAME_LENGTH - utf8ByteLength(tail))
  const baseStem = stripExportExtension(filename(base), ext)
  const stem = trimDotsAndSpaces(truncateStem(filename(baseStem), budget)) || 'design'
  return `${stem}${tail}`
}

export function exportLeafName(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/')
  return slash >= 0 ? relativePath.slice(slash + 1) : relativePath
}

/** Collapse repeated identical trailing extensions such as `.svg.svg` while
 * preserving internal dots and the authored extension case. */
export function collapseDuplicateExportExtension(name: string): string {
  const slash = name.lastIndexOf('/')
  const directory = slash >= 0 ? name.slice(0, slash + 1) : ''
  let leaf = slash >= 0 ? name.slice(slash + 1) : name
  const dot = leaf.lastIndexOf('.')
  if (dot <= 0) return name
  const ext = leaf.slice(dot + 1).toLowerCase()
  if (!ext) return name
  const suffix = `.${ext}`
  while (leaf.toLowerCase().endsWith(`${suffix}${suffix}`)) leaf = leaf.slice(0, -suffix.length)
  return `${directory}${leaf}`
}

/** Return a deterministic collision-free relative path. Keys match the host's
 * NFC + lowercase duplicate check so decomposed accents and case variants
 * cannot pass frontend validation and fail later in the main process. */
export function uniqueExportPath(relativePath: string, used: Set<string>): string {
  if (!used.has(assetPathKey(relativePath))) {
    used.add(assetPathKey(relativePath))
    return relativePath
  }
  const slash = relativePath.lastIndexOf('/')
  const directory = slash >= 0 ? relativePath.slice(0, slash + 1) : ''
  const leaf = slash >= 0 ? relativePath.slice(slash + 1) : relativePath
  const dot = leaf.lastIndexOf('.')
  const extension = dot > 0 ? leaf.slice(dot) : ''
  const stem = dot > 0 ? leaf.slice(0, dot) : leaf
  const leafBudget = Math.max(1, Math.min(MAX_EXPORT_FILENAME_LENGTH, MAX_ASSET_PATH_LENGTH - utf8ByteLength(directory)))
  const cleanStem = trimDotsAndSpaces(filename(stem)) || 'design'
  for (let counter = 2; ; counter += 1) {
    const marker = ` (${counter})`
    const budget = Math.max(1, leafBudget - utf8ByteLength(extension) - utf8ByteLength(marker))
    const fitted = trimDotsAndSpaces(truncateStem(cleanStem, budget)) || 'design'
    const candidate = `${directory}${fitted}${marker}${extension}`
    const key = assetPathKey(candidate)
    if (!used.has(key)) {
      used.add(key)
      return candidate
    }
  }
}
