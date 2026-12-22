import { parsePluginManifest, type PluginEditorType, type PluginManifest } from './rich-host/manifest'
import { isSketchPluginManifest, parseSketchManifest } from './rich-host/sketch-plugin'
import { isNativePluginManifest, parseNativePluginManifest } from './rich-host/native-plugin'
import { utf8ByteLength } from '../shared/encoding'

export type DeclaredPlugin = {
  grant: string
  manifestText: string
  displayName: string
  id: string
  name: string
  editorType: PluginEditorType[]
  capabilities: string[]
  sketchFiles?: string[]
  sketchResources?: string[]
  native?: true
  nativePlatforms?: string[]
  manifestPath?: string
}

// Match the desktop LOCAL_PLUGIN_ENABLE_LIMIT; the real grant integration test
// checks the two limits together so the renderer cannot silently lose packages.
const MAX_DECLARED_PLUGINS = 64
const grantPattern = /^[0-9a-f-]{36}$/

/** Editor types this host can enable. */
export const PLUGIN_HOST_EDITOR_TYPES: readonly PluginEditorType[] = ['figma', 'figjam', 'dev', 'slides', 'buzz']

/** Keep the plugins the desktop grants. Derive their names and identities from the manifest.
 * Pass one or more editor types to filter; omitted keeps design manifests only. */
export function acceptedDeclaredPlugins(
  value: unknown,
  editorType: PluginEditorType | readonly PluginEditorType[] = 'figma',
): DeclaredPlugin[] {
  const wanted = typeof editorType === 'string' ? [editorType] : editorType
  if (!Array.isArray(value)) return []
  const plugins: DeclaredPlugin[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (plugins.length >= MAX_DECLARED_PLUGINS) break
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const grant = record.grant
    const manifestText = record.manifestText
    const manifestPath = typeof record.manifestPath === 'string' ? record.manifestPath : ''
    const sketchFiles = Array.isArray(record.sketchFiles)
      ? record.sketchFiles.filter((file): file is string => typeof file === 'string')
      : undefined
    const sketchResources = Array.isArray(record.sketchResources)
      ? record.sketchResources.filter((file): file is string => typeof file === 'string')
      : undefined
    if (typeof grant !== 'string' || !grantPattern.test(grant) || seen.has(grant)) continue
    if (typeof manifestText !== 'string' || utf8ByteLength(manifestText) > 64 * 1024) continue
    let raw: unknown
    try { raw = JSON.parse(manifestText) } catch { continue }
    if (isNativePluginManifest(raw)) {
      let native: ReturnType<typeof parseNativePluginManifest>
      try { native = parseNativePluginManifest(raw) } catch { continue }
      if (!wanted.includes('figma') && !wanted.includes('dev')) continue
      seen.add(grant)
      plugins.push({
        grant,
        id: native.id,
        name: native.name,
        displayName: native.name,
        manifestText,
        editorType: ['figma', 'dev'],
        capabilities: [],
        native: true,
        nativePlatforms: Object.keys(native.executables),
        ...(manifestPath ? { manifestPath } : {}),
      })
      continue
    }
    if (isSketchPluginManifest(raw, manifestPath)) {
      let sketch: ReturnType<typeof parseSketchManifest>
      try { sketch = parseSketchManifest(raw) } catch { continue }
      if (!wanted.includes('figma')) continue
      seen.add(grant)
      plugins.push({
        grant,
        id: sketch.id,
        name: sketch.name,
        displayName: sketch.name,
        manifestText,
        editorType: ['figma'],
        capabilities: [],
        ...(sketchFiles ? { sketchFiles } : {}),
        ...(sketchResources ? { sketchResources } : {}),
        ...(manifestPath ? { manifestPath } : {}),
      })
      continue
    }
    let manifest: PluginManifest
    try { manifest = parsePluginManifest(raw, { desktopFolder: true }) } catch { continue }
    if (!manifest.editorType.some(type => wanted.includes(type))) continue
    seen.add(grant)
    plugins.push({
      grant,
      id: manifest.id,
      name: manifest.name,
      displayName: manifest.name,
      manifestText,
      editorType: manifest.editorType,
      capabilities: manifest.capabilities,
    })
  }
  return plugins
}
