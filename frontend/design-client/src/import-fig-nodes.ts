import { figOverlayFrameSettings } from './fig-overlay-settings'
import type { ImportWarningSink } from './import-warnings'
import { emptySystem } from './design-system'
import { assembleFigPrototype } from './fig-prototype'
import type { ConnectorEndpoint, DesignDocument, DesignNode, Kind } from './model'

/** Kiwi node types with the same kernel kind as `fig.rs` `KNOWN_KINDS`.
 * Unknown names are rejected. Lossy stand-ins keep geometry and say so. */
const FIG_KINDS: Record<string, Kind> = {
  FRAME: 'frame',
  GROUP: 'group',
  BOOLEAN_OPERATION: 'vector',
  VECTOR: 'vector',
  BRUSH: 'vector',
  LINE: 'line',
  ELLIPSE: 'ellipse',
  RECTANGLE: 'rectangle',
  ROUNDED_RECTANGLE: 'rectangle',
  REGULAR_POLYGON: 'polygon',
  STAR: 'star',
  TEXT: 'text',
  SLICE: 'slice',
  SECTION: 'section',
  SYMBOL: 'frame',
  INSTANCE: 'frame',
  STICKY: 'frame',
  CODE_BLOCK: 'frame',
  CONNECTOR: 'vector',
  TABLE_CELL: 'text',
  SHAPE_WITH_TEXT: 'group',
  TABLE: 'frame',
  EMBED: 'frame',
  MEDIA: 'frame',
  GIF: 'frame',
  VIDEO: 'frame',
  HOTSPOT: 'frame',
  ANNOTATION: 'text',
  HIGHLIGHT: 'rectangle',
  WASHI_TAPE: 'rectangle',
  LIKE: 'ellipse',
  MARK: 'ellipse',
  STAMP: 'group',
  SHAPE_WITH_NODES: 'group',
  CODE_SANDBOX: 'frame',
  INTERACTIVE_CODE_LAYER: 'frame',
  COMPONENT_SET: 'frame',
  MINI_MAP: 'frame',
  TRANSFORM: 'group',
  TEXT_PATH: 'text',
  // Figma v106 ecosystem & newer node types (matching Rust KNOWN_KINDS).
  WIDGET: 'frame',
  SECTION_OVERLAY: 'frame',
  SLIDE: 'frame',
  SLIDE_ROW: 'frame',
  SLIDE_GRID: 'frame',
  INTERACTIVE_SLIDE_ELEMENT: 'frame',
  ASSISTED_LAYOUT: 'frame',
  MODULE: 'frame',
  RESPONSIVE_SET: 'frame',
  RESPONSIVE_NODE_SET: 'frame',
  WEBPAGE: 'frame',
  REPEATER: 'frame',
  CODE_COMPONENT: 'frame',
  CODE_INSTANCE: 'frame',
  CODE_FILE: 'frame',
  CODE_LAYER: 'frame',
  CODE_EMBED: 'frame',
  NATIVE_CODE_LAYER_INSTANCE: 'frame',
  MANAGED_STRING: 'text',
  CMS_RICH_TEXT: 'text',
  JSX: 'frame',
  EMBEDDED_PROTOTYPE: 'frame',
  REACT_FIBER: 'frame',
  KEYFRAME: 'frame',
  KEYFRAME_TRACK: 'frame',
  ANIMATION_PRESET_INSTANCE: 'frame',
  BINARY_FILE: 'frame',
  SPEC_BLOCK: 'frame',
  TOOL_INSTANCE: 'frame',
  CUSTOM_EFFECT_INSTANCE: 'frame',
  SLOT: 'frame',
  LINK_UNFURL: 'frame',
}
const LOSSY_STAND_IN = new Set([
  'EMBED', 'MEDIA', 'GIF', 'VIDEO', 'HOTSPOT', 'HIGHLIGHT', 'WASHI_TAPE', 'LIKE', 'MARK',
  'STAMP', 'SHAPE_WITH_NODES', 'CODE_SANDBOX', 'MINI_MAP', 'ANNOTATION',
  'WIDGET', 'SECTION_OVERLAY', 'SLIDE', 'SLIDE_ROW', 'SLIDE_GRID', 'INTERACTIVE_SLIDE_ELEMENT',
  'ASSISTED_LAYOUT', 'MODULE', 'RESPONSIVE_SET', 'RESPONSIVE_NODE_SET', 'WEBPAGE', 'REPEATER',
  'CODE_COMPONENT', 'CODE_INSTANCE', 'CODE_FILE', 'CODE_LAYER', 'CODE_EMBED',
  'NATIVE_CODE_LAYER_INSTANCE', 'MANAGED_STRING', 'CMS_RICH_TEXT', 'JSX', 'EMBEDDED_PROTOTYPE',
  'REACT_FIBER', 'KEYFRAME', 'KEYFRAME_TRACK', 'ANIMATION_PRESET_INSTANCE', 'BINARY_FILE',
  'SPEC_BLOCK', 'TOOL_INSTANCE', 'CUSTOM_EFFECT_INSTANCE', 'LINK_UNFURL',
])
const WHITEBOARD_SHAPES: Record<string, string> = {
  SQUARE: 'shape-whiteboard-square',
  ELLIPSE: 'shape-whiteboard-ellipse',
  DIAMOND: 'shape-whiteboard-diamond',
  TRIANGLE_UP: 'shape-whiteboard-triangle-up',
  TRIANGLE_DOWN: 'shape-whiteboard-triangle-down',
  ROUNDED_RECTANGLE: 'shape-whiteboard-rounded-rectangle',
  PARALLELOGRAM_RIGHT: 'shape-whiteboard-square',
  PARALLELOGRAM_LEFT: 'shape-whiteboard-square',
  ENG_DATABASE: 'shape-whiteboard-rounded-rectangle',
  ENG_QUEUE: 'shape-whiteboard-rounded-rectangle',
  ENG_FILE: 'shape-whiteboard-rounded-rectangle',
  ENG_FOLDER: 'shape-whiteboard-rounded-rectangle',
  TRAPEZOID: 'shape-whiteboard-square',
  PREDEFINED_PROCESS: 'shape-whiteboard-square',
  SHIELD: 'shape-whiteboard-rounded-rectangle',
  DOCUMENT_SINGLE: 'shape-whiteboard-rounded-rectangle',
  DOCUMENT_MULTIPLE: 'shape-whiteboard-rounded-rectangle',
  MANUAL_INPUT: 'shape-whiteboard-square',
  HEXAGON: 'shape-whiteboard-diamond',
  PENTAGON: 'shape-whiteboard-diamond',
  OCTAGON: 'shape-whiteboard-diamond',
  CHEVRON: 'shape-whiteboard-square',
  STAR: 'shape-whiteboard-diamond',
  PLUS: 'shape-whiteboard-square',
  MINDMAP_NODE: 'shape-whiteboard-rounded-rectangle',
  INTERNAL_STORAGE: 'shape-whiteboard-square',
  SUMMING_JUNCTION: 'shape-whiteboard-ellipse',
  OR: 'shape-whiteboard-ellipse',
  DELAY: 'shape-whiteboard-rounded-rectangle',
  DISPLAY: 'shape-whiteboard-rounded-rectangle',
  CONNECTOR_CIRCLE: 'shape-whiteboard-ellipse',
  DATABASE: 'shape-whiteboard-rounded-rectangle',
  SPEECH_BUBBLE: 'shape-whiteboard-rounded-rectangle',
  ARROW_LEFT: 'shape-whiteboard-square',
  ARROW_RIGHT: 'shape-whiteboard-square',
}
const EXACT_WHITEBOARD_SHAPES = new Set([
  'SQUARE', 'ELLIPSE', 'DIAMOND', 'TRIANGLE_UP', 'TRIANGLE_DOWN', 'ROUNDED_RECTANGLE',
])
const CODE_LANGUAGES: Record<string, string> = {
  JAVASCRIPT: 'javascript',
  TYPESCRIPT: 'typescript',
  JSON: 'json',
  PYTHON: 'python',
  RUST: 'rust',
  PLAINTEXT: 'plain',
}

