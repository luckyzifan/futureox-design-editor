import type { AutomationExtension } from '../../automation'
import { allParents } from '../../geometry'
import { assertUnlocked } from '../../commands/selection-command'
import {
  exportSuffixHasForbiddenCharacters,
  uid,
  type DesignDocument,
  type DesignNode,
  type ExportSetting,
} from '../../model'
import {
  clearSketchExportFormatFields,
  readLayerExportOptions,
  readSketchExportSize,
  setLayerExportOptions,
  setSketchExportSize,
  type LayerExportColorProfile,
  type LayerExportFormatOptions,
  type SketchExportSize,
} from '../../export-metadata'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import { PluginApiError } from './errors'
import { resourceLimits } from '../../resource-budget'
import { boolean, finite, record } from './value-guards'

export type FigmaExportConstraint =
  | { type: 'SCALE'; value: number }
  | { type: 'WIDTH'; value: number }
  | { type: 'HEIGHT'; value: number }

export type FigmaExportSetting =
  | {
    format: 'PNG' | 'JPG'
    suffix: string
    contentsOnly: boolean
    useAbsoluteBounds: boolean
    colorProfile: LayerExportColorProfile
    constraint: FigmaExportConstraint
  }
  | {
    format: 'SVG'
    suffix: string
    contentsOnly: boolean
    useAbsoluteBounds: boolean
    colorProfile: LayerExportColorProfile
    svgIdAttribute: boolean
    svgOutlineText: boolean
    svgSimplifyStroke: boolean
  }
  | {
    format: 'PDF'
    suffix: string
    contentsOnly: boolean
    useAbsoluteBounds: boolean
    colorProfile: LayerExportColorProfile
  }

export type ParsedFigmaExportRow = {
  format: 'png' | 'jpeg' | 'svg' | 'pdf-vector'
  scale: number
  suffix: string
  contentsOnly: boolean
  useAbsoluteBounds: boolean
  colorProfile?: LayerExportFormatOptions['colorProfile']
  svgIncludeId?: boolean
  svgOutlineText?: boolean
  svgSimplifyStroke?: boolean
  size?: SketchExportSize
}

/** Convert representable local layer export presets into Figma ExportSettings.
 * Local-only formats (webp, avif, tiff, heic, eps) are omitted rather than coerced. */
export function toFigmaExportSettings(doc: DesignDocument, node: DesignNode): FigmaExportSetting[] {
  const settings = node.exportSettings
  if (!Array.isArray(settings) || !settings.length) return []
  const out: FigmaExportSetting[] = []
  for (const [index, item] of settings.entries()) {
    if (!item || typeof item !== 'object') continue
    const suffix = typeof item.suffix === 'string' ? item.suffix : ''
    const options = readLayerExportOptions(doc, node, index)
    const common = {
      suffix,
      contentsOnly: options.contentsOnly,
      useAbsoluteBounds: options.useAbsoluteBounds,
      colorProfile: options.colorProfile,
    }
    if (item.format === 'png' || item.format === 'jpeg' || item.format === 'jpg') {
      const size = readSketchExportSize(doc, node, index)
      const constraint: FigmaExportConstraint = size.unit === 'w'
        ? { type: 'WIDTH', value: size.value }
        : size.unit === 'h'
          ? { type: 'HEIGHT', value: size.value }
          : { type: 'SCALE', value: typeof item.scale === 'number' && Number.isFinite(item.scale) && item.scale > 0 ? item.scale : 1 }
      out.push({
        format: item.format === 'png' ? 'PNG' : 'JPG',
        ...common,
        constraint,
      })
    } else if (item.format === 'svg') {
      out.push({
        format: 'SVG',
        ...common,
        svgIdAttribute: options.svgIncludeId,
        svgOutlineText: options.svgOutlineText,
        svgSimplifyStroke: options.svgSimplifyStroke,
      })
    } else if (item.format === 'pdf' || item.format === 'pdf-vector') {
      out.push({ format: 'PDF', ...common })
    }
  }
  return out
}

