// Layout preflight and catalog namespace helpers for local plugin installs.
export const PLUGIN_INSTALL_LAYOUT_MESSAGE = 'This plugin is for another editor layout. Switch layouts before importing it; no plugin was installed.'
export const CATALOG_PLUGIN_FOLDER_PATTERN = /^catalog-(?:figma|sketch)-[0-9a-f]{16}$/

export function validateExpectedLayout(value) {
  if (value === undefined || value === null) return null
  if (value !== 'figma' && value !== 'sketch') throw new TypeError('Invalid plugin layout')
  return value
}

/** True when a non-native package belongs to another editor layout. */
export function isPluginLayoutMismatch(parsed, expectedLayout) {
  if (!expectedLayout || parsed?.native) return false
  return (parsed?.sketch ? 'sketch' : 'figma') !== expectedLayout
}
