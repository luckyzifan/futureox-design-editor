import { documentNodeValues } from './immutable-document'
import type { DesignDocument, DesignNode, Effect, Paint, Stroke } from './model'
import type { Interaction, PrototypeAction } from './prototype'
import { PROTOTYPE_TRIGGER_SCHEMA } from './prototype-triggers'

export const INDIVIDUAL_STROKE_SCHEMA = 38 as const
export const VERTEX_CORNER_SMOOTHING_SCHEMA = 41 as const
export const GRADIENT_SPREAD_SCHEMA = 42 as const
export const TEXT_BASELINE_OFFSET_SCHEMA = 43 as const
export const SHADER_CODE_LAYER_SCHEMA = 44 as const
/** Bound for authored text-run baseline offsets in design pixels. */
export const TEXT_BASELINE_OFFSET_LIMIT = 4096 as const

export function supportsIndividualStrokes(n: Pick<DesignNode, 'kind' | 'network'> | undefined): boolean {
  return !!n && (n.kind === 'rectangle' || n.kind === 'frame' || n.kind === 'section') && !n.network
}

// Every scan of the node list reads a node through one named predicate. The
// single-feature scans here and the one-pass scan in validateDocument share
// them, so both make the same reads in the same order.

/** The nodes of hasSchema15Features. */
export function schema15Node(n: DesignNode): boolean {
  return !!(n.repeat !== undefined || n.vectorBrush !== undefined || n.dynamicStroke !== undefined ||
    (n.component?.slots && Object.keys(n.component.slots).length) || (n.instance?.slotContents && Object.keys(n.instance.slotContents).length) ||
    (n.textStyle?.textCase !== undefined && n.textStyle.textCase !== 'original') ||
    n.textRuns?.some(r => r.textCase !== undefined))
}

/** hasSchema15Features once no node carries it: prototype logic. */
export const schema15AfterNodes = (d: DesignDocument): boolean =>
  Object.values(d.prototype?.interactions || {}).some(events =>
    events.some(event => event.actions.some(a =>
      a.kind === 'if' || a.expression !== undefined || a.linkParam !== undefined || (a.elseIf?.length ?? 0) > 0)))

/** Authored schema admission shared by edits and previews; not a renderer downgrade. */
export function hasSchema15Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  for (const n of nodes) if (n && schema15Node(n)) return true
  return schema15AfterNodes(d)
}

/** Interactive previews inject an uncommitted node beside the authored
 * document. Admit that node at the same schema level the commit uses so a new
 * (schema 2) document can show a live vector-brush stroke instead of failing
 * kernel admission with "Vector brushes and component slots require schema 15". */
export function previewSchemaVersion(
  base: DesignDocument,
  previews: readonly (DesignNode | null | undefined)[],
  minimum = 2,
): DesignDocument['schemaVersion'] {
  let version = Math.max(minimum, base.schemaVersion)
  const nodes = previews.filter((node): node is DesignNode => !!node)
  if (!nodes.length) return version as DesignDocument['schemaVersion']
  const probe: DesignDocument = { ...base, nodes: Object.fromEntries(nodes.map(node => [node.id, node])) }
  if (version < 15 && hasSchema15Features(probe)) version = 15
  if (version < INDIVIDUAL_STROKE_SCHEMA && hasSchema38Features(probe)) version = INDIVIDUAL_STROKE_SCHEMA
  if (version < VERTEX_CORNER_SMOOTHING_SCHEMA && hasSchema41Features(probe)) version = VERTEX_CORNER_SMOOTHING_SCHEMA
  if (version < GRADIENT_SPREAD_SCHEMA && hasSchema42Features(probe)) version = GRADIENT_SPREAD_SCHEMA
  if (version < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(probe)) version = TEXT_BASELINE_OFFSET_SCHEMA
  if (version < SHADER_CODE_LAYER_SCHEMA && hasSchema44Features(probe)) version = SHADER_CODE_LAYER_SCHEMA
  return version as DesignDocument['schemaVersion']
}

