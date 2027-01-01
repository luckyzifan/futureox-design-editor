import { MAX_DOCUMENT_VARIABLE_MODES } from './resource-budget'
import type { DesignDocument, DesignNode, Effect, Paint, RulerGuide, Stroke, TextStyle } from './model'
import { defaultTextStyle } from './model'
import { applyFigTextLayout, figTextCase, hasFigAutomaticLineHeight, importFigTextExtras, parseFigFontStyle, topVisibleFigFillPaint } from './import-fig-text'
import { figLayoutGrids } from './import-fig-properties'
import { isFigCodeLayerRecord, isFigFrameCodeLayerRecord, isFigShaderEffectRecord, isFigShaderPaint } from './import-fig-nodes'
import { figCodeLayerFromRecord } from './code-layer'
import { figShaderFromRecord } from './import-fig-shader'
import type { UnsupportedFeatureDiagnostic } from './import-svg'
import { validVariableCode, validVariableDescription, type Variable } from './variable-editing'
import { validVariantAxisName, validVariantMap, validVariantValue } from './variant-names'
import { applyFigVariableCollectionRetention } from './import-fig-variable-retention'
import { syncSketchSwatchTables } from './sketch-swatch'
import { utf8ByteLength } from './shared/encoding'

type FigRecord = Record<string, any>
type Warnings = { add(message: string): unknown }

const STYLE_TYPES = new Set(['FILL', 'STROKE', 'TEXT', 'EFFECT', 'GRID', 'EXPORT'])

export function includeFigRecord(record: FigRecord | undefined, records?: Map<string, FigRecord>, guid?: (value: unknown) => string): boolean {
  if (!record) return false
  if (record.type === 'DOCUMENT') return false
  if (record.type === 'CANVAS') return true
  if (record.type === 'VARIABLE' || record.type === 'VARIABLE_SET' || record.type === 'VARIABLE_OVERRIDE' || record.type === 'CODE_LIBRARY') return false
  if (record.internalOnly === true) return false
  if (record.type === 'CODE_FILE' || record.type === 'BINARY_FILE' || record.type === 'KEYFRAME' || record.type === 'KEYFRAME_TRACK') {
    const parent = guid?.(record.parentIndex?.guid)
    if (parent && records?.get(parent)?.type === 'DOCUMENT') return false
  }
  // Style definitions parented to the document, or to nothing, are library entries.
  if (STYLE_TYPES.has(record.styleType)) {
    const parent = guid?.(record.parentIndex?.guid)
    const parentRecord = parent ? records?.get(parent) : undefined
    if (!parentRecord || parentRecord.type === 'DOCUMENT' || parentRecord.internalOnly === true || STYLE_TYPES.has(parentRecord.styleType)) return false
  }
  return true
}

export function figGuides(record: FigRecord, pageId: string) {
  if (record.guides === undefined) return undefined
  if (!Array.isArray(record.guides)) throw new Error('FIG 页面参考线必须是数组；原文件未修改')
  if (record.guides.length > 1000) throw new Error('FIG 页面参考线超过 1000 条；原文件未修改')
  return record.guides.map((guide: FigRecord, index: number): RulerGuide => {
    const axis = guide?.axis === 'X' || guide?.axis === 'x' ? 'x' : guide?.axis === 'Y' || guide?.axis === 'y' ? 'y' : ''
    const position = guide?.offset ?? guide?.position
    if (!axis || typeof position !== 'number' || !Number.isFinite(position) || Math.abs(position) > 1e7)
      throw new Error('FIG 页面参考线的方向或位置无效；原文件未修改')
    const id = `${pageId}:g:${index}`
    if (id.length > 128) throw new Error('FIG 参考线标识过长；原文件未修改')
    return { id, axis, position }
  })
}

function variantMap(name: string): Record<string, string> | undefined {
  if (!name.includes('=')) return undefined
  const map: Record<string, string> = {}
  for (const part of name.split(', ')) {
    const at = part.indexOf('=')
    if (at <= 0 || at === part.length - 1) return undefined
    const key = part.slice(0, at).trim(), value = part.slice(at + 1).trim()
    if (!validVariantAxisName(key) || !validVariantValue(value) || Object.hasOwn(map, key))
      return undefined
    map[key] = value
  }
  const count = Object.keys(map).length
  return count > 0 && count <= 16 ? map : undefined
}

function textStyleOf(record: FigRecord, warnings: Warnings) {
  const fontSize = typeof record.fontSize === 'number' && Number.isFinite(record.fontSize) && record.fontSize > 0
    ? Math.max(1, Math.min(4096, record.fontSize))
    : 16
  const paragraphSpacing = typeof record.paragraphSpacing === 'number' && Number.isFinite(record.paragraphSpacing) &&
    record.paragraphSpacing >= 0 && record.paragraphSpacing <= 10000
    ? record.paragraphSpacing
    : 0
  const paragraphIndent = typeof record.paragraphIndent === 'number' && Number.isFinite(record.paragraphIndent) &&
    record.paragraphIndent >= 0 && record.paragraphIndent <= 10000
    ? record.paragraphIndent
    : 0
  const style: TextStyle & { fontSize?: number } = {
    ...defaultTextStyle(),
    fontSize,
    wrap: record.textAutoResize !== 'WIDTH_AND_HEIGHT',
    paragraphSpacing,
    paragraphIndent,
    ...(Number.isFinite(record.listSpacing) && record.listSpacing >= 0 && record.listSpacing <= 10000
      ? { listSpacing: record.listSpacing } : {}),
    align: record.textAlignHorizontal === 'CENTER' ? 'center' as const
      : record.textAlignHorizontal === 'RIGHT' ? 'end' as const
        : record.textAlignHorizontal === 'JUSTIFIED' ? 'justify' as const
          : 'start' as const,
  }
  const parsedFont = parseFigFontStyle(typeof record.fontName?.style === 'string' ? record.fontName.style : undefined)
  if (parsedFont.weight) style.weight = parsedFont.weight
  if (parsedFont.italic) style.italic = true
  if (record.lineHeight?.units === 'PIXELS' && Number.isFinite(record.lineHeight.value)) {
    style.lineHeight = Math.max(0.1, Math.min(10, record.lineHeight.value / fontSize))
    if (record.lineHeight.value >= 0.1 && record.lineHeight.value <= 40960) {
      style.lineHeightPixels = record.lineHeight.value
    }
    style.lineBoxBaseline = 'figma-pixel-leading'
  }
  if (record.lineHeight?.units === 'PERCENT' && Number.isFinite(record.lineHeight.value)) {
    style.lineHeight = Math.max(0.1, Math.min(10, record.lineHeight.value / 100))
    if (hasFigAutomaticLineHeight(record, fontSize)) {
      style.lineHeightAuto = true
      style.lineBoxBaseline = 'figma-font-metrics'
    } else style.lineBoxBaseline = 'figma-pixel-leading'
  }
  if (record.lineHeight?.units === 'RAW' && Number.isFinite(record.lineHeight.value)) {
    style.lineHeight = Math.max(0.1, Math.min(10, record.lineHeight.value))
    style.lineBoxBaseline = 'figma-pixel-leading'
  }
  if (record.letterSpacing?.units === 'PIXELS' && typeof record.letterSpacing.value === 'number' && Number.isFinite(record.letterSpacing.value)) {
    style.letterSpacing = Math.max(-1000, Math.min(1000, record.letterSpacing.value))
  }
  if (record.letterSpacing?.units === 'PERCENT' && typeof record.letterSpacing.value === 'number' && Number.isFinite(record.letterSpacing.value)) {
    const scaled = record.letterSpacing.value * fontSize / 100
    if (Number.isFinite(scaled)) style.letterSpacing = Math.max(-1000, Math.min(1000, scaled))
  }
  const textCase = figTextCase(record.textCase)
  if (textCase && textCase !== 'original') style.textCase = textCase
  applyFigTextLayout(style, record, warnings)
  if (record?.hangingPunctuation === true) style.hangingPunctuation = true
  else if (record?.hangingPunctuation === false) style.hangingPunctuation = false
  if (record?.hangingList === true) style.hangingList = true
  else if (record?.hangingList === false) style.hangingList = false
  importFigTextExtras({ text: '', textStyle: style } as DesignNode, record, warnings)
  const lines = record?.textData?.lines
  if (Array.isArray(lines) && lines.length) {
    let hasRtl = false
    let hasExplicitLtr = false
    for (const line of lines) {
      const sourceDir = line?.sourceDirectionality
      const resolvedDir = line?.directionality
      const explicit = line?.directionalityIntent === 'EXPLICIT'
      if (resolvedDir === 'RTL' || sourceDir === 'RTL') hasRtl = true
      else if (sourceDir === 'LTR' || (resolvedDir === 'LTR' && explicit)) hasExplicitLtr = true
    }
    if (hasRtl) style.direction = 'rtl'
    else if (hasExplicitLtr) style.direction = 'ltr'
  }
  return style
}

function figStyleNameFromWeight(weight: number, italic: boolean): string {
  const rounded = Math.round(weight)
  const label = rounded <= 150 ? 'Thin'
    : rounded <= 250 ? 'ExtraLight'
      : rounded <= 350 ? 'Light'
        : rounded <= 450 ? 'Regular'
          : rounded <= 550 ? 'Medium'
            : rounded <= 650 ? 'SemiBold'
              : rounded <= 750 ? 'Bold'
                : rounded <= 850 ? 'ExtraBold'
                  : 'Black'
  if (!italic) return label
  return label === 'Regular' ? 'Italic' : `${label} Italic`
}

function validFigFontToken(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}

