import path from 'node:path'

export const WINDOWS_RESERVED_FILENAME_RE = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?= *(?:\.|$))/i
export const WINDOWS_INVALID_FILENAME_RE = /[\u0000-\u001f\u007f-\u009f\\/:*?"<>|]|[. ]$/

export function isWindowsReservedFilename(value) {
  return typeof value === 'string' && WINDOWS_RESERVED_FILENAME_RE.test(value)
}

/** Count UTF-8 bytes, matching filesystem NAME_MAX and cross-platform host
 * validation instead of JavaScript's UTF-16 code-unit `.length`. */
export function utf8ByteLength(value) {
  if (typeof value !== 'string') return 0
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

/** Slice a value to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function truncateUtf8(value, maxBytes) {
  if (typeof value !== 'string' || !(maxBytes > 0)) return ''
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

// Format/file extensions that intentionally name an existing file type. A
// dotted stem such as `Release v1.2` has a numeric suffix that is not in this
// table, so save dialogs append the required output extension instead of
// rejecting the document name. Explicitly typed foreign extensions (for
// example `.txt` or `.sh`) still fail closed at the extension allowlist.
const KNOWN_FILE_EXTENSIONS = new Set([
  'fd', 'fdlib', 'fig', 'jam', 'deck', 'sketch', 'svg', 'svgz', 'pdf', 'json', 'lottie',
  'png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif', 'psd', 'ai', 'eps',
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'md', 'markdown', 'txt', 'rtf', 'csv', 'tsv', 'log',
  'zip', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar', 'dmg', 'pkg', 'app', 'exe', 'dll', 'so', 'dylib',
  'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'appimage', 'deb', 'rpm', 'msi', 'apk',
  'mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v', 'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a',
  'woff', 'woff2', 'ttf', 'otf', 'ttc', 'otc', 'eot',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'numbers', 'pages', 'key', 'bak', 'tmp', 'old',
])

function splitCrossPlatformPath(filePath) {
  const lastSep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return {
    dirPrefix: lastSep >= 0 ? filePath.slice(0, lastSep + 1) : '',
    base: lastSep >= 0 ? filePath.slice(lastSep + 1) : filePath,
  }
}

export function fileExtension(filePath) {
  if (typeof filePath !== 'string' || !filePath) return ''
  const { base } = splitCrossPlatformPath(filePath)
  return path.posix.extname(base).slice(1).toLowerCase()
}

export function hasKnownFileExtension(filePath) {
  const extension = fileExtension(filePath)
  return !!extension && KNOWN_FILE_EXTENSIONS.has(extension)
}

/** Append `extension` unless the filename already ends with it or intentionally
 * names a different known file type. The caller still validates the resulting
 * extension and rejects foreign/unsupported types. */
export function appendMissingExtension(filePath, extension) {
  const ext = String(extension || '').replace(/^\./, '').toLowerCase()
  if (typeof filePath !== 'string' || !filePath || !ext) return { path: filePath, appended: false }
  const { dirPrefix, base } = splitCrossPlatformPath(filePath)
  if (!base || base === '.' || base === '..') return { path: filePath, appended: false }
  const suffix = `.${ext}`
  if (fileExtension(base) === ext) return { path: filePath, appended: false }
  if (hasKnownFileExtension(base)) return { path: filePath, appended: false }
  const trimmedBase = base.replace(/\.+$/, '')
  if (!trimmedBase) return { path: filePath, appended: false }
  if (trimmedBase !== base) {
    const trimmedExt = fileExtension(trimmedBase)
    if (trimmedExt === ext || hasKnownFileExtension(trimmedBase)) {
      return { path: filePath, appended: false }
    }
  }
  return { path: `${dirPrefix}${trimmedBase}${suffix}`, appended: true }
}