const paintHas44 = (p: unknown) =>
  !!p && typeof p === 'object' && ((p as { kind?: unknown }).kind === 'shader' ||
    (p as { shader?: unknown }).shader !== undefined)
const strokeHas44 = (s: { paint?: unknown } | undefined) => paintHas44(s?.paint)
const effectHas44 = (e: unknown) =>
  !!e && typeof e === 'object' && ((e as { kind?: unknown }).kind === 'shader' ||
    (e as { shader?: unknown }).shader !== undefined)

/** Local custom WGSL shader fills/effects and sandboxed Code Layers (schema 44). */
export function hasSchema44Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  for (const n of nodes) {
    if (!n) continue
    if (n.codeLayer !== undefined ||
        n.fills?.some(paintHas44) || n.strokes?.some(strokeHas44) || n.effects?.some(effectHas44)) return true
    if (n.instance?.overrides) {
      for (const ov of Object.values(n.instance.overrides)) {
        if (!ov || typeof ov !== 'object') continue
        const value = ov as { fills?: unknown; strokes?: unknown; effects?: unknown; codeLayer?: unknown }
        if (value.codeLayer !== undefined) return true
        if (Array.isArray(value.fills) && value.fills.some(paintHas44)) return true
        if (Array.isArray(value.strokes) && value.strokes.some(strokeHas44)) return true
        if (Array.isArray(value.effects) && value.effects.some(effectHas44)) return true
      }
    }
  }
  for (const style of Object.values(d.designSystem?.styles ?? {})) {
    if (style.strokes?.some(strokeHas44)) return true
    if (style.effects?.some(effectHas44)) return true
    if (Array.isArray(style.value) && style.value.some(item => paintHas44(item) || effectHas44(item))) return true
    if (paintHas44(style.value) || effectHas44(style.value)) return true
  }
  return !!d.animations?.some(clip => clip.tracks.some(track => track.keyframes.some(keyframe =>
    keyframe.value.fills.some(paintHas44) || keyframe.value.strokes.some(strokeHas44) ||
    keyframe.value.effects.some(effectHas44))))
}

/** Attributed-text baseline offset runs (schema 43). */
export function hasSchema43Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  const runsHaveBaseline = (runs: unknown) =>
    Array.isArray(runs) && runs.some(run =>
      !!run && typeof run === 'object' && (run as { baselineOffset?: unknown }).baselineOffset !== undefined)
  for (const n of nodes) {
    if (!n) continue
    if (runsHaveBaseline(n.textRuns)) return true
    if (n.instance?.overrides) {
      for (const ov of Object.values(n.instance.overrides)) {
        if (ov && typeof ov === 'object' && runsHaveBaseline((ov as { textRuns?: unknown }).textRuns)) return true
      }
    }
  }
  return false
}

const paintRequires42 = (p: unknown) =>
  !!p && typeof p === 'object' && (p as { spreadMethod?: unknown }).spreadMethod != null
const strokeHas42 = (s: { paint?: unknown } | undefined) => paintRequires42(s?.paint)

/** The nodes of hasSchema42Features. */
export function schema42Node(n: DesignNode): boolean {
  if (n.fills?.some(paintRequires42) || n.strokes?.some(strokeHas42)) return true
  if (n.instance?.overrides) {
    for (const ov of Object.values(n.instance.overrides)) {
      if (!ov || typeof ov !== 'object') continue
      const ovFills = (ov as { fills?: unknown[] }).fills
      const ovStrokes = (ov as { strokes?: { paint?: unknown }[] }).strokes
      if ((Array.isArray(ovFills) && ovFills.some(paintRequires42)) ||
          (Array.isArray(ovStrokes) && ovStrokes.some(strokeHas42))) return true
    }
  }
  return false
}

