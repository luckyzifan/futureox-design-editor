import { invalidPluginManifestJson, PluginApiError } from './errors'
import { imageContentId } from './images'
import { PLUGIN_LIMITS } from './limits'
import {
  missingPluginSource, parsePluginManifest, pluginBundleFromSources, pluginEntryFlavor,
  pluginEntrySourcePaths, pluginSourceUnsupported, pluginUiPaths, pluginUiSourcePaths, type PluginBundle,
} from './manifest'
import { buildSketchPluginBundle, isSketchBundleSourceFile, isSketchPluginManifest } from './sketch-plugin'
import {
  admitSketchBundleResource, assertSketchDebugSourceMapWithinBounds, consumeSketchDebugSourceMap,
  sketchBundleResourceName, type SketchDebugSourceMapStats,
} from './sketch-resources'
import {
  assertPluginUiDocument, chargePluginUiBudget, emptyPluginUiBudget,
  findLocalPluginUiAssetReferences, inlinePluginUiAssets,
} from './ui-assets'

export type PluginFile = {
  name: string
  webkitRelativePath?: string
  size: number
  text(): Promise<string>
  arrayBuffer?(): Promise<ArrayBuffer>
}

function relativePath(file: PluginFile): string {
  const path = file.webkitRelativePath || file.name
  return path.replaceAll('\\', '/')
}

type CompileTypeScript = (source: string) => Promise<string>

/** Read only the manifest, entry point, and declared UI files from a user-picked folder.
 * A missing built entry may resolve to a bounded TypeScript/JavaScript source sibling. */
