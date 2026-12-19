import { PluginApiError } from './errors'

const bundleManifest = 'Contents/Sketch/manifest.json'
const maxResources = 32
const maxResourceBytes = 2 * 1024 * 1024

/** Accept only resources in the installed Sketch package's sibling directory. */
export function sketchBundleResourceName(manifestPath: string, filePath: string): string | null {
  if (!manifestPath.endsWith(bundleManifest)) return null
  const prefix = manifestPath.slice(0, -bundleManifest.length) + 'Contents/Resources/'
  if (!filePath.startsWith(prefix)) return null
  const name = filePath.slice(prefix.length)
  if (name.length > 160 || !/\.(?:png|jpe?g|webp|pdf)$/i.test(name) ||
      name.includes('\\') || name.includes(':') || /[\u0000-\u001f]/.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..')) return null
  return name
}

/** Bound the cumulative raw bytes before reading any additional resource. */
export function admitSketchBundleResource(resources: Map<string, Uint8Array>, name: string, size: number) {
  if (resources.has(name)) throw new PluginApiError('invalid_plugin', 'Sketch plugin has duplicate bundled resource names')
  const used = [...resources.values()].reduce((total, data) => total + data.byteLength, 0)
  if (!Number.isSafeInteger(size) || size <= 0 || resources.size >= maxResources || used + size > maxResourceBytes)
    throw new PluginApiError('plugin_limit', 'Sketch plugin resources are limited to 32 files and 2 MiB total')
}
