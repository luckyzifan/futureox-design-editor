import {
  blank,
  container,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  gradientBlurNode,
  imageAdjustsNode,
  LAYOUT_GAP_LIMIT,
  localToolsNode,
  localVariableModesNode,
  node,
  paint,
  patternTilesNode,
  schema20Node,
  schema33Node,
  schema37Node,
  strokeMarkersNode,
  uid,
  validGridTrack,
  validateDocument,
  type AutoLayout,
  type Constraints,
  type CurveCommand,
  type DesignDocument,
  type DesignNode,
  type Effect,
  type Matrix,
  type Network,
  type Paint,
  type Sizing,
  type Stroke,
  type VectorGeometry,
} from './model'
import { overrideFields } from './components'
import { utf8ByteLength } from './shared/encoding'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import { importDesignDependencies, remapDesignDependencies } from './design-system'
import { clearWholeTextRunColor, importFonts } from './text'
import { allParents, multiply } from './geometry'
import { tryInverse } from './commands/affine'
import { transformRepeatPivot, translateRepeatPivot } from './repeat-transforms'
import { isEmbeddedRasterUri } from './embedded-raster'
import { isRasterReference } from './raster-assets'
import { hasExtendedPrototypeTriggers, isPrototypeTrigger, normalizePrototypeKey, PROTOTYPE_TRIGGER_SCHEMA } from './prototype-triggers'
import { clearAllPrototypeExtendedKeys, hydratePrototypeExtendedKeys, writePrototypeInteractionKey } from './prototype-key-bindings'
import { rebaseNodeAnimations } from './animation-rebase'
import { profileTopology, syncProfileSeamAt } from './stroke-profile'
import {
  hasSchema43Features,
  hasSchema44Features,
  prototypeInteractionNeedsSchema38,
  schema15Node,
  SHADER_CODE_LAYER_SCHEMA,
  supportsIndividualStrokes,
  TEXT_BASELINE_OFFSET_SCHEMA,
} from './schema-features'
import { kernelLayoutReady, kernelScaleGeometry } from './kernel/picking'
import { hasLogic, validateLogicActions } from './prototype-logic'
import { isSafePrototypeUrl, prototypeNeedsSchema12, type PrototypeAction } from './prototype'
type PrototypeEvent = NonNullable<DesignDocument['prototype']>['interactions'][string][number]
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { protectedPageIds } from './fig-document'
import { isEffectivelyLocked } from './layer-lock'
import {
  clearSketchExportFormatFields,
  readLayerExportOptions,
  readSketchExportAffixMode,
  readSketchExportSize,
  setLayerExportOptions,
  setSketchExportAffixMode,
  setSketchExportSize,
} from './export-metadata'
import { absoluteSizing, clearGridPlacement, clearNonLayoutSizing } from './layout-sizing'
import { isSketchInstanceTintPaint } from './sketch-tint-fills'
import { readSharedStyleFade } from './sketch-shared-fade'
import { sanitizeDesignSystemForUnmanaged, sanitizeNodeForUnmanaged } from './unmanaged-colors'
import { copyReferencedRasterAssets } from './raster-assets'

export const PROPERTY_PREFIX = 'FUTUREOX-DESGIN-PROPERTIES-V1\n'
export type PropertyKind = 'all' | 'fills' | 'strokes' | 'effects'
export type SelectivePasteKind =
  | 'fills-append'
  | 'fills-replace'
  | 'image-as-fill'
  | 'borders-append'
  | 'borders-replace'
  | 'shadows-append'
  | 'shadows-replace'
  | 'inner-shadows-append'
  | 'inner-shadows-replace'
  | 'effects'
  | 'position'
  | 'size'
  | 'layout'
  | 'interactions'

export type SelectiveClipboardMeta = {
  position?: { x: number; y: number }
  size?: { width: number; height: number }
  layout?: {
    layout?: AutoLayout
    sizing?: Sizing
    constraints?: Constraints
    smartLayout?: string
  }
  interactions?: PrototypeEvent[]
  styleIncludesCorners?: boolean
}

export type PropertyClipboardPacket = {
  kind: PropertyKind
  document: DesignDocument
  node: DesignNode
  selective?: SelectiveClipboardMeta
  styleIncludesCorners: boolean
}

const MAX_STACK_ITEMS = 16
const appearance = [
  'opacity',
  'blend',
  'fills',
  'strokes',
  'strokeWeights',
  'effects',
  'layout',
  'sketchFade',
  'spatial',
  'radii',
  'cornerStyle',
  'cornerStyles',
  'autoCorners',
  'smoothing',
  'cornerRadius',
  'layoutGrids',
  'clip',
  'exportSettings',
] as const
const cornerFields = new Set(['radii', 'cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing', 'cornerRadius'])
const typography = ['fontSize', 'textStyle'] as const
const NODE_TARGETED_ACTIONS = new Set(['navigate', 'swap-with', 'overlay', 'swap-overlay', 'scroll-to', 'change-to', 'set-visibility'])
const SELF_FORBIDDEN_TARGET_ACTIONS = new Set(['navigate', 'swap-with', 'overlay', 'swap-overlay', 'scroll-to', 'change-to'])
const ANIMATION_BRIDGE_ACTIONS = new Set(['play-animation', 'pause-animation', 'stop-animation'])

function fields(kind: PropertyKind, text: boolean): string[] {
  return kind === 'all'
    ? [...appearance, ...(text ? typography : [])]
    : kind === 'strokes'
      ? ['strokes', 'strokeWeights']
      : kind === 'effects'
        ? ['effects', 'sketchFade', 'spatial']
        : [kind]
}

function keepReferences(n: DesignNode, allowed: string[]) {
  const nextBindings = Object.fromEntries(Object.entries(n.bindings || {}).filter(([key]) => allowed.includes(key.split('.')[0])))
  if (Object.keys(nextBindings).length) n.bindings = nextBindings
  else delete n.bindings
  const nextStyleRefs = Object.fromEntries(Object.entries(n.styleRefs || {}).filter(([key]) => allowed.includes(key)))
  if (Object.keys(nextStyleRefs).length) n.styleRefs = nextStyleRefs
  else delete n.styleRefs
  if (!n.styleRefs?.fills) delete n.sketchLayerStyleOverridden
  if (!n.styleRefs?.textStyle) delete n.sketchTextStyleOverridden
}

function sourceStyleIncludesCorners(doc: DesignDocument, n: DesignNode): boolean {
  // Sketch's Paste Style includes a plain shape's own corners. Only a linked
  // layer style with Include Corners turned off omits them (#4738).
  const fillStyleId = n.styleRefs?.fills
  if (!fillStyleId) return true
  const style = doc.designSystem?.styles[fillStyleId]
  return style?.kind === 'paint' ? style.sketchCorners?.enabled === true : true
}

function captureSelectiveMeta(source: DesignDocument, original: DesignNode): SelectiveClipboardMeta {
  const meta: SelectiveClipboardMeta = {
    position: { x: original.transform[4], y: original.transform[5] },
    size: { width: original.width, height: original.height },
  }
  const smartLayout = readSketchNodeBinding(source, original, 'sketchInferredGroupLayout')
  if (original.layout || original.sizing || original.constraints || smartLayout) {
    meta.layout = {
      ...(original.layout ? { layout: cloneValue(original.layout) } : {}),
      ...(original.sizing ? { sizing: cloneValue(original.sizing) } : {}),
      ...(original.constraints ? { constraints: cloneValue(original.constraints) } : {}),
      ...(smartLayout ? { smartLayout } : {}),
    }
  }
  const events = source.prototype?.interactions?.[original.id]
  if (events?.length) meta.interactions = cloneValue(hydratePrototypeExtendedKeys(source, original.id, events))
  if (sourceStyleIncludesCorners(source, original)) meta.styleIncludesCorners = true
  return meta
}

const COORDINATE_LIMIT = 1e7
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const boundedNumber = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
const validSizeDimension = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= COORDINATE_LIMIT
const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every(key => keys.includes(key))

const LAYOUT_KEYS = [
  'mode', 'gap', 'lineGap', 'padding', 'wrap', 'reverseFlow', 'bordersAffectLayout',
  'stackingOrder', 'alignContent', 'sketchWrapAlignment', 'justify', 'align', 'columns',
  'fillRows', 'gridColumns', 'gridRows',
] as const
const LAYOUT_JUSTIFY = ['start', 'center', 'end', 'stretch', 'space-between', 'space-around', 'space-evenly', 'unsafe-center', 'unsafe-end']
const LAYOUT_ALIGN = ['start', 'center', 'end', 'stretch', 'unsafe-center', 'unsafe-end']
const LAYOUT_WRAP_ALIGN = ['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly']
const SIZING_KEYS = [
  'width', 'height', 'widthRatio', 'heightRatio', 'minWidth', 'minHeight', 'maxWidth',
  'maxHeight', 'absolute', 'alignSelf', 'justifySelf', 'columnSpan', 'rowSpan', 'columnStart', 'rowStart',
] as const
const SIZE_MODES = ['fixed', 'hug', 'fill', 'relative']
const CONSTRAINT_KEYS = ['horizontal', 'vertical', 'referenceWidth', 'referenceHeight', 'unclampedWidth', 'unclampedHeight', 'frameScoped'] as const
const CONSTRAINT_ANCHORS = ['start', 'center', 'end', 'stretch', 'scale']

function validAutoLayoutValue(raw: unknown): raw is AutoLayout {
  if (!isRecord(raw) || !hasOnlyKeys(raw, LAYOUT_KEYS)) return false
  const l = { ...defaultLayout(), ...raw } as Record<string, unknown>
  if (!['none', 'horizontal', 'vertical', 'grid'].includes(l.mode as string)) return false
  if (!boundedNumber(l.gap, -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT) ||
      !boundedNumber(l.lineGap, -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT)) return false
  if (!Array.isArray(l.padding) || l.padding.length !== 4 || !l.padding.every(v => boundedNumber(v, 0, 1e5))) return false
  if (typeof l.wrap !== 'boolean' || typeof l.fillRows !== 'boolean') return false
  if (l.reverseFlow !== undefined && typeof l.reverseFlow !== 'boolean') return false
  if (l.bordersAffectLayout !== undefined && typeof l.bordersAffectLayout !== 'boolean') return false
  if (l.stackingOrder !== undefined && !['first-on-top', 'last-on-top'].includes(l.stackingOrder as string)) return false
  if (l.sketchWrapAlignment !== undefined && !LAYOUT_WRAP_ALIGN.includes(l.sketchWrapAlignment as string)) return false
  if (l.alignContent !== undefined && (l.wrap !== true || l.alignContent !== 'space-between')) return false
  if (!Number.isInteger(l.columns) || !boundedNumber(l.columns, 1, 64)) return false
  if (!LAYOUT_JUSTIFY.includes(l.justify as string)) return false
  const align = l.align as string
  if (!LAYOUT_ALIGN.includes(align) && !(align === 'baseline' && l.mode === 'horizontal')) return false
  if (l.gridColumns !== undefined && (!Array.isArray(l.gridColumns) || l.gridColumns.length > 64 ||
      (l.gridColumns.length > 0 && l.gridColumns.length !== l.columns) || !l.gridColumns.every(validGridTrack))) return false
  if (l.gridRows !== undefined && (!Array.isArray(l.gridRows) || l.gridRows.length > 64 ||
      !l.gridRows.every(validGridTrack))) return false
  return true
}