export type FigReceipts = Map<string, Record<string, string>>

import { figCodeLayerFromRecord } from './code-layer'
export { figShaderEffect, figShaderEffects, figShaderFromRecord, figShaderPaint, isFigShaderEffectRecord } from './import-fig-shader'

const entryCount = (record: any, field: string) => {
  const entries = record?.[field]?.entries
  return Array.isArray(entries) ? entries.length : 0
}

const MAX_PRESERVED_PAYLOAD_CHARS = 32 * 1024

/** Store an untranslated source payload verbatim in inert node metadata, bounded per entry. */
export function figPreserveRaw(receipts: FigReceipts, id: string, key: string, value: unknown) {
  if (value === undefined || value === null) return
  try {
    const encoded = typeof value === 'string' ? value : JSON.stringify(value)
    if (!encoded || encoded.length > MAX_PRESERVED_PAYLOAD_CHARS) return
    const bindings = receipts.get(id) ?? {}
    bindings[key] = encoded
    receipts.set(id, bindings)
  } catch { /* non-serializable values are skipped */ }
}

/** Append one rust-compatible receipt. These move to inert node metadata, not variable bindings. */
export function isFigCodeLayerRecord(record: any): boolean {
  if (!record || typeof record !== 'object') return false
  return record.type === 'CODE_LAYER'
    || record.type === 'INTERACTIVE_CODE_LAYER'
    || record.codeLayer != null
    || record.codeLayerData != null
    || record.codeLayerSource != null
    || record.codeComponentData != null
    || record.codeFileId != null
}

