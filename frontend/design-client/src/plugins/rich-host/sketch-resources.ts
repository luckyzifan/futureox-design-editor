import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'

export const SKETCH_RESOURCE_DIRECTORY = 'Contents/Resources/'
export const SKETCH_RESOURCE_TOKEN_PREFIX = 'sketch-bundle-resource:'
export const MAX_SKETCH_DEBUG_SOURCE_MAPS = 32
export const MAX_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES = 2 * 1024 * 1024
export const MAX_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES = 4 * 1024 * 1024

export type SketchDebugSourceMapStats = { count: number; bytes: number }

const bundleManifest = 'Contents/Sketch/manifest.json'
const maxResourceNameChars = 512

export function isSketchDebugSourceMapCandidate(name: string, size: number, stats: SketchDebugSourceMapStats): boolean {
  return (
    name.toLowerCase().endsWith('.js.map') &&
    Number.isSafeInteger(size) &&
    size > 0 &&
    size <= MAX_SKETCH_DEBUG_SOURCE_MAP_FILE_BYTES &&
    stats.count < MAX_SKETCH_DEBUG_SOURCE_MAPS &&
    stats.bytes + size <= MAX_SKETCH_DEBUG_SOURCE_MAP_TOTAL_BYTES
  )
}

/** Verify and account for a bundled JavaScript v3 source-map debug artifact
 * under Contents/Resources/ so non-runtime debug maps do not consume the 2 MiB
 * runtime resource budget while keeping outer archive, path, image, and runtime
 * budgets strictly enforced (#5101). */
export function consumeSketchDebugSourceMap(
  name: string,
  data: Uint8Array,
  stats: SketchDebugSourceMapStats,
): boolean {
  if (!isSketchDebugSourceMapCandidate(name, data.byteLength, stats)) return false
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as Record<string, unknown>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.version !== 3 ||
      !Array.isArray(parsed.sources) ||
      typeof parsed.mappings !== 'string'
    ) {
      return false
    }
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