function validSizingValue(raw: unknown): raw is Sizing {
  if (!isRecord(raw) || !hasOnlyKeys(raw, SIZING_KEYS)) return false
  const z = { ...defaultSizing(), ...raw } as Record<string, unknown>
  if (!SIZE_MODES.includes(z.width as string) || !SIZE_MODES.includes(z.height as string)) return false
  if (!boundedNumber(z.minWidth, 0.01, COORDINATE_LIMIT) || !boundedNumber(z.minHeight, 0.01, COORDINATE_LIMIT)) return false
  if (!boundedNumber(z.maxWidth, z.minWidth as number, COORDINATE_LIMIT) ||
      !boundedNumber(z.maxHeight, z.minHeight as number, COORDINATE_LIMIT)) return false
  if (typeof z.absolute !== 'boolean') return false
  if (z.alignSelf !== null && !['start', 'center', 'end', 'stretch'].includes(z.alignSelf as string)) return false
  if (z.justifySelf !== undefined && z.justifySelf !== null &&
      !['start', 'center', 'end', 'stretch'].includes(z.justifySelf as string)) return false
  if (!Number.isInteger(z.columnSpan) || !boundedNumber(z.columnSpan, 1, 64) ||
      !Number.isInteger(z.rowSpan) || !boundedNumber(z.rowSpan, 1, 64)) return false
  if (z.columnStart !== undefined && (!Number.isInteger(z.columnStart) || !boundedNumber(z.columnStart, 1, 64))) return false
  if (z.rowStart !== undefined && (!Number.isInteger(z.rowStart) || !boundedNumber(z.rowStart, 1, 256))) return false
  for (const [mode, ratio] of [[z.width, z.widthRatio], [z.height, z.heightRatio]] as const) {
    if ((mode === 'relative' || ratio !== undefined) && !boundedNumber(ratio, 0, 100)) return false
  }
  return true
}

function validConstraintsValue(raw: unknown): raw is Constraints {
  if (!isRecord(raw) || !hasOnlyKeys(raw, CONSTRAINT_KEYS)) return false
  if (raw.horizontal !== undefined && !CONSTRAINT_ANCHORS.includes(raw.horizontal as string)) return false
  if (raw.vertical !== undefined && !CONSTRAINT_ANCHORS.includes(raw.vertical as string)) return false
  for (const key of ['referenceWidth', 'referenceHeight'] as const) {
    const value = raw[key]
    if (value !== undefined && value !== null && !boundedNumber(value, 0.01, COORDINATE_LIMIT)) return false
  }
  for (const key of ['unclampedWidth', 'unclampedHeight'] as const) {
    const value = raw[key]
    if (value !== undefined && value !== null && !boundedNumber(value, -COORDINATE_LIMIT, COORDINATE_LIMIT)) return false
  }
  if (raw.frameScoped !== undefined && typeof raw.frameScoped !== 'boolean') return false
  return true
}

const INTERACTION_KEYS = ['trigger', 'actions', 'delayMs', 'mediaHitTimeMs', 'condition', 'key', 'endActions'] as const
const ACTION_KEYS = [
  'url', 'openInNewTab', 'transitionStyle', 'springPreset', 'springParams', 'expression', 'thenActions',
  'elseActions', 'kind', 'target', 'value', 'durationMs', 'easingCurve', 'overlayPosition', 'targetVariable',
  'targetVariableModeId', 'targetVariableSetId', 'targetVariableSetKey', 'targetVariableData', 'mediaAction',
  'mediaSkipByAmount', 'mediaSkipToTime', 'transitionShouldSmartAnimate', 'transitionOverridesEnabled',
  'transitionPreserveScroll', 'transitionResetScrollPosition', 'transitionResetInteractiveComponents',
  'transitionResetVideoPosition', 'scrollOffset', 'alignX', 'alignY', 'transitionDurationVar', 'transitionEasingVar', 'clipId',
] as const
const ACTION_KINDS = new Set([
  'if', 'navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'open-link', 'media',
  'set-visibility', 'play-animation', 'pause-animation', 'stop-animation', 'back', 'close-overlay',
  'scroll-to', 'set-variable',
])
const ACTION_STRING_FIELDS = [
  'url', 'transitionStyle', 'springPreset', 'easingCurve', 'target', 'targetVariable',
  'targetVariableModeId', 'targetVariableSetId', 'targetVariableSetKey', 'mediaAction',
  'transitionDurationVar', 'transitionEasingVar', 'clipId',
] as const
const ACTION_BOOLEAN_FIELDS = [
  'openInNewTab', 'transitionShouldSmartAnimate', 'transitionOverridesEnabled', 'transitionPreserveScroll',
  'transitionResetScrollPosition', 'transitionResetInteractiveComponents', 'transitionResetVideoPosition',
] as const
const ACTION_NUMBER_FIELDS = ['durationMs', 'mediaSkipByAmount', 'mediaSkipToTime'] as const
const ACTION_OBJECT_FIELDS = ['springParams', 'overlayPosition', 'targetVariableData', 'scrollOffset'] as const

function validPrototypeActionShape(raw: unknown, depth = 0): raw is PrototypeAction {
  if (!isRecord(raw) || depth > 16 || !hasOnlyKeys(raw, ACTION_KEYS)) return false
  const kind = raw.kind
  if (typeof kind !== 'string' || !ACTION_KINDS.has(kind)) return false
  if (ACTION_STRING_FIELDS.some(key => raw[key] !== undefined && typeof raw[key] !== 'string')) return false
  if (ACTION_BOOLEAN_FIELDS.some(key => raw[key] !== undefined && typeof raw[key] !== 'boolean')) return false
  if (ACTION_NUMBER_FIELDS.some(key => raw[key] !== undefined && (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])))) return false
  if (ACTION_OBJECT_FIELDS.some(key => raw[key] !== undefined && !isRecord(raw[key]))) return false
  if (raw.value !== undefined && raw.value !== null &&
      !(typeof raw.value === 'string' || typeof raw.value === 'boolean' ||
        (typeof raw.value === 'number' && Number.isFinite(raw.value)))) return false
  if (raw.expression !== undefined && !isRecord(raw.expression)) return false
  if (raw.thenActions !== undefined &&
      (!Array.isArray(raw.thenActions) || raw.thenActions.length > 32 || !raw.thenActions.every(action => validPrototypeActionShape(action, depth + 1)))) return false
  if (raw.elseActions !== undefined &&
      (!Array.isArray(raw.elseActions) || raw.elseActions.length > 32 || !raw.elseActions.every(action => validPrototypeActionShape(action, depth + 1)))) return false
  if (kind === 'if') {
    if (!isRecord(raw.expression) || !Array.isArray(raw.thenActions) || !Array.isArray(raw.elseActions)) return false
  } else if (raw.thenActions !== undefined || raw.elseActions !== undefined) {
    return false
  }
  if (kind === 'open-link' && (!isSafePrototypeUrl(raw.url) ||
      (raw.openInNewTab !== undefined && typeof raw.openInNewTab !== 'boolean'))) return false
  if (kind !== 'open-link' && (raw.url !== undefined || raw.openInNewTab !== undefined)) return false
  for (const edge of [raw.alignX, raw.alignY]) {
    if (edge !== undefined && (kind !== 'scroll-to' || (edge !== 'start' && edge !== 'center' && edge !== 'end'))) return false
  }
  if (raw.scrollOffset !== undefined) {
    const offset = raw.scrollOffset as Record<string, unknown>
    if (kind !== 'scroll-to' || !hasOnlyKeys(offset, ['x', 'y']) ||
        !boundedNumber(offset.x, -COORDINATE_LIMIT, COORDINATE_LIMIT) ||
        !boundedNumber(offset.y, -COORDINATE_LIMIT, COORDINATE_LIMIT)) return false
  }
  const animationBridge = kind === 'play-animation' || kind === 'pause-animation' || kind === 'stop-animation'
  if (animationBridge && (typeof raw.clipId !== 'string' || !raw.clipId || raw.clipId.length > 128)) return false
  if (!animationBridge && raw.clipId !== undefined) return false
  return true
}

function validPrototypeEventShape(raw: unknown): raw is PrototypeEvent {
  if (!isRecord(raw) || !hasOnlyKeys(raw, INTERACTION_KEYS)) return false
  const trigger = raw.trigger
  if (!isPrototypeTrigger(trigger)) return false
  if (!Array.isArray(raw.actions) || raw.actions.length > 32 || !raw.actions.every(action => validPrototypeActionShape(action))) return false
  if (raw.endActions !== undefined) {
    if (trigger !== 'while-hovering' && trigger !== 'while-pressing') return false
    if (!Array.isArray(raw.endActions) || raw.endActions.length > 32 ||
        !raw.endActions.every(action => validPrototypeActionShape(action))) return false
  }
  if (raw.key !== undefined &&
      (trigger !== 'key' || typeof raw.key !== 'string' || normalizePrototypeKey(raw.key) !== raw.key)) return false
  if (trigger === 'key' && raw.key === undefined) return false
  if (raw.delayMs !== undefined && !boundedNumber(raw.delayMs, 0, 1e6)) return false
  if (raw.mediaHitTimeMs !== undefined &&
      (trigger !== 'on-media-hit' || raw.delayMs !== undefined || !boundedNumber(raw.mediaHitTimeMs, 0, 1e6))) return false
  if (trigger === 'on-media-end' && raw.delayMs !== undefined && raw.delayMs !== 0) return false
  if (raw.condition !== undefined) {
    if (!isRecord(raw.condition) || !hasOnlyKeys(raw.condition, ['variable', 'equals']) ||
        typeof raw.condition.variable !== 'string' || !raw.condition.variable ||
        !Object.hasOwn(raw.condition, 'equals')) return false
  }
  return true
}

function sanitizeSelectiveMeta(raw: unknown): SelectiveClipboardMeta | undefined {
  if (!isRecord(raw)) return undefined
  const obj = raw
  const out: SelectiveClipboardMeta = {}
  const position = obj.position
  if (isRecord(position) &&
      boundedNumber(position.x, -COORDINATE_LIMIT, COORDINATE_LIMIT) &&
      boundedNumber(position.y, -COORDINATE_LIMIT, COORDINATE_LIMIT)) {
    out.position = { x: position.x, y: position.y }
  }
  const size = obj.size
  if (isRecord(size) && validSizeDimension(size.width) && validSizeDimension(size.height)) {
    out.size = { width: size.width, height: size.height }
  }
  if (isRecord(obj.layout)) {
    const l = obj.layout
    const next: NonNullable<SelectiveClipboardMeta['layout']> = {}
    if (validAutoLayoutValue(l.layout)) next.layout = cloneValue(l.layout)
    if (validSizingValue(l.sizing)) next.sizing = cloneValue(l.sizing)
    if (validConstraintsValue(l.constraints)) next.constraints = cloneValue(l.constraints)
    if (typeof l.smartLayout === 'string' && l.smartLayout.length > 0 && l.smartLayout.length <= 4096) next.smartLayout = l.smartLayout
    if (Object.keys(next).length) out.layout = next
  }
  if (Array.isArray(obj.interactions) && obj.interactions.length <= 32 &&
      obj.interactions.every(event => validPrototypeEventShape(event))) {
    out.interactions = cloneValue(obj.interactions as PrototypeEvent[])
  }
  if (typeof obj.styleIncludesCorners === 'boolean') {
    out.styleIncludesCorners = obj.styleIncludesCorners
  }
  return Object.keys(out).length ? out : undefined
}

function collectPatternSourceIdsFromPaints(paints: unknown, out: Set<string>) {
  if (!Array.isArray(paints)) return
  for (const item of paints) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const p = item as Paint
    if (p.kind === 'pattern' && typeof p.sourceNodeId === 'string' && p.sourceNodeId) out.add(p.sourceNodeId)
  }
}

function collectPatternSourceIdsFromStrokes(strokes: unknown, out: Set<string>) {
  if (!Array.isArray(strokes)) return
  for (const item of strokes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const paintItem = (item as Stroke).paint
    if (paintItem?.kind === 'pattern' && typeof paintItem.sourceNodeId === 'string' && paintItem.sourceNodeId) {
      out.add(paintItem.sourceNodeId)
    }
  }
}

function collectPatternSourceIdsForNode(
  doc: DesignDocument,
  targetNode: DesignNode,
  out: Set<string>,
  channels: { fills: boolean; strokes: boolean },
) {
  if (channels.fills) {
    collectPatternSourceIdsFromPaints(targetNode.fills, out)
    const fillStyleId = targetNode.styleRefs?.fills
    const fillStyle = fillStyleId ? doc.designSystem?.styles[fillStyleId] : undefined
    if (fillStyle?.kind === 'paint') collectPatternSourceIdsFromPaints(fillStyle.value, out)
  }
  if (channels.strokes) {
    collectPatternSourceIdsFromStrokes(targetNode.strokes, out)
    const strokeStyleId = targetNode.styleRefs?.strokes
    const strokeStyle = strokeStyleId ? doc.designSystem?.styles[strokeStyleId] : undefined
    if (strokeStyle?.kind === 'paint') {
      collectPatternSourceIdsFromPaints(strokeStyle.value, out)
      collectPatternSourceIdsFromStrokes(strokeStyle.strokes, out)
    }
  }
}