const COMMON_EXPORT_KEYS = new Set(['format', 'suffix', 'contentsOnly', 'useAbsoluteBounds', 'colorProfile'])
const RASTER_EXPORT_KEYS = new Set([...COMMON_EXPORT_KEYS, 'constraint'])
const SVG_EXPORT_KEYS = new Set([...COMMON_EXPORT_KEYS, 'svgIdAttribute', 'svgOutlineText', 'svgSimplifyStroke'])
const CONSTRAINT_KEYS = new Set(['type', 'value'])

export function parseFigmaExportSettings(value: unknown): ParsedFigmaExportRow[] {
  if (!Array.isArray(value)) throw new PluginApiError('invalid_value', 'exportSettings must be an array')
  if (value.length > resourceLimits().maxNodeExportSettings) throw new PluginApiError('invalid_value', `exportSettings supports at most ${resourceLimits().maxNodeExportSettings} items`)
  return value.map((raw, index) => {
    const item = record(raw, `exportSettings[${index}]`)
    const formatRaw = item.format === undefined ? 'PNG' : item.format
    if (typeof formatRaw !== 'string') {
      throw new PluginApiError('invalid_value', `exportSettings[${index}].format must be a string`)
    }
    const formatUpper = formatRaw.toUpperCase()
    const format: ParsedFigmaExportRow['format'] | null =
      formatUpper === 'PNG' ? 'png'
        : formatUpper === 'JPG' ? 'jpeg'
          : formatUpper === 'SVG' ? 'svg'
            : formatUpper === 'PDF' ? 'pdf-vector'
              : null
    if (!format) {
      throw new PluginApiError(
        'unsupported_api',
        `exportSettings format ${formatRaw} is not supported on this plugin host; PNG, JPG, SVG, and PDF are supported`,
      )
    }
    const allowedKeys = format === 'svg' ? SVG_EXPORT_KEYS : format === 'pdf-vector' ? COMMON_EXPORT_KEYS : RASTER_EXPORT_KEYS
    for (const key of Object.keys(item)) {
      if (item[key] === undefined) continue
      if (!allowedKeys.has(key)) {
        throw new PluginApiError('unsupported_api', `exportSettings[${index}].${key} is not supported for ${formatUpper}`)
      }
    }
    const suffix = item.suffix === undefined ? '' : item.suffix
    if (typeof suffix !== 'string' || suffix.length > 80 || exportSuffixHasForbiddenCharacters(suffix)) {
      throw new PluginApiError('invalid_value', `exportSettings[${index}].suffix is invalid`)
    }
    const contentsOnly = item.contentsOnly === undefined ? true : boolean(item.contentsOnly, `exportSettings[${index}].contentsOnly`)
    const useAbsoluteBounds = item.useAbsoluteBounds === undefined
      ? false
      : boolean(item.useAbsoluteBounds, `exportSettings[${index}].useAbsoluteBounds`)

    let colorProfile: LayerExportFormatOptions['colorProfile'] | undefined
    if (item.colorProfile !== undefined) {
      const cp = String(item.colorProfile)
      if (cp === 'DOCUMENT' || cp === 'SAME') colorProfile = 'DOCUMENT'
      else if (cp === 'SRGB' || cp === 'DISPLAY_P3') colorProfile = cp
      else throw new PluginApiError('unsupported_api', `exportSettings colorProfile ${cp} is not supported`)
    }

    let svgIncludeId: boolean | undefined
    let svgOutlineText: boolean | undefined
    let svgSimplifyStroke: boolean | undefined
    if (format === 'svg') {
      if (item.svgIdAttribute !== undefined) {
        svgIncludeId = boolean(item.svgIdAttribute, `exportSettings[${index}].svgIdAttribute`)
      }
      if (item.svgOutlineText !== undefined) {
        svgOutlineText = boolean(item.svgOutlineText, `exportSettings[${index}].svgOutlineText`)
      }
      if (item.svgSimplifyStroke !== undefined) {
        svgSimplifyStroke = boolean(item.svgSimplifyStroke, `exportSettings[${index}].svgSimplifyStroke`)
      }
    }

    let scale = 1
    let size: SketchExportSize | undefined
    if (item.constraint !== undefined) {
      if (format === 'svg' || format === 'pdf-vector') {
        throw new PluginApiError('unsupported_api', `exportSettings constraint is not supported for ${formatUpper}`)
      }
      const constraint = record(item.constraint, `exportSettings[${index}].constraint`)
      for (const key of Object.keys(constraint)) {
        if (constraint[key] === undefined) continue
        if (!CONSTRAINT_KEYS.has(key)) {
          throw new PluginApiError('unsupported_api', `exportSettings[${index}].constraint.${key} is not supported`)
        }
      }
      const cType = String(constraint.type)
      if (cType === 'SCALE') {
        scale = finite(constraint.value, `exportSettings[${index}].constraint.value`, 0.001, 128)
      } else if (cType === 'WIDTH' || cType === 'HEIGHT') {
        const px = finite(constraint.value, `exportSettings[${index}].constraint.value`, 1, 16384)
        if (!Number.isInteger(px)) {
          throw new PluginApiError('unsupported_api', `exportSettings ${cType} constraint requires an integer pixel size between 1 and 16384`)
        }
        scale = 0
        size = { unit: cType === 'WIDTH' ? 'w' : 'h', value: px }
      } else {
        throw new PluginApiError('unsupported_api', `exportSettings constraint type ${cType} is not supported`)
      }
    }

    return {
      format,
      scale,
      suffix,
      contentsOnly,
      useAbsoluteBounds,
      ...(colorProfile !== undefined ? { colorProfile } : {}),
      ...(svgIncludeId !== undefined ? { svgIncludeId } : {}),
      ...(svgOutlineText !== undefined ? { svgOutlineText } : {}),
      ...(svgSimplifyStroke !== undefined ? { svgSimplifyStroke } : {}),
      ...(size !== undefined ? { size } : {}),
    }
  })
}

