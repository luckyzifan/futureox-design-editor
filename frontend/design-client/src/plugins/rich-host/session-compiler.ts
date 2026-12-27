import { sketchInstanceOverrideExtension, type sketchInstanceOverrideParams } from './sketch-instance-overrides'
import { collectParents } from './document-tree'
import { requireSketchTextSpacing, sketchTextSpacingStyle } from './sketch-text-spacing'
import { parseEllipseArc, relativeMatrix, withRotation } from './figma-geometry'
import { multiply, translate } from '../../geometry'
import { projectedIds, projectedNode } from '../../immutable-document'
import { defaultLayout, defaultSizing, defaultTextStyle, stroke, LAYOUT_GAP_LIMIT, type AutoLayout, type Constraints, type DesignDocument, type DesignNode, type Effect, type Kind, type Matrix, type Paint, type Sizing, type Stroke, type TextRun, type TextStyle } from '../../model'
import { supportsIndividualStrokes } from '../../schema-features'
import { FIGMA_ARROW_STROKE_CAPS, applyLineHeightStyle, letterSpacingOf, parseFigmaGridTracks, parseFigmaTextCase, resizeTrackList, type StrokeStylePrefs } from './figma-session-values'
import { styleTextRange } from '../../text'
import { figmaDocumentColorSpace } from './document-color-profile'
import { boolean, finite, record, shortText } from './value-guards'
import { FIGMA_TO_BLEND, blankStroke, mapEffects, mapNodeFills, mapStrokePaint, type PluginImage } from './figma-paints'
import { PluginApiError } from './errors'
import { type FittedVectorNetwork } from './vector-network'
import { readPluginData, counterAxisSpacingLinked } from './plugin-data'
import { appendPluginMoveManyOps, appendPluginRemoveOps } from './figma-plugin-group'
import { appendInsertChildMove, createFigmaChildOrder } from './figma-insert-child'
import { replaceTextStyleFont, stripRunFontOverrides } from './figma-text-fonts'
import { type ParsedFigmaExportRow } from './figma-export-settings'
import { sketchSourceOverrideExtension, sketchSourceOverrideParams } from './sketch-source-override-plugin'
import { SKETCH_FONT_FAMILY_EXTENSION, SKETCH_STYLE_FONT_FAMILY_KEY, SKETCH_STYLE_VALUE_KEY, applySketchStyleValueAssignment } from './sketch-style-value'
import { SKETCH_FILL_ENABLED_KEY, applySketchFillEnabledAssignment } from './sketch-fills'
import { applyFigmaMaskAssignment } from './figma-masks'
import { colorVariableAlphas } from './figma-variable-bind'

