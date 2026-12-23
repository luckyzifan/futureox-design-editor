import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'

export const SKETCH_RESOURCE_DIRECTORY = 'Contents/Resources/'
export const SKETCH_RESOURCE_TOKEN_PREFIX = 'sketch-bundle-resource:'

/** Bounded host limits for verified non-executable v3 debug source maps
 * excluded from runtime Contents/Resources admission (#5101). These still
 * count against outer archive/folder entry and uncompressed byte caps. */
export const SKETCH_DEBUG_SOURCEMAP_MAX_FILES = 64
export const SKETCH_DEBUG_SOURCEMAP_MAX_FILE_BYTES = 4 * 1024 * 1024
export const SKETCH_DEBUG_SOURCEMAP_MAX_TOTAL_BYTES = 8 * 1024 * 1024

const bundleManifest = 'Contents/Sketch/manifest.json'
const maxResourceNameChars = 512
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

/** Normalize a package-relative resource name. Both `/` and Windows `\\`
 * separators are accepted, but the result is always a portable `/` path. */
export function normalizeSketchResourceName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!value || value.length > maxResourceNameChars || value.startsWith('/')) return null
  if (value.includes(':') || /[\u0000-\u001f\u007f]/.test(value)) return null
  const parts = value.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || part === '__MACOSX' || part.startsWith('._'))) return null
  return parts.join('/')
}

/** Accept resources under the installed Sketch package's sibling Resources directory. */
export function sketchBundleResourceName(manifestPath: string, filePath: string): string | null {
  const manifest = manifestPath.replaceAll('\\', '/')
  const file = filePath.replaceAll('\\', '/')
  if (!manifest.endsWith(bundleManifest)) return null
  const prefix = manifest.slice(0, -bundleManifest.length) + SKETCH_RESOURCE_DIRECTORY
  if (!file.startsWith(prefix)) return null
  return normalizeSketchResourceName(file.slice(prefix.length))
}

/** True when a normalized resource path names a JS/CSS companion source map. */
export function isSketchDebugSourceMapName(name: string): boolean {
  const normalized = normalizeSketchResourceName(name)
  return normalized !== null && DEBUG_SOURCEMAP_NAME.test(normalized)
}

function isValidVlqMappingsString(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    const valid =
      (c >= 65 && c <= 90) || // A-Z
      (c >= 97 && c <= 122) || // a-z
      (c >= 48 && c <= 57) || // 0-9
      c === 43 || // +
      c === 47 || // /
      c === 44 || // ,
      c === 59 || // ;
      c === 61 // =
    if (!valid) return false
  }
  return true
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isNullableStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(item => item === null || typeof item === 'string')
}

function isNonNegativeIntArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(item => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0)
}

/** Strictly verify that bytes represent a bounded, non-executable Source Map v3
 * JSON document with standard keys and valid VLQ mappings. Spoofed `.map` files
 * fail validation and fall through to normal runtime resource budget enforcement. */
export function isVerifiedSketchDebugSourceMapBytes(name: string, bytes: Uint8Array): boolean {
  if (!isSketchDebugSourceMapName(name)) return false
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= 0 || bytes.byteLength > SKETCH_DEBUG_SOURCEMAP_MAX_FILE_BYTES) {
    return false
  }
  if (bytes.includes(0)) return false
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    return false
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  const record = parsed as Record<string, unknown>
  if (record.version !== 3) return false
  for (const key of Object.keys(record)) {
    if (!SOURCEMAP_V3_ALLOWED_KEYS.has(key)) return false
  }
  if (!isStringArray(record.sources)) return false
  if (typeof record.mappings !== 'string' || !isValidVlqMappingsString(record.mappings)) return false
  if (record.file !== undefined && typeof record.file !== 'string') return false
  if (record.sourceRoot !== undefined && typeof record.sourceRoot !== 'string') return false
  if (record.names !== undefined && !isStringArray(record.names)) return false
  if (record.sourcesContent !== undefined && !isNullableStringArray(record.sourcesContent)) return false
  if (record.ignoreList !== undefined && !isNonNegativeIntArray(record.ignoreList)) return false
  if (record.x_google_ignoreList !== undefined && !isNonNegativeIntArray(record.x_google_ignoreList)) return false
  if (record.debugId !== undefined && typeof record.debugId !== 'string') return false
  return true
}

