import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'

export const SKETCH_RESOURCE_DIRECTORY = 'Contents/Resources/'
export const SKETCH_RESOURCE_TOKEN_PREFIX = 'sketch-bundle-resource:'
export const MAX_SKETCH_DEBUG_SOURCE_MAPS = 32
export const MAX_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES = 2 * 1024 * 1024
export const MAX_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES = 4 * 1024 * 1024
export const SKETCH_DEBUG_SOURCE_MAP_LIMIT_MESSAGE =
  `Sketch plugin debug source maps are limited to ${MAX_SKETCH_DEBUG_SOURCE_MAPS} files, 2 MiB each and 4 MiB total; ` +
  'Sketch plugin resources are limited to 32 images and 2 MiB total'

export type SketchDebugSourceMapStats = { count: number; bytes: number }

const bundleManifest = 'Contents/Sketch/manifest.json'
const maxResourceNameChars = 512

/** Debug webpack source maps are classified separately from runtime resources.
 * Bound the extension/file/total before reading any map bytes (#5101). */
export function assertSketchDebugSourceMapWithinBounds(
  name: string,
  size: number,
  stats: SketchDebugSourceMapStats,
): void {
  if (!name.toLowerCase().endsWith('.js.map')) return
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES ||
    stats.count >= MAX_SKETCH_DEBUG_SOURCE_MAPS ||
    stats.bytes + size > MAX_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES
  ) {
    throw new PluginApiError('plugin_limit', SKETCH_DEBUG_SOURCE_MAP_LIMIT_MESSAGE)
  }
}

/** Consume a verified JavaScript v3 source map under Contents/Resources so it
 * does not consume the runtime 2 MiB resource budget. Non-v3 or malformed
 * .js.map files fall back to ordinary runtime resource admission. */
export function consumeSketchDebugSourceMap(
  name: string,
  data: Uint8Array,
  stats: SketchDebugSourceMapStats,
): boolean {
  if (!name.toLowerCase().endsWith('.js.map')) return false
  if (
    !Number.isSafeInteger(data.byteLength) ||
    data.byteLength <= 0 ||
    data.byteLength > MAX_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES ||
    stats.count >= MAX_SKETCH_DEBUG_SOURCE_MAPS ||
    stats.bytes + data.byteLength > MAX_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES
  ) {
    throw new PluginApiError('plugin_limit', SKETCH_DEBUG_SOURCE_MAP_LIMIT_MESSAGE)
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^\uFEFF/, '')
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const record = parsed as Record<string, unknown>
    if (record.version !== 3 || typeof record.mappings !== 'string' || !Array.isArray(record.sources)) return false
  } catch {
    return false
  }
  stats.count += 1
  stats.bytes += data.byteLength
  return true
}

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

/** Bound raw bytes before reading any additional resource. The package loader
 * already enforces the same aggregate file/byte budget as plugin archives. */
export function admitSketchBundleResource(resources: Map<string, Uint8Array>, name: string, size: number) {
  if (resources.has(name)) throw new PluginApiError('invalid_plugin', 'Sketch plugin has duplicate bundled resource names')
  let used = 0, images = 0
  const image = /\.(?:png|jpe?g|webp|pdf)$/i
  for (const [key, data] of resources) {
    used += data.byteLength
    if (image.test(key)) images++
  }
  if (!Number.isSafeInteger(size) || size <= 0 || size > PLUGIN_LIMITS.imageBytes ||
      resources.size >= PLUGIN_LIMITS.zipEntries || (image.test(name) && images >= 32) ||
      used + size > 2 * 1024 * 1024) {
    throw new PluginApiError('plugin_limit',
      `Sketch plugin resources are limited to 32 images and 2 MiB total`)
  }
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