/** hasSchema42Features once no node carries it: shared styles, then animations. */
export function schema42AfterNodes(d: DesignDocument): boolean {
  for (const style of Object.values(d.designSystem?.styles ?? {})) {
    if (style.strokes?.some(strokeHas42) ||
        (Array.isArray(style.value) && style.value.some(paintRequires42)) ||
        paintRequires42(style.value)) return true
  }
  return !!d.animations?.some(clip => clip.tracks.some(t => t.keyframes.some(kf =>
    kf.value.fills.some(paintRequires42) || kf.value.strokes.some(strokeHas42))))
}

/** SVG linear-gradient spreadMethod repeat/reflect (schema 42). */
export function hasSchema42Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  for (const n of nodes) if (n && schema42Node(n)) return true
  return schema42AfterNodes(d)
}

export function hasTextRangeAxes(n: DesignDocument['nodes'][string] | null | undefined): boolean {
  if (!n) return false
  return !!n.textRuns?.some(run => run?.variations !== undefined) ||
    !!n.instance?.overrides && Object.values(n.instance.overrides).some(fields =>
      Array.isArray(fields?.textRuns) && fields.textRuns.some(run => run?.variations !== undefined))
}

/** Per-vertex corner smoothing in VectorGeometry.cornerSource. The legacy
 * `smoothing` scalar remains the uniform fallback and needs no new schema. */
export function hasSchema41Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  const geometryHasSmoothings = (geometry: unknown) =>
    !!geometry && typeof geometry === 'object' &&
    (geometry as { cornerSource?: { smoothings?: unknown } }).cornerSource?.smoothings !== undefined
  for (const n of nodes) {
    if (!n) continue
    if (geometryHasSmoothings(n.vectorGeometry)) return true
    if (!n.instance?.overrides) continue
    for (const override of Object.values(n.instance.overrides)) {
      if (override && geometryHasSmoothings((override as { vectorGeometry?: unknown }).vectorGeometry)) return true
    }
  }
  return false
}

type PrototypeActionLike = { kind?: unknown; thenActions?: unknown; elseIf?: unknown; elseActions?: unknown }
function hasSchema38PrototypeAction(value: unknown): boolean {
  if (!Array.isArray(value)) return false
  return value.some(action => {
    if (!action || typeof action !== 'object') return false
    const a = action as PrototypeActionLike
    if (a.kind === 'media' || a.kind === 'set-visibility' || a.kind === 'swap-with' ||
        a.kind === 'play-animation' || a.kind === 'pause-animation' || a.kind === 'stop-animation') return true
    const elseIfMatch = Array.isArray(a.elseIf) && a.elseIf.some(branch =>
      !!branch && typeof branch === 'object' && hasSchema38PrototypeAction((branch as { actions?: unknown }).actions))
    return hasSchema38PrototypeAction(a.thenActions) || elseIfMatch || hasSchema38PrototypeAction(a.elseActions)
  })
}

/** Media actions/triggers, swap-with and animation bridge actions require schema 38 (mirrors Rust prototype::validate). */
export function prototypeInteractionNeedsSchema38(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false
  const e = event as { trigger?: unknown; actions?: unknown; endActions?: unknown }
  return e.trigger === 'on-media-hit' || e.trigger === 'on-media-end' ||
    hasSchema38PrototypeAction(e.actions) || hasSchema38PrototypeAction(e.endActions)
}

export function prototypeNeedsSchema38(doc: Pick<DesignDocument, 'prototype'>): boolean {
  return Object.values(doc.prototype?.interactions || {}).some(events =>
    Array.isArray(events) && events.some(prototypeInteractionNeedsSchema38))
}

const hasBinding = (bindings: unknown) =>
  !!bindings && typeof bindings === 'object' && Object.keys(bindings as Record<string, unknown>).some(k => k.startsWith('strokeWeights.'))
