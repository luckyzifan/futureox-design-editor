import { parsePluginManifest, type PluginEditorType, type PluginManifest } from './rich-host/manifest'
import { isSketchPluginManifest, parseSketchManifest } from './rich-host/sketch-plugin'
import { isNativePluginManifest, parseNativePluginManifest } from './rich-host/native-plugin'
import { utf8ByteLength } from '../shared/encoding'
import {
  validateSketchCommandIndex, validateSketchManifestSubset, type SketchCommandIndex, type SketchManifestSubsetInfo,
} from '../../../design-desktop/src/sketch-manifest-admission.mjs'

export type DeclaredPlugin = {
  grant: string
  disabled?: true
  manifestText: string
  displayName: string
  id: string
  name: string
  editorType: PluginEditorType[]
  capabilities: string[]
  sketchFiles?: string[]
  sketchResources?: string[]
  sketchCommandIndex?: SketchCommandIndex
  sketchCommandSubset?: SketchManifestSubsetInfo
  sketchSelectionActionOnly?: true
  native?: true
  nativePlatforms?: string[]
  manifestPath?: string
}

const grantPattern = /^[0-9a-f-]{36}$/

/** Client-side acceptance cap aligned with desktop LOCAL_PLUGIN_ENABLE_LIMIT (64). */
export const LOCAL_PLUGIN_ACCEPT_LIMIT = 64

/** Editor types this host can enable. */
export const PLUGIN_HOST_EDITOR_TYPES: readonly PluginEditorType[] = ['figma', 'figjam', 'dev', 'slides', 'buzz']

export type PluginEcosystem = 'figma' | 'sketch' | 'native'

/** Host-owned layout ecosystem of a declared local plugin. Sketch manifests are
 * adapted to the rich host with editorType ['figma']; use their manifest shape
 * (and path) instead of that adapter field so the ecosystems never cross.
 * Native CLI plugins belong to the shared host-policy 'native' ecosystem. */
export function declaredPluginEcosystem(plugin: { manifestText?: unknown; manifestPath?: unknown; native?: unknown } | null | undefined): PluginEcosystem {
  if (!plugin || typeof plugin !== 'object') return 'figma'
  if (plugin.native === true) return 'native'
  const manifestPath = typeof plugin.manifestPath === 'string' ? plugin.manifestPath : ''
  if (manifestPath.replaceAll('\\', '/').endsWith('Contents/Sketch/manifest.json')) return 'sketch'
  if (typeof plugin.manifestText !== 'string') return 'figma'
  try {
    const raw = JSON.parse(plugin.manifestText)
    if (isNativePluginManifest(raw)) return 'native'
    return isSketchPluginManifest(raw, manifestPath) ? 'sketch' : 'figma'
  } catch {
    return 'figma'
  }
}

export function pluginEcosystemMatchesLayout(ecosystem: PluginEcosystem, uiMode: 'figma' | 'sketch'): boolean {
  return ecosystem === 'native' || ecosystem === uiMode
}

export function pluginMatchesLayout(plugin: { manifestText?: unknown; manifestPath?: unknown; native?: boolean } | null | undefined, uiMode: 'figma' | 'sketch'): boolean {
  // Native entries have passed the local package parser and belong to the
  // shared 'native' ecosystem. A layout change never grants native execution:
  // the host rechecks its execution policy.
  return pluginEcosystemMatchesLayout(declaredPluginEcosystem(plugin), uiMode)
}