function collectReachablePatternSubtree(
  source: DesignDocument,
  seedSourceIds: Iterable<string>,
): { allIds: Set<string>; rootIds: string[]; missing: string[] } {
  const allIds = new Set<string>()
  const missing: string[] = []
  const queue: string[] = []
  for (const id of seedSourceIds) queue.push(id)
  while (queue.length) {
    const id = queue.pop()
    if (!id || allIds.has(id)) continue
    const candidate = source.nodes[id]
    if (!candidate) {
      missing.push(id)
      continue
    }
    allIds.add(id)
    for (const childId of candidate.children) {
      if (!allIds.has(childId)) queue.push(childId)
    }
    const nested = new Set<string>()
    collectPatternSourceIdsForNode(source, candidate, nested, { fills: true, strokes: true })
    for (const nestedId of nested) {
      if (!allIds.has(nestedId)) queue.push(nestedId)
    }
  }
  const parents = allIds.size ? allParents(source) : new Map<string, string>()
  const rootIds: string[] = []
  for (const id of allIds) {
    const parentId = parents.get(id)
    if (!parentId || !allIds.has(parentId)) rootIds.push(id)
  }
  return { allIds, rootIds, missing }
}

function stripPatternSourceComponentFields(n: DesignNode) {
  delete n.component
  delete n.componentSet
  delete n.componentSetProperties
  delete n.componentKey
  delete n.instance
  delete n.instanceOrigin
}

function remapPatternSourceIdsInPaints(paints: unknown, idMap: ReadonlyMap<string, string>) {
  if (!Array.isArray(paints) || !idMap.size) return
  for (const item of paints) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const p = item as Paint
    if (p.kind === 'pattern' && typeof p.sourceNodeId === 'string') {
      const mapped = idMap.get(p.sourceNodeId)
      if (mapped) p.sourceNodeId = mapped
    }
  }
}

function remapPatternSourceIdsInStrokes(strokes: unknown, idMap: ReadonlyMap<string, string>) {
  if (!Array.isArray(strokes) || !idMap.size) return
  for (const item of strokes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const p = (item as Stroke).paint
    if (p?.kind === 'pattern' && typeof p.sourceNodeId === 'string') {
      const mapped = idMap.get(p.sourceNodeId)
      if (mapped) p.sourceNodeId = mapped
    }
  }
}

function assertPatternSourcesValid(
  target: DesignDocument,
  sourceNode: DesignNode,
  blockedTargets: ReadonlySet<string>,
  channels: { fills: boolean; strokes: boolean },
) {
  const referenced = new Set<string>()
  collectPatternSourceIdsForNode(target, sourceNode, referenced, channels)
  for (const sid of referenced) {
    if (!target.nodes[sid]) throw Error('图案填充引用的源图层不存在，无法粘贴')
    if (blockedTargets.has(sid)) throw Error('图案填充不能引用目标图层自身')
  }
}

function resolvePatternSourcesForPaste(
  target: DesignDocument,
  sourceDoc: DesignDocument,
  sourceNode: DesignNode,
  targetIds: readonly string[],
  options: { fills: boolean; strokes: boolean; managed: boolean },
) {
  const referenced = new Set<string>()
  collectPatternSourceIdsForNode(target, sourceNode, referenced, options)
  if (!referenced.size) return
  const targetParents = allParents(target)
  const blockedTargets = new Set<string>()
  for (const id of targetIds) {
    blockedTargets.add(id)
    for (let at = targetParents.get(id); at && target.nodes[at]; at = targetParents.get(at)) blockedTargets.add(at)
    const stack = [...(target.nodes[id]?.children ?? [])]
    while (stack.length) {
      const cid = stack.pop()
      if (!cid || blockedTargets.has(cid)) continue
      blockedTargets.add(cid)
      const child = target.nodes[cid]
      if (child) stack.push(...child.children)
    }
  }
  const sameDocument = sourceDoc.id === target.id
  const needImport: string[] = []
  for (const sid of referenced) {
    if (sameDocument && target.nodes[sid] && !blockedTargets.has(sid)) continue
    if (!sourceDoc.nodes[sid]) {
      throw Error(
        sameDocument && blockedTargets.has(sid)
          ? '图案填充不能引用目标图层自身'
          : '图案填充引用的源图层不存在，无法粘贴',
      )
    }
    needImport.push(sid)
  }
  if (!needImport.length) {
    assertPatternSourcesValid(target, sourceNode, blockedTargets, options)
    return
  }
  const { allIds, rootIds, missing } = collectReachablePatternSubtree(sourceDoc, needImport)
  if (missing.some(id => !(sameDocument && target.nodes[id] && !blockedTargets.has(id)))) {
    throw Error('图案填充引用的源图层不存在，无法粘贴')
  }
  const reserved = new Set<string>([...Object.keys(target.nodes), ...target.pages.map(p => p.id)])
  const idMap = new Map<string, string>()
  for (const oldId of allIds) {
    let fresh = uid()
    while (reserved.has(fresh)) fresh = uid()
    reserved.add(fresh)
    idMap.set(oldId, fresh)
  }
  const clonedNodes: DesignNode[] = []
  for (const oldId of allIds) {
    const orig = sourceDoc.nodes[oldId]
    const nextId = idMap.get(oldId)
    if (!orig || !nextId) continue
    const copy = cloneValue(orig)
    stripPatternSourceComponentFields(copy)
    if (!options.managed) sanitizeNodeForUnmanaged(copy, false)
    copy.id = nextId
    copy.children = copy.children.flatMap(cid => {
      const mapped = idMap.get(cid)
      return mapped ? [mapped] : []
    })
    remapPatternSourceIdsInPaints(copy.fills, idMap)
    remapPatternSourceIdsInStrokes(copy.strokes, idMap)
    clonedNodes.push(copy)
  }
  const deps = importDesignDependencies(target, sourceDoc, clonedNodes, idMap)
  if (!options.managed) sanitizeDesignSystemForUnmanaged(target.designSystem, false)
  importFonts(target, sourceDoc, clonedNodes)
  copyReferencedRasterAssets(target, sourceDoc, clonedNodes, [], [])
  for (const copy of clonedNodes) {
    remapDesignDependencies(copy, deps)
    target.nodes[copy.id] = copy
    promoteSchemaForNode(target, copy, ['fills', 'strokes', 'effects'])
  }
  let patternPage = target.pages.find(page => page.name === '图案源')
  if (!patternPage) {
    patternPage = { id: uid(), name: '图案源', children: [], background: '#eeeff3' }
    target.pages.push(patternPage)
  }
  for (const oldRoot of rootIds) {
    const mappedRoot = idMap.get(oldRoot)
    if (mappedRoot && !patternPage.children.includes(mappedRoot)) patternPage.children.push(mappedRoot)
  }
  if (options.fills) {
    remapPatternSourceIdsInPaints(sourceNode.fills, idMap)
    const fillStyleId = sourceNode.styleRefs?.fills
    const fillStyle = fillStyleId ? target.designSystem?.styles[fillStyleId] : undefined
    if (fillStyle?.kind === 'paint') remapPatternSourceIdsInPaints(fillStyle.value, idMap)
  }
  if (options.strokes) {
    remapPatternSourceIdsInStrokes(sourceNode.strokes, idMap)
    const strokeStyleId = sourceNode.styleRefs?.strokes
    const strokeStyle = strokeStyleId ? target.designSystem?.styles[strokeStyleId] : undefined
    if (strokeStyle?.kind === 'paint') {
      remapPatternSourceIdsInPaints(strokeStyle.value, idMap)
      remapPatternSourceIdsInStrokes(strokeStyle.strokes, idMap)
    }
  }
  assertPatternSourcesValid(target, sourceNode, blockedTargets, options)
}

/** A style-only carrier never places source text, children, prototypes or other
 * document content on the system clipboard. Dependencies are reachable only. */
export function copyProperties(source: DesignDocument, id: string, kind: PropertyKind = 'all'): string {
  const original = source.nodes[id]
  if (!original) throw Error('请选择一个来源图层')
  const text = kind === 'all' && original.kind === 'text'
  // The carrier keeps the source layer type so frame-only 3D pose/perspective
  // and open tapered strokes remain valid document data.
  const carrier = node(text ? 'text' : original.kind, 0, 0, 100, 100)
  carrier.name = '属性'
  carrier.text = text ? 'X' : ''
  const allowed = fields(kind, text)
  for (const key of allowed) (carrier as any)[key] = cloneValue((original as any)[key])
  if (original.kind === 'ellipse') {
    if (original.arc) carrier.arc = cloneValue(original.arc)
    else delete carrier.cornerRadius
  }
  if (original.kind === 'vector' && original.strokes.some(s => s.widthProfile?.length) && !profileTopology(original).closed) {
    carrier.network = {
      vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'evenodd',
    }
  }
  if (kind === 'strokes' || kind === 'effects') carrier.fills = []
  carrier.bindings = cloneValue(original.bindings)
  carrier.styleRefs = cloneValue(original.styleRefs)
  if (original.sketchLayerStyleOverridden) carrier.sketchLayerStyleOverridden = true
  if (original.sketchTextStyleOverridden) carrier.sketchTextStyleOverridden = true
  // Preserve the effective variable mode at the copy site, including page & ancestors.
  const parents = allParents(source)
  const chain: string[] = []
  let current: string | undefined = id
  while (current && source.nodes[current]) {
    chain.unshift(current)
    current = parents.get(current)
  }
  const ownerPage = current
    ? source.pages.find(p => p.id === current)
    : source.pages.find(p => p.children.includes(chain[0]))
  const modes = Object.assign(
    {},
    ownerPage?.variableModes || {},
    ...chain.map(cid => source.nodes[cid].variableModes || {}),
  )
  if (Object.keys(modes).length) carrier.variableModes = modes
  keepReferences(carrier, allowed)
  const document = blank('属性')
  // Keep the source document identity so same-document paste binds to the
  // existing variables and styles instead of cloning a detached copy.
  document.id = source.id
  document.schemaVersion = source.schemaVersion
  if (Object.keys(modes).length && document.schemaVersion < 6) document.schemaVersion = 6
  document.colorManagement = cloneValue(source.colorManagement)
  document.rasterProfile = source.rasterProfile
  const patternSeedIds = new Set<string>()
  collectPatternSourceIdsForNode(source, carrier, patternSeedIds, {
    fills: allowed.includes('fills'),
    strokes: allowed.includes('strokes'),
  })
  const patternBundle = collectReachablePatternSubtree(source, patternSeedIds)
  const patternClones: DesignNode[] = []
  for (const srcId of patternBundle.allIds) {
    const srcNode = source.nodes[srcId]
    if (!srcNode || srcId === carrier.id) continue
    const cloned = cloneValue(srcNode)
    stripPatternSourceComponentFields(cloned)
    cloned.children = cloned.children.filter(cid => patternBundle.allIds.has(cid))
    patternClones.push(cloned)
  }
  const allCarrierNodes = [carrier, ...patternClones]
  const deps = importDesignDependencies(document, source, allCarrierNodes)
  importFonts(document, source, allCarrierNodes)
  copyReferencedRasterAssets(document, source, allCarrierNodes, [], [])
  for (const item of allCarrierNodes) remapDesignDependencies(item, deps)
  document.nodes[carrier.id] = carrier
  for (const cloned of patternClones) document.nodes[cloned.id] = cloned
  document.pages[0].children = [carrier.id, ...patternBundle.rootIds.filter(rid => rid !== carrier.id && !!document.nodes[rid])]
  if (allowed.includes('exportSettings') && original.exportSettings?.length) {
    for (let index = 0; index < original.exportSettings.length; index++) {
      setLayerExportOptions(document, carrier, index, readLayerExportOptions(source, original, index))
      const affixMode = readSketchExportAffixMode(source, original, index)
      if (affixMode === 'prefix') setSketchExportAffixMode(document, carrier, index, affixMode)
      const exportSize = readSketchExportSize(source, original, index)
      if (exportSize.unit !== 'x') setSketchExportSize(document, carrier, index, exportSize)
    }
  }
  validateDocument(document)
  const selective = kind === 'all' ? captureSelectiveMeta(source, original) : undefined
  return PROPERTY_PREFIX + JSON.stringify({
    format: 'futureox-desgin-properties',
    version: 1,
    kind,
    document,
    ...(selective ? { selective } : {}),
  })
}

