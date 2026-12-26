/**
 * Strict, bounded Source Map v3 verification for non-executable debug source
 * maps (`.js.map` / `.mjs.map` / `.cjs.map` / `.css.map`) under a Sketch
 * plugin's `Contents/Resources/` directory (#5101).
 *
 * Verified debug source maps are excluded from runtime resource exposure so
 * plugins can never read or execute them, while still counting against outer
 * archive/folder entry and byte limits. Spoofed `.map` files fail validation
 * and remain subject to normal runtime resource limits.
 */

export const PLUGIN_SKETCH_DEBUG_SOURCEMAP_MAX_FILES = 64
export const PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES = 8 * 1024 * 1024
export const PLUGIN_SKETCH_DEBUG_SOURCEMAP_TOTAL_BYTES = 8 * 1024 * 1024

const DEBUG_SOURCEMAP_NAME = /\.(?:[mc]?js|css)\.map$/i
const SOURCEMAP_V3_ALLOWED_KEYS = new Set([
  'version',
  'file',
  'sourceRoot',
  'sources',
  'sourcesContent',
  'names',
  'mappings',
  'ignoreList',
  'x_google_ignoreList',
  'debugId',
])

export function isSketchDebugSourceMapName(name) {
  return typeof name === 'string' && name.length > 0 && DEBUG_SOURCEMAP_NAME.test(name)
}

function isValidVlqMappingsString(value) {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    const valid =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 43 ||
      c === 47 ||
      c === 44 ||
      c === 59
    if (!valid) return false
  }
  return true
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isNullableStringArray(value) {
  return Array.isArray(value) && value.every(item => item === null || typeof item === 'string')
}

function isNonNegativeIntArray(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0)
}

export function isVerifiedSketchDebugSourceMapBytes(name, bytes) {
  if (!isSketchDebugSourceMapName(name)) return false
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= 0 || bytes.byteLength > PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES) {
    return false
  }
  if (bytes.includes(0)) return false
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    return false
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  if (parsed.version !== 3) return false
  for (const key of Object.keys(parsed)) {
    if (!SOURCEMAP_V3_ALLOWED_KEYS.has(key)) return false
  }
  if (!isStringArray(parsed.sources)) return false
  if (typeof parsed.mappings !== 'string' || !isValidVlqMappingsString(parsed.mappings)) return false
  if (parsed.file !== undefined && typeof parsed.file !== 'string') return false
  if (parsed.sourceRoot !== undefined && typeof parsed.sourceRoot !== 'string') return false
  if (parsed.names !== undefined && !isStringArray(parsed.names)) return false
  if (parsed.sourcesContent !== undefined && !isNullableStringArray(parsed.sourcesContent)) return false
  if (parsed.ignoreList !== undefined && !isNonNegativeIntArray(parsed.ignoreList)) return false
  if (parsed.x_google_ignoreList !== undefined && !isNonNegativeIntArray(parsed.x_google_ignoreList)) return false
  if (parsed.debugId !== undefined && typeof parsed.debugId !== 'string') return false
  return true
}

export function createSketchDebugSourceMapBudget() {
  const seen = new Set()
  let count = 0
  let totalBytes = 0
  return {
    has(name) {
      return seen.has(name)
    },
    canConsider(name, size) {
      if (!isSketchDebugSourceMapName(name) || seen.has(name)) return false
      if (!Number.isSafeInteger(size) || size <= 0 || size > PLUGIN_SKETCH_DEBUG_SOURCEMAP_FILE_BYTES) return false
      return count < PLUGIN_SKETCH_DEBUG_SOURCEMAP_MAX_FILES && totalBytes + size <= PLUGIN_SKETCH_DEBUG_SOURCEMAP_TOTAL_BYTES
    },
    tryExclude(name, bytes) {
      if (seen.has(name)) throw new Error('Duplicate Sketch plugin resource')
      if (!(bytes instanceof Uint8Array) || !this.canConsider(name, bytes.byteLength)) return false
      if (!isVerifiedSketchDebugSourceMapBytes(name, bytes)) return false
      seen.add(name)
      count += 1
      totalBytes += bytes.byteLength
      return true
    },
  }
}