function parseDeclaredPluginRecord(
  item: unknown,
  seen: Set<string>,
  wanted: readonly PluginEditorType[],
): DeclaredPlugin | null {
  if (!item || typeof item !== 'object') return null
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
  if (typeof grant !== 'string' || !grantPattern.test(grant) || seen.has(grant)) return null
  if (typeof manifestText !== 'string' || utf8ByteLength(manifestText) > 64 * 1024) return null
  let raw: unknown
  try { raw = JSON.parse(manifestText) } catch { return null }
  if (isNativePluginManifest(raw)) {
    let native: ReturnType<typeof parseNativePluginManifest>
    try { native = parseNativePluginManifest(raw) } catch { return null }
    if (!wanted.includes('figma') && !wanted.includes('dev')) return null
    seen.add(grant)
    return {
      grant,
      ...(record.disabled === true ? { disabled: true as const } : {}),
      id: native.id,
      name: native.name,
      displayName: native.name,
      manifestText,
      editorType: ['figma', 'dev'],
      capabilities: [],
      native: true,
      nativePlatforms: Object.keys(native.executables),
      ...(manifestPath ? { manifestPath } : {}),
    }
  }
  if (isSketchPluginManifest(raw, manifestPath)) {
    let sketch: ReturnType<typeof parseSketchManifest>
    try { sketch = parseSketchManifest(raw) } catch { return null }
    if (!wanted.includes('figma')) return null
    let sketchCommandIndex: SketchCommandIndex | undefined
    if (record.sketchCommandIndex !== undefined) {
      const validated = validateSketchCommandIndex(record.sketchCommandIndex)
      if (!validated.ok) return null
      sketchCommandIndex = validated.value
    }
    const sketchCommandSubset = record.sketchCommandSubset === undefined
      ? undefined : validateSketchManifestSubset(record.sketchCommandSubset) ?? undefined
    if (record.sketchCommandSubset !== undefined && !sketchCommandSubset) return null
    seen.add(grant)
    return {
      grant,
      ...(record.disabled === true ? { disabled: true as const } : {}),
      id: sketch.id,
      name: sketch.name,
      displayName: sketch.name,
      manifestText,
      editorType: ['figma'],
      capabilities: [],
      ...(sketch.selectionActionOnly ? { sketchSelectionActionOnly: true as const } : {}),
      ...(sketchFiles ? { sketchFiles } : {}),
      ...(sketchResources ? { sketchResources } : {}),
      ...(sketchCommandIndex ? { sketchCommandIndex } : {}),
      ...(sketchCommandSubset ? { sketchCommandSubset } : {}),
      ...(manifestPath ? { manifestPath } : {}),
    }
  }
  let manifest: PluginManifest
  try { manifest = parsePluginManifest(raw, { desktopFolder: true }) } catch { return null }
  if (!manifest.editorType.some(type => wanted.includes(type))) return null
  seen.add(grant)
  return {
    grant,
    ...(record.disabled === true ? { disabled: true as const } : {}),
    id: manifest.id,
    name: manifest.name,
    displayName: manifest.name,
    manifestText,
    editorType: manifest.editorType,
    capabilities: manifest.capabilities,
  }
}

/** Keep the plugins the desktop grants. Derive their names and identities from the manifest.
 * Pass one or more editor types to filter; omitted keeps design manifests only.
 * Editor-type filtering runs before enforcing LOCAL_PLUGIN_ACCEPT_LIMIT so plugins
 * for other surfaces never displace entries for the active layout. */
export function acceptedDeclaredPlugins(
  value: unknown,
  editorType: PluginEditorType | readonly PluginEditorType[] = 'figma',
): DeclaredPlugin[] {
  const wanted = typeof editorType === 'string' ? [editorType] : editorType
  if (!Array.isArray(value)) return []
  const plugins: DeclaredPlugin[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const parsed = parseDeclaredPluginRecord(item, seen, wanted)
    if (!parsed || parsed.disabled) continue
    plugins.push(parsed)
    if (plugins.length >= LOCAL_PLUGIN_ACCEPT_LIMIT) break
  }
  return plugins
}

/** Accept declared plugins for the plugin host panel while guaranteeing up to
 * LOCAL_PLUGIN_ACCEPT_LIMIT entries for the active editor layout before any
 * truncation, and preserving non-active surface declarations in scan order. */
export function acceptedDeclaredPluginsForHost(
  value: unknown,
  activeEditorType: PluginEditorType,
): DeclaredPlugin[] {
  if (!Array.isArray(value)) return []
  const plugins: DeclaredPlugin[] = []
  const seen = new Set<string>()
  let activeCount = 0
  let inactiveCount = 0
  for (const item of value) {
    if (activeCount >= LOCAL_PLUGIN_ACCEPT_LIMIT && inactiveCount >= LOCAL_PLUGIN_ACCEPT_LIMIT) break
    const parsed = parseDeclaredPluginRecord(item, seen, PLUGIN_HOST_EDITOR_TYPES)
    if (!parsed) continue
    if (parsed.editorType.includes(activeEditorType)) {
      if (activeCount >= LOCAL_PLUGIN_ACCEPT_LIMIT) continue
      activeCount += 1
      plugins.push(parsed)
    } else {
      if (inactiveCount >= LOCAL_PLUGIN_ACCEPT_LIMIT) continue
      inactiveCount += 1
      plugins.push(parsed)
    }
  }
  return plugins
}

/** The host editor type models the plugin API, not the editor's paper layout. */
export function declaredPluginMatchesLayout(plugin: DeclaredPlugin, layout: 'figma' | 'sketch'): boolean {
  return pluginEcosystemMatchesLayout(declaredPluginEcosystem(plugin), layout)
}
