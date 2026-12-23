import path from 'node:path'

// Format/file extensions that intentionally name an existing file type. A
// dotted stem such as `Release v1.2` has a numeric suffix that is not in this
// table, so save dialogs append the required output extension instead of
// rejecting the document name. Explicitly typed foreign extensions (for
// example `.txt` or `.sh`) still fail closed at the extension allowlist.
const KNOWN_FILE_EXTENSIONS = new Set([
  'fd', 'fig', 'jam', 'deck', 'sketch', 'svg', 'svgz', 'pdf', 'json', 'lottie',
  'png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif', 'psd', 'ai', 'eps',
  'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'md', 'markdown', 'txt', 'rtf', 'csv', 'tsv', 'log',
  'zip', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar', 'dmg', 'pkg', 'app', 'exe', 'dll', 'so', 'dylib',
  'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'appimage', 'deb', 'rpm', 'msi', 'apk',
  'mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v', 'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a',
  'woff', 'woff2', 'ttf', 'otf', 'ttc', 'otc', 'eot',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'numbers', 'pages', 'key', 'bak', 'tmp', 'old',
])

export function fileExtension(filePath) {
  return typeof filePath === 'string' ? path.extname(filePath).slice(1).toLowerCase() : ''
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
  const suffix = `.${ext}`
  if (filePath.toLowerCase().endsWith(suffix)) return { path: filePath, appended: false }
  if (hasKnownFileExtension(filePath)) return { path: filePath, appended: false }
  return { path: `${filePath}${suffix}`, appended: true }
}