function figStyleFontDigest(record: FigRecord, family: string, style: string): string | undefined {
  const target = `${family}\0${style}`.toLowerCase()
  const entries = [
    ...(Array.isArray(record.derivedTextData?.fontMetaData) ? record.derivedTextData.fontMetaData : []),
    ...(Array.isArray(record.textData?.fontMetaData) ? record.textData.fontMetaData : []),
  ]
  for (const meta of entries) {
    const key = [meta?.key?.family, meta?.key?.style].filter(Boolean).join('\0').toLowerCase()
    if (key !== target) continue
    const bytes = meta?.fontDigest
    if (bytes instanceof Uint8Array && bytes.length === 20) {
      let hex = ''
      for (let i = 0; i < 20; i++) hex += bytes[i].toString(16).padStart(2, '0')
      return hex
    }
  }
  return undefined
}

function remember(notes: string[], note: string) {
  if (notes.length < 32 && !notes.includes(note)) notes.push(note)
}

function system(doc: DesignDocument) {
  doc.designSystem ??= { collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {} }
  doc.designSystem.sketchContainers ??= {}
  return doc.designSystem
}

export function applyFigDocumentSemantics(
  doc: DesignDocument,
  records: Map<string, FigRecord>,
  ids: Map<string, string>,
  guid: (value: unknown) => string,
  tools: {
    toPaint: (paint: FigRecord, note?: (message: string) => void) => Paint | undefined
    effectsOf: (record: FigRecord, note?: (message: string) => void) => Effect[]
    strokesOf: (record: FigRecord) => Stroke[]
    fallbackName: string
  },
  warnings: Warnings,
) {
  const notes: string[] = []
  doc.name = tools.fallbackName
  const internalPageIds = new Set<string>()
  let document: FigRecord | undefined
  let codeLayers = 0, shaderFills = 0
  for (const [key, record] of records) {
    if (!record) continue
    if (!document && record.type === 'DOCUMENT') document = record
    if (record.internalOnly === true) {
      const mapped = ids.get(key)
      if (mapped !== undefined) internalPageIds.add(mapped)
    }
    if (record.type === 'DOCUMENT' || record.type === 'CANVAS' || record.internalOnly === true) continue
    if (isFigCodeLayerRecord(record) && (!isFigFrameCodeLayerRecord(record) || !figCodeLayerFromRecord(record))) codeLayers += 1
    for (const field of ['fillPaints', 'strokePaints', 'backgroundPaints'] as const) {
      const paints = record[field]
      if (!Array.isArray(paints)) continue
      for (const paint of paints) if (isFigShaderPaint(paint) && !figShaderFromRecord(paint)) shaderFills += 1
    }
    if (Array.isArray(record.effects)) {
      for (const effect of record.effects) if (isFigShaderEffectRecord(effect) && !figShaderFromRecord(effect)) shaderFills += 1
    }
    if (Array.isArray(record.strokeData?.strokes)) {
      for (const strokeEntry of record.strokeData.strokes) {
        if (!Array.isArray(strokeEntry?.strokePaint)) continue
        for (const paint of strokeEntry.strokePaint) if (isFigShaderPaint(paint) && !figShaderFromRecord(paint)) shaderFills += 1
      }
    }
  }
  const internalPages = internalPageIds.size
    ? doc.pages.filter(page => internalPageIds.has(page.id)).map(page => page.id)
    : []
  const genericName = typeof document?.name === 'string' && /^(?:untitled|未命名(?:设计)?|document)$/i.test(document.name.trim())
  if (typeof document?.name === 'string' && !genericName && document.name.trim() && document.name.length <= 200)
    doc.name = document.name
  else if (typeof document?.name === 'string' && document.name.length > 200)
    remember(notes, `document name exceeds 200 UTF-16 code units and was kept as ${tools.fallbackName}`)

  const styles = system(doc).styles
  const keyToStyleId = new Map<string, string>()
  for (const [key, record] of records) {
    if (!STYLE_TYPES.has(record.styleType)) continue
    const id = ids.get(key)!
    const assetKey = typeof record.key === 'string' && record.key
      ? record.key
      : typeof record.sharedStyleMasterData?.styleKey === 'string'
        ? record.sharedStyleMasterData.styleKey
        : ''
    if (assetKey) keyToStyleId.set(assetKey, id)
    if (record.styleType === 'EXPORT') {
      remember(notes, `shared style ${record.name || id} (${record.styleType}) is retained as source metadata, not an executable style`)
      const retained = (system(doc).sketchContainers!.figRetainedStyles as FigRecord[] | undefined) ?? []
      retained.push({ id, name: record.name || '', styleType: record.styleType })
      system(doc).sketchContainers!.figRetainedStyles = retained
      continue
    }
    const name = typeof record.name === 'string' && record.name.trim() ? record.name : 'Style'
    if (name.length > 512) throw new Error(`FIG 共享样式 ${name.slice(0, 32)} 的名称过长；原文件未修改`)
    if (record.styleType === 'GRID') {
      const { grids } = figLayoutGrids(record.layoutGrids)
      styles[id] = { name, kind: 'grid', value: grids, ...(record.isPublishable === false ? { hiddenFromPublishing: true } : {}) }
      if (doc.schemaVersion < 4) doc.schemaVersion = 4
      continue
    }
    if (record.styleType === 'FILL') styles[id] = { name, kind: 'paint', value: (record.fillPaints || []).flatMap((p: FigRecord) => { const mapped = tools.toPaint(p, message => remember(notes, `shared style ${name}: ${message}`)); return mapped ? [mapped] : [] }) }
    else if (record.styleType === 'STROKE') styles[id] = { name, kind: 'paint', value: [], strokes: tools.strokesOf(record) }
    else if (record.styleType === 'EFFECT') {
      const notes: string[] = []
      styles[id] = { name, kind: 'effect', value: tools.effectsOf(record, message => { if (!notes.includes(message)) notes.push(message) }) }
      for (const message of notes) warnings.add(`FIG 共享样式 ${name}: ${message}`)
    }
    else styles[id] = { name, kind: 'text', value: textStyleOf(record, warnings) }
    if (record.isPublishable === false) styles[id].hiddenFromPublishing = true
    if (record.styleType === 'TEXT' && record.fontName && validFigFontToken(record.fontName.family)) {
      const sys = system(doc)
      const containers = sys.sketchContainers ?? (sys.sketchContainers = {})
      const styleFonts = (containers.figStyleFontFamilies ??= {}) as Record<string, string>
      const family = record.fontName.family
      styleFonts[id] = family
      const textVal = styles[id].value as TextStyle | undefined
      const weight = typeof textVal?.weight === 'number' && Number.isFinite(textVal.weight) ? textVal.weight : 400
      const italic = textVal?.italic === true
      const faceStyle = validFigFontToken(record.fontName.style)
        ? record.fontName.style
        : figStyleNameFromWeight(weight, italic)
      const postscript = validFigFontToken(record.fontName.postscript) ? record.fontName.postscript : ''
      const styleFaces = (containers.figStyleFontFaces ??= {}) as Record<string, {
        family: string
        style: string
        postscript: string
        weight: number
        italic: boolean
      }>
      styleFaces[id] = { family, style: faceStyle, postscript, weight, italic }
      const label = postscript || `${family} ${faceStyle}`
      if (utf8ByteLength(id) <= 256 && label.length > 0 && utf8ByteLength(label) <= 512) {
        const digest = figStyleFontDigest(record, family, faceStyle)
        const fontSources = sys.fontSources ?? (sys.fontSources = {})
        if (Object.hasOwn(fontSources, id) || Object.keys(fontSources).length < 20_000) {
          fontSources[id] = digest ? { style: label, digest } : { style: label }
        }
      }
    } else if (record.fontName?.family) {
      const sys = system(doc)
      const containers = sys.sketchContainers ?? (sys.sketchContainers = {})
      const styleFonts = (containers.figStyleFontFamilies ??= {}) as Record<string, string>
      styleFonts[id] = String(record.fontName.family)
    }
  }

  for (const [key, record] of records) {
    const node = doc.nodes[ids.get(key)!]
    if (!node) continue
    const resolveStyleRef = (legacy: string, modern: string): { id?: string; raw?: string } => {
      if (record[legacy] && typeof record[legacy] === 'object') {
        const g = guid(record[legacy])
        if (g && g !== '0:0' && !g.startsWith('4294967295:')) return { id: ids.get(g), raw: legacy }
      }
      const mod = record[modern]
      if (mod && typeof mod === 'object') {
        const assetKey = typeof mod.assetRef?.key === 'string' ? mod.assetRef.key : ''
        if (assetKey && keyToStyleId.has(assetKey)) return { id: keyToStyleId.get(assetKey), raw: modern }
        if (mod.guid && typeof mod.guid === 'object') {
          const g = guid(mod.guid)
          if (g && g !== '0:0' && !g.startsWith('4294967295:')) return { id: ids.get(g), raw: modern }
        }
      }
      return {}
    }
    const expectedStyleKind = (field: 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids') =>
      field === 'fills' || field === 'strokes' ? 'paint'
        : field === 'textStyle' ? 'text'
          : field === 'effects' ? 'effect'
            : 'grid'
    const use = (field: 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids', legacy: string, modern: string) => {
      const resolved = resolveStyleRef(legacy, modern)
      if (!resolved.raw) return
      const targetStyle = resolved.id && Object.hasOwn(styles, resolved.id) ? styles[resolved.id] : undefined
      if (resolved.id && targetStyle?.kind === expectedStyleKind(field)) node.styleRefs = { ...node.styleRefs, [field]: resolved.id }
      else warnings.add(`FIG ${node.name || node.id}: unresolved shared style ${resolved.raw}`)
    }
    use('fills', 'inheritFillStyleID', 'styleIdForFill')
    use('textStyle', 'inheritTextStyleID', 'styleIdForText')
    use('effects', 'inheritEffectStyleID', 'styleIdForEffect')
    if (record.inheritStrokeStyleID || record.styleIdForStrokeFill) {
      use('strokes', 'inheritStrokeStyleID', 'styleIdForStrokeFill')
    } else if (record.inheritFillStyleIDForStroke) {
      const strokeStyleId = ids.get(guid(record.inheritFillStyleIDForStroke))
      const strokeStyle = strokeStyleId && Object.hasOwn(styles, strokeStyleId) ? styles[strokeStyleId] : undefined
      if (strokeStyleId && strokeStyle?.kind === 'paint') {
        node.styleRefs = { ...node.styleRefs, strokes: strokeStyleId }
      } else {
        const metadata = (system(doc).sketchContainers!.nodeMetadata ??= {}) as FigRecord
        const receipt = (metadata[node.id] ??= { format: 'fig', bindings: {} })
        receipt.bindings.figInheritFillStyleIDForStroke = guid(record.inheritFillStyleIDForStroke)
      }
    }
    if (record.inheritGridStyleID || record.styleIdForGrid) {
      const resolvedGrid = resolveStyleRef('inheritGridStyleID', 'styleIdForGrid')
      if (resolvedGrid.id && styles[resolvedGrid.id]?.kind === 'grid') {
        node.styleRefs = { ...node.styleRefs, layoutGrids: resolvedGrid.id }
        if (doc.schemaVersion < 4) doc.schemaVersion = 4
      } else if (record.inheritGridStyleID) {
        const metadata = (system(doc).sketchContainers!.nodeMetadata ??= {}) as FigRecord
        const receipt = (metadata[node.id] ??= { format: 'fig', bindings: {} })
        receipt.bindings.figInheritGridStyleID = guid(record.inheritGridStyleID)
      }
    }
    if (record.boundVariables) {
      const metadata = (system(doc).sketchContainers!.nodeMetadata ??= {}) as FigRecord
      const receipt = (metadata[node.id] ??= { format: 'fig', bindings: {} })
      receipt.bindings.figBoundVariables = JSON.stringify(record.boundVariables)
      warnings.add(`FIG ${node.name || node.id}: variable bindings retained as source metadata, not executable`)
    }
    if (typeof record.componentKey === 'string' && record.componentKey) {
      const metadata = (system(doc).sketchContainers!.nodeMetadata ??= {}) as FigRecord
      const receipt = (metadata[node.id] ??= { format: 'fig', bindings: {} })
      receipt.bindings.figComponentKey = record.componentKey
    }
  }

  for (const [key, record] of records) {
    const node = doc.nodes[ids.get(key)!]
    if (!node || !(record.type === 'COMPONENT_SET' || record.isStateGroup === true)) continue
    if (!node.children.length) {
      delete node.component
      node.componentSet = true
      continue
    }
    const parsed: Array<[string, Record<string, string>]> = []
    let promoted = true
    for (const child of node.children) {
      const variant = doc.nodes[child]
      if (!variant?.component) { promoted = false; break }
      const existing = Object.keys(variant.component.variants).length ? variant.component.variants : undefined
      if (existing && !validVariantMap(existing)) {
        variant.component.variants = {}
        promoted = false
        break
      }
      const map = existing ?? variantMap(variant.name)
      if (!map || !validVariantMap(map)) { promoted = false; break }
      parsed.push([child, map])
    }
    const allAxesSet = new Set<string>()
    for (const [, map] of parsed) {
      for (const axis of Object.keys(map)) allAxesSet.add(axis)
    }
    const allAxes = [...allAxesSet].sort()
    const normalizedParsed = promoted && allAxes.length > 0 && allAxes.length <= 16
      ? parsed.map(([child, map]): [string, Record<string, string>] => {
        const filled = { ...map }
        for (const axis of allAxes) {
          if (!Object.hasOwn(filled, axis)) filled[axis] = 'Default'
        }
        return [child, filled]
      })
      : []
    const seen = new Set<string>()
    const unique = promoted && normalizedParsed.length === parsed.length && normalizedParsed.every(([, map]) => {
      const signature = JSON.stringify(allAxes.map(name => [name, map[name]]))
      const fresh = !seen.has(signature)
      seen.add(signature)
      return fresh
    })
    if (!unique) {
      remember(notes, `component set ${node.name} was kept as a frame; variant names must be unique Key=Value pairs on main components`)
      continue
    }
    for (const [child, map] of normalizedParsed) {
      doc.nodes[child].component!.variants = map
      const metadata = (system(doc).sketchContainers!.nodeMetadata ??= {}) as FigRecord
      const receipt = (metadata[child] ??= { format: 'fig', bindings: {} }) as {
        format?: string
        bindings?: Record<string, string>
      }
      receipt.bindings ??= {}
      receipt.bindings.figVariantOrder = JSON.stringify(Object.keys(map))
    }
    delete node.component
    node.componentSet = true
  }

  const diagnostics: UnsupportedFeatureDiagnostic[] = []
  if (codeLayers > 0) diagnostics.push({ code: 'unsupported_feature', feature: 'figma_code_layer', count: codeLayers })
  if (shaderFills > 0) diagnostics.push({ code: 'unsupported_feature', feature: 'figma_shader_fill', count: shaderFills })
  for (const diag of diagnostics) {
    if (diag.feature === 'figma_code_layer') {
      remember(notes, `unsupported_feature: figma_code_layer (${diag.count} layer(s) imported as non-executable placeholders; Figma Code Layers are not executed)`)
    } else if (diag.feature === 'figma_shader_fill') {
      remember(notes, `unsupported_feature: figma_shader_fill (${diag.count} paint(s) omitted; Figma Shader Fills are not executed or flattened to solid)`)
    }
  }

  const receipt: FigRecord = { source: 'figma', ...(document ? { documentId: guid(document.guid) } : {}), ...(internalPages.length ? { internalPages } : {}) }
  if (typeof document?.documentColorProfile === 'string') receipt.colorProfile = document.documentColorProfile
  else if (typeof document?.colorProfile === 'string') receipt.colorProfile = document.colorProfile
  if (diagnostics.length) receipt.diagnostics = diagnostics
  if (notes.length) receipt.notes = notes
  system(doc).sketchContainers!.figDocument = receipt
  for (const note of notes) warnings.add(`FIG document: ${note}`)
}

export function figReferenceGuid(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const record = value as FigRecord
  const guid = record.sessionID !== undefined ? record : record.guid
  return guid && guid.sessionID !== undefined ? `${guid.sessionID}:${guid.localID}` : ''
}

const guidText = (value: unknown): string => figReferenceGuid(value)

/** Mode order follows the file. At most the document limit of unique names become executable. */
export function figCollectionModes(record: FigRecord) {
  const modes: string[] = []
  const modeNames = new Map<string, string>()
  let duplicateNames = false
  let explicitDefault = ''
  for (const mode of record.variableSetModes || []) {
    const name = typeof mode?.name === 'string' && mode.name ? mode.name : 'Mode'
    const modeId = figReferenceGuid(mode?.id)
    if (modeId) modeNames.set(modeId, name)
    if (mode?.isDefault === true && !explicitDefault) explicitDefault = name
    if (modes.includes(name)) duplicateNames = true
    else modes.push(name)
  }
  if (!modes.length) modes.push('Default')
  const defaultId = figReferenceGuid(
    record.defaultModeID ?? record.defaultModeId ?? record.defaultMode ?? record.variableSetDefaultMode,
  )
  const defaultMode = modeNames.get(defaultId) || explicitDefault || modes[0]
  const truncated = modes.length > MAX_DOCUMENT_VARIABLE_MODES
  return {
    modes: truncated ? modes.slice(0, MAX_DOCUMENT_VARIABLE_MODES) : modes,
    modeNames,
    defaultMode: modes.includes(defaultMode) ? defaultMode : modes[0],
    truncated,
    duplicateNames,
  }
}

function variableColor(color: any, documentP3 = false): string | undefined {
  const channel = (key: string) => color?.[key]
  const [r, g, b] = ['r', 'g', 'b'].map(channel)
  if ([r, g, b].some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) return
  const a = typeof color?.a === 'number' && Number.isFinite(color.a) ? color.a : 1
  if (a < 0 || a > 1) return
  const declared = String(color?.colorSpace || color?.colorProfile || color?.space || '').toLowerCase()
  const p3 = documentP3 || declared === 'display-p3' || declared === 'display_p3'
  // A P3 channel value is not sRGB; keep the authored space instead of
  // hard-converting #ff0000 (pure P3 red clips to a different sRGB color).
  if (p3) return `color(display-p3 ${r} ${g} ${b} / ${a})`
  if (a === 1) return '#' + [r, g, b].map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')
  return `color(srgb ${r} ${g} ${b} / ${a})`
}

/** `nodeField` 42 is `NodeChange.textData` in the kiwi schemas shipped with
 * local `.fig` files (version 20 through 106). `MISSING` leaves that ordinal
 * as the only name of the text binding. */
export function figConsumptionFieldName(entry: FigRecord | undefined): string {
  const named = String(entry?.variableField || '')
  if (named && named !== 'MISSING') return named
  const nodeField = entry?.nodeField
  if (nodeField === 42 || nodeField === '42' || nodeField === 'TEXT_DATA') return 'TEXT_DATA'
  return named === 'MISSING' ? named : ''
}

function figStyleIdAtOffset(text: string, styleIds: readonly unknown[], start: number): number | undefined {
  if (!styleIds.length || !Number.isFinite(start)) return undefined
  const offset = Math.max(0, Math.min(text.length, Math.trunc(start)))
  let index = offset
  if (styleIds.length < text.length && /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text)) {
    index = 0
    for (let i = 0; i < offset; i++) {
      const code = text.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < offset) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) i++
      }
      index++
    }
  }
  if (index < 0 || index >= styleIds.length) return undefined
  const id = styleIds[index]
  return typeof id === 'number' && Number.isFinite(id) ? id : undefined
}