export async function pluginBundleFromFiles(files: Iterable<PluginFile>, compile?: CompileTypeScript): Promise<PluginBundle> {
  const list = [...files].filter(file => {
    const path = relativePath(file)
    return !path.startsWith('__MACOSX/') && !path.split('/').some(part => part.startsWith('._'))
  })
  if (!list.length) throw new PluginApiError('invalid_plugin', 'Choose a plugin folder')
  if (list.length > 4096) throw new PluginApiError('invalid_plugin', 'A plugin folder can contain at most 4096 files')
  const manifests = list.filter(file => relativePath(file).split('/').pop() === 'manifest.json')
    .sort((a, b) => relativePath(a).split('/').length - relativePath(b).split('/').length || relativePath(a).localeCompare(relativePath(b)))
  const topDepth = manifests[0] && relativePath(manifests[0]).split('/').length
  const topManifests = manifests.filter(file => relativePath(file).split('/').length === topDepth)
  if (topManifests.length !== 1) throw new PluginApiError('invalid_manifest', 'The folder must contain one manifest.json')
  const manifestFile = topManifests[0]
  if (manifestFile.size > PLUGIN_LIMITS.manifestBytes)
    throw new PluginApiError('plugin_too_large', 'manifest.json is too large')
  const manifestRelPath = relativePath(manifestFile)
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse((await manifestFile.text()).replace(/^\uFEFF/, ''))
  } catch (error) {
    if (error instanceof PluginApiError) throw error
    throw invalidPluginManifestJson(manifestRelPath)
  }
  const root = manifestRelPath.slice(0, -'manifest.json'.length)
  if (isSketchPluginManifest(rawManifest, manifestRelPath)) {
    const sketchFiles = new Map<string, string>()
    const sketchResources = new Map<string, Uint8Array>()
    const debugMaps: SketchDebugSourceMapStats = { count: 0, bytes: 0 }
    const seenResources = new Set<string>()
    let remaining = PLUGIN_LIMITS.mainBytes
    for (const file of list) {
      const full = relativePath(file)
      const resource = sketchBundleResourceName(manifestRelPath, full)
      if (resource) {
        if (seenResources.has(resource)) {
          throw new PluginApiError('invalid_plugin', 'Sketch plugin has duplicate bundled resource names')
        }
        seenResources.add(resource)
        if (!file.arrayBuffer) throw new PluginApiError('invalid_plugin', 'Sketch plugin resource cannot be read')
        assertSketchDebugSourceMapWithinBounds(resource, file.size, debugMaps)
        if (resource.toLowerCase().endsWith('.js.map')) {
          const data = new Uint8Array(await file.arrayBuffer())
          if (data.byteLength !== file.size) throw new PluginApiError('invalid_plugin', 'Sketch resource size changed during admission')
          if (consumeSketchDebugSourceMap(resource, data, debugMaps)) continue
          admitSketchBundleResource(sketchResources, resource, data.byteLength)
          sketchResources.set(resource, data)
          continue
        }
        admitSketchBundleResource(sketchResources, resource, file.size)
        const data = new Uint8Array(await file.arrayBuffer())
        if (data.byteLength !== file.size) throw new PluginApiError('invalid_plugin', 'Sketch resource size changed during admission')
        sketchResources.set(resource, data)
        continue
      }
      if (!full.startsWith(root) || full === manifestRelPath) continue
      const rel = full.slice(root.length)
      if (!isSketchBundleSourceFile(rel)) continue
      if (file.size > remaining) throw new PluginApiError('plugin_too_large', `${rel} exceeds the remaining script budget`)
      remaining -= file.size
      sketchFiles.set(rel, await file.text())
    }
    const sketchBundle = buildSketchPluginBundle(rawManifest, sketchFiles, sketchResources)
    const fp = imageContentId(new TextEncoder().encode(
      [manifestRelPath,
        ...[...sketchFiles.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([k, v]) => [k, v]),
        ...[...sketchResources.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([k, v]) => [k, imageContentId(v)]),
      ].join('\0'),
    ))
    return { ...sketchBundle, sketchResources, storageScope: `folder:${fp}:${sketchBundle.manifest.id}` }
  }
  const manifest = parsePluginManifest(rawManifest)
  const read = async (path: string, limit: number, kind?: 'ui') => {
    const full = `${root}${path}`
    const file = list.find(item => relativePath(item) === full)
    if (!file) throw missingPluginSource(manifest, path)
    if (file.size > limit) {
      throw new PluginApiError(
        'plugin_too_large',
        kind === 'ui'
          ? `${path} is too large (${file.size} bytes; the local plugin UI panel limit is ${limit} bytes)`
          : `${path} is too large (${file.size} bytes; the limit is ${limit} bytes)`,
      )
    }
    return file.text()
  }
  const has = (path: string) => list.some(item => relativePath(item) === `${root}${path}`)
  const entryPath = has(manifest.main) ? manifest.main : pluginEntrySourcePaths(manifest.main).find(has)
  if (!entryPath) throw missingPluginSource(manifest, manifest.main)
  const flavor = pluginEntryFlavor(entryPath)
  if (flavor === 'tsx') throw pluginSourceUnsupported(entryPath, 'tsx')
  if (flavor === 'typescript' && !compile) throw pluginSourceUnsupported(entryPath, 'compiler')
  let main = await read(entryPath, flavor === 'javascript' ? PLUGIN_LIMITS.mainBytes : PLUGIN_LIMITS.typeSourceBytes)
  if (flavor === 'typescript') main = await compile!(main)
  const sources = new Map([[manifest.main, main]])
  const uiBudget = emptyPluginUiBudget()
  const readUi = async (uiPath: string) => {
    const full = `${root}${uiPath}`
    const file = list.find(item => relativePath(item) === full)
    if (!file) throw missingPluginSource(manifest, uiPath)
    if (file.size > PLUGIN_LIMITS.uiDocumentBytes) {
      throw new PluginApiError(
        'plugin_too_large',
        `${uiPath} is too large (${file.size} bytes; the local plugin UI document limit is ${PLUGIN_LIMITS.uiDocumentBytes} bytes)`,
      )
    }
    const kind = /\.m?js$/i.test(uiPath) ? 'script' : 'html'
    let html = (await file.text()).replace(/^\uFEFF/, '')
    if (html.includes('\0')) throw new PluginApiError('invalid_plugin', `${uiPath} must be text`)
    if (kind === 'html') {
      const references = findLocalPluginUiAssetReferences(html, uiPath)
      if (references.length) {
        const contents = new Map<string, string>()
        for (const reference of references) {
          if (contents.has(reference.assetPath)) continue
          const asset = list.find(item => relativePath(item) === `${root}${reference.assetPath}`)
          if (!asset) throw new PluginApiError('missing_source', `Missing plugin UI asset ${reference.assetPath}`)
          if (asset.size > PLUGIN_LIMITS.uiAssetBytes) {
            throw new PluginApiError(
              'plugin_too_large',
              `${reference.assetPath} local UI asset is too large (${asset.size} bytes; the local plugin UI asset limit is ${PLUGIN_LIMITS.uiAssetBytes} bytes)`,
            )
          }
          const assetText = (await asset.text()).replace(/^\uFEFF/, '')
          if (assetText.includes('\0')) throw new PluginApiError('invalid_plugin', `${reference.assetPath} must be text`)
          contents.set(reference.assetPath, assetText)
        }
        html = inlinePluginUiAssets(html, references, contents)
      }
    }
    const stats = assertPluginUiDocument(html, uiPath, kind)
    chargePluginUiBudget(uiBudget, stats)
    return html
  }
  for (const path of pluginUiPaths(manifest)) {
    const uiPath = pluginUiSourcePaths(path).find(has)
    if (!uiPath) throw missingPluginSource(manifest, path)
    sources.set(path, await readUi(uiPath))
  }
  const built = pluginBundleFromSources(manifest, sources)
  const fp = imageContentId(new TextEncoder().encode(
    [manifestRelPath, ...[...sources.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([k, v]) => [k, v])].join('\0'),
  ))
  return { ...built, storageScope: `folder:${fp}:${manifest.id}` }
}
