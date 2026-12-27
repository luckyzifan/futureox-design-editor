import { localizedRuntimeError } from './runtime-error-i18n'

const ALLOWED_FIG_OBJECT_TYPES = new Set([
  'VECTOR',
  'BRUSH',
  'TEXT_PATH',
  'BOOLEAN_OPERATION',
  'LINE',
  'RECTANGLE',
  'ROUNDED_RECTANGLE',
  'ELLIPSE',
  'REGULAR_POLYGON',
  'STAR',
  'FRAME',
  'GROUP',
  'COMPONENT',
  'COMPONENT_SET',
  'INSTANCE',
  'TEXT',
  'CONNECTOR',
  'SHAPE_WITH_TEXT',
  'WASHI_TAPE',
  'SLICE',
  'SECTION',
])

const ALLOWED_FIELDS = new Set([
  'fillGeometry.commandsBlob',
  'vectorData.vectorNetworkBlob',
  'strokeGeometry.commandsBlob',
])

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function isNonfiniteFigCoordinateError(error: unknown): boolean {
  return errorText(error).includes('Nonfinite FIG coordinate')
}

function sanitizeObjectType(objectType: unknown): string {
  return typeof objectType === 'string' && ALLOWED_FIG_OBJECT_TYPES.has(objectType) ? objectType : 'UNKNOWN'
}

function sanitizeField(field: string): string {
  return ALLOWED_FIELDS.has(field) ? field : 'geometry'
}

function describeNonfiniteDetail(message: string): string {
  const kindMatch = /\((NaN|Infinity)\)/.exec(message)
  const valueKind = kindMatch ? kindMatch[1] : undefined
  let slot: string | undefined
  if (message.includes('vertex coordinate')) slot = '顶点坐标'
  else if (message.includes('edge tangent')) slot = '边切线控制点'
  else if (message.includes('move command')) slot = 'move 命令'
  else if (message.includes('line command')) slot = 'line 命令'
  else if (message.includes('quad command')) slot = 'quad 命令'
  else if (message.includes('cubic command')) slot = 'cubic 命令'
  if (slot && valueKind) return `（${slot}为 ${valueKind}）`
  if (valueKind) return `（坐标值为 ${valueKind}）`
  if (slot) return `（${slot}）`
  return ''
}

/**
 * Format a strictly content-free, diagnosable refusal for non-finite FIG
 * coordinates, stating only the FIG schema object type, source field,
 * coordinate detail, and actionable guidance. Never includes user layer names,
 * node IDs, file paths, or document payloads.
 */
export function formatNonfiniteFigCoordinateError(objectType: unknown, field: string, error: unknown): Error {
  const safeType = sanitizeObjectType(objectType)
  const safeField = sanitizeField(field)
  const detail = describeNonfiniteDetail(errorText(error))
  return localizedRuntimeError(
    `FIG 几何包含非有限坐标（Nonfinite FIG coordinate）：对象类型 ${safeType}，字段 ${safeField}${detail}。为保证几何安全已拒绝导入；请在 Figma 中检查零尺寸或损坏的矢量路径，将其拼合（Flatten）或重新导出为 .fig 后重试。`,
  )
}