/** A Code Layer can only execute on a local frame host; other FIG node types
 * keep the explicit unsupported diagnostic instead of failing validation. */
export function isFigFrameCodeLayerRecord(record: any): boolean {
  if (!isFigCodeLayerRecord(record)) return false
  const type = String(record?.type ?? '')
  const nativeGroup = type === 'FRAME' && record.resizeToFit === true && record.isStateGroup !== true &&
    (record.stackMode === undefined || record.stackMode === 'NONE')
  return !nativeGroup && FIG_KINDS[type] === 'frame'
}

export function isFigShaderPaint(paint: any): boolean {
  if (!paint || typeof paint !== 'object') return false
  return paint.type === 'SHADER'
    || paint.type === 'SHADER_FILL'
    || paint.shader != null
    || paint.shaderFill != null
    || paint.shaderCode != null
    || paint.shaderData != null
    || paint.shaderProgram != null
}

export function figNote(receipts: FigReceipts, id: string, message: string) {
  const bindings = receipts.get(id) ?? {}
  const notes: string[] = bindings.figUntranslated ? JSON.parse(bindings.figUntranslated) : []
  if (!notes.includes(message)) notes.push(message)
  bindings.figUntranslated = JSON.stringify(notes)
  receipts.set(id, bindings)
}

export function figNodeKind(record: any, warnings: ImportWarningSink): Kind {
  const type = String(record?.type ?? '')
  if (type === 'SHAPE_WITH_TEXT' && !Object.hasOwn(WHITEBOARD_SHAPES, String(record.shapeWithTextType))) {
    throw new Error(`FIG 节点类型 SHAPE_WITH_TEXT(shapeWithTextType=${record.shapeWithTextType ?? '?'}) 暂不支持；原文件未修改`)
  }
  if (type === 'TABLE') {
    const rows = entryCount(record, 'tableRowHeights')
    const columns = entryCount(record, 'tableColumnWidths')
    if (rows === 0 || columns === 0 || rows > 50 || columns > 30 || rows * columns > 600) {
      throw new Error(`FIG 节点类型 TABLE(${rows}x${columns} exceeds kernel budget) 暂不支持；原文件未修改`)
    }
  }
  const kind = FIG_KINDS[type]
  if (!kind) throw new Error(`FIG 节点类型 ${type} 暂不支持；原文件未修改`)
  if (LOSSY_STAND_IN.has(type)) warnings.add(`FIG 节点 ${type} 已按可编辑图层导入，其专用内容尚未执行`)
  return kind
}

function finitePoint(value: unknown, label: string) {
  const n = typeof value === 'number' ? value : 0
  if (!Number.isFinite(n) || Math.abs(n) > 1e7) throw new Error(`FIG 连接线${label}无效；原文件未修改`)
  return n
}

