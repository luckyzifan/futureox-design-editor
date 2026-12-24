/** Remember the last locally launched plugin/command for Run Last Plugin. */
import { interfacePreference } from '../interface-preference'

export type LastPluginLaunch = {
  grant?: string
  pluginId?: string
  command?: string
}

export type LastPluginLayout = 'figma' | 'sketch'

const STORAGE_KEY = 'futureox.last-plugin.v2'
const LEGACY_STORAGE_KEY = 'futureox.last-plugin.v1'
const GRANT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Plugin and command identifiers may contain spaces, '/', '@' and CJK text;
// reject only empty/oversized strings and control characters.
const PLUGIN_ID_PATTERN = /^[^\u0000-\u001f\u007f]{1,160}$/u
const COMMAND_PATTERN = /^[^\u0000-\u001f\u007f]{1,80}$/u
const LAYOUTS: readonly LastPluginLayout[] = ['figma', 'sketch']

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

function targetLayout(layout?: LastPluginLayout): LastPluginLayout {
  if (layout === 'figma' || layout === 'sketch') return layout
  return interfacePreference.getSnapshot().uiMode === 'sketch' ? 'sketch' : 'figma'
}

function readAll(): Partial<Record<LastPluginLayout, LastPluginLaunch>> {
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const record = parsed as Record<string, unknown>
    const entries: Partial<Record<LastPluginLayout, LastPluginLaunch>> = {}
    for (const layout of LAYOUTS) {
      const entry = validEntry(record[layout])
      if (entry) entries[layout] = entry
    }
    return entries
  } catch {
    return {}
  }
}

function writeAll(entries: Partial<Record<LastPluginLayout, LastPluginLaunch>>) {
  try { storage()?.setItem(STORAGE_KEY, JSON.stringify(entries)) } catch { return }
}

/** Remember a launch in its own layout so Figma and Sketch never share one
 * newest record. An explicit layout overrides the active layout preference. */
export function rememberLastPlugin(entry: LastPluginLaunch, layout?: LastPluginLayout): void {
  const valid = validEntry(entry)
  if (!valid) return
  const all = readAll()
  all[targetLayout(layout)] = valid
  writeAll(all)
}

export function lastPluginLaunch(layout?: LastPluginLayout): LastPluginLaunch | null {
  const all = readAll()
  return all[targetLayout(layout)] ?? null
}

export function clearLastPlugin(match?: { grant?: string; pluginId?: string }): void {
  try {
    if (!match) {
      storage()?.removeItem(STORAGE_KEY)
      storage()?.removeItem(LEGACY_STORAGE_KEY)
      return
    }
    const all = readAll()
    let changed = false
    for (const layout of LAYOUTS) {
      const entry = all[layout]
      if (entry && ((match.grant !== undefined && entry.grant === match.grant) ||
          (match.pluginId !== undefined && entry.pluginId === match.pluginId))) {
        delete all[layout]
        changed = true
      }
    }
    if (changed) writeAll(all)
  } catch {
    return
  }
}