export function readProperties(source: string): PropertyClipboardPacket {
  if (!source.startsWith(PROPERTY_PREFIX) || utf8ByteLength(source) > 32 * 1024 * 1024)
    throw Error('无效的属性剪贴板')
  const packet = JSON.parse(source.slice(PROPERTY_PREFIX.length))
  if (packet.format !== 'futureox-desgin-properties' || packet.version !== 1 || !['all', 'fills', 'strokes', 'effects'].includes(packet.kind))
    throw Error('无效的属性剪贴板')
  validateDocument(packet.document)
  const doc = packet.document as DesignDocument
  const roots = doc.pages[0]?.children
  if (doc.pages.length !== 1 || !roots?.length)
    throw Error('属性剪贴板只能包含一个样式来源')
  const n = doc.nodes[roots[0]]
  if (!n || n.children.length || n.instance || n.instanceOrigin || n.component)
    throw Error('属性剪贴板不能包含组件结构')
  const patternSeeds = new Set<string>()
  collectPatternSourceIdsForNode(doc, n, patternSeeds, { fills: true, strokes: true })
  const reachable = collectReachablePatternSubtree(doc, patternSeeds)
  const allowedIds = new Set<string>([n.id, ...reachable.allIds])
  const docNodeIds = Object.keys(doc.nodes)
  if (docNodeIds.length !== allowedIds.size || docNodeIds.some(nodeId => !allowedIds.has(nodeId)))
    throw Error('属性剪贴板只能包含一个样式来源')
  for (const extraId of reachable.allIds) {
    if (extraId === n.id) continue
    const extra = doc.nodes[extraId]
    if (!extra || extra.instance || extra.instanceOrigin || extra.component || extra.componentSet)
      throw Error('属性剪贴板不能包含组件结构')
  }
  const selective = sanitizeSelectiveMeta(packet.selective)
  const styleIncludesCorners = selective?.styleIncludesCorners ?? sourceStyleIncludesCorners(doc, n)
  return { kind: packet.kind, document: doc, node: n, selective, styleIncludesCorners }
}
/** Extract a selective-paste source from a regular copied node graph (`forma-nodes`). */
export function readSelectiveSourceFromGraph(encoded: string): PropertyClipboardPacket | null {
  try {
    const parsed = JSON.parse(encoded)
    if (parsed?.format !== 'forma-nodes' || parsed?.version !== 1 || !parsed?.document || !Array.isArray(parsed?.roots) || !parsed.roots.length) {
      return null
    }
    const doc = parsed.document as DesignDocument
    validateDocument(doc)
    const rootId = parsed.roots[0]
    const original = typeof rootId === 'string' ? doc.nodes[rootId] : undefined
    if (!original) return null
    const carrier = cloneValue(original)
    carrier.children = []
    delete carrier.instance
    delete carrier.instanceOrigin
    delete carrier.component
    delete carrier.componentSet
    const selective = captureSelectiveMeta(doc, original)
    const styleIncludesCorners = selective.styleIncludesCorners ?? sourceStyleIncludesCorners(doc, original)
    return { kind: 'all', document: doc, node: carrier, selective, styleIncludesCorners }
  } catch {
    return null
  }
}

function promoteSchemaForNode(target: DesignDocument, n: DesignNode, keys: readonly string[]) {
  const bump = (version: DesignDocument['schemaVersion']) => {
    if (target.schemaVersion < version) target.schemaVersion = version
  }
  const allPaints = [...n.fills, ...n.strokes.map(s => s.paint)]
  const styles = Object.values(target.designSystem?.styles ?? {})
  if (
    target.designSystem != null ||
    Object.keys(n.bindings || {}).length > 0 ||
    Object.keys(n.styleRefs || {}).length > 0 ||
    allPaints.some(p => p.transform != null || p.kind === 'angular' || p.kind === 'diamond') ||
    (n.textStyle && ((n.textStyle.paragraphSpacing ?? 0) !== 0 || (n.textStyle.paragraphIndent ?? 0) !== 0 || n.textStyle.align === 'justify')) ||
    n.textRuns?.some(r => r.color != null || r.link != null || r.underline === true || r.strikethrough === true)
  ) {
    bump(4)
  }
  if (
    n.effects.some(e => e.glass != null || e.texture != null) ||
    styles.some(s => s.kind === 'effect' && Array.isArray(s.value) && s.value.some(e => e?.glass != null || e?.texture != null))
  ) {
    bump(5)
  }
  if (localVariableModesNode(n)) bump(6)
  if ((n.cornerRadius ?? 0) !== 0 || n.arc != null || n.constrainProportions) bump(7)
  if (strokeMarkersNode(n)) bump(8)
  if (gradientBlurNode(n)) bump(9)
  if (n.exportSettings?.length || localToolsNode(n)) bump(10)
  if (n.layoutGrid != null) bump(12)
  if (
    imageAdjustsNode(n) ||
    styles.some(s => s.kind === 'paint' && (
      (Array.isArray(s.value) && s.value.some(p => p?.kind === 'image' && p.adjust != null)) ||
      (s.strokes?.some(st => st?.paint?.kind === 'image' && st.paint.adjust != null) ?? false)
    ))
  ) {
    bump(13)
  }
  if (
    n.layoutGrids?.length ||
    patternTilesNode(n) ||
    allPaints.some(p => p.kind === 'pattern' || p.tile != null) ||
    styles.some(s => s.kind === 'paint' && (
      (Array.isArray(s.value) && s.value.some(p => p?.kind === 'pattern' || p?.tile != null)) ||
      (s.strokes?.some(st => st?.paint?.kind === 'pattern' || st?.paint?.tile != null) ?? false)
    ))
  ) {
    bump(14)
  }
  if (schema15Node(n)) bump(15)
  if (n.effects.some(e => e.kind === 'color-controls' || e.colorControls != null)) bump(17)
  if (n.effects.some(e => e.kind === 'gaussian-blur' || e.kind === 'motion-blur')) bump(18)
  if (n.effects.some(e => e.kind === 'zoom-blur')) bump(19)
  if (schema20Node(n)) bump(20)
  if (n.spatial) bump(n.spatial.preserve3d ? 25 : 24)
  if (n.sketchLayerStyleOverridden || n.sketchTextStyleOverridden) bump(26)
  if (schema33Node(n)) bump(33)
  if (
    (keys.includes('fills') && n.fills.some(p => p.video)) ||
    (keys.includes('strokes') && n.strokes.some(s => s.paint.video))
  ) {
    bump(34)
  }
  if (Object.values(target.designSystem?.variables ?? {}).some(v => v.kind === 'timing' || v.kind === 'easing')) {
    bump(36)
  }
  if (schema37Node(n)) bump(37)
  if (
    n.sketchFade !== undefined ||
    n.autoCorners ||
    n.cornerStyle !== undefined ||
    n.cornerStyles !== undefined ||
    n.strokeWeights !== undefined ||
    n.strokes.some(s => s.sideWeights !== undefined || s.strokeSide !== undefined) ||
    (keys.includes('fills') && n.fills.some(p => p.colorInterpolation !== undefined || p.mesh !== undefined || p.kind === 'mesh')) ||
    (keys.includes('strokes') && n.strokes.some(s => s.paint.colorInterpolation !== undefined || s.paint.mesh !== undefined || s.paint.kind === 'mesh')) ||
    Object.keys(n.bindings || {}).some(k => k.startsWith('strokeWeights.')) ||
    styles.some(s => s.sketchCorners !== undefined)
  ) {
    bump(38)
  }
  if (
    (keys.includes('fills') && n.fills.some(p => p.spreadMethod !== undefined)) ||
    (keys.includes('strokes') && n.strokes.some(s => s.paint.spreadMethod !== undefined))
  ) {
    bump(42)
  }
  if (hasSchema43Features(target, [n])) bump(TEXT_BASELINE_OFFSET_SCHEMA)
  if (hasSchema44Features(target, [n])) bump(SHADER_CODE_LAYER_SCHEMA)
}

function promoteSchemaForLayout(target: DesignDocument, layout: AutoLayout | undefined) {
  if (!layout) return
  if (layout.reverseFlow && target.schemaVersion < 22) target.schemaVersion = 22
  if (layout.bordersAffectLayout && target.schemaVersion < 30) target.schemaVersion = 30
  if (layout.stackingOrder !== undefined && target.schemaVersion < 31) target.schemaVersion = 31
  if ((layout.sketchWrapAlignment !== undefined || layout.alignContent !== undefined ||
      (layout.gridColumns?.length ?? 0) > 0 || (layout.gridRows?.length ?? 0) > 0) &&
      target.schemaVersion < 38) {
    target.schemaVersion = 38
  }
}

function shiftIndexedBindings(
  bindings: Record<string, string> | undefined,
  prefix: 'fills' | 'strokes',
  offset: number,
): Record<string, string> {
  if (!bindings) return {}
  const out: Record<string, string> = {}
  const re = new RegExp(`^${prefix}\\.(\\d+)(\\..+)$`)
  for (const [key, value] of Object.entries(bindings)) {
    const m = re.exec(key)
    if (!m) continue
    out[`${prefix}.${Number(m[1]) + offset}${m[2]}`] = value
  }
  return out
}

function remapIndexedBindings(
  bindings: Record<string, string> | undefined,
  prefix: 'fills' | 'effects',
  mapping: ReadonlyMap<number, number>,
): Record<string, string> {
  if (!bindings) return {}
  const out: Record<string, string> = {}
  const head = `${prefix}.`
  for (const [key, value] of Object.entries(bindings)) {
    if (!key.startsWith(head)) continue
    const rest = key.slice(head.length)
    const dot = rest.indexOf('.')
    const raw = dot < 0 ? rest : rest.slice(0, dot)
    if (!/^\d+$/.test(raw)) continue
    const mapped = mapping.get(Number(raw))
    if (mapped === undefined) continue
    out[`${head}${mapped}${dot < 0 ? '' : rest.slice(dot)}`] = value
  }
  return out
}

function mergeRemappedIndexedBindings(
  target: DesignNode,
  prefix: 'fills' | 'effects',
  oldMapping: ReadonlyMap<number, number>,
  source: DesignNode,
  sourceMapping: ReadonlyMap<number, number>,
) {
  const head = `${prefix}.`
  const next = {
    ...Object.fromEntries(Object.entries(target.bindings || {}).filter(([key]) => !key.startsWith(head))),
    ...remapIndexedBindings(target.bindings, prefix, oldMapping),
    ...remapIndexedBindings(source.bindings, prefix, sourceMapping),
  }
  if (Object.keys(next).length) target.bindings = next
  else delete target.bindings
}

function markSketchLayerStyleOverridden(
  target: DesignDocument,
  node: DesignNode,
  channel: 'fills' | 'strokes' | 'effects',
  requireSharedOwnership = false,
) {
  const styleId = node.styleRefs?.fills
  if (!styleId) return
  const linked = target.designSystem?.styles[styleId]
  if (linked?.kind !== 'paint') return
  const shouldOverride =
    channel === 'fills'
      ? true
      : channel === 'strokes'
        ? (linked.strokes?.length ?? 0) > 0 || (!requireSharedOwnership && !node.styleRefs?.strokes)
        : (linked.effects?.length ?? 0) > 0 ||
          readSharedStyleFade(target, styleId) !== undefined ||
          (!requireSharedOwnership && !node.styleRefs?.effects)
  if (!shouldOverride) return
  node.sketchLayerStyleOverridden = true
  if (target.schemaVersion < 26) target.schemaVersion = 26
}

function scaleNetworkGeometry(network: Network, sx: number, sy: number): Network {
  const point = (p: { x: number; y: number }) => ({ x: p.x * sx, y: p.y * sy })
  return {
    ...network,
    vertices: network.vertices.map(vertex => ({ ...vertex, ...point(vertex) })),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: point(edge.c1) } : {}),
      ...(edge.c2 ? { c2: point(edge.c2) } : {}),
    })),
  }
}