export type Assignment = { key: string; value: unknown }
export type GroupFitPatch = Pick<Partial<DesignNode>, 'transform' | 'width' | 'height' | 'constraints'>
export type Command =
  | { type: 'sketchSection'; id: string; parentId: string; name: string; box: { x: number; y: number; width: number; height: number }; childTransforms: Map<string, Matrix> }
  | { type: 'create'; id: string; kind: Kind; assignments: Assignment[]; sketchOrdinary?: true }
  | { type: 'update'; id: string; assignments: Assignment[] }
  | { type: 'exportSettings'; id: string; rows: ParsedFigmaExportRow[] }
  | { type: 'sketchTextSpacing'; id: string; mode: ReturnType<typeof requireSketchTextSpacing> }
  | { type: 'sketchInstanceOverride'; params: ReturnType<typeof sketchInstanceOverrideParams> }
  | { type: 'sketchSourceOverride'; params: ReturnType<typeof sketchSourceOverrideParams> }
  | { type: 'sketchMask'; params: Record<string, unknown> }
  | { type: 'sketchFitGeometry'; id: string; patch: GroupFitPatch }
  | { type: 'constraintGeometry'; id: string; patch: GroupFitPatch }
  | { type: 'rescaleGeometry'; id: string; patch: Partial<DesignNode>; unboundPaths?: string[]; unappliedStyles?: string[]; working: Working }
  | { type: 'textRange'; id: string; text: string; fontSize: number; textStyle: TextStyle | null; textStyleChanged?: boolean; textRuns: TextRun[] }
  | ({ type: 'vectorNetwork'; id: string } & FittedVectorNetwork)
  | { type: 'remove'; id: string }
  | { type: 'move'; id: string; parentId: string; index?: number; indexMode?: 'final' }
  | { type: 'selection'; ids: string[]; pageId?: string }
  | { type: 'setPage'; id: string }
  | { type: 'createPage'; id: string; name?: string; makeCurrent: boolean }
  | { type: 'renamePage'; id: string; name: string }
  | { type: 'reorderPage'; id: string; index: number }
  | { type: 'styleCreate'; id: string; kind: 'paint' | 'text' | 'effect' | 'grid'; name: string; value: unknown; strokes?: Stroke[]; bindings?: Record<string, string>; hiddenFromPublishing?: boolean }
  | { type: 'styleUpdate'; id: string; name?: string; value?: unknown; strokes?: Stroke[]; bindings?: Record<string, string>; hiddenFromPublishing?: boolean }
  | { type: 'styleApply'; nodeId: string; field: 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'; styleId: string | null; materializeStrokes?: Stroke[] }
  | { type: 'styleDelete'; id: string }
  | { type: 'collectionCreate'; id: string; name: string; modes: string[] }
  | { type: 'collectionAddMode'; id: string; mode: string }
  | { type: 'collectionRenameMode'; id: string; mode: string; name: string }
  | { type: 'collectionRemoveMode'; id: string; mode: string }
  | { type: 'variableCreate'; id: string; name: string; collectionId: string; kind: 'color' | 'number' | 'boolean' | 'string'; values: Record<string, unknown> }
  | { type: 'variableUpdateMeta'; id: string; name?: string; description?: string; scopes?: string[]; codeSyntax?: Record<string, string | null>; hiddenFromPublishing?: boolean }
  | { type: 'variableSet'; id: string; mode: string; value: unknown }
  | { type: 'variableBind'; nodeId: string; path: string; variableId: string | null }
export type Working = {
  kind: Kind
  transform: Matrix
  width: number
  height: number
  radii: [number, number, number, number]
  strokes: Stroke[]
  fills: Paint[]
  effects: Effect[]
  strokePrefs: StrokeStylePrefs
  layout: AutoLayout | null
  strokeWeights?: [number, number, number, number]
  smoothing: number
  counterAxisLinked: boolean
  sizing: Sizing | null
  pendingPrimaryAxisSizing?: 'fixed' | 'hug'
  pendingCounterAxisSizing?: 'fixed' | 'hug'
  explicitSize?: boolean
  handleMirroring?: 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'
  constraints: Constraints | null
  textStyle: TextStyle | null
  fontSize: number
  text: string
  italic: boolean
  textDecoration: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'
  mask: boolean; maskType?: DesignNode['maskType']
  textRuns?: TextRun[]
}
export type AutomationOp = { method: string; params?: Record<string, unknown> }
const CREATE_SIZE: Partial<Record<Kind, [number, number]>> = {
  text: [100, 40], line: [100, 0.01],
}
const FIGMA_TO_ALIGN: Record<string, Constraints['horizontal']> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', SCALE: 'scale' }
export function documentNeedsDerivedLayout(doc: DesignDocument): boolean {
  if (Object.keys(doc.designSystem?.variables ?? {}).length) return true
  for (const id of projectedIds(doc)) {
    const node = projectedNode(doc, id)
    if (node.kind === 'text') return true
    if (node.layout && node.layout.mode !== 'none') return true
    if (node.sizing && (node.sizing.width === 'hug' || node.sizing.height === 'hug' ||
      node.sizing.width === 'fill' || node.sizing.height === 'fill')) return true
    if (node.bindings && Object.keys(node.bindings).length) return true
    if (node.styleRefs && Object.keys(node.styleRefs).length) return true
  }
  return false
}
const LAYOUT_PATCH_KEYS = ['layout', 'sizing', 'text', 'textRuns', 'textStyle', 'fontSize', 'width', 'height', 'transform', 'textAutoResize']
function patchNeedsLayout(patch: Record<string, unknown> | undefined): boolean {
  return !!patch && LAYOUT_PATCH_KEYS.some(key => Object.hasOwn(patch, key))
}
export function operationsMayNeedLayout(operations: readonly { method: string; params?: Record<string, unknown> }[]): boolean {
  for (const operation of operations) {
    if (operation.method === 'node.create' || operation.method === 'node.move' || operation.method === 'node.delete') return true
    if (operation.method === 'node.update') {
      const patch = operation.params?.patch as Record<string, unknown> | undefined
      if (patchNeedsLayout(patch) || (patch && (Object.hasOwn(patch, 'fills') || Object.hasOwn(patch, 'strokes') ||
        Object.hasOwn(patch, 'bindings')))) return true
      continue
    }
    // Selection, plugin storage and the requested Sketch font-family metadata
    // do not change the renderable font identity or authored geometry.
    if (operation.method === 'selection.set' || operation.method === 'page.setCurrent' ||
        operation.method === 'plugin.data.replace' || operation.method === SKETCH_FONT_FAMILY_EXTENSION) continue
    if (operation.method === 'variable.bind' || operation.method === 'variable.unbind' ||
        operation.method === 'style.apply' || operation.method === 'style.unapply' ||
        operation.method === 'style.update') return true
    if (operation.method.startsWith('layout.') ||
        (operation.method.startsWith('component.') && operation.method !== 'component.instantiate') ||
        operation.method === 'plugin.figma.clone' || operation.method === 'node.group' || operation.method === 'node.ungroup') return true
    // Any other mutating host operation may change derived layout; fail safe
    // (font import, variable updates, boolean operations, page edits, etc.).
    return true
  }
  return false
}
export function rescalePatchPlan(
  nodeId: string,
  prevBindings: Record<string, string> | undefined,
  patch: Partial<DesignNode>,
  prevStyleRefs?: Record<string, string>,
): { nodePatch: Partial<DesignNode>; unboundPaths: string[]; unappliedStyles: string[]; ops: AutomationOp[] } {
  const { bindings, styleRefs, sketchLayerStyleOverridden, sketchTextStyleOverridden, ...nodePatch } = patch
  const unboundPaths = Object.hasOwn(patch, 'bindings') && prevBindings
    ? Object.keys(prevBindings).filter(path => !bindings || !Object.hasOwn(bindings, path))
    : []
  const styleFields = new Set<string>()
  if (Object.hasOwn(patch, 'styleRefs') && prevStyleRefs) {
    for (const field of Object.keys(prevStyleRefs)) {
      if (!styleRefs || !Object.hasOwn(styleRefs, field)) styleFields.add(field)
    }
  }
  if (sketchLayerStyleOverridden && prevStyleRefs?.fills) styleFields.add('fills')
  if (sketchTextStyleOverridden && prevStyleRefs?.textStyle) styleFields.add('textStyle')
  const unappliedStyles = [...styleFields]
  const ops: AutomationOp[] = [
    ...unboundPaths.map(path => ({ method: 'variable.unbind', params: { nodeId, path } })),
    ...unappliedStyles.map(field => ({ method: 'style.unapply', params: { nodeId, field } })),
    { method: 'node.update', params: { ids: [nodeId], patch: nodePatch } },
  ]
  return { nodePatch, unboundPaths, unappliedStyles, ops }
}
export function ensureText(working: Working) {
  if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'This property is only available on text')
  working.textStyle = { ...(working.textStyle ?? defaultTextStyle()) }
  return working.textStyle
}
export function decorationRuns(working: Working): TextRun[] {
  const existing = working.textRuns ? structuredClone(working.textRuns) : []
  if (!working.text.length) return []
  if (working.textDecoration === 'NONE' && !working.italic) {
    const cleaned: TextRun[] = []
    for (const run of existing) {
      const copy = { ...run }
      delete copy.underline
      delete copy.strikethrough
      delete copy.italic
      const styleKeys = Object.keys(copy).filter(k => k !== 'start' && k !== 'end')
      if (styleKeys.length > 0) cleaned.push(copy)
    }
    return cleaned
  }
  const patch: Partial<Omit<TextRun, 'start' | 'end'>> = {
    italic: working.italic ? true : undefined,
    underline: working.textDecoration === 'UNDERLINE' ? true : undefined,
    strikethrough: working.textDecoration === 'STRIKETHROUGH' ? true : undefined,
  }
  if (!existing.length) {
    return [{
      start: 0,
      end: working.text.length,
      ...(working.italic ? { italic: true } : {}),
      ...(working.textDecoration === 'UNDERLINE' ? { underline: true } : {}),
      ...(working.textDecoration === 'STRIKETHROUGH' ? { strikethrough: true } : {}),
    }]
  }
  const tempNode = { kind: 'text', text: working.text, textRuns: existing } as DesignNode
  styleTextRange(tempNode, 0, working.text.length, patch)
  return (tempNode.textRuns ?? []).map(run => {
    const cleaned = { ...run }
    for (const [k, v] of Object.entries(cleaned)) {
      if (v === undefined) delete (cleaned as Record<string, unknown>)[k]
    }
    return cleaned
  })
}
export function applyTextAutoResize(working: Working, value: string) {
  const style = ensureText(working)
  working.sizing = { ...(working.sizing ?? defaultSizing()) }
  if (value === 'WIDTH_AND_HEIGHT') { style.wrap = false; working.sizing.width = 'hug'; working.sizing.height = 'hug' }
  else if (value === 'HEIGHT') { style.wrap = true; working.sizing.width = 'fixed'; working.sizing.height = 'hug' }
  else if (value === 'NONE') { style.wrap = true; working.sizing.width = 'fixed'; working.sizing.height = 'fixed' }
  else if (value === 'TRUNCATE') { style.wrap = false; working.sizing.width = 'fixed'; working.sizing.height = 'fixed' }
  else throw new PluginApiError('unsupported_api', `textAutoResize ${value} is not available`)
}
export function textAutoResizeOf(style: TextStyle | null | undefined, sizing: Sizing | null | undefined) {
  const wrap = style?.wrap !== false
  const width = sizing?.width || 'fixed'
  const height = sizing?.height || 'fixed'
  if (width === 'hug' && height === 'hug') return 'WIDTH_AND_HEIGHT'
  if (height === 'hug') return 'HEIGHT'
  if (!wrap) return 'TRUNCATE'
  return 'NONE'
}
export function axisSizing(layout: AutoLayout | null | undefined, sizing: Sizing | null | undefined, axis: 'primary' | 'counter') {
  if (!layout || layout.mode === 'none' || layout.mode === 'grid') return 'FIXED'
  const horizontal = layout.mode === 'horizontal'
  const key = axis === 'primary' ? (horizontal ? 'width' : 'height') : (horizontal ? 'height' : 'width')
  return (sizing?.[key] || 'fixed') === 'hug' ? 'AUTO' : 'FIXED'
}

type CompilerContext = {
  options: { sketchCompatibility?: boolean }
  images: Map<string, PluginImage>
  commands: Command[]
  currentDoc(): DesignDocument
  cloneWorking(w: Working): Working
  requireFont(family: string, style: string): { fontId: string; weight: number; italic: boolean }
  committedStrokePrefs: Map<string, StrokeStylePrefs>
  committedHandleMirroring: Map<string, 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH'>
  pageSelections: Map<string, string[]>
  flushedGroupPrecompensated: Set<string>
  pluginData(): ReturnType<typeof readPluginData>
}