function connectorEndpoint(value: any, resolveId: (guid: any) => string | undefined, notes: string[]): ConnectorEndpoint {
  // A missing endpoint floats at the origin. A present endpoint with AUTO/NONE
  // still needs an anchor, so it degrades to center and records the substitution.
  if (!value) return { point: { x: 0, y: 0 } }
  const magnet = value.magnet ?? 'AUTO'
  const exact: Record<string, [number, number]> = {
    TOP: [0.5, 0],
    BOTTOM: [0.5, 1],
    LEFT: [0, 0.5],
    RIGHT: [1, 0.5],
    CENTER: [0.5, 0.5],
  }
  const known = exact[magnet]
  if (!known) notes.push(`connectorMagnet=${magnet}->center`)
  const anchor = known ?? [0.5, 0.5]
  const source = value.endpointNodeID
  const nodeId = source ? resolveId(source) : undefined
  if (source && !nodeId) throw new Error('FIG 连接线端点缺少目标图层；原文件未修改')
  return {
    point: { x: finitePoint(value.position?.x, '坐标'), y: finitePoint(value.position?.y, '坐标') },
    ...(nodeId ? { nodeId } : {}),
    anchor: { x: anchor[0], y: anchor[1] },
  }
}

/** Board, connector and table payloads. Checks match the native reader. */
export function applyFigFacet(
  node: DesignNode,
  record: any,
  resolveId: (guid: any) => string | undefined,
  receipts: FigReceipts,
  warnings: ImportWarningSink,
) {
  if (isFigCodeLayerRecord(record)) {
    const codeLayer = node.kind === 'frame' ? figCodeLayerFromRecord(record) : undefined
    if (codeLayer) node.codeLayer = codeLayer
    else figNote(receipts, node.id, 'unsupported_feature:figma_code_layer')
  }
  if (record.type === 'STICKY') node.board = { kind: 'sticky' }
  if (LOSSY_STAND_IN.has(record.type)) {
    figPreserveRaw(receipts, node.id, 'figSourceType', String(record.type))
    const rawExtras: Record<string, unknown> = {}
    for (const field of ['embedData', 'mediaData', 'linkPreviewData', 'stampData', 'washiTapeData', 'highlightData', 'codeSandboxData']) {
      if (record[field] !== undefined) rawExtras[field] = record[field]
    }
    if (Object.keys(rawExtras).length) figPreserveRaw(receipts, node.id, 'figRawPayload', rawExtras)
  }
  if (record.type === 'TRANSFORM' && Array.isArray(record.transformModifiers) && record.transformModifiers.length) {
    figPreserveRaw(receipts, node.id, 'figTransformModifiers', record.transformModifiers)
  }
  if (record.type === 'TEXT_PATH') {
    if (record.textPathStart !== undefined) figPreserveRaw(receipts, node.id, 'figTextPathStart', record.textPathStart)
    else if (node.textPath) figPreserveRaw(receipts, node.id, 'figTextPathStart', {})
    if (!node.textPath) figNote(receipts, node.id, 'TEXT_PATH imported as editable text')
  }
  if (record.pluginData !== undefined) figPreserveRaw(receipts, node.id, 'figPluginData', record.pluginData)
  if (record.sharedPluginData !== undefined) figPreserveRaw(receipts, node.id, 'figSharedPluginData', record.sharedPluginData)
  if (typeof record.description === 'string' && record.description) figPreserveRaw(receipts, node.id, 'figDescription', record.description)
  if (record.type === 'CODE_BLOCK') {
    const language = record.codeBlockLanguage
    const mapped = typeof language === 'string' ? CODE_LANGUAGES[language] : undefined
    if (typeof language === 'string' && !mapped) {
      figNote(receipts, node.id, `codeBlockLanguage=${language}`)
      warnings.add(`FIG 代码语言 ${language} 已按纯文本保留`)
    }
    node.board = { kind: 'code-block', ...(mapped ? { language: mapped } : {}) }
  }
  if (record.type === 'SHAPE_WITH_TEXT') {
    const shapeType = String(record.shapeWithTextType)
    node.board = { kind: WHITEBOARD_SHAPES[shapeType] }
    if (!EXACT_WHITEBOARD_SHAPES.has(shapeType)) {
      figPreserveRaw(receipts, node.id, 'figShapeWithTextType', shapeType)
    }
  }
  if (record.type === 'TABLE') {
    node.board = {
      kind: 'table',
      rows: entryCount(record, 'tableRowHeights'),
      columns: entryCount(record, 'tableColumnWidths'),
    }
    if (Array.isArray(record.tableMergedCells) && record.tableMergedCells.length) {
      figPreserveRaw(receipts, node.id, 'figTableMergedCells', record.tableMergedCells)
    }
  }
  if (record.type === 'CONNECTOR') {
    // Clear the generic default Chinese placeholder text from `node('vector', ...)`
    // and preserve the authored connector label when present.
    node.text = typeof record.textData?.characters === 'string' ? record.textData.characters : ''
    if (Array.isArray(record.connectorControlPoints) && record.connectorControlPoints.length) {
      figPreserveRaw(receipts, node.id, 'figConnectorControlPoints', record.connectorControlPoints)
      figNote(receipts, node.id, `connectorControlPoints=${record.connectorControlPoints.length}`)
    }
    const notes: string[] = []
    const style = record.connectorLineStyle
    let mapped: 'straight' | 'elbow' = 'straight'
    if (style === 'ELBOWED') mapped = 'elbow'
    else if (style === 'CURVED') {
      notes.push('connectorLineStyle=CURVED')
      warnings.add('FIG 曲线连接线已按直线连接保留')
    } else if (style !== undefined && style !== 'STRAIGHT') {
      notes.push(`connectorLineStyle=${style}`)
      warnings.add(`FIG 连接线样式 ${style} 已按直线保留`)
    }
    node.connector = {
      from: connectorEndpoint(record.connectorStart, resolveId, notes),
      to: connectorEndpoint(record.connectorEnd, resolveId, notes),
      style: mapped,
    }
    for (const message of notes) {
      figNote(receipts, node.id, message)
      if (message.startsWith('connectorMagnet=')) warnings.add(`FIG 连接线端点 ${message} 已按中心锚点近似`)
    }
  }
}

