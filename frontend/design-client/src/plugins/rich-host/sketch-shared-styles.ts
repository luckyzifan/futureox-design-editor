import type { AutomationExtension } from '../../automation'
import type { DesignDocument, Paint } from '../../model'
import { editableAsset } from '../../sketch-assets'
import { applySketchLayerStyle } from '../../sketch-layer-style'
import { sketchLibraryRecords } from '../../sketch-library-registry'
import { applySketchTextStyle } from '../../sketch-text-style'
import { PluginApiError } from './errors'
import { toFigmaEffects, toFigmaFills } from './figma-paints'
import { shortText } from './value-guards'

/** Resolve the local shared style bound to a text or layer node. */
export function readSketchBoundStyle(document: DesignDocument, key: string) {
  const layer = Object.hasOwn(document.nodes, key) ? document.nodes[key] : undefined
  if (!layer) return null
  const text = layer.kind === 'text'
  const id = layer.styleRefs?.[text ? 'textStyle' : 'fills']
  const styles = document.designSystem?.styles
  const style = id && styles && Object.hasOwn(styles, id) ? styles[id] : undefined
  if (!id || !style || style.kind !== (text ? 'text' : 'paint')) return null
  return { id, name: style.name, styleType: text ? 'Text' : 'Layer' }
}

function requireLocalSharedStyle(document: DesignDocument, category: 'text' | 'layer', raw: string) {
  const style = editableAsset(document, category, raw)
  if (!style || !('value' in style) || style.kind !== (category === 'text' ? 'text' : 'paint'))
    throw new PluginApiError('invalid_value', `sharedStyleId must reference a local ${category} style`)
  return style
}

/** Validate a Sketch sharedStyleId assignment against the local document. */
export function parseSketchSharedStyleWrite(document: DesignDocument, key: unknown, raw: unknown) {
  const id = shortText(key, 'id', 80)
  const layer = Object.hasOwn(document.nodes, id) ? document.nodes[id] : undefined
  if (!layer) throw new PluginApiError('not_found', 'Layer does not exist')
  const text = layer.kind === 'text'
  const field = text ? 'textStyle' : 'fills' as const
  if (raw === null) return { id, field, styleId: null }
  if (typeof raw !== 'string' || !raw || raw.length > 128 || /[\u0000-\u001f]/.test(raw))
    throw new PluginApiError('invalid_value', 'sharedStyleId must be a local shared style id or null')
  requireLocalSharedStyle(document, text ? 'text' : 'layer', raw)
  return { id, field, styleId: raw }
}

/** Bind, replace, or detach a local shared style as one authored mutation. */
export const sketchSharedStyleExtension: AutomationExtension = {
  name: 'plugin.sketch.sharedStyle',
  description: 'Bind, replace, or detach a local Sketch shared style while preserving detached layer appearance.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      styleId: { type: ['string', 'null'], minLength: 1, maxLength: 128 },
    },
    required: ['id', 'styleId'],
    additionalProperties: false,
  },
  execute(document: DesignDocument, params: Record<string, unknown>) {
    const id = shortText(params.id, 'id', 80)
    const layer = document.nodes[id]
    if (!layer) throw new PluginApiError('not_found', 'Layer does not exist')
    const text = layer.kind === 'text'
    if (params.styleId === null) {
      const field = text ? 'textStyle' : 'fills'
      if (layer.styleRefs) {
        delete layer.styleRefs[field]
        if (!Object.keys(layer.styleRefs).length) delete layer.styleRefs
      }
      if (text) delete layer.sketchTextStyleOverridden
      else delete layer.sketchLayerStyleOverridden
      return { id, styleId: null }
    }
    const target = parseSketchSharedStyleWrite(document, id, params.styleId)
    if (!target.styleId) throw new PluginApiError('invalid_value', 'sharedStyleId must be a local shared style id or null')
    const style = requireLocalSharedStyle(document, text ? 'text' : 'layer', target.styleId)
    if (text) applySketchTextStyle(document, layer, target.styleId, style)
    else applySketchLayerStyle(layer, target.styleId, style, document)
    return { id, styleId: target.styleId }
  },
}

/**
 * Read-only bridge for local Sketch document shared styles. External library
 * traversal is rejected with a structured error instead of returning partial
 * or silently empty style lists.
 */
export function readSketchSharedStyles(document: DesignDocument) {
  const system = document.designSystem
  const containers = system?.sketchContainers
  const foreign = containers?.foreignTextStyles
  const installed = containers?.sketchInstalledStyles
  if (Object.keys(system?.libraries ?? {}).length ||
      (foreign !== undefined && (!Array.isArray(foreign) || foreign.length)) ||
      (installed && typeof installed === 'object' && Object.keys(installed).length) ||
      Object.keys(system?.styles ?? {}).some(id => id.includes('/')) ||
      sketchLibraryRecords().some(record => record.enabled)) {
    throw new PluginApiError('unsupported_api', 'Sketch shared style traversal with external libraries is not supported')
  }
  const layerStyles: Record<string, unknown>[] = []
  const textStyles: Record<string, unknown>[] = []
  const nodes = Object.values(document.nodes ?? {})
  for (const [id, style] of Object.entries(system?.styles ?? {})) {
    if (style.kind === 'text') {
      const value = style.value && typeof style.value === 'object' && !Array.isArray(style.value)
        ? style.value as Record<string, unknown> : {}
      textStyles.push({
        id, name: style.name, styleType: 'Text', value,
        layerIds: nodes.filter(node => node.styleRefs?.textStyle === id).map(node => node.id),
      })
      continue
    }
    const fills = Array.isArray(style.value) ? toFigmaFills(style.value as Paint[]) : []
    const borders = (style.strokes ?? []).map(stroke => ({
      ...toFigmaFills([stroke.paint])[0],
      thickness: stroke.width,
      enabled: stroke.visible !== false,
    }))
    layerStyles.push({
      id, name: style.name, styleType: 'Layer',
      fills, borders,
      effects: toFigmaEffects(style.effects ?? []),
      kind: style.kind,
      layerIds: nodes.filter(node => Object.values(node.styleRefs ?? {}).includes(id)).map(node => node.id),
    })
  }
  return { layerStyles, textStyles }
}