export function createCommandCompiler({
  options, images, commands, currentDoc, cloneWorking, requireFont, committedStrokePrefs,
  committedHandleMirroring, pageSelections, flushedGroupPrecompensated, pluginData,
}: CompilerContext) {
  function defaults(kind: Kind, id?: string): Working {
    const [width, height] = CREATE_SIZE[kind] ?? [100, 100]
    const autoTextSizing = kind === 'text' && !options.sketchCompatibility
      ? { ...defaultSizing(), width: 'hug' as const, height: 'hug' as const }
      : null
    const defaultStrokes = kind === 'line' || kind === 'vector' ? [stroke()] : []
    return {
      kind, mask: false, transform: [1, 0, 0, 1, 0, 0], width, height, radii: [0, 0, 0, 0], strokes: defaultStrokes, fills: [], effects: [],
      strokePrefs: id ? { ...(committedStrokePrefs.get(id) ?? {}) } : {},
      layout: null, smoothing: 0, counterAxisLinked: false, sizing: autoTextSizing, constraints: null, textStyle: kind === 'text' ? defaultTextStyle() : null,
      fontSize: 28, text: '', italic: false, textDecoration: 'NONE',
      ...(kind === 'vector' ? { handleMirroring: id ? (committedHandleMirroring.get(id) ?? 'NONE') : 'NONE' } : {}),
    }
  }
  function workingFromNode(id: string, node: DesignNode): Working {
    const saved = committedStrokePrefs.get(id)
    const first = node.strokes[0]
    const strokePrefs: StrokeStylePrefs = {
      ...(saved ?? {}),
      ...(first
        ? {
            weight: first.width,
            align: first.align,
            cap: first.cap,
            endMarker: first.endMarker,
            ...(saved?.figmaCap && saved.endMarker === first.endMarker ? { figmaCap: saved.figmaCap } : {}),
            join: first.join,
            dash: first.dash,
          }
        : {}),
    }
    return {
      kind: node.kind, mask: node.mask, maskType: node.maskType,
      transform: [...node.transform] as Matrix,
      width: node.width,
      height: node.height,
      radii: [...node.radii] as Working['radii'],
      strokes: structuredClone(node.strokes),
      fills: node.fills,
      effects: node.effects,
      strokePrefs,
      layout: node.layout ? structuredClone(node.layout) : null,
      ...(node.strokeWeights ? { strokeWeights: [...node.strokeWeights] as Working['strokeWeights'] } : {}),
      smoothing: node.smoothing ?? 0,
      counterAxisLinked: counterAxisSpacingLinked(pluginData(), id),
      sizing: node.sizing ? structuredClone(node.sizing) : null,
      explicitSize: true,
      ...(node.kind === 'vector' ? { handleMirroring: committedHandleMirroring.get(id) ?? 'NONE' } : {}),
      constraints: node.constraints ? structuredClone(node.constraints) : null,
      textStyle: node.textStyle ? structuredClone(node.textStyle) : null,
      fontSize: node.fontSize,
      text: node.text,
      italic: node.textRuns?.length ? node.textRuns.every(run => run.italic ?? node.textStyle?.italic ?? false) : Boolean(node.textStyle?.italic),
      textDecoration: node.textRuns?.some(run => run.strikethrough) ? 'STRIKETHROUGH' : node.textRuns?.some(run => run.underline) ? 'UNDERLINE' : 'NONE',
      textRuns: node.textRuns ? structuredClone(node.textRuns) : undefined,
    }
  }
  function fromDocument(id: string, doc: DesignDocument = currentDoc()): Working {
    const node = projectedNode(doc, id)
    if (!node) throw new PluginApiError('not_found', 'Node does not exist')
    return workingFromNode(id, node)
  }
  function applyAssignment(
    working: Working,
    assignment: Assignment,
    patch: Record<string, unknown>,
    nodeId?: string,
    _dryRun = false,
    parentLayoutMode: AutoLayout['mode'] | null = null, variableCommands?: Command[],
  ) {
    const { key, value } = assignment
    if (key === 'name') patch.name = shortText(value, 'name', 200)
    else if (key === 'x') working.transform[4] = finite(value, 'x', -1e7, 1e7)
    else if (key === 'y') working.transform[5] = finite(value, 'y', -1e7, 1e7)
    else if (key === 'rotation') working.transform = withRotation(working.transform, finite(value, 'rotation', -1e6, 1e6))
    else if (key === 'width') { working.width = finite(value, 'width', 0.01, 1e7); working.explicitSize = true }
    else if (key === 'height') {
      if (working.kind === 'line') {
        const h = finite(value, 'height', 0, 1e7)
        working.height = h === 0 ? 0.01 : h
      } else {
        working.height = finite(value, 'height', 0.01, 1e7)
      }
      working.explicitSize = true
    } else if (key === 'visible') patch.visible = boolean(value, 'visible')
    else if (key === 'locked') patch.locked = boolean(value, 'locked')
    else if (key === 'opacity') patch.opacity = finite(value, 'opacity', 0, 1)
    else if (key === 'clipsContent') patch.clip = boolean(value, 'clipsContent')
    else if (key === 'blendMode') {
      const raw = String(value)
      const blend = Object.hasOwn(FIGMA_TO_BLEND, raw) ? FIGMA_TO_BLEND[raw] : undefined
      if (!blend) throw new PluginApiError('unsupported_api', `Blend mode ${raw} is not available`)
      patch.blend = blend
    } else if (key === 'fills') {
      working.fills = mapNodeFills(value, images, nodeId, working.fills, figmaDocumentColorSpace(currentDoc()), variableId => colorVariableAlphas(currentDoc(), variableCommands ?? commands, variableId, nodeId, figmaDocumentColorSpace(currentDoc())), nodeId ? projectedNode(currentDoc(), nodeId)?.bindings : undefined)
      patch.fills = working.fills
      if (working.kind === 'text' && working.textRuns?.length) {
        working.textRuns = working.textRuns.map(run => { const { color: _color, ...rest } = run; return rest })
        patch.textRuns = working.textRuns
      }
    } else if (key === SKETCH_FILL_ENABLED_KEY) {
      applySketchFillEnabledAssignment(working, value, patch)
    } else if (key === SKETCH_STYLE_VALUE_KEY) {
      if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
      applySketchStyleValueAssignment(working, value, patch)
    } else if (key === SKETCH_STYLE_FONT_FAMILY_KEY) {
      if (!options.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontFamily is only available on text')
      const family = shortText(value, 'fontFamily', 200)
      // Keep the existing renderable document font identity and preserve the
      // requested Sketch family as local metadata (validated by the extension).
      patch.__sketchFontFamily = { nodeId, family }
    }
    else if (key === 'strokes') {
      if (!Array.isArray(value) || value.length > 16) throw new PluginApiError('invalid_value', 'strokes must be an array of at most 16 strokes')
      const prev = working.strokes[0]
      const prefs = working.strokePrefs
      const baseWeight = prev?.width ?? prefs.weight ?? 1
      const baseAlign = prev?.align ?? prefs.align ?? 'center'
      const baseCap = prev?.cap ?? prefs.cap ?? 'butt'
      const baseEndMarker = prev?.endMarker ?? prefs.endMarker
      const baseJoin = prev?.join ?? prefs.join ?? 'miter'
      const baseDash = prev?.dash ?? prefs.dash ?? ''
      working.strokes = value.map(item => {
        const rec = record(item, 'stroke')
        const explicitWeight = rec.strokeWeight ?? rec.weight
        const made = blankStroke(explicitWeight === undefined ? baseWeight : finite(explicitWeight, 'strokeWeight', 0, 10000))
        made.align = baseAlign
        made.cap = baseCap
        if (baseEndMarker && baseEndMarker !== 'none') made.endMarker = baseEndMarker
        made.join = baseJoin
        made.dash = baseDash
        const originIndex = nodeId && typeof rec.__futureoxPaintOrigin === 'string'
          ? working.strokes.findIndex(stroke => stroke.paint.id && nodeId + ':' + stroke.paint.id === rec.__futureoxPaintOrigin) : -1
        const origin = originIndex >= 0 ? { paint: working.strokes[originIndex].paint, bindingId: nodeId ? currentDoc().nodes[nodeId]?.bindings?.[`strokes.${originIndex}.paint.color`] : undefined } : undefined
        made.paint = mapStrokePaint(item, figmaDocumentColorSpace(currentDoc()), images, variableId => colorVariableAlphas(currentDoc(), variableCommands ?? commands, variableId, nodeId, figmaDocumentColorSpace(currentDoc())), origin)
        return made
      })
      patch.strokes = working.strokes
    } else if (key === 'strokeWeight' || key === 'strokeAlign' || key === 'strokeCap' || key === 'strokeJoin' || key === 'dashPattern') {
      if (key === 'strokeWeight') {
        const w = finite(value, 'strokeWeight', 0, 10000)
        working.strokePrefs.weight = w
        for (const item of working.strokes) item.width = w
      }
      if (key === 'strokeAlign') {
        const align = String(value)
        if (!['CENTER', 'INSIDE', 'OUTSIDE'].includes(align)) throw new PluginApiError('invalid_value', 'strokeAlign must be CENTER, INSIDE, or OUTSIDE')
        const mapped = align.toLowerCase() as Stroke['align']
        working.strokePrefs.align = mapped
        for (const item of working.strokes) item.align = mapped
      }
      if (key === 'strokeCap') {
        const raw = String(value)
        const mapped = Object.hasOwn(FIGMA_ARROW_STROKE_CAPS, raw) ? FIGMA_ARROW_STROKE_CAPS[raw] : undefined
        if (!mapped) throw new PluginApiError('unsupported_api', `Stroke cap ${raw} is not available`)
        working.strokePrefs.cap = mapped.cap
        working.strokePrefs.endMarker = mapped.endMarker
        working.strokePrefs.figmaCap = mapped.figmaCap
        if (working.strokes[0]) {
          working.strokes[0].cap = mapped.cap
          if (mapped.endMarker === 'none') delete working.strokes[0].endMarker
          else working.strokes[0].endMarker = mapped.endMarker
        }
      }
      if (key === 'strokeJoin') {
        const joins: Record<string, Stroke['join']> = { MITER: 'miter', BEVEL: 'bevel', ROUND: 'round' }
        const raw = String(value)
        const join = Object.hasOwn(joins, raw) ? joins[raw] : undefined
        if (!join) throw new PluginApiError('unsupported_api', `Stroke join ${raw} is not available`)
        working.strokePrefs.join = join
        if (working.strokes[0]) working.strokes[0].join = join
      }
      if (key === 'dashPattern') {
        if (!Array.isArray(value) || value.length > 32) throw new PluginApiError('invalid_value', 'dashPattern must be an array of lengths')
        const dash = value.map(item => finite(item, 'dashPattern', 0, 1e7)).join(',')
        working.strokePrefs.dash = dash
        if (working.strokes[0]) working.strokes[0].dash = dash
      }
      // Never inject a synthetic black stroke when a node has no strokes.
      if (working.strokes.length > 0) patch.strokes = working.strokes
    } else if (key === 'cornerRadius') {
      const radius = finite(value, 'cornerRadius', 0, 1e7)
      working.radii = [radius, radius, radius, radius]
      patch.radii = [...working.radii]
    } else if (key === 'cornerSmoothing') {
      working.smoothing = finite(value, 'cornerSmoothing', 0, 1)
      patch.smoothing = working.smoothing
    } else if (key === 'strokeTopWeight' || key === 'strokeRightWeight' || key === 'strokeBottomWeight' || key === 'strokeLeftWeight') {
      const index = { strokeTopWeight: 0, strokeRightWeight: 1, strokeBottomWeight: 2, strokeLeftWeight: 3 }[key]
      const current = nodeId ? projectedNode(currentDoc(), nodeId) : undefined
      if ((current && !supportsIndividualStrokes(current)) || (!current && !['rectangle', 'frame', 'section'].includes(working.kind)))
        throw new PluginApiError('invalid_kind', `${key} is only available on rectangles, frames, and sections without a vector network`)
      const base = working.strokes[0]?.width ?? working.strokePrefs.weight ?? 1
      const next: [number, number, number, number] = working.strokeWeights ? [...working.strokeWeights] as [number, number, number, number] : [base, base, base, base]
      next[index] = finite(value, key, 0, 10000)
      working.strokeWeights = next
      patch.strokeWeights = [...next]
    } else if (key === 'topLeftRadius' || key === 'topRightRadius' || key === 'bottomRightRadius' || key === 'bottomLeftRadius') {
      const index = { topLeftRadius: 0, topRightRadius: 1, bottomRightRadius: 2, bottomLeftRadius: 3 }[key]
      working.radii[index] = finite(value, key, 0, 1e7)
      patch.radii = [...working.radii]
    } else if (key === 'effects') {
      working.effects = mapEffects(value, figmaDocumentColorSpace(currentDoc()))
      patch.effects = working.effects
    } else if (key === 'characters') {
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'characters is only available on text')
      working.text = shortText(value, 'characters', 100_000)
      working.textRuns = undefined
      patch.text = working.text
      patch.textRuns = decorationRuns(working)
    } else if (key === 'textCase' || key === 'textDecoration' || key === 'paragraphSpacing' || key === 'paragraphIndent' || key === 'textAutoResize') {
      const style = ensureText(working)
      if (key === 'textCase') {
        style.textCase = parseFigmaTextCase(value)
        if (working.textRuns?.length) {
          working.textRuns = working.textRuns.map(run => { const { textCase: _textCase, ...rest } = run; return rest })
          patch.textRuns = working.textRuns
        }
      } else if (key === 'textDecoration') {
        if (value !== 'NONE' && value !== 'UNDERLINE' && value !== 'STRIKETHROUGH')
          throw new PluginApiError('unsupported_api', `textDecoration ${String(value)} is not available`)
        working.textDecoration = value as Working['textDecoration']
        const nextRuns = decorationRuns(working)
        working.textRuns = nextRuns
        patch.textRuns = nextRuns
      } else if (key === 'paragraphSpacing') style.paragraphSpacing = finite(value, 'paragraphSpacing', 0, 10000)
      else if (key === 'paragraphIndent') style.paragraphIndent = finite(value, 'paragraphIndent', -10000, 10000)
      else applyTextAutoResize(working, String(value))
      // applyTextAutoResize replaces the working style with a fresh copy.
      // Publish that copy so the wrap flag and sizing are one coherent edit.
      patch.textStyle = working.textStyle
      if (working.sizing) patch.sizing = { ...working.sizing }
    } else if (key === 'fontSize') {
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontSize is only available on text')
      working.fontSize = finite(value, 'fontSize', 1, 4096)
      patch.fontSize = working.fontSize
      if (working.textRuns?.length) {
        working.textRuns = working.textRuns.map(run => { const { fontSize: _fontSize, ...rest } = run; return rest })
        patch.textRuns = working.textRuns
      }
    } else if (key === 'textAlignHorizontal' || key === 'textAlignVertical' || key === 'lineHeight' || key === 'letterSpacing') {
      const style = ensureText(working)
      if (key === 'textAlignHorizontal') {
        const modes: Record<string, TextStyle['align']> = { LEFT: 'start', CENTER: 'center', RIGHT: 'end', JUSTIFIED: 'justify' }
        const raw = String(value)
        const align = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!align) throw new PluginApiError('unsupported_api', `textAlignHorizontal ${raw} is not available`)
        style.align = align
      } else if (key === 'textAlignVertical') {
        const modes: Record<string, NonNullable<TextStyle['verticalAlign']>> = { TOP: 'top', CENTER: 'center', BOTTOM: 'bottom' }
        const raw = String(value)
        const align = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!align) throw new PluginApiError('unsupported_api', `textAlignVertical ${raw} is not available`)
        style.verticalAlign = align
      } else if (key === 'lineHeight') applyLineHeightStyle(style, value, working.fontSize || 28)
      else style.letterSpacing = letterSpacingOf(value, working.fontSize || 28)
      patch.textStyle = style
      if (working.textRuns?.length) {
        const runField = key === 'lineHeight' ? 'lineHeight' : key === 'letterSpacing' ? 'letterSpacing' : null
        if (runField) {
          working.textRuns = working.textRuns.map(run => { const copy = { ...run }; delete (copy as Record<string, unknown>)[runField]; return copy })
          patch.textRuns = working.textRuns
        }
      }
    } else if (key === 'fontName') {
      if (working.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontName is only available on text')
      const font = record(value, 'fontName')
      const resolved = requireFont(shortText(font.family, 'fontName.family', 200), shortText(font.style ?? 'Regular', 'fontName.style', 80))
      working.textStyle = replaceTextStyleFont(working.textStyle, resolved)
      working.italic = resolved.italic
      working.textRuns = stripRunFontOverrides(working.textRuns)
      patch.textStyle = working.textStyle
      working.textRuns = decorationRuns(working)
      patch.textRuns = working.textRuns
    } else if (key === 'arcData') {
      if (working.kind !== 'ellipse') throw new PluginApiError('invalid_kind', 'arcData is only available on ellipses')
      patch.arc = parseEllipseArc(value)
    } else if (key === 'pointCount') {
      if (working.kind !== 'polygon' && working.kind !== 'star') {
        throw new PluginApiError('invalid_kind', 'pointCount is only available on polygons and stars')
      }
      const count = finite(value, 'pointCount', 3, 128)
      if (!Number.isSafeInteger(count)) {
        throw new PluginApiError('invalid_value', 'pointCount must be an integer between 3 and 128')
      }
      patch.points = count
    }
    else if (key === 'innerRadius') patch.innerRadius = finite(value, 'innerRadius', 0, 1)
    else if (
      key === 'layoutMode' || key === 'itemSpacing' || key === 'paddingTop' || key === 'paddingRight' ||
      key === 'paddingBottom' || key === 'paddingLeft' || key === 'horizontalPadding' || key === 'verticalPadding' ||
      key === 'primaryAxisAlignItems' || key === 'counterAxisAlignItems' ||
      key === 'gridColumnCount' || key === 'gridRowCount' || key === 'gridColumns' || key === 'gridRows'
    ) {
      if ((key === 'horizontalPadding' || key === 'verticalPadding') && working.kind !== 'frame') {
        throw new PluginApiError('invalid_kind', `${key} is only available on frames`)
      }
      if (!working.layout) {
        working.layout = key === 'layoutMode'
          ? defaultLayout()
          : { ...defaultLayout(), mode: 'none', padding: [0, 0, 0, 0], gap: 0, lineGap: 0 }
      }
      if (key === 'layoutMode') {
        const modes: Record<string, AutoLayout['mode']> = { NONE: 'none', HORIZONTAL: 'horizontal', VERTICAL: 'vertical', GRID: 'grid' }
        const raw = String(value)
        const mode = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!mode) throw new PluginApiError('unsupported_api', `layoutMode ${raw} is not available`)
        const prevMode = working.layout.mode
        working.layout.mode = mode
        if (mode !== 'horizontal' && working.layout.align === 'baseline') working.layout.align = 'start'
        if (mode === 'horizontal' || mode === 'vertical') {
          const horizontal = mode === 'horizontal'
          const primaryKey = horizontal ? 'width' : 'height'
          const counterKey = horizontal ? 'height' : 'width'
          const pendingPrimary = working.pendingPrimaryAxisSizing
          const pendingCounter = working.pendingCounterAxisSizing
          const defaultPrimaryHug = prevMode !== 'horizontal' && prevMode !== 'vertical' &&
            pendingPrimary === undefined && !working.explicitSize && !working.sizing
          if (pendingPrimary || pendingCounter || defaultPrimaryHug) {
            working.sizing = { ...(working.sizing ?? defaultSizing()) }
            if (pendingPrimary) working.sizing[primaryKey] = pendingPrimary
            else if (defaultPrimaryHug) working.sizing[primaryKey] = 'hug'
            if (pendingCounter) working.sizing[counterKey] = pendingCounter
            delete working.pendingPrimaryAxisSizing
            delete working.pendingCounterAxisSizing
            patch.sizing = { ...working.sizing }
          }
        } else if (mode === 'none' && working.kind !== 'text' && working.sizing && (working.sizing.width === 'hug' || working.sizing.height === 'hug')) {
          working.sizing = {
            ...working.sizing,
            width: working.sizing.width === 'hug' ? 'fixed' : working.sizing.width,
            height: working.sizing.height === 'hug' ? 'fixed' : working.sizing.height,
          }
          patch.sizing = { ...working.sizing }
        }
      } else if (key === 'gridColumnCount' || key === 'gridRowCount' || key === 'gridColumns' || key === 'gridRows') {
        if (working.layout.mode !== 'grid') {
          throw new PluginApiError('invalid_value', 'Set layoutMode to GRID before editing grid track properties')
        }
        if (key === 'gridColumnCount') {
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 64) {
            throw new PluginApiError('invalid_value', 'gridColumnCount must be an integer between 1 and 64')
          }
          working.layout.columns = value
          if (working.layout.gridColumns) {
            working.layout.gridColumns = resizeTrackList(working.layout.gridColumns, value)
          }
        } else if (key === 'gridRowCount') {
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 64) {
            throw new PluginApiError('invalid_value', 'gridRowCount must be an integer between 1 and 64')
          }
          working.layout.gridRows = resizeTrackList(working.layout.gridRows, value)
        } else if (key === 'gridColumns') {
          const parsed = parseFigmaGridTracks(value, 'gridColumns')
          if (parsed) {
            working.layout.gridColumns = parsed
            working.layout.columns = parsed.length
          } else {
            delete working.layout.gridColumns
          }
        } else {
          const parsed = parseFigmaGridTracks(value, 'gridRows')
          if (parsed) working.layout.gridRows = parsed
          else delete working.layout.gridRows
        }
      } else if (key === 'itemSpacing') {
        const gap = finite(value, 'itemSpacing', -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT)
        working.layout.gap = gap
        if (working.counterAxisLinked) working.layout.lineGap = gap
      }
      else if (key === 'paddingTop') working.layout.padding[0] = finite(value, key, 0, 1e5)
      else if (key === 'paddingRight') working.layout.padding[1] = finite(value, key, 0, 1e5)
      else if (key === 'paddingBottom') working.layout.padding[2] = finite(value, key, 0, 1e5)
      else if (key === 'paddingLeft') working.layout.padding[3] = finite(value, key, 0, 1e5)
      else if (key === 'horizontalPadding') {
        const p = finite(value, key, 0, 1e5)
        working.layout.padding[1] = p
        working.layout.padding[3] = p
      } else if (key === 'verticalPadding') {
        const p = finite(value, key, 0, 1e5)
        working.layout.padding[0] = p
        working.layout.padding[2] = p
      }
      else if (key === 'primaryAxisAlignItems') {
        const modes: Record<string, AutoLayout['justify']> = {
          MIN: 'start', CENTER: 'center', MAX: 'end',
          SPACE_BETWEEN: 'space-between', SPACE_AROUND: 'space-around', SPACE_EVENLY: 'space-evenly',
        }
        const raw = String(value)
        const mode = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!mode) throw new PluginApiError('unsupported_api', `primaryAxisAlignItems ${raw} is not available`)
        working.layout.justify = mode
      } else {
        const modes: Record<string, AutoLayout['align']> = { MIN: 'start', CENTER: 'center', MAX: 'end' }
        if (working.layout.mode === 'horizontal') modes.BASELINE = 'baseline'
        const raw = String(value)
        const mode = Object.hasOwn(modes, raw) ? modes[raw] : undefined
        if (!mode) throw new PluginApiError('unsupported_api', `counterAxisAlignItems ${raw} is not available`)
        working.layout.align = mode
      }
      patch.layout = {
        ...working.layout,
        padding: [...working.layout.padding] as AutoLayout['padding'],
        ...(working.layout.gridColumns ? { gridColumns: working.layout.gridColumns.map(t => ({ ...t })) } : {}),
        ...(working.layout.gridRows ? { gridRows: working.layout.gridRows.map(t => ({ ...t })) } : {}),
      }
    } else if (key === 'relativeTransform') working.transform = relativeMatrix(value)
    else if (key === 'primaryAxisSizingMode' || key === 'counterAxisSizingMode') {
      const mode = String(value) === 'AUTO' ? 'hug' : String(value) === 'FIXED' ? 'fixed' : ''
      if (!mode) throw new PluginApiError('unsupported_api', `${key} ${String(value)} is not available`)
      if (!working.layout || working.layout.mode === 'none' || working.layout.mode === 'grid') {
        if (key === 'primaryAxisSizingMode') working.pendingPrimaryAxisSizing = mode
        else working.pendingCounterAxisSizing = mode
      } else {
        const horizontal = working.layout.mode === 'horizontal'
        const widthAxis = key === 'primaryAxisSizingMode' ? horizontal : !horizontal
        working.sizing = { ...(working.sizing ?? defaultSizing()) }
        if (widthAxis) working.sizing.width = mode
        else working.sizing.height = mode
        patch.sizing = { ...working.sizing }
      }
    } else if (key === 'handleMirroring') {
      if (working.kind !== 'vector') throw new PluginApiError('invalid_kind', 'handleMirroring is only available on vectors')
      const mirroring = String(value)
      if (mirroring !== 'NONE' && mirroring !== 'ANGLE' && mirroring !== 'ANGLE_AND_LENGTH') {
        throw new PluginApiError('invalid_value', `handleMirroring ${mirroring} is not valid`)
      }
      working.handleMirroring = mirroring
      if (nodeId && !_dryRun) committedHandleMirroring.set(nodeId, mirroring)
    } else if (key === 'layoutWrap' || key === 'counterAxisSpacing' || key === 'counterAxisAlignContent') {
      if (!working.layout || working.layout.mode === 'none') throw new PluginApiError('invalid_value', 'Set layoutMode before wrap or counter-axis properties')
      if (key === 'layoutWrap') {
        if (value !== 'NO_WRAP' && value !== 'NONE' && value !== 'WRAP') throw new PluginApiError('unsupported_api', `layoutWrap ${String(value)} is not available`)
        working.layout.wrap = value === 'WRAP'
        if (!working.layout.wrap) delete working.layout.alignContent
      } else if (key === 'counterAxisSpacing') {
        if (value === null) {
          working.layout.lineGap = working.layout.gap
          working.counterAxisLinked = true
        } else {
          working.layout.lineGap = finite(value, 'counterAxisSpacing', 0, LAYOUT_GAP_LIMIT)
          working.counterAxisLinked = false
        }
      } else {
        if (!working.layout.wrap) throw new PluginApiError('invalid_value', 'Set layoutWrap to WRAP before counterAxisAlignContent')
        if (value !== 'AUTO' && value !== 'SPACE_BETWEEN') throw new PluginApiError('unsupported_api', `counterAxisAlignContent ${String(value)} is not available`)
        if (value === 'AUTO') delete working.layout.alignContent
        else working.layout.alignContent = 'space-between'
      }
      patch.layout = {
        ...working.layout,
        padding: [...working.layout.padding] as AutoLayout['padding'],
        ...(working.layout.gridColumns ? { gridColumns: working.layout.gridColumns.map(t => ({ ...t })) } : {}),
        ...(working.layout.gridRows ? { gridRows: working.layout.gridRows.map(t => ({ ...t })) } : {}),
      }
    } else if (key === 'layoutPositioning') {
      if (value !== 'AUTO' && value !== 'ABSOLUTE') throw new PluginApiError('unsupported_api', `layoutPositioning ${String(value)} is not available`)
      working.sizing = { ...(working.sizing ?? defaultSizing()), absolute: value === 'ABSOLUTE' }
      patch.sizing = { ...working.sizing }
    } else if (key === 'minWidth' || key === 'maxWidth' || key === 'minHeight' || key === 'maxHeight') {
      working.sizing = { ...(working.sizing ?? defaultSizing()) }
      const limit = value === null ? (key.startsWith('min') ? 0.01 : 1e7) : finite(value, key, key.startsWith('min') ? 0.01 : 0.01, 1e7)
      working.sizing[key] = limit
      patch.sizing = { ...working.sizing }
    } else if (key === 'layoutAlign' || key === 'layoutGrow') {
      working.sizing = { ...(working.sizing ?? defaultSizing()) }
      if (key === 'layoutGrow') {
        const grow = finite(value, 'layoutGrow', 0, 1)
        const modeValue = grow > 0 ? 'fill' : 'fixed'
        if (parentLayoutMode === 'vertical') working.sizing.height = modeValue
        else working.sizing.width = modeValue
      } else {
        const modes: Record<string, Sizing['alignSelf']> = { MIN: 'start', CENTER: 'center', MAX: 'end', STRETCH: 'stretch', INHERIT: null }
        if (!Object.prototype.hasOwnProperty.call(modes, String(value)))
          throw new PluginApiError('unsupported_api', `layoutAlign ${String(value)} is not available`)
        working.sizing.alignSelf = modes[String(value)]
      }
      patch.sizing = { ...working.sizing }
    } else if (key === 'layoutSizingHorizontal' || key === 'layoutSizingVertical') {
      const modes: Record<string, Sizing['width']> = { FIXED: 'fixed', HUG: 'hug', FILL: 'fill' }
      const raw = String(value)
      const mode = Object.hasOwn(modes, raw) ? modes[raw] : undefined
      if (!mode) throw new PluginApiError('unsupported_api', `${key} ${raw} is not available`)
      working.sizing = { ...(working.sizing ?? defaultSizing()) }
      if (key === 'layoutSizingHorizontal') working.sizing.width = mode
      else working.sizing.height = mode
      patch.sizing = { ...working.sizing }
    } else if (key === 'constraints') {
      const spec = record(value, 'constraints')
      const horizontalKey = String(spec.horizontal)
      const verticalKey = String(spec.vertical)
      const horizontal = Object.hasOwn(FIGMA_TO_ALIGN, horizontalKey) ? FIGMA_TO_ALIGN[horizontalKey] : undefined
      const vertical = Object.hasOwn(FIGMA_TO_ALIGN, verticalKey) ? FIGMA_TO_ALIGN[verticalKey] : undefined
      if (!horizontal || !vertical) throw new PluginApiError('unsupported_api', 'constraints must use MIN, CENTER, MAX, STRETCH, or SCALE')
      working.constraints = { horizontal, vertical, referenceWidth: null, referenceHeight: null }
      patch.constraints = working.constraints
    } else if (!applyFigmaMaskAssignment(working, key, value, patch)) throw new PluginApiError('unsupported_api', `${key} is not available on this plugin host`)
    if (key === 'x' || key === 'y' || key === 'rotation' || key === 'relativeTransform') patch.transform = [...working.transform]
    if (key === 'width') patch.width = working.width
    if (key === 'height') patch.height = working.height
  }
  function compileAssignments(working: Working, assignments: Assignment[], nodeId?: string, parentLayoutMode: AutoLayout['mode'] | null = null, variableCommands?: Command[]) {
    const patch: Record<string, unknown> = {}
    for (const assignment of assignments) applyAssignment(working, assignment, patch, nodeId, false, parentLayoutMode, variableCommands)
    if (patch.sizing && working.sizing) {
      if (working.sizing.minWidth > working.sizing.maxWidth) {
        throw new PluginApiError('invalid_value', 'minWidth cannot exceed maxWidth')
      }
      if (working.sizing.minHeight > working.sizing.maxHeight) {
        throw new PluginApiError('invalid_value', 'minHeight cannot exceed maxHeight')
      }
    }
    return patch
  }
  function compile(
    list: Command[],
    pageId: string,
    selections: Map<string, string[]> = new Map(pageSelections),
    groupPositionPrecompensated: Set<string> = new Set(flushedGroupPrecompensated),
    doc: DesignDocument = currentDoc(),
  ): AutomationOp[] {
    if (!list.length) return []
    const ops: AutomationOp[] = []
    const synthetic = new Map<string, Working>()
    // Pure Sketch fit patches only update existing geometry. The identical
    // compiler loop needs no parent topology until a structural/mixed batch.
    const parentById = list.every(command => command.type === 'sketchFitGeometry')
      ? new Map<string, string>() : collectParents(doc)
    const childOrder = createFigmaChildOrder(doc, id => synthetic.has(id))
    const groupRemaining = new Map<string, Set<string>>()
    const kindOf = (nodeId: string): Kind | undefined => synthetic.get(nodeId)?.kind ?? projectedNode(doc, nodeId)?.kind
    const parentLayoutModeOf = (nodeId: string): AutoLayout['mode'] | null => {
      const parentId = parentById.get(nodeId)
      if (!parentId) return null
      const pendingParent = synthetic.get(parentId)
      if (pendingParent) return pendingParent.layout?.mode ?? null
      return projectedNode(doc, parentId)?.layout?.mode ?? null
    }
    let page = pageId
    for (let listIndex = 0; listIndex < list.length; listIndex++) {
      const command = list[listIndex]
      if (command.type === 'create') {
        const working = defaults(command.kind, command.id)
        const listAssignments = command.kind === 'text'
          ? [
              { key: 'characters', value: '' },
              ...(!options.sketchCompatibility ? [{ key: 'textAutoResize', value: 'WIDTH_AND_HEIGHT' }] : []),
              ...command.assignments,
            ]
          : command.assignments
        parentById.set(command.id, page)
        const patch = compileAssignments(working, listAssignments, command.id, parentLayoutModeOf(command.id), list)
        const sketchFontFamily = patch.__sketchFontFamily as { nodeId?: string; family: string } | undefined
        delete patch.__sketchFontFamily
        if (command.kind === 'vector') patch.network = { vertices: [], edges: [], fillRule: 'nonzero' }
        synthetic.set(command.id, working); childOrder.create(command.id, page)
        ops.push({
          method: 'node.create',
          params: { id: command.id, kind: command.kind, parentId: page, x: working.transform[4], y: working.transform[5], width: working.width, height: working.height, ...(Object.keys(patch).length ? { patch } : {}) },
        })
        if (sketchFontFamily) {
          ops.push({ method: SKETCH_FONT_FAMILY_EXTENSION, params: { nodeId: command.id, family: sketchFontFamily.family } })
        }
        if (command.sketchOrdinary) ops.push({ method: 'plugin.sketch.markOrdinaryGroup', params: { id: command.id } })
      } else if (command.type === 'sketchSection') {
        const { id, parentId, name, box, childTransforms } = command
        parentById.set(id, parentId)
        const section = defaults('section', id)
        section.transform = translate(box.x, box.y)
        section.width = box.width
        section.height = box.height
        synthetic.set(id, section); childOrder.create(id, parentId)
        ops.push({ method: 'node.create', params: { id, kind: 'section', parentId, ...box, patch: { name } } })
        if (childTransforms.size) {
          ops.push({ method: 'node.move', params: { ids: [...childTransforms.keys()], parentId: id, preserveWorld: true } })
          for (const [childId, transform] of childTransforms) {
            childOrder.move(childId, parentById.get(childId), id, undefined); parentById.set(childId, id)
            const working = synthetic.get(childId) ?? fromDocument(childId)
            working.transform = [...transform] as Matrix
            synthetic.set(childId, working)
          }
        }
      } else if (command.type === 'update') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        const patch = compileAssignments(working, command.assignments, command.id, parentLayoutModeOf(command.id), list)
        const sketchFontFamily = patch.__sketchFontFamily as { nodeId?: string; family: string } | undefined
        delete patch.__sketchFontFamily
        synthetic.set(command.id, working)
        const currentParent = parentById.get(command.id)
        if (
          currentParent &&
          kindOf(currentParent) === 'group' &&
          command.assignments.some(a => a.key === 'x' || a.key === 'y' || a.key === 'relativeTransform')
        ) {
          groupPositionPrecompensated.add(command.id)
        }
        if (Object.keys(patch).length || sketchFontFamily) {
          if (sketchFontFamily) {
            ops.push({ method: SKETCH_FONT_FAMILY_EXTENSION, params: { nodeId: command.id, family: sketchFontFamily.family } })
          }
          // If a guest unlocked a node and edited other fields in the same turn
          // (e.g. `node.locked = false; node.visible = true`), unlock first so
          // automation's single-key unlock rule accepts the subsequent write (#4628).
          const unlockedFirst = patch.locked === false && Object.keys(patch).length > 1 &&
            command.assignments.some(a => a.key === 'locked' && a.value === false)
          if (unlockedFirst) {
            const { locked: _unlocked, ...rest } = patch
            ops.push({ method: 'node.update', params: { ids: [command.id], patch: { locked: false } } })
            ops.push({ method: 'node.update', params: { ids: [command.id], patch: rest } })
          } else {
            ops.push({ method: 'node.update', params: { ids: [command.id], patch } })
          }
        }
      } else if (command.type === 'exportSettings') {
        ops.push({ method: 'plugin.figma.setExportSettings', params: { id: command.id, rows: command.rows } })
      } else if (command.type === 'rescaleGeometry') {
        synthetic.set(command.id, cloneWorking(command.working))
        for (const path of command.unboundPaths ?? []) ops.push({ method: 'variable.unbind', params: { nodeId: command.id, path } })
        for (const field of command.unappliedStyles ?? []) ops.push({ method: 'style.unapply', params: { nodeId: command.id, field } })
        ops.push({ method: 'node.update', params: { ids: [command.id], patch: command.patch } })
      } else if (command.type === 'sketchTextSpacing') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        working.textStyle = sketchTextSpacingStyle(working, command.mode) ?? null
        synthetic.set(command.id, working)
        ops.push({ method: 'plugin.sketch.textSpacing', params: { id: command.id, mode: command.mode } })
      } else if (command.type === 'sketchInstanceOverride') {
        ops.push({ method: sketchInstanceOverrideExtension.name, params: command.params })
      } else if (command.type === 'sketchSourceOverride') {
        ops.push({ method: sketchSourceOverrideExtension.name, params: command.params })
      } else if (command.type === 'sketchMask') {
        ops.push({ method: 'plugin.sketch.setMask', params: command.params })
      } else if (command.type === 'sketchFitGeometry') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        Object.assign(working, command.patch)
        synthetic.set(command.id, working)
        ops.push({ method: 'node.update', params: { ids: [command.id], patch: command.patch } })
      } else if (command.type === 'constraintGeometry') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        Object.assign(working, command.patch)
        synthetic.set(command.id, working)
        ops.push({ method: 'node.update', params: { ids: [command.id], patch: command.patch } })
      } else if (command.type === 'textRange') {
        const working = synthetic.get(command.id) ?? fromDocument(command.id)
        working.text = command.text
        working.textRuns = structuredClone(command.textRuns)
        if (command.textStyleChanged) working.textStyle = command.textStyle ? structuredClone(command.textStyle) : null
        synthetic.set(command.id, working)
        const patch: Record<string, unknown> = { text: command.text, textRuns: command.textRuns }
        if (command.textStyleChanged) patch.textStyle = command.textStyle
        ops.push({
          method: 'node.update',
          params: { ids: [command.id], patch },
        })
      } else if (command.type === 'vectorNetwork') {
        const patch: Record<string, unknown> = { network: command.network, vectorGeometry: null }
        if (command.box) {
          const working = synthetic.get(command.id) ?? fromDocument(command.id)
          const { x, y, width, height } = command.box
          working.transform = multiply(working.transform, translate(x, y))
          working.width = Math.max(1e-6, width)
          working.height = Math.max(1e-6, height)
          synthetic.set(command.id, working)
          Object.assign(patch, { transform: working.transform, width: working.width, height: working.height })
        }
        ops.push({ method: 'node.update', params: { ids: [command.id], patch } })
      } else if (command.type === 'remove') {
        groupPositionPrecompensated.delete(command.id)
        const owners = new Map<string, string>()
        for (let cur: string | undefined = command.id; cur; cur = parentById.get(cur)) {
          const owner = parentById.get(cur)
          if (owner) owners.set(cur, owner)
        }
        const deleteStart = ops.length
        appendPluginRemoveOps(ops, doc, parentById, groupRemaining, command.id, kindOf)
        for (let i = deleteStart; i < ops.length; i++) {
          const ids = ops[i].method === 'node.delete' ? (ops[i].params?.ids as string[] | undefined) : undefined
          if (ids) for (const deletedId of ids) childOrder.remove(deletedId, owners.get(deletedId))
        }
      } else if (command.type === 'move') {
        // Coalesce consecutive append-to-same-parent moves from one source
        // parent (for example clearing a transient plugin group) into a single
        // atomic node.move instead of paying per-child document traversal.
        const source = parentById.get(command.id)
        const coalescible = command.index === undefined && command.indexMode !== 'final' &&
          !groupPositionPrecompensated.has(command.id) && source !== undefined && source !== command.parentId
        if (coalescible) {
          const ids = [command.id]
          const seen = new Set(ids)
          let end = listIndex
          while (end + 1 < list.length) {
            const next = list[end + 1]
            if (next.type !== 'move' || next.index !== undefined || next.indexMode === 'final' ||
                next.parentId !== command.parentId || parentById.get(next.id) !== source ||
                seen.has(next.id) || groupPositionPrecompensated.has(next.id)) break
            seen.add(next.id)
            ids.push(next.id)
            end += 1
          }
          if (ids.length > 1) {
            const owners = new Map<string, string>()
            for (let cur: string | undefined = source; cur; cur = parentById.get(cur)) {
              const owner = parentById.get(cur)
              if (owner) owners.set(cur, owner)
            }
            for (const id of ids) childOrder.move(id, source, command.parentId, undefined)
            const opStart = ops.length
            appendPluginMoveManyOps(ops, doc, parentById, groupRemaining, { ids, parentId: command.parentId }, kindOf)
            for (let i = opStart; i < ops.length; i++) {
              const deletedIds = ops[i].method === 'node.delete' ? (ops[i].params?.ids as string[] | undefined) : undefined
              if (deletedIds) for (const deletedId of deletedIds) childOrder.remove(deletedId, owners.get(deletedId))
            }
            listIndex = end
            continue
          }
        }
        const precompensated = groupPositionPrecompensated.delete(command.id)
        appendInsertChildMove(
          ops,
          doc,
          parentById,
          groupRemaining,
          command,
          kindOf,
          childOrder,
          precompensated ? false : undefined,
        )
      }
      else if (command.type === 'selection') {
        if (command.pageId && command.pageId !== page) selections.set(command.pageId, [...command.ids])
        else ops.push({ method: 'selection.set', params: { ids: command.ids } })
      }
      else if (command.type === 'setPage') {
        ops.push({ method: 'page.setCurrent', params: { id: command.id } })
        page = command.id
        const pending = selections.get(command.id)
        if (pending) {
          selections.delete(command.id)
          ops.push({ method: 'selection.set', params: { ids: pending } })
        }
      }
      else if (command.type === 'createPage') {
        ops.push({ method: 'page.create', params: { id: command.id, ...(command.name ? { name: command.name } : {}), makeCurrent: command.makeCurrent } })
        childOrder.createEmpty(command.id); if (command.makeCurrent) page = command.id
      } else if (command.type === 'renamePage') ops.push({ method: 'page.update', params: { id: command.id, patch: { name: command.name } } })
      else if (command.type === 'reorderPage') ops.push({ method: 'page.reorder', params: { id: command.id, index: command.index } })
      else if (command.type === 'styleCreate') ops.push({ method: 'style.create', params: { id: command.id, name: command.name, kind: command.kind, value: command.value, ...(command.strokes ? { strokes: command.strokes } : {}), ...(command.bindings !== undefined ? { bindings: command.bindings } : {}), ...(command.hiddenFromPublishing !== undefined ? { hiddenFromPublishing: command.hiddenFromPublishing } : {}) } })
      else if (command.type === 'styleUpdate') {
        const params: Record<string, unknown> = { styleId: command.id }
        if (command.name !== undefined) params.name = command.name
        if (command.value !== undefined) params.value = command.value
        if (command.strokes !== undefined) params.strokes = command.strokes
        if (command.bindings !== undefined) params.bindings = command.bindings
        if (command.hiddenFromPublishing !== undefined) params.hiddenFromPublishing = command.hiddenFromPublishing
        ops.push({ method: 'style.update', params })
      } else if (command.type === 'styleApply') {
        if (!command.styleId && command.materializeStrokes) {
          ops.push({ method: 'node.update', params: { ids: [command.nodeId], patch: { strokes: command.materializeStrokes } } })
        }
        ops.push(command.styleId
          ? { method: 'style.apply', params: { nodeId: command.nodeId, field: command.field, styleId: command.styleId } }
          : { method: 'style.unapply', params: { nodeId: command.nodeId, field: command.field } })
      } else if (command.type === 'styleDelete') ops.push({ method: 'style.delete', params: { styleId: command.id } })
      else if (command.type === 'collectionCreate') ops.push({ method: 'collection.create', params: { id: command.id, name: command.name, modes: command.modes, defaultMode: command.modes[0] } })
      else if (command.type === 'collectionAddMode') ops.push({ method: 'collection.addMode', params: { collectionId: command.id, mode: command.mode } })
      else if (command.type === 'collectionRenameMode') ops.push({ method: 'collection.renameMode', params: { collectionId: command.id, mode: command.mode, name: command.name } })
      else if (command.type === 'collectionRemoveMode') ops.push({ method: 'collection.deleteMode', params: { collectionId: command.id, mode: command.mode } })
      else if (command.type === 'variableCreate') ops.push({ method: 'variable.create', params: { id: command.id, name: command.name, collectionId: command.collectionId, kind: command.kind, values: command.values } })
      else if (command.type === 'variableUpdateMeta') {
        const params: Record<string, unknown> = { variableId: command.id }
        if (command.name !== undefined) params.name = command.name
        if (command.description !== undefined) params.description = command.description
        if (command.scopes !== undefined) params.scopes = command.scopes
        if (command.codeSyntax !== undefined) params.codeSyntax = command.codeSyntax
        if (command.hiddenFromPublishing !== undefined) params.hiddenFromPublishing = command.hiddenFromPublishing
        ops.push({ method: 'variable.update', params })
      }
      else if (command.type === 'variableSet') ops.push({ method: 'variable.setValue', params: { variableId: command.id, mode: command.mode, value: command.value } })
      else if (command.type === 'variableBind') ops.push(command.variableId
        ? { method: 'variable.bind', params: { nodeId: command.nodeId, path: command.path, variableId: command.variableId } }
        : { method: 'variable.unbind', params: { nodeId: command.nodeId, path: command.path } })
    }
    return ops
  }
  return { defaults, workingFromNode, applyAssignment, compile }
}