export function assertFigStructure(doc: DesignDocument) {
  for (const n of Object.values(doc.nodes)) {
    if (n.kind === 'slice' && (n.fills.length || n.strokes.length || n.effects.length || n.children.length || n.network || n.vectorGeometry || n.mask)) {
      throw new Error(`FIG 切片「${n.name}」包含绘制内容，暂不能无损导入；原文件未修改`)
    }
    if (n.connector && n.children.length) throw new Error(`FIG 连接线「${n.name}」不能包含子图层；原文件未修改`)
  }
}

/** Playable flows and interactions, with a receipt only for reactions that cannot run. */
export function importFigPrototype(records: Map<string, any>, ids: Map<string, string>, doc: DesignDocument, receipts: FigReceipts) {
  const imported = assembleFigPrototype(doc, records, ids)
  for (const receipt of imported.receipts) {
    const bindings = receipts.get(receipt.id) ?? {}
    bindings.prototypeFlow = receipt.prototypeFlow
    receipts.set(receipt.id, bindings)
  }
  for (const { id, settings } of imported.frameOverlays) {
    const bindings = receipts.get(id) ?? {}
    bindings[figOverlayFrameSettings] = settings
    receipts.set(id, bindings)
  }
  return imported
}

export function parkFigReceipts(doc: DesignDocument, receipts: FigReceipts) {
  if (!receipts.size) return
  const system = (doc.designSystem ??= emptySystem())
  const existing = (system.sketchContainers?.nodeMetadata ?? {}) as Record<string, { format?: 'fig'; bindings?: Record<string, string> }>
  const nodeMetadata: Record<string, { format: 'fig'; bindings: Record<string, string> }> = {}
  for (const [id, entry] of Object.entries(existing)) {
    nodeMetadata[id] = { ...entry, format: 'fig', bindings: { ...(entry.bindings ?? {}) } }
  }
  for (const [id, bindings] of receipts) {
    nodeMetadata[id] = { format: 'fig', bindings: { ...(nodeMetadata[id]?.bindings ?? {}), ...bindings } }
  }
  system.sketchContainers = { ...system.sketchContainers, nodeMetadata }
}