const VARIABLE_FIELDS: Record<string, string> = {
  WIDTH: 'width', HEIGHT: 'height', OPACITY: 'opacity', VISIBLE: 'visible',
  TEXT_DATA: 'text', CHARACTERS: 'text', FONT_SIZE: 'fontSize',
  STACK_SPACING: 'layout.gap', ITEM_SPACING: 'layout.gap', GRID_COLUMN_GAP: 'layout.gap',
  STACK_COUNTER_SPACING: 'layout.lineGap', GRID_ROW_GAP: 'layout.lineGap',
  STACK_PADDING_TOP: 'layout.padding.0', STACK_PADDING_RIGHT: 'layout.padding.1',
  STACK_PADDING_BOTTOM: 'layout.padding.2', STACK_PADDING_LEFT: 'layout.padding.3',
  LINE_HEIGHT: 'textStyle.lineHeight', LETTER_SPACING: 'textStyle.letterSpacing',
  PARAGRAPH_SPACING: 'textStyle.paragraphSpacing', PARAGRAPH_INDENT: 'textStyle.paragraphIndent',
  FONT_WEIGHT: 'textStyle.weight',
  FONT_FAMILY: 'textStyle.fontId',
  MIN_WIDTH: 'sizing.minWidth', MAX_WIDTH: 'sizing.maxWidth',
  MIN_HEIGHT: 'sizing.minHeight', MAX_HEIGHT: 'sizing.maxHeight',
  BORDER_TOP_WEIGHT: 'strokeWeights.0', BORDER_RIGHT_WEIGHT: 'strokeWeights.1',
  BORDER_BOTTOM_WEIGHT: 'strokeWeights.2', BORDER_LEFT_WEIGHT: 'strokeWeights.3',
}

