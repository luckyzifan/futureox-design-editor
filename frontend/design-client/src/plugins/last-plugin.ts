/** Remember the last locally launched plugin/command for Sketch's Run Last Plugin. */
export type LastPluginLaunch = {
  grant?: string
  pluginId?: string
  command?: string
}

const STORAGE_KEY = 'futureox.last-plugin.v1'
const GRANT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PLUGIN_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,160}$/
const COMMAND_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}

function validEntry(value: unknown): LastPluginLaunch | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const grant = typeof record.grant === 'string' && GRANT_PATTERN.test(record.grant) ? record.grant : undefined
  const pluginId = typeof record.pluginId === 'string' && PLUGIN_ID_PATTERN.test(record.pluginId) ? record.pluginId : undefined
  const command = typeof record.command === 'string' && COMMAND_PATTERN.test(record.command) ? record.command : undefined
  if (!grant && !pluginId) return null
  return { ...(grant ? { grant } : {}), ...(pluginId ? { pluginId } : {}), ...(command ? { command } : {}) }
}

export function rememberLastPlugin(entry: LastPluginLaunch): void {
  const valid = validEntry(entry)
  if (!valid) return
  try { storage()?.setItem(STORAGE_KEY, JSON.stringify(valid)) } catch { return }
}

export function lastPluginLaunch(): LastPluginLaunch | null {
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    if (!raw) return null
    return validEntry(JSON.parse(raw))
  } catch {
    return null
  }
}

export function clearLastPlugin(): void {
  try { storage()?.removeItem(STORAGE_KEY) } catch { return }
}
