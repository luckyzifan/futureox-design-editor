const SKETCH_BUNDLE_MANIFEST_PATH = 'Contents/Sketch/manifest.json'

export function isSketchBundleManifestPath(manifestPath: string): boolean {
  const normalized = manifestPath.replaceAll('\\', '/')
  return normalized === SKETCH_BUNDLE_MANIFEST_PATH || normalized.endsWith(`/${SKETCH_BUNDLE_MANIFEST_PATH}`)
}

/** Prefer one built Sketch bundle manifest over shallower source manifests.
 * Otherwise require one unique outermost manifest; ambiguity rejects. */
export function selectPluginManifestPath(paths: Iterable<string>): string | null {
  const manifests = [...paths]
    .filter(path => path === 'manifest.json' || path.endsWith('/manifest.json'))
    .sort((left, right) => left.split('/').length - right.split('/').length || left.localeCompare(right))
  if (!manifests.length) return null
  const builtSketch = manifests.filter(isSketchBundleManifestPath)
  if (builtSketch.length > 1) return null
  if (builtSketch.length === 1) return builtSketch[0]
  const depth = manifests[0].split('/').length
  const outermost = manifests.filter(path => path.split('/').length === depth)
  return outermost.length === 1 ? outermost[0] : null
}
