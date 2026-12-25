// Layout ecosystem classification for local plugin declarations.
// Sketch packages are adapted to the rich-host manifest internally, so their
// adapter `editorType: ['figma']` must never make them appear as Figma plugins.

function isSketchManifest(raw, manifestPath) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  if (String(manifestPath).replaceAll('\\', '/').endsWith('Contents/Sketch/manifest.json')) return true
  return (
    raw.api === undefined &&
    raw.main === undefined &&
    Array.isArray(raw.commands) &&
    raw.commands.some(command => !!command && typeof command === 'object' && typeof command.script === 'string')
  )
}

/** Host-owned ecosystem derived from a parsed declared manifest. */
export function parsedPluginEcosystem(parsed) {
  if (parsed?.native === true) return 'native'
  if (parsed?.sketch === true) return 'sketch'
  return 'figma'
}

/** Host-owned ecosystem of one declared local plugin. */
export function declaredPluginEcosystem(plugin) {
  if (!plugin || typeof plugin !== 'object') return 'figma'
  if (plugin.ecosystem === 'sketch' || plugin.ecosystem === 'figma' || plugin.ecosystem === 'native') return plugin.ecosystem
  if (plugin.pluginLayout === 'sketch' || plugin.pluginLayout === 'figma' || plugin.pluginLayout === 'native') return plugin.pluginLayout
  if (plugin.native === true) return 'native'
  const manifestPath = typeof plugin.manifestPath === 'string' ? plugin.manifestPath : ''
  if (manifestPath.replaceAll('\\', '/').endsWith('Contents/Sketch/manifest.json')) return 'sketch'
  if (plugin.sketchFiles !== undefined) return 'sketch'
  if (typeof plugin.manifestText !== 'string') return 'figma'
  try {
    const raw = JSON.parse(plugin.manifestText)
    if (isSketchManifest(raw, manifestPath)) return 'sketch'
    if (raw && typeof raw === 'object' && raw.schema === 'futureox.native-plugin@1') return 'native'
  } catch {
    return 'figma'
  }
  return 'figma'
}

export function pluginEcosystemForInterfaceMode(mode) {
  return mode === 'sketch' ? 'sketch' : 'figma'
}

/** Native plugins belong to the shared host-policy 'native' ecosystem and are
 * admitted in both layouts (subject to native-plugin-policy.json verification). */
export function pluginEcosystemMatchesLayout(ecosystem, mode) {
  return ecosystem === 'native' || ecosystem === pluginEcosystemForInterfaceMode(mode)
}

export function pluginIdentityKey(ecosystem, id) {
  return `${ecosystem}\0${id}`
}