const paintRequires38 = (p: unknown) =>
  !!p && typeof p === 'object' && ((p as { kind?: unknown }).kind === 'mesh' ||
    (p as { mesh?: unknown }).mesh != null || (p as { colorInterpolation?: unknown }).colorInterpolation != null)
const strokeHas38 = (s: { paint?: unknown; sideWeights?: unknown; strokeSide?: unknown }) =>
  s?.sideWeights !== undefined || s?.strokeSide !== undefined || paintRequires38(s?.paint)
const brushHas38 = (b: unknown) =>
  !!b && typeof b === 'object' && (
    (b as { sourceBounds?: unknown }).sourceBounds != null ||
    ((b as { layers?: unknown[] }).layers?.length ?? 0) > 0 ||
    ((b as { tiltSamples?: unknown[] }).tiltSamples?.length ?? 0) > 0 ||
    Boolean((b as { tiltAngle?: number }).tiltAngle) ||
    Boolean((b as { tiltScale?: number }).tiltScale)
  )

/** The nodes of hasSchema38Features. */
export function schema38Node(n: DesignNode): boolean {
  if (
    hasTextRangeAxes(n) ||
    n.sketchFade !== undefined ||
    n.sketchData !== undefined ||
    n.strokeWeights !== undefined || n.cornerStyle !== undefined || n.cornerStyles !== undefined || n.autoCorners ||
    n.fills?.some(paintRequires38) ||
    n.strokes?.some(strokeHas38) ||
    brushHas38(n.vectorBrush) ||
    n.layout?.alignContent !== undefined || n.layout?.sketchWrapAlignment !== undefined ||
    (n.layout?.gridColumns?.length ?? 0) > 0 ||
    (n.layout?.gridRows?.length ?? 0) > 0 ||
    n.sizing?.columnStart !== undefined ||
    n.sizing?.rowStart !== undefined ||
    n.sizing?.justifySelf != null ||
    hasBinding(n.bindings)
  ) return true
  if (n.instance?.overrides) {
    for (const ov of Object.values(n.instance.overrides)) {
      if (ov && typeof ov === 'object') {
        const ovFills = (ov as { fills?: unknown[] }).fills
        const ovStrokes = (ov as { strokes?: { paint?: unknown }[] }).strokes
        const ovLayout = (ov as { layout?: { alignContent?: unknown; sketchWrapAlignment?: unknown; gridColumns?: unknown[]; gridRows?: unknown[] } }).layout
        const ovSizing = (ov as { sizing?: { columnStart?: unknown; rowStart?: unknown; justifySelf?: unknown } }).sizing
        if (
          Object.hasOwn(ov, 'strokeWeights') || Object.hasOwn(ov, 'cornerStyle') || Object.hasOwn(ov, 'cornerStyles') || Object.hasOwn(ov, 'autoCorners') ||
          Object.hasOwn(ov, 'sketchFade') ||
          (Array.isArray(ovFills) && ovFills.some(paintRequires38)) ||
          (Array.isArray(ovStrokes) && ovStrokes.some(strokeHas38)) ||
          brushHas38((ov as { vectorBrush?: unknown }).vectorBrush) ||
          ovLayout?.alignContent !== undefined || ovLayout?.sketchWrapAlignment !== undefined ||
          (ovLayout?.gridColumns?.length ?? 0) > 0 ||
          (ovLayout?.gridRows?.length ?? 0) > 0 ||
          ovSizing?.columnStart !== undefined ||
          ovSizing?.rowStart !== undefined ||
          ovSizing?.justifySelf != null ||
          hasBinding((ov as { bindings?: unknown }).bindings)
        ) return true
      }
    }
  }
  return false
}