function nodeVariablePaths(fieldName: string, node: DesignDocument['nodes'][string]): string[] | undefined {
  if (fieldName === 'STROKE_WEIGHT') {
    return node.strokes.length
      ? Array.from({ length: Math.min(node.strokes.length, 16) }, (_, index) => `strokes.${index}.width`)
      : undefined
  }
  const polygon = node.kind === 'polygon' || node.kind === 'star'
  const scalarCorner = polygon || (node.kind === 'ellipse' && node.arc != null)
  if (fieldName === 'CORNER_RADIUS') {
    return scalarCorner ? ['cornerRadius'] : ['radii.0', 'radii.1', 'radii.2', 'radii.3']
  }
  const corners: Record<string, string> = {
    RECTANGLE_TOP_LEFT_CORNER_RADIUS: 'radii.0',
    RECTANGLE_TOP_RIGHT_CORNER_RADIUS: 'radii.1',
    RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS: 'radii.2',
    RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS: 'radii.3',
  }
  if (corners[fieldName]) return scalarCorner ? undefined : [corners[fieldName]]
  return VARIABLE_FIELDS[fieldName] ? [VARIABLE_FIELDS[fieldName]] : undefined
}

export function figVariableKind(record: FigRecord): 'color' | 'number' | 'boolean' | 'string' | 'timing' | 'easing' {
  const resolved = String(record.variableResolvedType || '')
  if (resolved === 'COLOR') return 'color'
  if (resolved === 'BOOLEAN') return 'boolean'
  if (resolved === 'STRING') return 'string'
  if (resolved === 'TIMING') return 'timing'
  if (resolved === 'EASING') return 'easing'
  return 'number'
}

/** Figma wraps number-to-text bindings in a unary `STRINGIFY` expression on
 * `parameterConsumptionMap` / `variableConsumptionMap`. Unwrap that wrapper to
 * the underlying `VariableData` when targeting `text`. */
export function unwrapFigConsumptionData(data: FigRecord | undefined, allowStringify: boolean): FigRecord | undefined {
  let current = data
  for (let depth = 0; current && typeof current === 'object' && depth < 4; depth++) {
    const expr = current.value?.expressionValue
    if (!allowStringify || expr?.expressionFunction !== 'STRINGIFY' ||
        !Array.isArray(expr.expressionArguments) || expr.expressionArguments.length !== 1) break
    const next = expr.expressionArguments[0]
    if (!next || typeof next !== 'object') break
    current = next as FigRecord
  }
  return current
}

export function figIsPropertyRef(data: FigRecord | undefined): boolean {
  const unwrapped = unwrapFigConsumptionData(data, true)
  return data?.dataType === 'PROP_REF' || Boolean(data?.value?.propRefValue) ||
    unwrapped?.dataType === 'PROP_REF' || Boolean(unwrapped?.value?.propRefValue)
}

function aliasTarget(value: any, keyToId: Map<string, string>, known: Set<string>) {
  const alias = value?.alias || value?.variableAlias
  if (!alias || typeof alias !== 'object') return
  const key = alias.assetRef?.key
  if (typeof key === 'string' && keyToId.has(key)) return keyToId.get(key)
  const id = guidText(alias)
  return id && id !== '0:0' && known.has(id) ? id : undefined
}

export function figBindingAccepts(path: string, kind: string) {
  if (path.startsWith('componentVariants.')) return kind === 'string' || kind === 'number' || kind === 'boolean'
  if (path === 'text') return kind === 'string' || kind === 'number'
  if (path === 'textStyle.fontId') return kind === 'string'
  if (path === 'visible') return kind === 'boolean'
  if (path.endsWith('color') || path.endsWith('tintColor')) return kind === 'color'
  return kind === 'number'
}

function figEffectBindingFields(type: unknown) {
  const fields: [string, string, string, 'color' | 'number'][] = [
    ['colorVar', 'color', 'color', 'color'],
    ['radiusVar', 'radius', 'radius', 'number'],
    ['spreadVar', 'spread', 'spread', 'number'],
    ['xVar', 'offsetX', 'x', 'number'],
    ['yVar', 'offsetY', 'y', 'number'],
    ['amountVar', 'amount', 'amount', 'number'],
    ['opacityVar', 'opacity', 'opacity', 'number'],
    ['refractionRadiusVar', 'depth', 'glass.depth', 'number'],
    ['reflectionDistanceVar', 'splay', 'glass.splay', 'number'],
    ['refractionIntensityVar', 'refraction', 'glass.refraction', 'number'],
    ['chromaticAberrationVar', 'dispersion', 'glass.dispersion', 'number'],
    ['specularAngleVar', 'lightAngle', 'glass.lightAngle', 'number'],
    ['specularIntensityVar', 'lightIntensity', 'glass.lightIntensity', 'number'],
    ['tintColorVar', 'tintColor', 'glass.tintColor', 'color'],
    ['densityVar', 'density', 'noise.density', 'number'],
  ]
  if (type === 'NOISE') fields.push(['noiseSizeVar', 'noiseSize', 'noise.noiseSize', 'number'])
  else if (type === 'GRAIN') fields.push(['noiseSizeVar', 'noiseSize', 'texture.noiseSize', 'number'])
  return fields
}

/** Axis-to-VariableData pairs from a FIG `RESOLVE_VARIANT` consumption entry. */
export function figVariantBindingPairs(entry: FigRecord | undefined): Array<{ axis: string; data: any }> {
  const expr = entry?.variableData?.value?.expressionValue
  if (!expr || expr.expressionFunction !== 'RESOLVE_VARIANT') return []
  const pairs: Array<{ axis: string; data: any }> = []
  const args = Array.isArray(expr.expressionArguments) ? expr.expressionArguments : []
  for (const arg of args) {
    const values = arg?.value?.mapValue?.values ?? arg?.mapValue?.values ?? arg?.value?.values
    if (!Array.isArray(values)) continue
    for (const item of values) {
      const axis = item?.key
      if (typeof axis !== 'string' || !axis.trim() || axis.length > 128 || /[\u0000-\u001f\u007f]/.test(axis)) continue
      if (item?.value && typeof item.value === 'object') pairs.push({ axis, data: item.value })
    }
  }
  return pairs
}

const COLOR_SCOPES = ['ALL_FILLS', 'FRAME_FILL', 'SHAPE_FILL', 'TEXT_FILL', 'STROKE_COLOR', 'EFFECT_COLOR']
const NUMBER_SCOPES = ['TEXT_CONTENT', 'CORNER_RADIUS', 'WIDTH_HEIGHT', 'GAP', 'STROKE_FLOAT', 'EFFECT_FLOAT', 'OPACITY', 'COLOR_OPACITY', 'FONT_WEIGHT', 'FONT_SIZE', 'LINE_HEIGHT', 'LETTER_SPACING', 'PARAGRAPH_SPACING', 'PARAGRAPH_INDENT']
const STRING_SCOPES = ['TEXT_CONTENT', 'FONT_FAMILY', 'FONT_STYLE']

function scopesForKind(kind: string) {
  return kind === 'color' ? COLOR_SCOPES : kind === 'number' ? NUMBER_SCOPES : kind === 'string' ? STRING_SCOPES : []
}

/** Kiwi `STROKE` is the scope the plugin API reports as `STROKE_COLOR`. */
export function figVariableScopes(record: FigRecord, kind: string): string[] | undefined {
  if (!scopesForKind(kind).length) return
  const raw = record.variableScopes ?? record.scopes
  if (!Array.isArray(raw)) return
  if (raw.includes('ALL_SCOPES')) return
  const allowed = new Set(scopesForKind(kind))
  const scopes: string[] = []
  for (const item of raw) {
    const name = item === 'STROKE' ? 'STROKE_COLOR' : String(item || '')
    if (!allowed.has(name) || scopes.includes(name)) continue
    scopes.push(name)
  }
  if (!scopes.length) return []
  return scopesForKind(kind).filter(scope => scopes.includes(scope))
}

