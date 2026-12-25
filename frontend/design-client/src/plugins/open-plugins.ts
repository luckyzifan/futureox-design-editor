/** Canvas and the file menu open the existing plugin panel. No new host. */
export const OPEN_PLUGINS_EVENT = 'futureox-open-plugins'

export type PluginDevAction = 'import-plugin' | 'hot-reload' | 'toggle-console'

const grantPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function pluginLaunchGrant(value: unknown): string | undefined {
  return typeof value === 'string' && grantPattern.test(value) ? value : undefined
}

export function pluginDevAction(value: unknown): PluginDevAction | undefined {
  return value === 'import-plugin' || value === 'hot-reload' || value === 'toggle-console' ? value : undefined
}

/** Parse one `plugin-launch:<grant>[|<encoded command>]` native menu command. */
export function parsePluginLaunchCommand(name: unknown): { grant: string; command?: string } | null {
  if (typeof name !== 'string' || !name.startsWith('plugin-launch:')) return null
  const payload = name.slice('plugin-launch:'.length)
  const separator = payload.indexOf('|')
  const grant = pluginLaunchGrant(separator < 0 ? payload : payload.slice(0, separator))
  if (!grant) return null
  if (separator < 0) return { grant }
  try {
    const decoded = decodeURIComponent(payload.slice(separator + 1))
    if (!decoded || decoded.length > 80 || /[\u0000-\u001f\u007f]/.test(decoded)) return null
    return { grant, command: decoded }
  } catch { return null }
}

export function requestOpenPlugins(grant?: string, commandOrDevAction?: string) {
  if (typeof window === 'undefined') return
  const accepted = pluginLaunchGrant(grant)
  const action = pluginDevAction(commandOrDevAction)
  const commandId = !action && typeof commandOrDevAction === 'string' && commandOrDevAction.length > 0 && commandOrDevAction.length <= 80 && !/[\u0000-\u001f\u007f]/.test(commandOrDevAction) ? commandOrDevAction : undefined
  window.dispatchEvent(new window.CustomEvent(OPEN_PLUGINS_EVENT, {
    detail: {
      ...(accepted ? { grant: accepted, ...(commandId ? { command: commandId } : {}) } : {}),
      ...(action ? { devAction: action } : {}),
    },
  }))
}

export function requestOpenWidgetCatalog() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new window.CustomEvent(OPEN_PLUGINS_EVENT, { detail: { view: 'widgets' } }))
}