function scaleVectorGeometry(geometry: VectorGeometry, sx: number, sy: number): VectorGeometry {
  if (kernelLayoutReady()) return kernelScaleGeometry(geometry, sx, sy)
  const clampCoord = (value: number, factor: number) => {
    const scaled = value * factor
    if (Number.isFinite(scaled) && Math.abs(scaled) <= COORDINATE_LIMIT) return scaled
    return Math.max(-COORDINATE_LIMIT, Math.min(COORDINATE_LIMIT, scaled))
  }
  const scaleCmd = (command: CurveCommand): CurveCommand => {
    if (command === 'close') return 'close'
    if ('move' in command) return { move: [clampCoord(command.move[0], sx), clampCoord(command.move[1], sy)] }
    if ('line' in command) return { line: [clampCoord(command.line[0], sx), clampCoord(command.line[1], sy)] }
    if ('quad' in command) {
      const [x1, y1, x2, y2] = command.quad
      return { quad: [clampCoord(x1, sx), clampCoord(y1, sy), clampCoord(x2, sx), clampCoord(y2, sy)] }
    }
    const [x1, y1, x2, y2, x3, y3] = command.cubic
    return {
      cubic: [
        clampCoord(x1, sx), clampCoord(y1, sy),
        clampCoord(x2, sx), clampCoord(y2, sy),
        clampCoord(x3, sx), clampCoord(y3, sy),
      ],
    }
  }
  const scaleFactor = (value: number, factor: number) => {
    const scaled = value * factor
    if (Number.isFinite(scaled) && scaled > 0) return scaled
    return scaled === 0 || Number.isNaN(scaled) ? Number.MIN_VALUE : Number.MAX_VALUE
  }
  return {
    ...geometry,
    fill: geometry.fill.map(scaleCmd),
    ...(geometry.stroke ? { stroke: geometry.stroke.map(scaleCmd) } : {}),
    ...(geometry.cornerSource
      ? {
          cornerSource: {
            ...cloneValue(geometry.cornerSource),
            scale: [
              scaleFactor(geometry.cornerSource.scale[0], sx),
              scaleFactor(geometry.cornerSource.scale[1], sy),
            ],
          },
        }
      : {}),
  }
}

function scaleNodeAnimationKeyframes(
  doc: DesignDocument,
  nodeId: string,
  prevWidth: number,
  prevHeight: number,
  nextWidth: number,
  nextHeight: number,
) {
  if (!doc.animations?.length) return
  if (Math.abs(nextWidth - prevWidth) <= 1e-9 && Math.abs(nextHeight - prevHeight) <= 1e-9) return
  const sx = prevWidth > 1e-6 ? nextWidth / prevWidth : 1
  const sy = prevHeight > 1e-6 ? nextHeight / prevHeight : 1
  const clampSize = (v: number) => Math.max(0.01, Math.min(COORDINATE_LIMIT, v))
  const scaleFrames = (frames: NonNullable<DesignDocument['animations']>[number]['tracks'][number]['keyframes'] | undefined) => {
    if (!frames?.length) return
    for (const kf of frames) {
      const oldW = kf.value.width
      const oldH = kf.value.height
      const targetW = Math.abs(oldW - prevWidth) <= 1e-6 ? nextWidth : clampSize(oldW * sx)
      const targetH = Math.abs(oldH - prevHeight) <= 1e-6 ? nextHeight : clampSize(oldH * sy)
      const kx = oldW > 1e-6 ? targetW / oldW : 1
      const ky = oldH > 1e-6 ? targetH / oldH : 1
      if (kf.value.network && (kx !== 1 || ky !== 1)) {
        kf.value.network = scaleNetworkGeometry(kf.value.network, kx, ky)
      }
      if (kf.value.vectorGeometry && (kx !== 1 || ky !== 1)) {
        kf.value.vectorGeometry = scaleVectorGeometry(kf.value.vectorGeometry, kx, ky)
      }
      kf.value.width = targetW
      kf.value.height = targetH
    }
  }
  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      if (track.nodeId !== nodeId) continue
      scaleFrames(track.keyframes)
      scaleFrames(track.authoredKeyframes)
      if (track.properties?.size?.length) {
        for (const skf of track.properties.size) {
          skf.value = {
            width: Math.abs(skf.value.width - prevWidth) <= 1e-6 ? nextWidth : clampSize(skf.value.width * sx),
            height: Math.abs(skf.value.height - prevHeight) <= 1e-6 ? nextHeight : clampSize(skf.value.height * sy),
          }
        }
      }
    }
  }
}

function validAgainstDestination(doc: DesignDocument, action: PrototypeAction): boolean {
  try {
    validateLogicActions(doc, [action])
    return true
  } catch {
    return false
  }
}

function sanitizeActionVariableRefs(doc: DesignDocument, copy: PrototypeAction) {
  const variables = doc.designSystem?.variables
  if (copy.transitionDurationVar !== undefined) {
    const durationVar = variables && Object.hasOwn(variables, copy.transitionDurationVar)
      ? variables[copy.transitionDurationVar]
      : undefined
    if (!durationVar || (durationVar.kind !== 'number' && durationVar.kind !== 'timing')) {
      delete copy.transitionDurationVar
    }
  }
  if (copy.transitionEasingVar !== undefined) {
    if (!variables || !Object.hasOwn(variables, copy.transitionEasingVar)) {
      delete copy.transitionEasingVar
    }
  }
  if (copy.kind !== 'set-variable' && copy.targetVariable !== undefined) {
    const targetVar = variables && Object.hasOwn(variables, copy.targetVariable)
      ? variables[copy.targetVariable]
      : undefined
    if (!targetVar) {
      delete copy.targetVariable
      delete copy.targetVariableModeId
    } else if (copy.targetVariableModeId !== undefined) {
      const collection = doc.designSystem?.collections[targetVar.collection]
      if (!collection || !collection.modes.includes(copy.targetVariableModeId)) {
        delete copy.targetVariableModeId
      }
    }
  }
}

function filterValidActions(doc: DesignDocument, actions: PrototypeAction[], ownerNodeId?: string): PrototypeAction[] {
  const valid: PrototypeAction[] = []
  if (!Array.isArray(actions)) return valid
  for (const action of actions) {
    if (!validPrototypeActionShape(action)) continue
    const copy = cloneValue(action)
    sanitizeActionVariableRefs(doc, copy)
    if (copy.kind === 'if') {
      copy.thenActions = copy.thenActions ? filterValidActions(doc, copy.thenActions, ownerNodeId) : []
      if (copy.elseActions) copy.elseActions = filterValidActions(doc, copy.elseActions, ownerNodeId)
      if ((copy.thenActions.length || copy.elseActions?.length) && validAgainstDestination(doc, copy)) valid.push(copy)
      continue
    }
    if (ANIMATION_BRIDGE_ACTIONS.has(copy.kind)) {
      if (!copy.target && typeof copy.clipId === 'string' && copy.clipId.length > 0 && copy.clipId.length <= 128 &&
          doc.animations?.some(clip => clip.id === copy.clipId)) {
        valid.push(copy)
      }
      continue
    }
    if (NODE_TARGETED_ACTIONS.has(copy.kind)) {
      if (copy.target && Object.hasOwn(doc.nodes, copy.target)) {
        if (ownerNodeId && copy.target === ownerNodeId && SELF_FORBIDDEN_TARGET_ACTIONS.has(copy.kind)) continue
        if (copy.kind === 'change-to' && !doc.nodes[copy.target]?.component) continue
        valid.push(copy)
      }
      continue
    }
    if (copy.kind === 'media' && copy.target !== undefined && !Object.hasOwn(doc.nodes, copy.target)) {
      continue
    }
    if (copy.kind === 'set-variable') {
      if (validAgainstDestination(doc, copy)) valid.push(copy)
      continue
    }
    valid.push(copy)
  }
  return valid
}

function filterValidEvents(doc: DesignDocument, events: PrototypeEvent[], ownerNodeId?: string): PrototypeEvent[] {
  const out: PrototypeEvent[] = []
  if (!Array.isArray(events)) return out
  for (const event of events) {
    if (!validPrototypeEventShape(event)) continue
    if (event.condition && (!doc.designSystem?.variables || !Object.hasOwn(doc.designSystem.variables, event.condition.variable))) continue
    const actions = filterValidActions(doc, event.actions, ownerNodeId)
    const endActions = event.endActions ? filterValidActions(doc, event.endActions, ownerNodeId) : undefined
    if (!actions.length && !endActions?.length) continue
    out.push({
      ...cloneValue(event),
      actions,
      ...(endActions?.length ? { endActions } : {}),
    })
  }
  return out
}

function sanitizePastedStrokeProfiles(n: DesignNode) {
  if (!n.strokes.some(s => s.widthProfile?.length)) return
  const { branched, closed } = profileTopology(n)
  if (branched || n.kind === 'text') {
    for (const stroke of n.strokes) delete stroke.widthProfile
    return
  }
  if (closed) {
    for (const stroke of n.strokes) {
      if (stroke.widthProfile?.length) syncProfileSeamAt(stroke.widthProfile, 0)
    }
  }
}

function owningPageIdForPaste(doc: DesignDocument, nodeId: string, parents: ReadonlyMap<string, string>): string | undefined {
  let at: string | undefined = nodeId
  const seen = new Set<string>()
  while (at && !seen.has(at)) {
    seen.add(at)
    if (doc.pages.some(page => page.id === at)) return at
    at = parents.get(at)
  }
  return doc.pages.find(page => page.children.includes(nodeId))?.id
}

function assertPasteTargetsEditable(target: DesignDocument, ids: readonly string[]) {
  const parents = allParents(target)
  const hiddenPages = protectedPageIds(target)
  for (const id of ids) {
    const n = target.nodes[id]
    if (!n) throw Error('粘贴目标已移除')
    if (isEffectivelyLocked(target, id, parents)) throw Error('锁定图层不支持粘贴属性')
    const pageId = owningPageIdForPaste(target, id, parents)
    if (pageId && hiddenPages.has(pageId)) throw Error('只读页面不支持粘贴属性')
    if (n.instanceOrigin) {
      const owner = target.nodes[n.instanceOrigin.owner]
      if (!owner?.instance) throw Error('组件实例上下文无效，无法粘贴属性')
    }
  }
}

function overrideDefaultForField(field: string) {
  if (field === 'pathOffset') return 0
  if (field === 'sketchLayerStyleOverridden') return false
  if (['bindings', 'styleRefs', 'variableModes'].includes(field)) return {}
  if (['textRuns', 'fills', 'strokes', 'effects', 'exportSettings', 'layoutGrids'].includes(field)) return []
  return null
}

function snapshotInstanceOrigins(target: DesignDocument, ids: readonly string[]): Map<string, DesignNode> {
  const snapshots = new Map<string, DesignNode>()
  for (const id of ids) {
    const n = target.nodes[id]
    if (n?.instanceOrigin) snapshots.set(id, cloneValue(n))
  }
  return snapshots
}

function capturePastedInstanceOverrides(
  target: DesignDocument,
  beforeSnapshots: ReadonlyMap<string, DesignNode>,
) {
  if (!beforeSnapshots.size) return
  for (const [id, beforeNode] of beforeSnapshots) {
    const afterNode = target.nodes[id]
    const origin = afterNode?.instanceOrigin
    if (!afterNode || !origin) continue
    const owner = target.nodes[origin.owner]
    if (!owner?.instance) throw Error('组件实例上下文无效，无法粘贴属性')
    const changed: Record<string, unknown> = {}
    for (const field of overrideFields) {
      if (field === 'prototypeInteractions') continue
      const prev = (beforeNode as unknown as Record<string, unknown>)[field]
      const next = (afterNode as unknown as Record<string, unknown>)[field]
      if (!equalValue(prev, next)) {
        if (field === 'sizing' && beforeNode.sizing && afterNode.sizing) {
          const partial: Record<string, unknown> = {}
          const oldSizing = beforeNode.sizing as unknown as Record<string, unknown>
          const nextSizing = afterNode.sizing as unknown as Record<string, unknown>
          for (const key of new Set([...Object.keys(oldSizing), ...Object.keys(nextSizing)])) {
            if (!equalValue(oldSizing[key], nextSizing[key])) partial[key] = cloneValue(nextSizing[key] ?? null)
          }
          if (Object.keys(partial).length) changed.sizing = partial
        } else {
          changed[field] = cloneValue(next ?? overrideDefaultForField(field))
        }
      }
    }
    if (!Object.keys(changed).length) continue
    const overrides = { ...owner.instance.overrides }
    const existing = overrides[origin.key] ? { ...overrides[origin.key] } : {}
    Object.assign(existing, changed)
    overrides[origin.key] = existing
    owner.instance = { ...owner.instance, overrides }
  }
}