function formatUnit(value: number) {
  const rounded = Number(value.toPrecision(7))
  const text = String(Object.is(rounded, -0) ? 0 : rounded)
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

function bezierPoints(value: FigRecord | undefined): [number, number, number, number] | undefined {
  const bezier = value?.bezierEasing || value?.easingFunctionCubicBezier
  if (!bezier) return
  const pick = (...names: string[]) => names.map(name => bezier[name]).find(item => typeof item === 'number' && Number.isFinite(item))
  const points = [pick('p1x', 'x1'), pick('p1y', 'y1'), pick('p2x', 'x2'), pick('p2y', 'y2')]
  if (points.some(point => point === undefined)) return
  return points as [number, number, number, number]
}

function cubicEasing(points: [number, number, number, number]) {
  const [x1, y1, x2, y2] = points
  if (![x1, y1, x2, y2].every(Number.isFinite) || x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1 || Math.abs(y1) > 10 || Math.abs(y2) > 10) return
  return `cubic-bezier(${points.map(formatUnit).join(', ')})`
}

function namedEasing(kind: string) {
  if (kind === 'LINEAR') return 'linear'
  if (kind === 'IN_CUBIC' || kind === 'EASE_IN') return 'ease-in'
  if (kind === 'OUT_CUBIC' || kind === 'EASE_OUT') return 'ease-out'
  if (kind === 'INOUT_CUBIC' || kind === 'EASE_IN_AND_OUT' || kind === 'EASE_IN_OUT') return 'ease-in-out'
  if (['SPRING', 'GENTLE', 'GENTLE_SPRING', 'QUICK', 'BOUNCY', 'SLOW', 'CUSTOM_SPRING', 'SPRING_PRESET_ONE', 'SPRING_PRESET_TWO', 'SPRING_PRESET_THREE'].includes(kind)) return 'spring'
}

/** Figma's plugin API reports timing in seconds. Local timing values are milliseconds. */
export function figTimingMillis(value: FigRecord | undefined) {
  const seconds = value?.floatValue ?? value?.numberValue ?? value?.timingValue
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return
  const millis = seconds * 1000
  if (millis > 1e7) return
  const rounded = Math.round(millis)
  return Math.abs(millis - rounded) < 1e-3 ? rounded : millis
}

export function figEasingCurve(data: FigRecord | undefined) {
  const value = data?.value ?? data
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return
  const nested = value.easingValue
  const typed = value.easingType || value.type || nested?.easingType || nested?.type
  const points = bezierPoints(value) || bezierPoints(nested) || bezierPoints(nested?.easingValue)
    || (Array.isArray(value.easingFunction) && value.easingFunction.length === 4 ? value.easingFunction : undefined)
    || (Array.isArray(nested?.easingFunction) && nested.easingFunction.length === 4 ? nested.easingFunction : undefined)
  if (Array.isArray(points)) {
    const curve = cubicEasing(points.map(Number) as [number, number, number, number])
    if (curve) return curve
  }
  return typeof typed === 'string' ? namedEasing(typed) : undefined
}

const CODE_PLATFORMS = ['WEB', 'ANDROID', 'iOS'] as const

function figCodeText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof (value as FigRecord).characters === 'string' ? (value as FigRecord).characters : ''
  const trimmed = text.trim()
  return trimmed && validVariableCode(trimmed) ? trimmed : undefined
}

export function figVariableDescription(record: FigRecord): string | undefined {
  if (typeof record.description !== 'string') return
  const text = record.description.replace(/\r\n/g, '\n')
  return text && validVariableDescription(text) ? text : undefined
}

export function figVariableCodeSyntax(record: FigRecord): Variable['codeSyntax'] | undefined {
  const raw = record.codeSyntax
  if (!raw || typeof raw !== 'object') return
  const syntax: NonNullable<Variable['codeSyntax']> = {}
  const entries = Array.isArray(raw.entries) ? raw.entries : []
  for (const entry of entries) {
    const platform = String(entry?.platform || entry?.codeSyntaxPlatform || entry?.syntax || '')
    const code = figCodeText(entry?.value ?? entry?.code ?? entry?.syntaxValue)
    if ((CODE_PLATFORMS as readonly string[]).includes(platform) && code) syntax[platform as 'WEB'] = code
  }
  for (const platform of CODE_PLATFORMS) {
    const code = figCodeText(raw[platform])
    if (code) syntax[platform] = code
  }
  return syntax.WEB || syntax.ANDROID || syntax.iOS ? syntax : undefined
}

/** VARIABLE_SET / VARIABLE records are design-system data, not layers. */
function pushFigNote(doc: DesignDocument, note: string) {
  const systemDoc = system(doc)
  const receipt = (systemDoc.sketchContainers?.figDocument ?? { source: 'figma' }) as FigRecord
  const stored = Array.isArray(receipt.notes) ? receipt.notes : []
  if (stored.length < 32 && !stored.includes(note)) stored.push(note)
  receipt.notes = stored
  systemDoc.sketchContainers ??= {}
  systemDoc.sketchContainers.figDocument = receipt
}

function parseFigVersionTuple(record: FigRecord): readonly [number, number] {
  if (typeof record?.version !== 'string') return [0, 0]
  const [a, b] = record.version.split(':')
  const major = Number.parseInt(a ?? '', 10)
  const minor = Number.parseInt(b ?? '', 10)
  return [Number.isFinite(major) ? major : 0, Number.isFinite(minor) ? minor : 0]
}

export type FigPaintSlots = Map<string, { fills?: Array<number | undefined>; strokes?: Array<number | undefined> }>