export const figmaPluginExportSettingsExtension: AutomationExtension = {
  name: 'plugin.figma.setExportSettings',
  description: 'Replace representable Figma exportSettings presets on an authored layer atomically.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      rows: { type: 'array', maxItems: 16 },
    },
    required: ['id', 'rows'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>) {
    const id = String(params.id)
    const rows = params.rows as ParsedFigmaExportRow[]
    if (!Object.hasOwn(doc.nodes, id)) throw new PluginApiError('not_found', 'Node does not exist')
    const target = doc.nodes[id]
    if (!target) throw new PluginApiError('not_found', 'Node does not exist')
    if (target.instanceOrigin) {
      throw new PluginApiError('instance_structure', 'Cannot modify exportSettings on generated instance internals')
    }
    const parents = allParents(doc)
    const protectedReason = protectedNodeReason(doc, id, createProtectedNodeScope(doc, parents))
    if (protectedReason === 'library' || protectedReason === 'page') {
      throw new PluginApiError('protected_page', 'Cannot modify exportSettings on a protected or read-only library layer')
    }
    if (protectedReason === 'cycle') {
      throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
    }
    assertUnlocked(doc, id, parents)

    clearSketchExportFormatFields(doc, target)
    if (!rows.length) {
      delete target.exportSettings
      return { id, count: 0 }
    }

    const nextSettings: ExportSetting[] = rows.map(row => ({
      id: uid(),
      format: row.format,
      scale: row.size ? 1 : row.scale,
      suffix: row.suffix,
    }))
    target.exportSettings = nextSettings
    const needsSchema10 = rows.some(row => row.format !== 'png' && row.format !== 'svg')
    if (needsSchema10 && doc.schemaVersion < 10) doc.schemaVersion = 10
    else if (doc.schemaVersion < 8) doc.schemaVersion = 8

    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]
      if (row.size) setSketchExportSize(doc, target, index, row.size)
      setLayerExportOptions(doc, target, index, {
        contentsOnly: row.contentsOnly,
        useAbsoluteBounds: row.useAbsoluteBounds,
        ...(row.colorProfile !== undefined ? { colorProfile: row.colorProfile } : {}),
        ...(row.svgIncludeId !== undefined ? { svgIncludeId: row.svgIncludeId } : {}),
        ...(row.svgOutlineText !== undefined ? { svgOutlineText: row.svgOutlineText } : {}),
        ...(row.svgSimplifyStroke !== undefined ? { svgSimplifyStroke: row.svgSimplifyStroke } : {}),
      })
    }
    return { id, count: nextSettings.length }
  },
}