/** Called inside Editor.change so dependencies, overrides and all targets share
 * a single validated undo entry. Geometry and textual content remain authored. */
export function pasteProperties(
  target: DesignDocument,
  ids: string[],
  packet: PropertyClipboardPacket,
  options: { includeCorners?: boolean } = {},
) {
  assertPasteTargetsEditable(target, ids)
  const instanceSnapshots = snapshotInstanceOrigins(target, ids)
  const source = cloneValue(packet.node)
  const managed = !!target.colorManagement
  if (!managed) sanitizeNodeForUnmanaged(source, false)
  const allowed = fields(packet.kind, source.kind === 'text').filter(
    key => options.includeCorners !== false || !cornerFields.has(key),
  )
  keepReferences(source, allowed)
  const deps = importDesignDependencies(target, packet.document, [source])
  if (!managed) sanitizeDesignSystemForUnmanaged(target.designSystem, false)
  importFonts(target, packet.document, [source])
  copyReferencedRasterAssets(target, packet.document, [source], [], [])
  remapDesignDependencies(source, deps)
  resolvePatternSourcesForPaste(target, packet.document, source, ids, {
    fills: allowed.includes('fills'),
    strokes: allowed.includes('strokes'),
    managed,
  })
  const sourceIsPrimitive = ['polygon', 'star'].includes(source.kind)
  const sourceIsBox = ['rectangle', 'frame', 'section'].includes(source.kind)
  const copyCorners = options.includeCorners !== false && packet.kind === 'all' && (sourceIsPrimitive || sourceIsBox)
  for (const id of ids) {
    const n = target.nodes[id]
    if (!n) throw Error('粘贴目标已移除')
    const targetIsBox = ['rectangle', 'frame', 'section'].includes(n.kind) && !n.network
    const targetIsPrimitive = ['polygon', 'star'].includes(n.kind) && !n.network
    const keys = allowed.filter(
      key =>
        (!typography.includes(key as any) || n.kind === 'text') &&
        // Layout is owned by the structural/Layout-paste command. Copying
        // appearance must never add, overwrite or delete a container's layout.
        key !== 'layout' &&
        // Slices own no paint stack. Copying one into a slice always failed
        // document validation after the UI had already promised a paste.
        (n.kind !== 'slice' || !['fills', 'strokes', 'strokeWeights', 'effects', 'sketchFade', 'spatial',
          'radii', 'cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing', 'cornerRadius'].includes(key)) &&
        (key !== 'cornerRadius' || (targetIsPrimitive && sourceIsPrimitive)) &&
        (key !== 'radii' || (targetIsBox && sourceIsBox)) &&
        (!['cornerStyle', 'cornerStyles', 'autoCorners', 'smoothing'].includes(key) || targetIsBox) &&
        (key !== 'strokeWeights' || targetIsBox) &&
        (key !== 'layoutGrids' || (n.kind === 'frame' && source.kind === 'frame')) &&
        (key !== 'clip' || (n.kind === 'frame' && source.kind === 'frame')),
    )
    for (const key of keys) {
      if ((source as any)[key] === undefined) delete (n as any)[key]
      else (n as any)[key] = cloneValue((source as any)[key])
    }
    if (keys.includes('exportSettings')) {
      clearSketchExportFormatFields(target, n)
      if (n.exportSettings?.length) {
        for (let index = 0; index < n.exportSettings.length; index++) {
          setLayerExportOptions(target, n, index, readLayerExportOptions(packet.document, packet.node, index))
          const affixMode = readSketchExportAffixMode(packet.document, packet.node, index)
          if (affixMode === 'prefix') setSketchExportAffixMode(target, n, index, affixMode)
          const exportSize = readSketchExportSize(packet.document, packet.node, index)
          if (exportSize.unit !== 'x') setSketchExportSize(target, n, index, exportSize)
        }
      }
    }
    if (keys.includes('layoutGrids') && n.layoutGrids?.length) delete n.layoutGrid
    if (keys.includes('strokes')) {
      if (!supportsIndividualStrokes(n)) {
        delete n.strokeWeights
        for (const stroke of n.strokes) {
          delete stroke.sideWeights
          delete stroke.strokeSide
        }
      } else if (n.strokeWeights === undefined) {
        for (const stroke of n.strokes) if (stroke.sideWeights === undefined) delete stroke.strokeSide
      }
      sanitizePastedStrokeProfiles(n)
    }
    // Bridge single-radius primitives (polygon/star) <-> 4-corner boxes (rectangle/frame/section).
    if (copyCorners && sourceIsPrimitive && targetIsBox) {
      const r = source.cornerRadius ?? 0
      n.radii = [r, r, r, r]
    } else if (copyCorners && sourceIsBox && targetIsPrimitive) {
      const r = Math.max(...source.radii)
      if (r > 0) n.cornerRadius = r
      else delete n.cornerRadius
    }
    // Applying one text style intentionally clears mixed run formatting without
    // copying character ranges from text with a different length.
    const clearedTextRuns = packet.kind === 'all' && source.kind === 'text' && n.kind === 'text'
    if (clearedTextRuns) delete n.textRuns
    // A fill pasted onto rich text must be visible: per-run colours otherwise
    // keep painting the old blue over the new red fill.
    if (keys.includes('fills') && n.kind === 'text') clearWholeTextRunColor(n)
    const bindingKeys = new Set(keys)
    if (clearedTextRuns) bindingKeys.add('textRuns')
    if (copyCorners && sourceIsPrimitive && targetIsBox) bindingKeys.add('radii')
    if (copyCorners && sourceIsBox && targetIsPrimitive) bindingKeys.add('cornerRadius')
    const nextBindings = {
      ...Object.fromEntries(Object.entries(n.bindings || {}).filter(([key]) => !bindingKeys.has(key.split('.')[0]))),
      ...Object.fromEntries(Object.entries(source.bindings || {}).filter(([key]) => keys.includes(key.split('.')[0]))),
    }
    if (Object.keys(nextBindings).length) n.bindings = nextBindings
    else delete n.bindings
    const nextStyleRefs = {
      ...Object.fromEntries(Object.entries(n.styleRefs || {}).filter(([key]) => !keys.includes(key))),
      ...Object.fromEntries(Object.entries(source.styleRefs || {}).filter(([key]) => keys.includes(key))),
    }
    if (Object.keys(nextStyleRefs).length) n.styleRefs = nextStyleRefs
    else delete n.styleRefs
    if (target.schemaVersion < 7 && (n.cornerRadius ?? 0) !== 0) target.schemaVersion = 7
    if (keys.includes('fills')) {
      if (source.sketchLayerStyleOverridden) {
        n.sketchLayerStyleOverridden = true
        if (target.schemaVersion < 26) target.schemaVersion = 26
      } else delete n.sketchLayerStyleOverridden
    } else {
      if (keys.includes('strokes')) markSketchLayerStyleOverridden(target, n, 'strokes', true)
      if (keys.includes('effects')) markSketchLayerStyleOverridden(target, n, 'effects', true)
    }
    if (keys.includes('textStyle')) {
      if (source.sketchTextStyleOverridden) {
        n.sketchTextStyleOverridden = true
        if (target.schemaVersion < 26) target.schemaVersion = 26
      } else delete n.sketchTextStyleOverridden
    }
    // Paste Style without Corners must keep the destination corners even when
    // the incoming linked paint style includes its own corners. Without the
    // layer-level override the kernel would re-apply the style's radii.
    if (options.includeCorners === false && targetIsBox && n.styleRefs?.fills) {
      const linked = target.designSystem?.styles[n.styleRefs.fills]
      if (linked?.kind === 'paint' && linked.sketchCorners?.enabled) {
        n.sketchLayerStyleOverridden = true
        if (target.schemaVersion < 26) target.schemaVersion = 26
      }
    }
    if (keys.includes('spatial')) {
      if (source.spatial === undefined) delete n.spatial
      else {
        const spatial = cloneValue(source.spatial)
        if (n.kind !== 'frame') { delete spatial.perspective; delete spatial.preserve3d }
        // Sections carry no 3D pose (schema validation rejects it).
        if (n.kind === 'section') delete spatial.pose
        if (spatial.pose || spatial.perspective || spatial.preserve3d) n.spatial = spatial
        else delete n.spatial
      }
      if (n.spatial) {
        const minSchema = n.spatial.preserve3d ? 25 : 24
        if (target.schemaVersion < minSchema) target.schemaVersion = minSchema
      }
    }
    if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
    promoteSchemaForNode(target, n, keys)
  }
  capturePastedInstanceOverrides(target, instanceSnapshots)
}

/** Append an embedded raster image URI or document-local `fd-raster:` reference
 * as a new image fill on every target node. */
export function pasteImageAsFill(
  target: DesignDocument,
  ids: string[],
  imageUri: string,
  template?: Partial<Paint>,
) {
  assertPasteTargetsEditable(target, ids)
  if (!isRasterReference(imageUri) && !isEmbeddedRasterUri(imageUri)) throw Error('剪贴板图片格式不支持')
  const instanceSnapshots = snapshotInstanceOrigins(target, ids)
  for (const id of ids) {
    const n = target.nodes[id]
    if (!n) throw Error('粘贴目标已移除')
    if (n.kind === 'slice') throw Error('切片图层不支持粘贴图像填充')
    if (n.fills.length >= MAX_STACK_ITEMS) {
      throw Error(`填充数量已达上限（${MAX_STACK_ITEMS}），无法继续追加`)
    }
    const base = paint('#ffffff', 'image')
    const nextFill: Paint = {
      ...base,
      image: imageUri,
      fit: template?.fit ?? 'cover',
      opacity: template?.opacity ?? base.opacity,
      blend: template?.blend ?? base.blend,
      ...(template?.transform ? { transform: cloneValue(template.transform) } : {}),
      ...(template?.adjust ? { adjust: cloneValue(template.adjust) } : {}),
      ...(template?.tile ? { tile: cloneValue(template.tile) } : {}),
    }
    n.fills = [...n.fills, nextFill]
    if (n.kind === 'text') clearWholeTextRunColor(n)
    markSketchLayerStyleOverridden(target, n, 'fills')
    if (nextFill.adjust && target.schemaVersion < 13) target.schemaVersion = 13
    if (nextFill.tile && target.schemaVersion < 14) target.schemaVersion = 14
    promoteSchemaForNode(target, n, ['fills'])
  }
  capturePastedInstanceOverrides(target, instanceSnapshots)
}