export function importFigVariableNodes(doc: DesignDocument, records: Map<string, FigRecord>, ids?: Map<string, string>, paintSlots?: FigPaintSlots, meta?: Record<string, unknown>) {
  const systemDoc = system(doc)
  let hasVariableData = Object.keys(systemDoc.variables).length > 0
  if (!hasVariableData) {
    for (const record of records.values()) {
      if (!record) continue
      if (record.type === 'VARIABLE' || record.type === 'VARIABLE_SET' ||
          record.variableConsumptionMap?.entries?.length ||
          record.parameterConsumptionMap?.entries?.length ||
          record.variableModeBySetMap?.entries?.length) {
        hasVariableData = true
        break
      }
    }
  }
  if (!hasVariableData) return
  const modeNames = new Map<string, string>()
  const collectionBySet = new Map<string, string>()
  const groupedSets = new Map<string, Array<{ id: string; record: FigRecord; index: number }>>()
  let setIndex = 0
  for (const [id, record] of records) {
    if (record.type !== 'VARIABLE_SET') continue
    const collectionId = typeof record.key === 'string' && record.key ? record.key : id
    let bucket = groupedSets.get(collectionId)
    if (!bucket) { bucket = []; groupedSets.set(collectionId, bucket) }
    bucket.push({ id, record, index: setIndex++ })
  }
  const usedNames = new Map<string, number>()
  for (const [collectionId, group] of groupedSets) {
    let allExternal = true
    const parsedEntries = group.map(entry => {
      const parsed = figCollectionModes(entry.record)
      const isExternal = typeof entry.record.sourceLibraryKey === 'string' && entry.record.sourceLibraryKey.length > 0
      allExternal = allExternal && isExternal
      for (const [modeId, name] of parsed.modeNames) modeNames.set(modeId, name)
      collectionBySet.set(entry.id, collectionId)
      if (typeof entry.record.key === 'string' && entry.record.key) collectionBySet.set(entry.record.key, collectionId)
      return { ...entry, parsed, version: parseFigVersionTuple(entry.record) }
    })
    let best = parsedEntries[0]
    for (let i = 1; i < parsedEntries.length; i++) {
      const cur = parsedEntries[i]
      if (
        cur.parsed.modes.length > best.parsed.modes.length ||
        (cur.parsed.modes.length === best.parsed.modes.length && (
          cur.version[0] > best.version[0] ||
          (cur.version[0] === best.version[0] && cur.version[1] > best.version[1]) ||
          (cur.version[0] === best.version[0] && cur.version[1] === best.version[1] && cur.index > best.index)
        ))
      ) {
        best = cur
      }
    }
    const baseName = best.record.name || 'Variables'
    const mergedModes = [...best.parsed.modes]
    let truncated = best.parsed.truncated
    let duplicateNames = best.parsed.duplicateNames
    for (const entry of parsedEntries) {
      truncated = truncated || entry.parsed.truncated
      duplicateNames = duplicateNames || entry.parsed.duplicateNames
      for (const mode of entry.parsed.modes) {
        if (!mergedModes.includes(mode)) {
          if (mergedModes.length < MAX_DOCUMENT_VARIABLE_MODES) mergedModes.push(mode)
          else truncated = true
        }
      }
    }
    if (truncated) pushFigNote(doc, `variable collection ${baseName} has more than ${MAX_DOCUMENT_VARIABLE_MODES} modes; modes after the first ${MAX_DOCUMENT_VARIABLE_MODES} were not imported`)
    if (duplicateNames) pushFigNote(doc, `variable collection ${baseName} repeats a mode name; values for that name share one mode`)
    if (parsedEntries.length > 1 && !allExternal) {
      pushFigNote(doc, `variable collection ${collectionId} was defined more than once; the later mode list was kept`)
    }
    const nameCount = (usedNames.get(baseName) ?? 0) + 1
    usedNames.set(baseName, nameCount)
    const displayName = nameCount > 1 && allExternal ? `${baseName} (${nameCount})` : baseName
    systemDoc.collections[collectionId] = { name: displayName, modes: mergedModes, defaultMode: best.parsed.defaultMode, ...(best.record.isPublishable === false ? { hiddenFromPublishing: true } : {}) }
    systemDoc.activeModes[collectionId] = best.parsed.defaultMode
  }
  const keyToId = new Map<string, string>()
  const drafts: Array<[string, FigRecord]> = []
  for (const [id, record] of records) {
    if (record.type !== 'VARIABLE') continue
    if (typeof record.key === 'string' && record.key) keyToId.set(record.key, id)
    drafts.push([id, record])
  }
  const known = new Set(drafts.map(([id]) => id))
  let unresolvedAliases = 0
  for (const [id, record] of drafts) {
    const referenced = record.variableSetID?.assetRef?.key || figReferenceGuid(record.variableSetID)
    const collection = (referenced && collectionBySet.get(referenced)) || referenced || id
    if (!systemDoc.collections[collection]) {
      systemDoc.collections[collection] = { name: collection, modes: ['Default'], defaultMode: 'Default' }
      systemDoc.activeModes[collection] = 'Default'
    }
    const kind = figVariableKind(record)
    const values: Record<string, string | number | boolean | { alias: string }> = {}
    let unreadableEasing = 0
    for (const entry of record.variableDataValues?.entries || []) {
      const mode = modeNames.get(figReferenceGuid(entry?.modeID)) || 'Default'
      const data = entry?.variableData
      const raw = data?.value
      if (raw && (raw.alias || raw.variableAlias)) {
        const target = aliasTarget(raw, keyToId, known)
        const targetKind = target ? figVariableKind(records.get(target) || {}) : ''
        if (target && targetKind === kind) values[mode] = { alias: target }
        else unresolvedAliases += 1
        continue
      }
      if (kind === 'color') {
        const color = variableColor(
          raw?.colorValue,
          String((systemDoc.sketchContainers?.figDocument as FigRecord | undefined)?.colorProfile || '') === 'DISPLAY_P3',
        )
        if (color) values[mode] = color
      } else if (kind === 'boolean' && typeof raw?.boolValue === 'boolean') values[mode] = raw.boolValue
      else if (kind === 'string' && typeof raw?.textValue === 'string') values[mode] = raw.textValue
      else if (kind === 'string' && typeof raw?.textValue?.characters === 'string') values[mode] = raw.textValue.characters
      else if (kind === 'timing') {
        const millis = figTimingMillis(raw)
        if (millis !== undefined) values[mode] = millis
      } else if (kind === 'easing') {
        const curve = figEasingCurve(data)
        values[mode] = curve || 'linear'
        if (!curve) unreadableEasing += 1
      } else if (typeof raw?.floatValue === 'number' && Number.isFinite(raw.floatValue)) values[mode] = raw.floatValue
    }
    const modes = systemDoc.collections[collection].modes
    const fallback = kind === 'boolean' ? false : kind === 'number' || kind === 'timing' ? 0 : kind === 'easing' ? 'linear' : kind === 'color' ? '#000000' : ''
    if (!Object.keys(values).length) values[modes[0]] = fallback
    for (const mode of modes) if (values[mode] === undefined) values[mode] = values[modes[0]] ?? fallback
    for (const key of Object.keys(values)) if (!modes.includes(key)) delete values[key]
    const scopes = figVariableScopes(record, kind)
    const description = figVariableDescription(record)
    const codeSyntax = figVariableCodeSyntax(record)
    systemDoc.variables[id] = {
      name: String(record.name || 'Variable').slice(0, 512), collection, kind, values,
      ...(scopes !== undefined ? { scopes } : {}),
      ...(description ? { description } : {}), ...(codeSyntax ? { codeSyntax } : {}),
      ...(record.isPublishable === false ? { hiddenFromPublishing: true } : {}),
    }
    if (unreadableEasing) pushFigNote(doc, `${unreadableEasing} easing variable values had no readable curve and kept linear`)
    if (kind === 'timing' || kind === 'easing') doc.schemaVersion = Math.max(doc.schemaVersion, 36) as DesignDocument['schemaVersion']
  }
  if (unresolvedAliases) {
    const receipt = (systemDoc.sketchContainers?.figDocument ?? { source: 'figma' }) as FigRecord
    const stored = Array.isArray(receipt.notes) ? receipt.notes : []
    stored.push(`${unresolvedAliases} variable aliases had no local target of the same type and kept the mode fallback`)
    receipt.notes = stored
    systemDoc.sketchContainers ??= {}
    systemDoc.sketchContainers.figDocument = receipt
  }
  let unsupportedField = false
  if (ids) {
    for (const [source, record] of records) {
      const node = doc.nodes[ids.get(source) || '']
      if (!node) continue
      const seen = new Set<string>()
      const bindEntries = (entries: FigRecord[] | undefined, strict: boolean) => {
        const ordered = [...(entries || [])].sort(
          (left, right) => Number(figConsumptionFieldName(left) !== 'CORNER_RADIUS') - Number(figConsumptionFieldName(right) !== 'CORNER_RADIUS'),
        )
        for (const entry of ordered) {
          const data = entry?.variableData
          const value = data?.value
          // parameterConsumptionMap also stores component-property refs.
          if (figIsPropertyRef(data) || (!strict && !value)) continue
          const fieldName = figConsumptionFieldName(entry)
          if (fieldName === 'VARIANT_PROPERTIES') {
            const pairs = figVariantBindingPairs(entry)
            if (!pairs.length || !node.instance) {
              unsupportedField = true
              continue
            }
            const source = doc.nodes[node.instance.componentId]
            for (const pair of pairs) {
              const path = `componentVariants.${pair.axis}`
              const target = aliasTarget(pair.data?.value ?? pair.data, keyToId, known)
              const variable = target ? systemDoc.variables[target] : undefined
              if (!target || !variable || !source?.component?.variants ||
                  !Object.hasOwn(source.component.variants, pair.axis) ||
                  !figBindingAccepts(path, variable.kind)) {
                unsupportedField = true
                continue
              }
              if (seen.has(path)) continue
              seen.add(path)
              node.bindings = { ...node.bindings, [path]: target }
            }
            continue
          }
          const paths = nodeVariablePaths(fieldName, node)
          if (!paths?.length) {
            if (fieldName) unsupportedField = true
            continue
          }
          if (paths.some((p) => p.startsWith('strokeWeights.'))) {
            const canBind = (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section') && !node.network && (node.strokes.length > 0 || node.strokeWeights !== undefined)
            if (!canBind) {
              unsupportedField = true
              continue
            }
          }
          if (paths.some((p) => (p.startsWith('layout.') && !node.layout) || (p.startsWith('textStyle.') && !node.textStyle) || (p.startsWith('sizing.') && !node.sizing))) continue
          const replaceCorner = fieldName.startsWith('RECTANGLE_') && fieldName.endsWith('CORNER_RADIUS')
          if (!replaceCorner && paths.every((p) => seen.has(p))) continue
          const effectiveValue = unwrapFigConsumptionData(data, paths.length === 1 && paths[0] === 'text')?.value
          const target = aliasTarget(effectiveValue, keyToId, known)
          const variable = target ? systemDoc.variables[target] : undefined
          if (!target || !variable || paths.some((p) => !figBindingAccepts(p, variable.kind))) {
            if (!strict && !(effectiveValue?.alias || effectiveValue?.variableAlias) &&
                data?.dataType !== 'EXPRESSION' && !value?.expressionValue) continue
            unsupportedField = true
            continue
          }
          for (const path of paths) {
            if (seen.has(path) && !replaceCorner) continue
            seen.add(path)
            node.bindings = { ...node.bindings, [path]: target }
          }
        }
      }
      // Current files put the same variable alias on either map. The older
      // map wins when both name one property.
      bindEntries(record.variableConsumptionMap?.entries, true)
      bindEntries(record.parameterConsumptionMap?.entries, false)
      const fillKey = Array.isArray(record.fillPaints) && record.fillPaints.length ? 'fillPaints' : 'backgroundPaints'
      const nodeSlots = paintSlots?.get(node.id)
      for (const [key, stroke] of [[fillKey, false], ['strokePaints', true]] as const) {
        const paints = record[key]
        if (!Array.isArray(paints)) continue
        const recorded = stroke ? nodeSlots?.strokes : nodeSlots?.fills
        let fallbackIndex = 0
        for (let srcIdx = 0; srcIdx < paints.length; srcIdx++) {
          const paint = paints[srcIdx] as FigRecord
          let currentIndex: number | undefined
          if (recorded) {
            currentIndex = recorded[srcIdx]
            if (currentIndex === undefined) continue
          } else {
            if (paint?.type === 'VIDEO' || paint?.type === 'EMOJI' || paint?.type === 'NOISE' || paint?.type === 'CUSTOM' || isFigShaderPaint(paint)) continue
            currentIndex = fallbackIndex++
          }
          if (currentIndex >= 16) continue
          const produced = stroke ? node.strokes?.[currentIndex]?.paint : node.fills?.[currentIndex]
          if (!produced) continue
          const colorData = paint?.colorVar || paint?.boundVariables?.color
          const colorTarget = aliasTarget(colorData?.value || colorData, keyToId, known)
          if (colorTarget && systemDoc.variables[colorTarget]?.kind === 'color') {
            const path = stroke ? `strokes.${currentIndex}.paint.color` : `fills.${currentIndex}.color`
            if (!node.bindings?.[path]) node.bindings = { ...node.bindings, [path]: colorTarget }
          }
          const opacityData = paint?.opacityVar || paint?.boundVariables?.opacity
          const opacityTarget = aliasTarget(opacityData?.value || opacityData, keyToId, known)
          if (opacityTarget && systemDoc.variables[opacityTarget]?.kind === 'number') {
            const path = stroke ? `strokes.${currentIndex}.paint.opacity` : `fills.${currentIndex}.opacity`
            if (!node.bindings?.[path]) node.bindings = { ...node.bindings, [path]: opacityTarget }
          }
          if (Array.isArray(paint?.stopsVar)) {
            const stopCount = Math.min(paint.stopsVar.length, produced.stops?.length ?? 0, 64)
            for (let j = 0; j < stopCount; j++) {
              const sVar = paint.stopsVar[j]?.colorVar
              const sTarget = aliasTarget(sVar?.value || sVar, keyToId, known)
              if (sTarget && systemDoc.variables[sTarget]?.kind === 'color') {
                const path = stroke ? `strokes.${currentIndex}.paint.stops.${j}.color` : `fills.${currentIndex}.stops.${j}.color`
                if (!node.bindings?.[path]) node.bindings = { ...node.bindings, [path]: sTarget }
              }
            }
          }
        }
      }
      if (Array.isArray(record.effects) && node.effects.length) {
        let effOut = 0
        for (const eff of record.effects as FigRecord[]) {
          if (!['DROP_SHADOW', 'INNER_SHADOW', 'FOREGROUND_BLUR', 'LAYER_BLUR', 'BACKGROUND_BLUR', 'GLASS', 'GRAIN', 'NOISE'].includes(eff?.type)) continue
          if (effOut >= node.effects.length || effOut >= 16) break
          const ei = effOut++
          for (const [figK, bvK, field, expected] of figEffectBindingFields(eff.type)) {
            const vData = eff[figK] || eff.boundVariables?.[bvK]
            const vTarget = aliasTarget(vData?.value || vData, keyToId, known)
            if (vTarget && systemDoc.variables[vTarget]?.kind === expected) {
              const path = `effects.${ei}.${field}`
              if (!node.bindings?.[path]) node.bindings = { ...node.bindings, [path]: vTarget }
            }
          }
        }
      }
      if (Array.isArray(record.textData?.characterStyleIDs) && Array.isArray(record.textData?.styleOverrideTable) && node.textRuns?.length) {
        const styleColorVars = new Map<number, string>()
        for (const entry of record.textData.styleOverrideTable as FigRecord[]) {
          if (typeof entry?.styleID !== 'number') continue
          const visPaint = topVisibleFigFillPaint(entry.fillPaints)
          const cData = visPaint?.colorVar || visPaint?.boundVariables?.color
          const cTarget = aliasTarget(cData?.value || cData, keyToId, known)
          if (cTarget && systemDoc.variables[cTarget]?.kind === 'color') styleColorVars.set(entry.styleID, cTarget)
        }
        if (styleColorVars.size) {
          const styleIds = record.textData.characterStyleIDs as unknown[]
          const text = typeof node.text === 'string' ? node.text : ''
          for (let ri = 0; ri < Math.min(node.textRuns.length, 64); ri++) {
            const sid = figStyleIdAtOffset(text, styleIds, node.textRuns[ri].start)
            const cTarget = sid === undefined ? undefined : styleColorVars.get(sid)
            if (cTarget) {
              const path = `textRuns.${ri}.color`
              if (!node.bindings?.[path]) node.bindings = { ...node.bindings, [path]: cTarget }
            }
          }
        }
      }
    }
    // Extract style-level variable bindings on shared color/text/effect styles (#3159).
    for (const [recordKey, styleRec] of records) {
      const styleId = ids.get(recordKey)
      const style = styleId ? systemDoc.styles[styleId] : undefined
      if (!style) continue
      const bindStyle = (path: string, varId: string) => {
        style.bindings = { ...style.bindings, [path]: varId }
      }
      if (style.kind === 'paint') {
        const fills = Array.isArray(style.value) ? (style.value as Array<{ stops?: unknown[] }>) : []
        if (Array.isArray(styleRec.fillPaints)) {
          for (let i = 0; i < Math.min(styleRec.fillPaints.length, fills.length, 16); i++) {
            const p = styleRec.fillPaints[i] as FigRecord
            const cData = p?.colorVar || p?.boundVariables?.color
            const cTarget = aliasTarget(cData?.value || cData, keyToId, known)
            if (cTarget && systemDoc.variables[cTarget]?.kind === 'color') bindStyle(`fills.${i}.color`, cTarget)
            const oData = p?.opacityVar || p?.boundVariables?.opacity
            const oTarget = aliasTarget(oData?.value || oData, keyToId, known)
            if (oTarget && systemDoc.variables[oTarget]?.kind === 'number') bindStyle(`fills.${i}.opacity`, oTarget)
            if (Array.isArray(p?.stopsVar)) {
              for (let j = 0; j < Math.min(p.stopsVar.length, fills[i]?.stops?.length ?? 0, 64); j++) {
                const sVar = p.stopsVar[j]?.colorVar
                const sTarget = aliasTarget(sVar?.value || sVar, keyToId, known)
                if (sTarget && systemDoc.variables[sTarget]?.kind === 'color') bindStyle(`fills.${i}.stops.${j}.color`, sTarget)
              }
            }
          }
        }
        if (Array.isArray(styleRec.strokePaints) && style.strokes?.length) {
          for (let i = 0; i < Math.min(styleRec.strokePaints.length, style.strokes.length, 16); i++) {
            const p = styleRec.strokePaints[i] as FigRecord
            const cData = p?.colorVar || p?.boundVariables?.color
            const cTarget = aliasTarget(cData?.value || cData, keyToId, known)
            if (cTarget && systemDoc.variables[cTarget]?.kind === 'color') bindStyle(`strokes.${i}.paint.color`, cTarget)
            const oData = p?.opacityVar || p?.boundVariables?.opacity
            const oTarget = aliasTarget(oData?.value || oData, keyToId, known)
            if (oTarget && systemDoc.variables[oTarget]?.kind === 'number') bindStyle(`strokes.${i}.paint.opacity`, oTarget)
          }
        }
      } else if (style.kind === 'effect' && Array.isArray(styleRec.effects) && Array.isArray(style.value)) {
        for (let i = 0; i < Math.min(styleRec.effects.length, style.value.length, 16); i++) {
          const eff = styleRec.effects[i] as FigRecord
          for (const [figK, bvK, field, expected] of figEffectBindingFields(eff?.type)) {
            const vData = eff?.[figK] || eff?.boundVariables?.[bvK]
            const vTarget = aliasTarget(vData?.value || vData, keyToId, known)
            if (vTarget && systemDoc.variables[vTarget]?.kind === expected) bindStyle(`effects.${i}.${field}`, vTarget)
          }
        }
      } else if (style.kind === 'text') {
        for (const entries of [styleRec.variableConsumptionMap?.entries, styleRec.parameterConsumptionMap?.entries]) {
          if (!Array.isArray(entries)) continue
          for (const entry of entries) {
            const fieldName = figConsumptionFieldName(entry)
            const path = ({
              FONT_SIZE: 'fontSize',
              FONT_FAMILY: 'textStyle.fontId',
              FONT_WEIGHT: 'textStyle.weight',
              LINE_HEIGHT: 'textStyle.lineHeight',
              LETTER_SPACING: 'textStyle.letterSpacing',
              PARAGRAPH_SPACING: 'textStyle.paragraphSpacing',
              PARAGRAPH_INDENT: 'textStyle.paragraphIndent',
              OPACITY: 'opacity',
            } as Record<string, string>)[fieldName]
            if (!path) continue
            const data = unwrapFigConsumptionData(entry?.variableData, false)
            const target = aliasTarget(data?.value || data, keyToId, known)
            const targetVar = target ? systemDoc.variables[target] : undefined
            const varKind = targetVar?.kind
            const fontValuesOk = path !== 'textStyle.fontId' || (
              !!targetVar?.values && Object.keys(targetVar.values).length > 0 &&
              Object.values(targetVar.values).every(val => typeof val === 'string' && val.trim().length > 0)
            )
            if (target && varKind && fontValuesOk && figBindingAccepts(path, varKind)) {
              bindStyle(path, target)
            }
          }
        }
      }
    }
  }
  if (unsupportedField) {
    const receipt = (systemDoc.sketchContainers?.figDocument ?? { source: 'figma' }) as FigRecord
    const stored = Array.isArray(receipt.notes) ? receipt.notes : []
    stored.push('FIG variable fields without an executable property are retained as figVariableConsumption')
    receipt.notes = stored
    systemDoc.sketchContainers ??= {}
    systemDoc.sketchContainers.figDocument = receipt
  }
  const knownIds = new Set(Object.keys(systemDoc.variables))
  const BOUND_VARIABLE_FIELD_MAP: Readonly<Record<string, string>> = {
    width: 'WIDTH',
    height: 'HEIGHT',
    opacity: 'OPACITY',
    visible: 'VISIBLE',
    characters: 'CHARACTERS',
    text: 'TEXT_DATA',
    fontSize: 'FONT_SIZE',
    fontFamily: 'FONT_FAMILY',
    fontWeight: 'FONT_WEIGHT',
    lineHeight: 'LINE_HEIGHT',
    letterSpacing: 'LETTER_SPACING',
    paragraphSpacing: 'PARAGRAPH_SPACING',
    paragraphIndent: 'PARAGRAPH_INDENT',
    itemSpacing: 'ITEM_SPACING',
    counterAxisSpacing: 'STACK_COUNTER_SPACING',
    paddingTop: 'STACK_PADDING_TOP',
    paddingRight: 'STACK_PADDING_RIGHT',
    paddingBottom: 'STACK_PADDING_BOTTOM',
    paddingLeft: 'STACK_PADDING_LEFT',
    minWidth: 'MIN_WIDTH',
    maxWidth: 'MAX_WIDTH',
    minHeight: 'MIN_HEIGHT',
    maxHeight: 'MAX_HEIGHT',
    strokeWeight: 'STROKE_WEIGHT',
    strokeTopWeight: 'BORDER_TOP_WEIGHT',
    strokeRightWeight: 'BORDER_RIGHT_WEIGHT',
    strokeBottomWeight: 'BORDER_BOTTOM_WEIGHT',
    strokeLeftWeight: 'BORDER_LEFT_WEIGHT',
    cornerRadius: 'CORNER_RADIUS',
    topLeftRadius: 'RECTANGLE_TOP_LEFT_CORNER_RADIUS',
    topRightRadius: 'RECTANGLE_TOP_RIGHT_CORNER_RADIUS',
    bottomRightRadius: 'RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS',
    bottomLeftRadius: 'RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS',
  }
  const linked = (value: unknown, field = '', index?: number): Array<{ field: string; id: string; index?: number }> => {
    if (!value || typeof value !== 'object') return []
    if ('sessionID' in value && 'localID' in value) {
      const id = guidText(value)
      return field && knownIds.has(id) ? [{ field, id, index }] : []
    }
    if (Array.isArray(value)) {
      return value.flatMap((child, idx) => linked(child, field, idx))
    }
    return Object.entries(value).flatMap(([key, child]) => linked(child, field || key, index))
  }
  const boundVariablePaths = (field: string, node: DesignNode, index?: number): string[] | undefined => {
    if (field === 'fills') {
      return index !== undefined && index >= 0 && index < Math.min(node.fills.length, 16)
        ? [`fills.${index}.color`]
        : undefined
    }
    if (field === 'strokes') {
      return index !== undefined && index >= 0 && index < Math.min(node.strokes.length, 16)
        ? [`strokes.${index}.paint.color`]
        : undefined
    }
    if (!Object.hasOwn(BOUND_VARIABLE_FIELD_MAP, field)) return undefined
    const paths = nodeVariablePaths(BOUND_VARIABLE_FIELD_MAP[field], node)
    if (!paths?.length) return undefined
    if (paths.some((p) => p.startsWith('strokeWeights.'))) {
      const canBind = (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section') &&
        !node.network && (node.strokes.length > 0 || node.strokeWeights !== undefined)
      if (!canBind) return undefined
    }
    if (paths.some((p) => (p.startsWith('layout.') && !node.layout) || (p.startsWith('textStyle.') && !node.textStyle) || (p.startsWith('sizing.') && !node.sizing))) {
      return undefined
    }
    return paths
  }
  const metadata = systemDoc.sketchContainers?.nodeMetadata as FigRecord | undefined
  if (metadata && knownIds.size) {
    for (const node of Object.values(doc.nodes)) {
      const raw = metadata[node.id]?.bindings?.figBoundVariables
      if (!raw) continue
      let parsed: unknown
      try { parsed = JSON.parse(raw) } catch { continue }
      for (const { field, id, index } of linked(parsed)) {
        const variable = Object.hasOwn(systemDoc.variables, id) ? systemDoc.variables[id] : undefined
        if (!variable) continue
        const paths = boundVariablePaths(field, node, index)
        if (!paths || paths.some((p) => !figBindingAccepts(p, variable.kind))) continue
        for (const path of paths) {
          if (!node.bindings?.[path]) node.bindings = { ...node.bindings, [path]: id }
        }
      }
    }
  }
  let unresolvedModes = false
  if (ids) {
    for (const [source, record] of records) {
      const entries = record.variableModeBySetMap?.entries
      if (!Array.isArray(entries) || !entries.length) continue
      const mapped = ids.get(source) || ''
      const target = doc.nodes[mapped] ?? doc.pages.find(page => page.id === mapped)
      if (!target) continue
      const modes: Record<string, string> = {}
      for (const entry of entries) {
        const set = entry?.variableSetID
        const key = typeof set?.assetRef?.key === 'string' ? set.assetRef.key : ''
        const collection = (key && collectionBySet.get(key)) || collectionBySet.get(figReferenceGuid(set))
        const name = modeNames.get(figReferenceGuid(entry?.variableModeID))
        if (collection && name && systemDoc.collections[collection]?.modes.includes(name)) modes[collection] = name
        else unresolvedModes = true
      }
      if (Object.keys(modes).length) {
        target.variableModes = modes
        doc.schemaVersion = Math.max(doc.schemaVersion, 6) as DesignDocument['schemaVersion']
      }
    }
  }
  if (unresolvedModes) pushFigNote(doc, 'FIG variable modes that do not name a local collection mode are retained as figVariableModes')
  normalizeFigOpacityBindings(doc)
  applyFigVariableCollectionRetention(doc, records, meta)
  // Bridge imported local color variables into native Sketch swatches so the
  // Assets view, .sketch export and layer swatchID bindings retain them.
  syncSketchSwatchTables(doc)
}

function opacityBindingPath(path: string) {
  return path === 'opacity' || path.endsWith('.opacity')
}

function scaledFigOpacityVariable(
  system: NonNullable<DesignDocument['designSystem']>,
  uses: Map<string, Set<string>>,
  id: string,
  memo: Map<string, string>,
  stack: Set<string>,
): string {
  const done = memo.get(id)
  if (done) return done
  if (stack.has(id)) return id
  const source = system.variables[id]
  if (!source || source.kind !== 'number') {
    memo.set(id, id)
    return id
  }
  const entries = Object.values(source.values)
  const sharedNonOpacity = [...(uses.get(id) ?? [])].some(field => !opacityBindingPath(field))
  if (sharedNonOpacity && entries.length > 0 &&
      entries.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)) {
    memo.set(id, id)
    return id
  }
  stack.add(id)
  const values: typeof source.values = {}
  let scaled = false
  for (const [mode, value] of Object.entries(source.values)) {
    if (value && typeof value === 'object' && 'alias' in value) {
      const next = scaledFigOpacityVariable(system, uses, value.alias, memo, stack)
      if (next !== value.alias) scaled = true
      values[mode] = { alias: next }
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      if (value >= 0 && value <= 100) {
        scaled = true
        values[mode] = value / 100
      } else values[mode] = value
    } else {
      stack.delete(id)
      memo.set(id, id)
      return id
    }
  }
  stack.delete(id)
  if (!scaled) {
    memo.set(id, id)
    return id
  }
  let nextId = `${id}#fig-opacity`
  let generation = 2
  while (system.variables[nextId]) {
    nextId = `${id}#fig-opacity-${generation}`
    generation += 1
    if (generation > 8) {
      memo.set(id, id)
      return id
    }
  }
  system.variables[nextId] = { name: source.name, collection: source.collection, kind: source.kind, values }
  memo.set(id, nextId)
  return nextId
}

function percentNumberVariable(variable: NonNullable<DesignDocument['designSystem']>['variables'][string]) {
  const values = Object.values(variable.values)
  return variable.kind === 'number'
    && values.some(value => typeof value === 'number' && value > 0)
    && values.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100)
}

