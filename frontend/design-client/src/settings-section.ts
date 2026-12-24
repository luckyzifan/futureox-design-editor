export type SettingsSection = 'input' | 'canvas' | 'layers' | 'libraries' | 'data' | 'plugins' | 'labs' | 'accessibility' | 'exports' | 'saving' | 'agent' | 'diagnostics'
const settingsSectionListeners = new Set<(section: SettingsSection) => void>()
export function requestSettingsSection(section: SettingsSection) {
  for (const listener of settingsSectionListeners) listener(section)
}
export function subscribeSettingsSection(listener: (section: SettingsSection) => void): () => void {
  settingsSectionListeners.add(listener)
  return () => { settingsSectionListeners.delete(listener) }
}