/** Apply one of Sketch 2026's 14 granular Selective Paste operations inside an atomic change. */
export function pasteSelectiveProperties(
  target: DesignDocument,
  ids: string[],
  packet: PropertyClipboardPacket,
  mode: SelectivePasteKind,
) {
  if (!ids.length) throw Error('请选择未锁定的粘贴目标')
  assertPasteTargetsEditable(target, ids)
  const instanceSnapshots = mode === 'layout' || mode === 'interactions' || mode === 'image-as-fill'
    ? new Map<string, DesignNode>()
    : snapshotInstanceOrigins(target, ids)
  const source = cloneValue(packet.node)
  const managed = !!target.colorManagement
  if (!managed) sanitizeNodeForUnmanaged(source, false)
  const selective = packet.selective

  if (mode === 'position') {
    const pos = selective?.position
    if (!pos) throw Error('剪贴板中没有位置信息；请先复制图层或拷贝属性')
    if (!boundedNumber(pos.x, -COORDINATE_LIMIT, COORDINATE_LIMIT) ||
        !boundedNumber(pos.y, -COORDINATE_LIMIT, COORDINATE_LIMIT)) throw Error('剪贴板中的位置信息无效')
    const parents = allParents(target)
    let applied = 0
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      const parentId = parents.get(id)
      const parent = parentId ? target.nodes[parentId] : undefined
      if (parent?.layout && parent.layout.mode !== 'none' && !n.sizing?.absolute) continue
      const dx = pos.x - n.transform[4]
      const dy = pos.y - n.transform[5]
      n.transform = [n.transform[0], n.transform[1], n.transform[2], n.transform[3], pos.x, pos.y]
      if (n.repeat) n.repeat = translateRepeatPivot(n.repeat, dx, dy)
      if ((dx !== 0 || dy !== 0) && target.animations?.length) {
        rebaseNodeAnimations(target, [id], [1, 0, 0, 1, dx, dy])
      }
      applied++
    }
    if (!applied) throw Error('自动布局流式子图层不支持粘贴位置')
    capturePastedInstanceOverrides(target, instanceSnapshots)
    return
  }

  if (mode === 'size') {
    const size = selective?.size
    if (!size) throw Error('剪贴板中没有尺寸信息；请先复制图层或拷贝属性')
    if (!validSizeDimension(size.width) || !validSizeDimension(size.height)) throw Error('剪贴板中的尺寸信息无效')
    const parents = allParents(target)
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      const parentId = parents.get(id)
      const parent = parentId ? target.nodes[parentId] : undefined
      const prevWidth = n.width
      const prevHeight = n.height
      const sx = prevWidth > 0 && Number.isFinite(prevWidth) ? size.width / prevWidth : 1
      const sy = prevHeight > 0 && Number.isFinite(prevHeight) ? size.height / prevHeight : 1
      if (n.network) n.network = scaleNetworkGeometry(n.network, sx, sy)
      if (n.textPath) {
        n.textPath = {
          ...n.textPath,
          network: scaleNetworkGeometry(n.textPath.network, sx, sy),
        }
      }
      if (n.vectorGeometry) n.vectorGeometry = scaleVectorGeometry(n.vectorGeometry, sx, sy)
      if (n.repeat && (sx !== 1 || sy !== 1)) {
        const inv = tryInverse(n.transform)
        if (inv) {
          const scaleInParent = multiply(n.transform, multiply([sx, 0, 0, sy, 0, 0] as Matrix, inv))
          n.repeat = transformRepeatPivot(n.repeat, scaleInParent)
        }
      }
      if ((sx !== 1 || sy !== 1) && target.reviews?.length) {
        for (const review of target.reviews) {
          if (review.nodeId !== id) continue
          const nextX = review.position.x * sx
          const nextY = review.position.y * sy
          if (Number.isFinite(nextX) && Number.isFinite(nextY) &&
              Math.abs(nextX) <= COORDINATE_LIMIT && Math.abs(nextY) <= COORDINATE_LIMIT) {
            review.position = { x: nextX, y: nextY }
          }
        }
      }
      n.width = size.width
      n.height = size.height
      scaleNodeAnimationKeyframes(target, id, prevWidth, prevHeight, n.width, n.height)
      const wasHugTextWidth = n.kind === 'text' && n.sizing?.width === 'hug'
      const parentLayout = parent?.layout
      const parentInAutoLayout = !!parentLayout && parentLayout.mode !== 'none'
      const parentStretchesCross = parentInAutoLayout && parentLayout.align === 'stretch' && !n.sizing?.absolute
      const parentStretchesGridJustify = parent?.layout?.mode === 'grid' && parent.layout.justify === 'stretch' && !n.sizing?.absolute
      if ((n.sizing && (n.sizing.width !== 'fixed' || n.sizing.height !== 'fixed' ||
          n.sizing.widthRatio !== undefined || n.sizing.heightRatio !== undefined ||
          n.sizing.alignSelf === 'stretch' || n.sizing.justifySelf === 'stretch')) ||
          parentStretchesCross || parentStretchesGridJustify) {
        const nextSizing: Sizing = { ...defaultSizing(), ...n.sizing, width: 'fixed', height: 'fixed' }
        delete nextSizing.widthRatio
        delete nextSizing.heightRatio
        if (nextSizing.alignSelf === 'stretch' || (nextSizing.alignSelf === null && parentStretchesCross)) {
          nextSizing.alignSelf = parentStretchesCross ? 'start' : null
        }
        if (nextSizing.justifySelf === 'stretch' || (nextSizing.justifySelf == null && parentStretchesGridJustify)) {
          if (parentStretchesGridJustify) {
            nextSizing.justifySelf = 'start'
            if (target.schemaVersion < 38) target.schemaVersion = 38
          } else {
            delete nextSizing.justifySelf
          }
        }
        n.sizing = nextSizing
      }
      if (wasHugTextWidth) {
        n.textStyle = { ...defaultTextStyle(), ...n.textStyle, wrap: true }
      }
      if (n.bindings) {
        delete n.bindings.width
        delete n.bindings.height
        if (!Object.keys(n.bindings).length) delete n.bindings
      }
    }
    capturePastedInstanceOverrides(target, instanceSnapshots)
    return
  }

  if (mode === 'layout') {
    const layoutInfo = selective?.layout
    if (!layoutInfo || (!layoutInfo.layout && !layoutInfo.sizing && !layoutInfo.constraints && !layoutInfo.smartLayout)) {
      throw Error('剪贴板中没有布局配置')
    }
    if ((layoutInfo.layout !== undefined && !validAutoLayoutValue(layoutInfo.layout)) ||
        (layoutInfo.sizing !== undefined && !validSizingValue(layoutInfo.sizing)) ||
        (layoutInfo.constraints !== undefined && !validConstraintsValue(layoutInfo.constraints)) ||
        (layoutInfo.smartLayout !== undefined &&
          (typeof layoutInfo.smartLayout !== 'string' || layoutInfo.smartLayout.length === 0 || layoutInfo.smartLayout.length > 4096))) {
      throw Error('剪贴板中的布局配置无效')
    }
    let applied = 0
    const parents = allParents(target)
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.componentSet || n.instanceOrigin) continue
      let touched = false
      if (layoutInfo.layout && n.kind === 'frame' && !n.graphic) {
        n.layout = cloneValue(layoutInfo.layout)
        promoteSchemaForLayout(target, n.layout)
        if (!layoutInfo.sizing && n.layout.mode === 'none' && n.sizing &&
            (n.sizing.width === 'hug' || n.sizing.height === 'hug')) {
          n.sizing = {
            ...n.sizing,
            ...(n.sizing.width === 'hug' ? { width: 'fixed' } : {}),
            ...(n.sizing.height === 'hug' ? { height: 'fixed' } : {}),
          }
        }
        if (n.layout.mode === 'none') {
          for (const childId of n.children) {
            const child = target.nodes[childId]
            if (!child?.sizing || child.locked) continue
            const cleaned = clearNonLayoutSizing(child.sizing)
            if (cleaned) child.sizing = cleaned
          }
        } else if (n.layout.mode !== 'grid') {
          for (const childId of n.children) {
            const child = target.nodes[childId]
            if (!child?.sizing || child.locked) continue
            const nextChildSizing: Sizing = { ...child.sizing }
            if (clearGridPlacement(nextChildSizing)) child.sizing = nextChildSizing
          }
        }
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (key === 'layout' || key.startsWith('layout.')) delete n.bindings[key]
          }
          if (!Object.keys(n.bindings).length) delete n.bindings
        }
        touched = true
      }
      if (layoutInfo.sizing) {
        const parentId = parents.get(id)
        const parent = parentId ? target.nodes[parentId] : undefined
        const parentHasLayout = !!parent?.layout && parent.layout.mode !== 'none'
        const parentIsGrid = parent?.layout?.mode === 'grid'
        const supportsHug = n.kind === 'text' || (!!n.layout && n.layout.mode !== 'none')
        let pastedSizing: Sizing = cloneValue(layoutInfo.sizing)
        if (!supportsHug) {
          if (pastedSizing.width === 'hug') pastedSizing.width = 'fixed'
          if (pastedSizing.height === 'hug') pastedSizing.height = 'fixed'
        }
        if (!parentHasLayout) {
          pastedSizing = clearNonLayoutSizing(pastedSizing) ?? pastedSizing
        } else if (n.kind === 'slice') {
          pastedSizing = absoluteSizing(pastedSizing)
          clearGridPlacement(pastedSizing)
        } else if (!parentIsGrid || pastedSizing.absolute) {
          clearGridPlacement(pastedSizing)
        }
        n.sizing = pastedSizing
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (key === 'sizing' || key.startsWith('sizing.')) delete n.bindings[key]
          }
          if (!Object.keys(n.bindings).length) delete n.bindings
        }
        if (target.schemaVersion < 29 && (
          n.sizing.width === 'relative' || n.sizing.height === 'relative' ||
          n.sizing.widthRatio !== undefined || n.sizing.heightRatio !== undefined)) {
          target.schemaVersion = 29
        }
        if (target.schemaVersion < 38 && (
          (n.sizing.justifySelf !== undefined && n.sizing.justifySelf !== null) ||
          n.sizing.columnStart !== undefined || n.sizing.rowStart !== undefined)) {
          target.schemaVersion = 38
        }
        touched = true
      }
      if (layoutInfo.constraints) {
        n.constraints = cloneValue(layoutInfo.constraints)
        touched = true
      }
      if (layoutInfo.smartLayout && n.kind !== 'section' && !n.graphic && !n.componentSet && !n.instanceOrigin && container(n)) {
        setSketchNodeBinding(target, n, 'sketchInferredGroupLayout', layoutInfo.smartLayout)
        touched = true
      }
      if (touched) applied++
    }
    if (!applied) throw Error('所选图层不支持粘贴此布局配置')
    return
  }

  if (mode === 'interactions') {
    const events = selective?.interactions
    if (!events?.length) throw Error('剪贴板中没有原型交互')
    if (!Array.isArray(events) || events.length > 32 || !events.every(event => validPrototypeEventShape(event))) {
      throw Error('剪贴板中的原型交互无效')
    }
    const planned: Array<{ id: string; node: DesignNode; events: PrototypeEvent[] }> = []
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持原型交互')
      const validForTarget = filterValidEvents(target, events, id)
      if (!validForTarget.length) continue
      if (n.instanceOrigin) {
        const owner = target.nodes[n.instanceOrigin.owner]
        if (!owner?.instance) throw Error('组件实例上下文无效，无法粘贴原型交互')
      }
      planned.push({ id, node: n, events: validForTarget })
    }
    if (!planned.length) throw Error('剪贴板中的原型交互目标不存在于当前文档中或指向目标自身')
    if (target.schemaVersion < 4) target.schemaVersion = 4
    const appliedEvents: PrototypeEvent[] = []
    for (const { id, node: n, events: validForTarget } of planned) {
      const copied = validForTarget.map(event => cloneValue(event))
      appliedEvents.push(...copied)
      if (n.instanceOrigin) {
        const owner = target.nodes[n.instanceOrigin.owner]
        if (!owner?.instance) throw Error('组件实例上下文无效，无法粘贴原型交互')
        clearAllPrototypeExtendedKeys(target, id)
        const overrides = { ...owner.instance.overrides }
        const key = n.instanceOrigin.key
        const nextFields = overrides[key] ? { ...overrides[key] } : {}
        nextFields.prototypeInteractions = copied
        overrides[key] = nextFields
        owner.instance = { ...owner.instance, overrides }
        copied.forEach((event, index) => {
          if (event.trigger === 'key' && event.key) {
            writePrototypeInteractionKey(target, id, index, event.key, event)
          }
        })
      } else {
        target.prototype ??= { interactions: {} }
        clearAllPrototypeExtendedKeys(target, id)
        target.prototype.interactions[id] = copied
        copied.forEach((event, index) => {
          if (event.trigger === 'key' && event.key) {
            writePrototypeInteractionKey(target, id, index, event.key, event)
          }
        })
      }
    }
    const probeDoc = { ...target, prototype: { ...target.prototype, interactions: { __pasted: appliedEvents } } }
    if (hasExtendedPrototypeTriggers(probeDoc) && target.schemaVersion < PROTOTYPE_TRIGGER_SCHEMA) {
      target.schemaVersion = PROTOTYPE_TRIGGER_SCHEMA
    }
    if (prototypeNeedsSchema12(probeDoc) && target.schemaVersion < 12) {
      target.schemaVersion = 12
    }
    for (const event of appliedEvents) {
      if (prototypeInteractionNeedsSchema38(event) && target.schemaVersion < 38) {
        target.schemaVersion = 38
      }
      if ((hasLogic(event.actions) || (event.endActions && hasLogic(event.endActions))) && target.schemaVersion < 15) {
        target.schemaVersion = 15
      }
      const hasTransition = (list?: PrototypeAction[]): boolean =>
        !!list?.some(a => a.transitionStyle !== undefined || hasTransition(a.thenActions) || hasTransition(a.elseActions))
      if ((hasTransition(event.actions) || hasTransition(event.endActions)) && target.schemaVersion < 20) {
        target.schemaVersion = 20
      }
    }
    return
  }

  if (mode === 'image-as-fill') {
    const imageFill = source.fills.filter(f => f.visible !== false && f.kind === 'image' && !!f.image).at(-1)
    if (!imageFill?.image) throw Error('剪贴板中没有可用的图像')
    copyReferencedRasterAssets(target, packet.document, [source], [], [])
    pasteImageAsFill(target, ids, imageFill.image, imageFill)
    return
  }

  // Style-stack selective operations (fills, borders, shadows, inner shadows, effects).
  const isFills = mode === 'fills-append' || mode === 'fills-replace'
  const isBorders = mode === 'borders-append' || mode === 'borders-replace'
  const isShadows = mode === 'shadows-append' || mode === 'shadows-replace'
  const isInnerShadows = mode === 'inner-shadows-append' || mode === 'inner-shadows-replace'
  const isEffects = mode === 'effects'

  const allowedKeys = isFills
    ? ['fills']
    : isBorders
      ? ['strokes', 'strokeWeights']
      : ['effects', ...(isEffects ? ['sketchFade', 'spatial'] : [])]

  keepReferences(source, allowedKeys)
  const deps = importDesignDependencies(target, packet.document, [source])
  if (!managed) sanitizeDesignSystemForUnmanaged(target.designSystem, false)
  if (isFills || isBorders) copyReferencedRasterAssets(target, packet.document, [source], [], [])
  remapDesignDependencies(source, deps)
  if (isFills || isBorders) {
    resolvePatternSourcesForPaste(target, packet.document, source, ids, {
      fills: isFills,
      strokes: isBorders,
      managed,
    })
  }

  if (isFills) {
    // Sketch containers store Tint as a reserved `sketch-instance-tint` paint
    // inside `n.fills`. Never copy a source tint as a regular fill and never
    // wipe out the destination container's own tint during Fills paste (#6911).
    const incomingFills = source.fills
      .map((item, index) => ({ item, index }))
      .filter(entry => !isSketchInstanceTintPaint(entry.item))
    if (!incomingFills.length && mode === 'fills-append') throw Error('剪贴板中没有填充')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持填充')
      const targetRegular = n.fills
        .map((item, index) => ({ item, index }))
        .filter(entry => !isSketchInstanceTintPaint(entry.item))
      const targetTints = n.fills
        .map((item, index) => ({ item, index }))
        .filter(entry => isSketchInstanceTintPaint(entry.item))
      const oldMapping = new Map<number, number>()
      const sourceMapping = new Map<number, number>()
      if (mode === 'fills-append') {
        if (targetRegular.length + incomingFills.length + targetTints.length > MAX_STACK_ITEMS) {
          throw Error(`填充数量超过上限（${MAX_STACK_ITEMS}），请使用“粘贴并替换填充”`)
        }
        targetRegular.forEach((entry, slot) => oldMapping.set(entry.index, slot))
        const sourceBase = targetRegular.length
        incomingFills.forEach((entry, slot) => sourceMapping.set(entry.index, sourceBase + slot))
        const tintBase = sourceBase + incomingFills.length
        targetTints.forEach((entry, slot) => oldMapping.set(entry.index, tintBase + slot))
        n.fills = [
          ...targetRegular.map(entry => entry.item),
          ...incomingFills.map(entry => ({ ...cloneValue(entry.item), id: uid() })),
          ...targetTints.map(entry => entry.item),
        ]
        mergeRemappedIndexedBindings(n, 'fills', oldMapping, source, sourceMapping)
      } else {
        if (incomingFills.length + targetTints.length > MAX_STACK_ITEMS) {
          throw Error(`填充数量超过上限（${MAX_STACK_ITEMS}），无法粘贴填充`)
        }
        incomingFills.forEach((entry, slot) => sourceMapping.set(entry.index, slot))
        const tintBase = incomingFills.length
        targetTints.forEach((entry, slot) => oldMapping.set(entry.index, tintBase + slot))
        n.fills = [
          ...incomingFills.map(entry => ({ ...cloneValue(entry.item), id: uid() })),
          ...targetTints.map(entry => entry.item),
        ]
        mergeRemappedIndexedBindings(n, 'fills', oldMapping, source, sourceMapping)
        if (source.styleRefs?.fills) {
          n.styleRefs = { ...n.styleRefs, fills: source.styleRefs.fills }
        } else if (n.styleRefs) {
          delete n.styleRefs.fills
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      if (n.kind === 'text') clearWholeTextRunColor(n)
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      if (n.styleRefs?.fills) {
        const linked = target.designSystem?.styles[n.styleRefs.fills]
        if (source.sketchLayerStyleOverridden || linked?.kind !== 'paint' ||
            !equalValue(n.fills, linked.value)) {
          n.sketchLayerStyleOverridden = true
          if (target.schemaVersion < 26) target.schemaVersion = 26
        }
      } else delete n.sketchLayerStyleOverridden
      promoteSchemaForNode(target, n, ['fills'])
    }
    capturePastedInstanceOverrides(target, instanceSnapshots)
    return
  }

  if (isBorders) {
    if (!source.strokes.length && mode === 'borders-append') throw Error('剪贴板中没有边框')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持边框')
      const canUseIndividualStrokes = supportsIndividualStrokes(n)
      if (mode === 'borders-append') {
        if (n.strokes.length + source.strokes.length > MAX_STACK_ITEMS) {
          throw Error(`边框数量超过上限（${MAX_STACK_ITEMS}），请使用“粘贴并替换边框”`)
        }
        const offset = n.strokes.length
        const appended: Stroke[] = source.strokes.map(item => {
          const copied = {
            ...cloneValue(item),
            id: uid(),
            paint: { ...cloneValue(item.paint), id: uid() },
          }
          if (!canUseIndividualStrokes) {
            delete copied.sideWeights
            delete copied.strokeSide
          } else if (copied.sideWeights === undefined && n.strokeWeights === undefined) {
            delete copied.strokeSide
          }
          return copied
        })
        n.strokes = [...n.strokes, ...appended]
        const shifted = shiftIndexedBindings(source.bindings, 'strokes', offset)
        if (Object.keys(shifted).length) n.bindings = { ...n.bindings, ...shifted }
      } else {
        n.strokes = source.strokes.map(item => {
          const copied = {
            ...cloneValue(item),
            id: uid(),
            paint: { ...cloneValue(item.paint), id: uid() },
          }
          if (!canUseIndividualStrokes) {
            delete copied.sideWeights
            delete copied.strokeSide
          }
          return copied
        })
        if (canUseIndividualStrokes) {
          if (source.strokeWeights) n.strokeWeights = [...source.strokeWeights]
          else delete n.strokeWeights
        } else {
          delete n.strokeWeights
        }
        if (n.strokeWeights === undefined) {
          for (const stroke of n.strokes) if (stroke.sideWeights === undefined) delete stroke.strokeSide
        }
        const nextBorderBindings = {
          ...Object.fromEntries(Object.entries(n.bindings || {}).filter(([k]) => !k.startsWith('strokes.') && !k.startsWith('strokeWeights.'))),
          ...Object.fromEntries(Object.entries(source.bindings || {}).filter(([k]) =>
            k.startsWith('strokes.') || (canUseIndividualStrokes && k.startsWith('strokeWeights.')))),
        }
        if (Object.keys(nextBorderBindings).length) n.bindings = nextBorderBindings
        else delete n.bindings
        if (source.styleRefs?.strokes) {
          n.styleRefs = { ...n.styleRefs, strokes: source.styleRefs.strokes }
        } else if (n.styleRefs) {
          delete n.styleRefs.strokes
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      sanitizePastedStrokeProfiles(n)
      markSketchLayerStyleOverridden(target, n, 'strokes')
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      promoteSchemaForNode(target, n, ['strokes', 'strokeWeights'])
    }
    capturePastedInstanceOverrides(target, instanceSnapshots)
    return
  }

  if (isShadows || isInnerShadows) {
    const wantedKind: Effect['kind'] = isShadows ? 'shadow' : 'inner-shadow'
    const append = mode === 'shadows-append' || mode === 'inner-shadows-append'
    const incoming = source.effects
      .map((fx, index) => ({ fx, index }))
      .filter(entry => entry.fx.kind === wantedKind)
    if (!incoming.length && append) {
      throw Error(isShadows ? '剪贴板中没有阴影' : '剪贴板中没有内阴影')
    }
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持效果')
      const oldEffects = n.effects
      const oldMapping = new Map<number, number>()
      let keptIndex = 0
      oldEffects.forEach((fx, index) => {
        if (append || fx.kind !== wantedKind) oldMapping.set(index, keptIndex++)
      })
      const kept = append ? oldEffects : oldEffects.filter(fx => fx.kind !== wantedKind)
      if (kept.length + incoming.length > MAX_STACK_ITEMS) {
        throw Error(`效果数量超过上限（${MAX_STACK_ITEMS}），无法继续追加`)
      }
      const sourceMapping = new Map<number, number>()
      incoming.forEach((entry, slot) => sourceMapping.set(entry.index, kept.length + slot))
      n.effects = [...kept, ...incoming.map(entry => ({ ...cloneValue(entry.fx), id: uid() }))]
      mergeRemappedIndexedBindings(n, 'effects', oldMapping, source, sourceMapping)
      if (!append && n.styleRefs) {
        delete n.styleRefs.effects
        if (!Object.keys(n.styleRefs).length) delete n.styleRefs
      }
      markSketchLayerStyleOverridden(target, n, 'effects')
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      promoteSchemaForNode(target, n, ['effects'])
    }
    capturePastedInstanceOverrides(target, instanceSnapshots)
    return
  }

  if (isEffects) {
    const incoming = source.effects
      .map((fx, index) => ({ fx, index }))
      .filter(entry => entry.fx.kind !== 'shadow' && entry.fx.kind !== 'inner-shadow')
    const hasFade = source.sketchFade !== undefined
    const hasSpatial = source.spatial !== undefined
    if (!incoming.length && !hasFade && !hasSpatial) throw Error('剪贴板中没有效果（渐隐/模糊/玻璃/3D）')
    for (const id of ids) {
      const n = target.nodes[id]
      if (!n) throw Error('粘贴目标已移除')
      if (n.kind === 'slice') throw Error('切片图层不支持效果')
      const oldMapping = new Map<number, number>()
      let keptIndex = 0
      n.effects.forEach((fx, index) => {
        if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') oldMapping.set(index, keptIndex++)
      })
      const preservedShadows = n.effects.filter(fx => fx.kind === 'shadow' || fx.kind === 'inner-shadow')
      if (preservedShadows.length + incoming.length > MAX_STACK_ITEMS) {
        throw Error(`效果数量超过上限（${MAX_STACK_ITEMS}），无法粘贴效果`)
      }
      const sourceMapping = new Map<number, number>()
      incoming.forEach((entry, slot) => sourceMapping.set(entry.index, preservedShadows.length + slot))
      n.effects = [...preservedShadows, ...incoming.map(entry => ({ ...cloneValue(entry.fx), id: uid() }))]
      mergeRemappedIndexedBindings(n, 'effects', oldMapping, source, sourceMapping)
      if (hasFade) n.sketchFade = cloneValue(source.sketchFade)
      else delete n.sketchFade
      if (hasSpatial && source.spatial) {
        const spatial = cloneValue(source.spatial)
        if (n.kind !== 'frame') { delete spatial.perspective; delete spatial.preserve3d }
        if (n.kind === 'section') delete spatial.pose
        if (spatial.pose || spatial.perspective || spatial.preserve3d) n.spatial = spatial
        else delete n.spatial
      } else {
        delete n.spatial
      }
      if (n.spatial) {
        const minSchema = n.spatial.preserve3d ? 25 : 24
        if (target.schemaVersion < minSchema) target.schemaVersion = minSchema
      }
      if (n.styleRefs) {
        delete n.styleRefs.effects
        if (!Object.keys(n.styleRefs).length) delete n.styleRefs
      }
      markSketchLayerStyleOverridden(target, n, 'effects')
      if (source.variableModes) n.variableModes = { ...n.variableModes, ...cloneValue(source.variableModes) }
      promoteSchemaForNode(target, n, ['effects', 'sketchFade', 'spatial'])
    }
    capturePastedInstanceOverrides(target, instanceSnapshots)
  }
}