/** hasSchema38Features once no node carries it: shared styles, animations, prototype. */
export function schema38AfterNodes(d: DesignDocument): boolean {
  if (d.designSystem?.styles) {
    for (const style of Object.values(d.designSystem.styles)) {
      if (
        style.sketchCorners !== undefined ||
        style.strokes?.some(strokeHas38) ||
        (Array.isArray(style.value) && style.value.some(paintRequires38)) ||
        paintRequires38(style.value)
      ) return true
    }
  }
  if (d.animations?.some(clip => clip.tracks.some(t => t.keyframes.some(kf =>
    kf.value.fills.some(paintRequires38) || kf.value.strokes.some(strokeHas38)
  )))) return true
  return prototypeNeedsSchema38(d)
}

export function hasSchema38Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  if (Object.keys(d.designSystem?.sketchDatasets ?? {}).length) return true
  for (const n of nodes) if (n && schema38Node(n)) return true
  return schema38AfterNodes(d)
}

const EXTENDED_PROTOTYPE_TRIGGERS = new Set<string>([
  'drag', 'key', 'mouse-down', 'mouse-up', 'touch-down', 'touch-up',
  'while-hovering', 'while-pressing', 'on-media-hit', 'on-media-end',
])

function prototypeActionNeedsSchema12(a: PrototypeAction): boolean {
  return !!(
    a.easingCurve !== undefined ||
    a.overlayPosition !== undefined ||
    a.targetVariable ||
    a.targetVariableModeId ||
    a.targetVariableSetId ||
    a.targetVariableSetKey ||
    a.targetVariableData ||
    a.mediaAction ||
    a.mediaSkipByAmount !== undefined ||
    a.mediaSkipToTime !== undefined ||
    a.transitionShouldSmartAnimate !== undefined ||
    a.transitionOverridesEnabled !== undefined ||
    a.transitionPreserveScroll !== undefined ||
    a.transitionResetScrollPosition !== undefined ||
    a.transitionResetInteractiveComponents !== undefined ||
    a.transitionResetVideoPosition !== undefined ||
    a.scrollOffset !== undefined ||
    a.transitionDurationVar ||
    a.transitionEasingVar
  )
}

function prototypeActionNeedsSchema15(a: PrototypeAction): boolean {
  return a.kind === 'if' || a.expression !== undefined || a.linkParam !== undefined || (a.elseIf?.length ?? 0) > 0
}

function prototypeActionNeedsSchema39(a: PrototypeAction): boolean {
  const pos = a.overlayPosition
  return !!pos && (pos.backgroundColor !== undefined || pos.backgroundOpacity !== undefined || pos.closeOnOutsideClick !== undefined)
}

/** Promote `doc.schemaVersion` to satisfy every prototype flow, trigger, and
 * action gate enforced by TS `validateDocument` and Rust `prototype::validate`. */
export function bumpPrototypeSchemaVersion(doc: DesignDocument, extraEvents?: readonly Interaction[]): void {
  let required: number = doc.schemaVersion
  if (doc.prototype != null && required < 4) required = 4
  if (doc.prototype?.flows !== undefined && required < 35) required = 35
  const allEvents: Interaction[] = []
  for (const events of Object.values(doc.prototype?.interactions ?? {})) {
    if (Array.isArray(events)) allEvents.push(...events)
  }
  if (extraEvents?.length) allEvents.push(...extraEvents)
  const walkActions = (actions: readonly PrototypeAction[] | undefined, depth = 0) => {
    if (!actions?.length || depth > 128) return
    for (const action of actions) {
      if (required < 12 && prototypeActionNeedsSchema12(action)) required = 12
      if (required < 15 && prototypeActionNeedsSchema15(action)) required = 15
      if (required < 20 && action.transitionStyle !== undefined) required = 20
      if (required < 39 && prototypeActionNeedsSchema39(action)) required = 39
      if (action.thenActions) walkActions(action.thenActions, depth + 1)
      if (action.elseIf) {
        for (const branch of action.elseIf) walkActions(branch.actions, depth + 1)
      }
      if (action.elseActions) walkActions(action.elseActions, depth + 1)
    }
  }
  for (const event of allEvents) {
    if (
      required < PROTOTYPE_TRIGGER_SCHEMA &&
      (EXTENDED_PROTOTYPE_TRIGGERS.has(String(event.trigger)) ||
        event.key !== undefined ||
        (Array.isArray(event.endActions) && event.endActions.length > 0))
    ) {
      required = PROTOTYPE_TRIGGER_SCHEMA
    }
    if (required < INDIVIDUAL_STROKE_SCHEMA && prototypeInteractionNeedsSchema38(event)) {
      required = INDIVIDUAL_STROKE_SCHEMA
    }
    walkActions(event.actions)
    walkActions(event.endActions)
  }
  if (required > doc.schemaVersion) {
    doc.schemaVersion = required as DesignDocument['schemaVersion']
  }
}

