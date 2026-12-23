import type { DesignDocument } from '../../model'
import { PluginApiError } from './errors'
import type { AutomationOp } from './session-compiler'

function foreignTextStyle(document: DesignDocument, id: string) {
  if (id.includes('/')) return true
  const containers = document.designSystem?.sketchContainers as {
    foreignTextStyles?: unknown
    sketchInstalledStyles?: unknown
  } | undefined
  const foreign = containers?.foreignTextStyles
  if (Array.isArray(foreign) && foreign.some(row =>
    row && typeof row === 'object' && (row as { localSharedStyle?: { do_objectID?: unknown } }).localSharedStyle?.do_objectID === id))
    return true
  const installed = containers?.sketchInstalledStyles
  return !!installed && typeof installed === 'object' && !Array.isArray(installed) && Object.hasOwn(installed, id)
}

function requireLocalTextStyle(document: DesignDocument, id: string) {
  if (foreignTextStyle(document, id))
    throw new PluginApiError('unsupported_api', 'Sketch library shared text styles cannot be assigned')
  const styles = document.designSystem?.styles
  if (!styles || !Object.hasOwn(styles, id))
    throw new PluginApiError('not_found', 'Sketch text style does not exist')
  const style = styles[id]
  if (!style || style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value))
    throw new PluginApiError('invalid_value', 'Sketch sharedStyleId must reference a local text style')
  return style
}

/** Plan a local Sketch text-layer `sharedStyleId` write as document-system ops.
 * Cancellation (same id or clearing an unlinked layer) returns no ops so the
 * plugin transaction stays unchanged; incompatible or foreign targets throw. */
export function planSketchTextSharedStyleWrite(
  document: DesignDocument,
  nodeId: string,
  rawValue: unknown,
): AutomationOp[] {
  const node = Object.hasOwn(document.nodes, nodeId) ? document.nodes[nodeId] : undefined
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  let value: string | null
  if (rawValue === null || rawValue === undefined) value = null
  else if (typeof rawValue === 'string' && rawValue.trim() && rawValue.length <= 128 && !/[\u0000-\u001f\u007f]/.test(rawValue))
    value = rawValue
  else throw new PluginApiError('invalid_value', 'Sketch sharedStyleId must be a local style id or null')
  if (node.kind !== 'text') {
    if (value === null) return []
    throw new PluginApiError('invalid_kind', 'Sketch sharedStyleId is only available on text layers')
  }
  const current = node.styleRefs?.textStyle
  if (value === null) {
    if (!current) return []
    requireLocalTextStyle(document, current)
    return [{ method: 'style.unapply', params: { nodeId, field: 'textStyle' } }]
  }
  requireLocalTextStyle(document, value)
  if (current === value) return []
  return [{ method: 'style.apply', params: { nodeId, field: 'textStyle', styleId: value } }]
}
