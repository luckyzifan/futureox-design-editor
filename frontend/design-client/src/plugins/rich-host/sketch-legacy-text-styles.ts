import type { DesignDocument } from '../../model'
import { sketchLibraryRecords } from '../../sketch-library-registry'
import { PluginApiError } from './errors'

/** Read-only bridge for local legacy text styles. Remote/library traversal is
 * not implied by a local document's style records. */
export function readSketchLegacyTextStyles(document: DesignDocument) {
  const system = document.designSystem
  const containers = system?.sketchContainers
  const foreign = containers?.foreignTextStyles
  const installed = containers?.sketchInstalledStyles
  if (Object.keys(system?.libraries ?? {}).length ||
      (foreign !== undefined && (!Array.isArray(foreign) || foreign.length)) ||
      (installed && typeof installed === 'object' && Object.keys(installed).length) ||
      Object.entries(system?.styles ?? {}).some(([id, style]) => style.kind === 'text' && id.includes('/')) ||
      sketchLibraryRecords().some(record => record.enabled)) {
    throw new PluginApiError('unsupported_api', 'Legacy text style traversal with external libraries is not supported')
  }
  return Object.entries(system?.styles ?? {})
    .filter(([id, style]) => style.kind === 'text')
    .map(([id, style]) => ({ id, name: style.name }))
}

export function readSketchBoundTextStyle(document: DesignDocument, key: string) {
  const layer = Object.hasOwn(document.nodes, key) ? document.nodes[key] : undefined
  const id = layer?.kind === 'text' ? layer.styleRefs?.textStyle : undefined
  const styles = document.designSystem?.styles
  const style = id && styles && Object.hasOwn(styles, id) ? styles[id] : undefined
  if (!id || style?.kind !== 'text') return null
  return { id, name: style.name, styleType: 'Text' }
}