/** Promote `doc.schemaVersion` for authored paint properties admitted by Rust/TS. */
export function bumpPaintSchemaVersion(doc: DesignDocument, paint: Paint): void {
  let required: number = doc.schemaVersion
  if (doc.colorManagement != null && required < 3) required = 3
  if ((paint.transform != null || paint.kind === 'angular' || paint.kind === 'diamond') && required < 4) required = 4
  if (paint.kind === 'image' && paint.adjust != null && required < 13) required = 13
  if ((paint.kind === 'image' || paint.kind === 'pattern') && paint.tile != null && required < 14) required = 14
  if (paint.video != null && required < 34) required = 34
  if ((paint.kind === 'mesh' || paint.mesh != null || paint.colorInterpolation != null) && required < INDIVIDUAL_STROKE_SCHEMA) {
    required = INDIVIDUAL_STROKE_SCHEMA
  }
  if (paint.spreadMethod != null && required < GRADIENT_SPREAD_SCHEMA) required = GRADIENT_SPREAD_SCHEMA
  if ((paint.kind === 'shader' || paint.shader != null) && required < SHADER_CODE_LAYER_SCHEMA) {
    required = SHADER_CODE_LAYER_SCHEMA
  }
  if (required > doc.schemaVersion) {
    doc.schemaVersion = required as DesignDocument['schemaVersion']
  }
}

/** Promote `doc.schemaVersion` for authored stroke properties and its paint. */
export function bumpStrokeSchemaVersion(doc: DesignDocument, stroke: Stroke): void {
  bumpPaintSchemaVersion(doc, stroke.paint)
  let required: number = doc.schemaVersion
  if (
    ((stroke.startMarker != null && stroke.startMarker !== 'none') ||
      (stroke.endMarker != null && stroke.endMarker !== 'none')) &&
    required < 8
  ) {
    required = 8
  }
  if ((stroke.sideWeights != null || stroke.strokeSide != null) && required < INDIVIDUAL_STROKE_SCHEMA) {
    required = INDIVIDUAL_STROKE_SCHEMA
  }
  if (required > doc.schemaVersion) {
    doc.schemaVersion = required as DesignDocument['schemaVersion']
  }
}

/** Promote `doc.schemaVersion` for authored effect properties. */
export function bumpEffectSchemaVersion(doc: DesignDocument, effect: Effect): void {
  let required: number = doc.schemaVersion
  if ((effect.glass != null || effect.texture != null) && required < 5) required = 5
  if ((effect.gradientBlur != null || effect.inactiveGradientBlur != null) && required < 9) required = 9
  if ((effect.colorControls != null || effect.kind === 'color-controls') && required < 17) required = 17
  if ((effect.kind === 'gaussian-blur' || effect.kind === 'motion-blur') && required < 18) required = 18
  if ((effect.kind === 'zoom-blur' || effect.zoomBlur != null) && required < 19) required = 19
  if ((effect.kind === 'shader' || effect.shader != null) && required < SHADER_CODE_LAYER_SCHEMA) {
    required = SHADER_CODE_LAYER_SCHEMA
  }
  if (required > doc.schemaVersion) {
    doc.schemaVersion = required as DesignDocument['schemaVersion']
  }
}