/** Per-package bounded tracker for excluding verified JS/CSS v3 debug source
 * maps from the 2 MiB runtime Sketch resource map without exposing them to
 * plugins or widening outer archive/folder limits (#5101). */
export function createSketchDebugSourceMapBudget() {
  const seen = new Set<string>()
  let count = 0
  let totalBytes = 0
  return {
    has(name: string): boolean {
      return seen.has(name)
    },
    canConsider(name: string, size: number): boolean {
      if (!isSketchDebugSourceMapName(name) || seen.has(name)) return false
      if (!Number.isSafeInteger(size) || size <= 0 || size > SKETCH_DEBUG_SOURCEMAP_MAX_FILE_BYTES) return false
      return count < SKETCH_DEBUG_SOURCEMAP_MAX_FILES && totalBytes + size <= SKETCH_DEBUG_SOURCEMAP_MAX_TOTAL_BYTES
    },
    tryExclude(name: string, bytes: Uint8Array): boolean {
      if (seen.has(name)) {
        throw new PluginApiError('invalid_plugin', 'Sketch plugin has duplicate bundled resource names')
      }
      if (!this.canConsider(name, bytes.byteLength)) return false
      if (!isVerifiedSketchDebugSourceMapBytes(name, bytes)) return false
      seen.add(name)
      count += 1
      totalBytes += bytes.byteLength
      return true
    },
  }
}

type ResourceBudget = { count: number; bytes: number; images: number }
const resourceBudgets = new WeakMap<Map<string, Uint8Array>, ResourceBudget>()
const IMAGE_RESOURCE_NAME = /\.(?:png|jpe?g|webp|pdf)$/i

/** Bound raw bytes before reading any additional resource. The package loader
 * already enforces the same aggregate file/byte budget as plugin archives. */
export function admitSketchBundleResource(resources: Map<string, Uint8Array>, name: string, size: number) {
  if (resources.has(name)) throw new PluginApiError('invalid_plugin', 'Sketch plugin has duplicate bundled resource names')
  let budget = resourceBudgets.get(resources)
  if (!budget || budget.count !== resources.size) {
    let bytes = 0, images = 0
    for (const [key, data] of resources) {
      bytes += data.byteLength
      if (IMAGE_RESOURCE_NAME.test(key)) images++
    }
    budget = { count: resources.size, bytes, images }
    resourceBudgets.set(resources, budget)
  }
  if (!Number.isSafeInteger(size) || size <= 0 || size > PLUGIN_LIMITS.imageBytes ||
      resources.size >= PLUGIN_LIMITS.zipEntries || (IMAGE_RESOURCE_NAME.test(name) && budget.images >= 32) ||
      budget.bytes + size > 2 * 1024 * 1024) {
    throw new PluginApiError('plugin_limit',
      `Sketch plugin resources are limited to 32 images and 2 MiB total`)
  }
  budget.count += 1
  budget.bytes += size
  if (IMAGE_RESOURCE_NAME.test(name)) budget.images += 1
}

export function sketchResourcePath(name: string) {
  return SKETCH_RESOURCE_DIRECTORY + name
}

/** Resolve a resource reference from either a CocoaScript URL/path or a token. */
export function parseSketchResourceReference(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let value = raw.trim().replaceAll('\\', '/')
  if (value.startsWith(SKETCH_RESOURCE_TOKEN_PREFIX)) value = value.slice(SKETCH_RESOURCE_TOKEN_PREFIX.length)
  else if (value.startsWith('/' + SKETCH_RESOURCE_DIRECTORY)) value = value.slice(SKETCH_RESOURCE_DIRECTORY.length + 1)
  else if (value.startsWith(SKETCH_RESOURCE_DIRECTORY)) value = value.slice(SKETCH_RESOURCE_DIRECTORY.length)
  return normalizeSketchResourceName(value)
}