/** FIG wire opacity variables are percentages, including 0.25%. Normalize
 * only at this import boundary. A token used only for opacity
 * is scaled in place. A token also used as a length keeps its source number,
 * and only the opacity binding points at a 0–1 copy. */
export function normalizeFigOpacityBindings(doc: DesignDocument) {
  const system = doc.designSystem
  if (!system) return
  if (!Object.values(system.variables).some(variable => variable.kind === 'number')) return
  const uses = new Map<string, Set<string>>()
  const sites: Array<{ map: Record<string, string>; field: string }> = []
  const take = (map: Record<string, unknown> | undefined) => {
    if (!map) return
    for (const [field, id] of Object.entries(map)) {
      if (typeof id !== 'string') continue
      const fields = uses.get(id) ?? new Set<string>()
      fields.add(field)
      uses.set(id, fields)
      if (opacityBindingPath(field)) sites.push({ map: map as Record<string, string>, field })
    }
  }
  for (const node of Object.values(doc.nodes)) {
    take(node.bindings)
    if (node.instance) for (const fields of Object.values(node.instance.overrides)) {
      const bindings = fields.bindings
      if (bindings && typeof bindings === 'object' && !Array.isArray(bindings)) take(bindings as Record<string, unknown>)
    }
  }
  for (const style of Object.values(system.styles)) {
    if (style.bindings) take(style.bindings)
  }
  if (!sites.length) return
  const inplace = new Set<string>()
  for (const [id, fields] of uses) {
    const variable = system.variables[id]
    if (!variable || ![...fields].every(opacityBindingPath) || !percentNumberVariable(variable)) continue
    for (const [mode, value] of Object.entries(variable.values)) {
      if (typeof value === 'number') variable.values[mode] = value / 100
    }
    inplace.add(id)
  }
  // Aliases of a token already converted in place must not divide it again.
  const memo = new Map<string, string>()
  for (const id of inplace) memo.set(id, id)
  const stack = new Set<string>()
  for (const site of sites) {
    const current = site.map[site.field]
    if (typeof current !== 'string' || inplace.has(current)) continue
    const next = scaledFigOpacityVariable(system, uses, current, memo, stack)
    if (next !== current) site.map[site.field] = next
  }
}

export function storeFigVariables(doc: DesignDocument, tree: FigRecord) {
  const variables: FigRecord = {}
  for (const key of ['variables', 'variableCollections', 'variableSets', 'variableModes']) {
    if (tree[key] !== undefined) variables[key] = tree[key]
  }
  if (!Object.keys(variables).length) return
  const encoded = JSON.stringify(variables)
  const receipt = (doc.designSystem?.sketchContainers?.figDocument ?? {}) as FigRecord
  if (encoded.length > 1024 * 1024) {
    receipt.variables = { omitted: true }
    const notes = Array.isArray(receipt.notes) ? receipt.notes : []
    notes.push('variable payload exceeds the 1 MiB inert metadata budget and was not copied')
    receipt.notes = notes
  } else receipt.variables = variables
  doc.designSystem ??= { collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {} }
  doc.designSystem.sketchContainers ??= {}
  doc.designSystem.sketchContainers.figDocument = receipt
}
