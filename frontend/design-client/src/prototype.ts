import { serializeDocumentJson } from './document-compact-json'
import { inspectNodeRows } from './document-patch'
import { projectedIds, hasProjectedNode } from './immutable-document'
import { resolveFigOverlayPosition } from './fig-overlay-settings'
import { readSketchNodeBinding, setSketchNodeBinding, deleteSketchNodeBinding } from './sketch-node-bindings'
import { sketchViewport } from './sketch-prototype-viewport'
import { sketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { isSketchVisibility, sketchVisibility } from './sketch-visibility'
import { resolveSketchAutoLinks, isSketchAutoLink } from './sketch-auto-link'
import { cloneValue } from './draft'
import { animation_plan_json } from './generated/design-kernel/design_kernel'
import { kernelLayout } from './kernel/picking'
import { authoredSpring, defaultSpringForEasing, springParamsForEasing } from './prototype-spring-physics'
import { resolvePrototypeMotion } from './prototype-motion'
import type { Bounds, ComponentInstance, DesignDocument, DesignNode } from './model'
import { activeVariableCollection, effectiveNodeVariableModes, effectiveVariableModesForNode, variableValue, type DesignSystem } from './design-system'
import { applyScopedVariableMode, evaluate, prototypeScalarsEqual, resolveOpenLinkUrl, resolvesVariableCollection, selectConditionalBranch, tick, validateLogicActions, allActions, type ConditionalBranch, type Expr } from './prototype-logic'
import { applyRuntimePageVariableModes } from './prototype-page-modes'
import { isEffectivelyLocked } from './layer-lock'
import { defaultPrototypeStart, invalidatedFlowStarts, type PrototypeFlow } from './prototype-flows'
import { interactionMatches, isPointerDelayTrigger, normalizePrototypeKey, type PrototypeTrigger } from './prototype-triggers'
import {
  clearAllPrototypeExtendedKeys,
  collectDetachedExtendedKey,
  hydratePrototypeExtendedKeys,
  remapInstanceOverrideExtendedKeys,
  remapPrototypeExtendedKeys,
  shiftPrototypeExtendedKeysAfterRemove,
  writePrototypeExtendedKeysMap,
} from './prototype-key-bindings'
import {
  applyRuntimeVariantVariableBindings,
  clearVariantBoundInstanceStates,
  hasAnyVariantAxisBinding,
  propagateCrossFrameInstanceStates,
  templateSubtreeNode,
} from './prototype-state-sync'
import { validColor } from './color'
import { normalizeSafePrototypeUrl } from './safe-url'
export { normalizeSafePrototypeUrl, isSafePrototypeUrl } from './safe-url'
export type SpringPreset = 'gentle' | 'quick' | 'bouncy' | 'slow' | 'custom'
export type SpringParams = { mass: number; stiffness: number; damping: number; initialVelocity?: number }
export type PrototypeScrollAlign = 'start' | 'center' | 'end'
export { SPRING_PRESETS } from './prototype-spring-physics'
export type PrototypeEasing =
  | 'linear'
  | 'ease-in'
  | 'ease-out'
  | 'ease-in-out'
  | 'spring'
  | 'gentle-spring'
  | 'quick-spring'
  | 'bouncy-spring'
  | 'slow-spring'
  | 'custom-spring'
  | import('./animation').NamedEasing
  | `cubic-bezier(${string})`
export function parseBezierEasing(input: string): [number, number, number, number] | undefined {
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(input)
  if (!match) return
  const parts = match[1].split(',').map(part => part.trim())
  if (parts.length !== 4 || !parts.every(part => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(part))) return
  const values = parts.map(Number)
  if (values.every((value, index) => Number.isFinite(value) &&
    (index % 2 ? Math.abs(value) <= 10 : value >= 0 && value <= 1))) return values as [number, number, number, number]
}
export function isPrototypeEasing(value: unknown): value is PrototypeEasing {
  return typeof value === 'string' && (/^(linear|ease-in|ease-out|ease-in-out|spring|gentle-spring|quick-spring|bouncy-spring|slow-spring|custom-spring)$/.test(value) ||
    /^ease-(in|out|in-out)-(sine|quad|cubic|quart|quint|expo|circ)$/.test(value) || !!parseBezierEasing(value))
}
export type OverlayPosition = {
  origin:
    | 'center'
    | 'top-left'
    | 'top-center'
    | 'top-right'
    | 'middle-left'
    | 'middle-right'
    | 'bottom-left'
    | 'bottom-center'
    | 'bottom-right'
    | 'manual'
  x?: number
  y?: number
  padding: number
  background: boolean
  /** `#rrggbb`. Absent keeps the historical `#0005` scrim. */
  backgroundColor?: string
  /** Scrim opacity from 0 to 1. Absent with no color keeps `#0005`. */
  backgroundOpacity?: number
  /** Close the top overlay when the backdrop itself is clicked. Absent does not. */
  closeOnOutsideClick?: boolean
}
/** Media command enum; mirrors the kernel's valid_media_action closed set. */
export type PrototypeMediaAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'stop'
  | 'previous'
  | 'next'
  | 'forward'
  | 'rewind'
  | 'seek'
  | 'mute'
  | 'unmute'
  | 'toggle-mute'
export type PrototypeMediaRuntime = {
  seekSerial?: number
  playing: boolean
  currentTime: number
  muted: boolean
  serial: number
}
export type PrototypeTransitionStyle =
  | 'none'
  | 'dissolve'
  | 'slide-left'
  | 'slide-right'
  | 'slide-top'
  | 'slide-bottom'
  | 'slide-out-left'
  | 'slide-out-right'
  | 'slide-out-top'
  | 'slide-out-bottom'
  | 'move-in-left'
  | 'move-in-right'
  | 'move-in-top'
  | 'move-in-bottom'
  | 'move-out-left'
  | 'move-out-right'
  | 'move-out-top'
  | 'move-out-bottom'
  | 'push-left'
  | 'push-right'
  | 'push-top'
  | 'push-bottom'
export const PROTOTYPE_TRANSITION_STYLES: readonly PrototypeTransitionStyle[] = [
  'none',
  'dissolve',
  'slide-left',
  'slide-right',
  'slide-top',
  'slide-bottom',
  'slide-out-left',
  'slide-out-right',
  'slide-out-top',
  'slide-out-bottom',
  'move-in-left',
  'move-in-right',
  'move-in-top',
  'move-in-bottom',
  'move-out-left',
  'move-out-right',
  'move-out-top',
  'move-out-bottom',
  'push-left',
  'push-right',
  'push-top',
  'push-bottom',
] as const
const REVERSE_TRANSITION_STYLE: Partial<Record<PrototypeTransitionStyle, PrototypeTransitionStyle>> = {
  'slide-left': 'slide-right', 'slide-right': 'slide-left', 'slide-top': 'slide-bottom', 'slide-bottom': 'slide-top',
  'slide-out-left': 'slide-left', 'slide-out-right': 'slide-right', 'slide-out-top': 'slide-top', 'slide-out-bottom': 'slide-bottom',
  'move-in-left': 'move-out-right', 'move-in-right': 'move-out-left', 'move-in-top': 'move-out-bottom', 'move-in-bottom': 'move-out-top',
  'move-out-left': 'move-in-right', 'move-out-right': 'move-in-left', 'move-out-top': 'move-in-bottom', 'move-out-bottom': 'move-in-top',
  'push-left': 'push-right', 'push-right': 'push-left', 'push-top': 'push-bottom', 'push-bottom': 'push-top',
  none: 'none', dissolve: 'dissolve',
}
export type PrototypeAction = {
  transitionStyle?: PrototypeTransitionStyle
  kind:
    | 'navigate'
    | 'swap-with'
    | 'overlay'
    | 'swap-overlay'
    | 'change-to'
    | 'open-link'
    | 'media'
    | 'set-visibility'
    | 'play-animation'
    | 'pause-animation'
    | 'stop-animation'
    | 'back'
    | 'close-overlay'
    | 'scroll-to'
    | 'set-variable'
    | 'if'
  /** Animation clip ID for `play-animation` / `pause-animation` / `stop-animation`. */
  clipId?: string
  expression?: Expr
  thenActions?: PrototypeAction[]
  elseIf?: ConditionalBranch[]
  elseActions?: PrototypeAction[]
  target?: string
  value?: string | number | boolean
  durationMs?: number
  /** `scrollOffset`: X/Y offset in design units for `scroll-to` actions. */
  scrollOffset?: { x: number; y: number }
  alignX?: PrototypeScrollAlign
  alignY?: PrototypeScrollAlign
  /** Transition easing, shared with the animation module's curve set. */
  easingCurve?: PrototypeEasing
  /** Named spring preset (`gentle`, `quick`, `bouncy`, `slow`, `custom`). */
  springPreset?: SpringPreset
  /** Custom spring physics (`mass`, `stiffness`, `damping`, optional `initialVelocity`). */
  springParams?: SpringParams
  /** Overlay placement for overlay and swap-overlay actions (kiwi OverlayPositionType). */
  overlayPosition?: OverlayPosition
  /** Safe external link URL (`https:`, `http:`, `mailto:`) for `open-link`. */
  url?: string
  /** Dynamic string expression supplying the external URL for `open-link`. */
  linkParam?: Expr
  /** Open confirmed external link in a new tab/window (defaults to true). */
  openInNewTab?: boolean
  /** Optional local container/frame/instance node ID for scoped `SetVariableMode`. */
  targetNodeId?: string
  /* Names match the kernel's serde camelCase. The player executes variable
   * transitions, smart-animation gating, scroll and overlay placement;
   * unsupported media actions report an explicit playback error. */
  /** `targetVariable`: id of the variable an action binds. */
  targetVariable?: string
  /** `targetVariableModeId`: mode the bound variable or collection resolves in. */
  targetVariableModeId?: string
  /** `targetVariableSetId`: variable-set membership. */
  targetVariableSetId?: string
  /** `targetVariableSetKey`: stable key of a variable set. */
  targetVariableSetKey?: string
  /** `targetVariableData`: Figma VariableData alias ({id, modeId}); unknown keys tolerated. */
  targetVariableData?: { id?: string; modeId?: string } & Record<string, unknown>
  /** `mediaAction`: media command enum. */
  mediaAction?: PrototypeMediaAction
  /** `mediaSkipByAmount`: seconds to seek by (kernel bound 0..=1e6). */
  mediaSkipByAmount?: number
  /** `mediaSkipToTime`: absolute seek target in seconds (kernel bound 0..=1e6). */
  mediaSkipToTime?: number
  /** `transitionShouldSmartAnimate`: opt the transition into smart animate. */
  transitionShouldSmartAnimate?: boolean
  /** `transitionOverridesEnabled`: per-action transition overrides gate. */
  transitionOverridesEnabled?: boolean
  /** `transitionPreserveScroll`: keep scroll position across the transition. */
  transitionPreserveScroll?: boolean
  /** `transitionResetScrollPosition`: reset scroll on transition. */
  transitionResetScrollPosition?: boolean
  /** `transitionResetInteractiveComponents`: reset interactive component state. */
  transitionResetInteractiveComponents?: boolean
  /** `transitionResetVideoPosition`: reset destination video playback to 00:00. */
  transitionResetVideoPosition?: boolean
  /** `transitionDurationVar`: number variable supplying the duration. */
  transitionDurationVar?: string
  /** `transitionEasingVar`: variable supplying the easing curve. */
  transitionEasingVar?: string
}
/** Resolve the variable an action writes, matching the runtime/kernel precedence. */
export function prototypeActionVariableTarget(action: Pick<PrototypeAction, 'target' | 'targetVariable' | 'targetVariableData'>): string | undefined {
  return action.targetVariable || action.targetVariableData?.id || action.target
}

/** A set-variable action without a variable target that switches a collection's mode. */
export function isPrototypeVariableModeAction(
  action: Pick<PrototypeAction, 'kind' | 'target' | 'targetVariable' | 'targetVariableData' | 'targetVariableSetId'>,
): boolean {
  return action.kind === 'set-variable' && !action.target && !action.targetVariable &&
    !action.targetVariableData?.id && !!action.targetVariableSetId
}

export function hasSchemaExtras(a: PrototypeAction): boolean {
  return !!(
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
const OVERLAY_COLOR = /^#[0-9a-f]{6}$/i

export function overlayBackdropPaint(position: OverlayPosition | undefined): string {
  if (!position || position.background === false) return 'transparent'
  if (position.backgroundColor === undefined && position.backgroundOpacity === undefined) return '#0005'
  const color = position.backgroundColor && OVERLAY_COLOR.test(position.backgroundColor) ? position.backgroundColor : '#000000'
  const opacity = position.backgroundOpacity === undefined ? 0.333 : Math.max(0, Math.min(1, position.backgroundOpacity))
  const r = parseInt(color.slice(1, 3), 16)
  const g = parseInt(color.slice(3, 5), 16)
  const b = parseInt(color.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${Math.round(opacity * 1000) / 1000})`
}

export function overlayPositionHasBackdropExtras(position: OverlayPosition | undefined): boolean {
  return !!position && (position.backgroundColor !== undefined || position.backgroundOpacity !== undefined || position.closeOnOutsideClick !== undefined)
}

function actionsHaveBackdropExtras(actions: PrototypeAction[] | undefined): boolean {
  return !!actions?.some(action => overlayPositionHasBackdropExtras(action.overlayPosition) ||
    actionsHaveBackdropExtras(action.thenActions) ||
    !!action.elseIf?.some(b => actionsHaveBackdropExtras(b.actions)) ||
    actionsHaveBackdropExtras(action.elseActions))
}

/** Sticky scroll and custom overlay scrims need schema 39. */
export function prototypeNeedsSchema39(doc: DesignDocument): boolean {
  if (Object.values(doc.nodes).some(node => node.stickyScroll !== undefined)) return true
  return Object.values(doc.prototype?.interactions || {}).some(events =>
    events.some(event => actionsHaveBackdropExtras(event.actions) || actionsHaveBackdropExtras(event.endActions)))
}

export type PrototypeScrollBehavior = 'scroll' | 'fixed' | 'sticky'

export function readPrototypeScrollBehavior(node: { fixedToViewport?: boolean; stickyScroll?: boolean } | undefined): PrototypeScrollBehavior {
  if (node?.stickyScroll === true) return 'sticky'
  if (node?.fixedToViewport === true) return 'fixed'
  return 'scroll'
}

export function assignPrototypeScrollBehavior(node: DesignNode, behavior: PrototypeScrollBehavior, doc?: DesignDocument) {
  if (behavior === 'sticky') {
    assignFixedToViewport(node, false, doc)
    node.stickyScroll = true
    return
  }
  delete node.stickyScroll
  assignFixedToViewport(node, behavior === 'fixed', doc)
}

/** Easing curves, overlay placement, and schema extras need schema 12 before the kernel will admit them. */
export function prototypeNeedsSchema12(doc: DesignDocument): boolean {
  const walk = (actions: PrototypeAction[]): boolean => actions.some(action =>
    action.easingCurve !== undefined || action.overlayPosition !== undefined || hasSchemaExtras(action) ||
    walk(action.thenActions || []) || !!action.elseIf?.some(b => walk(b.actions)) || walk(action.elseActions || []))
  return Object.values(doc.prototype?.interactions || {}).some(events =>
    events.some(event => walk(event.actions) || walk(event.endActions || [])))
}
export type Interaction = {
  trigger: PrototypeTrigger
  actions: PrototypeAction[]
  delayMs?: number
  /** Timestamp in milliseconds when an `on-media-hit` trigger fires on a video layer. */
  mediaHitTimeMs?: number
  condition?: { variable: string; equals: string | number | boolean }
  /** Canonical key from normalizePrototypeKey. Only for the `key` trigger. */
  key?: string
  /** Runs when while-hovering or while-pressing ends. Not the one-shot leave or mouse-up interaction. */
  endActions?: PrototypeAction[]
}
export type PrototypeOverflow = 'none' | 'horizontal' | 'vertical' | 'both'
export type Prototype = { startNode?: string; interactions: Record<string, Interaction[]>; flows?: PrototypeFlow[] }
function retainPrunedEvents(
  events: Interaction[],
  prune: (items: PrototypeAction[]) => PrototypeAction[],
  dropOnlyWhenPruned = false,
): { kept: Interaction[]; keptIndices: number[] } {
  const kept: Interaction[] = []
  const keptIndices: number[] = []
  let changed = false
  events.forEach((event, index) => {
    const actions = prune(event.actions)
    const endActions = event.endActions ? prune(event.endActions) : undefined
    const prunedAny = actions !== event.actions || endActions !== event.endActions
    if (!actions.length && !endActions?.length && (!dropOnlyWhenPruned || prunedAny)) { changed = true; return }
    keptIndices.push(index)
    if (!prunedAny) { kept.push(event); return }
    changed = true
    const next = { ...event, actions }
    if (endActions?.length) next.endActions = endActions
    else delete next.endActions
    kept.push(next)
  })
  return { kept: changed ? kept : events, keptIndices }
}

/** Remove only references invalidated by this edit; reject newly invalid input normally. */
export function prunePrototypeReferences(before: DesignDocument, after: DesignDocument, unlink: readonly string[] = []) {
  const p = after.prototype
  const removed = new Set(projectedIds(before).filter(id => !hasProjectedNode(after, id)))
  const afterClips = new Set((after.animations ?? []).map((c) => c.id))
  const removedClips = new Set((before.animations ?? []).map((c) => c.id).filter((id) => !afterClips.has(id)))
  if (p) {
    const invalidated = new Set(invalidatedFlowStarts(before, after))
    for (const id of unlink) invalidated.add(id)
    if (p.flows?.some(flow => invalidated.has(flow.startNode))) {
      p.flows = p.flows.filter(flow => !invalidated.has(flow.startNode))
      if (!p.flows.length) delete p.flows
    }
    if (p.startNode && (removed.has(p.startNode) || invalidated.has(p.startNode))) delete p.startNode
  }
  for (const id of unlink) removed.add(id)
  if (!removed.size && !removedClips.size) return
  const prune = (items: PrototypeAction[]): PrototypeAction[] => {
    const kept = items.flatMap(action => {
      if (
        (['navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to', 'set-visibility'].includes(action.kind) &&
          removed.has(action.target!)) ||
        (action.kind === 'set-variable' && !!action.targetNodeId && removed.has(action.targetNodeId)) ||
        (action.kind === 'media' && !!action.target && removed.has(action.target)) ||
        (['play-animation', 'pause-animation', 'stop-animation'].includes(action.kind) &&
          !!action.clipId && removedClips.has(action.clipId))
      ) return []
      if (action.kind !== 'if') return [action]
      const thenActions = action.thenActions ? prune(action.thenActions) : undefined
      const elseIf = action.elseIf?.map(b => ({ ...b, actions: prune(b.actions) }))
      const elseActions = action.elseActions ? prune(action.elseActions) : undefined
      return thenActions !== action.thenActions || elseActions !== action.elseActions ||
        (elseIf && elseIf.some((b, idx) => b.actions !== action.elseIf?.[idx]?.actions))
        ? [{ ...action, thenActions, ...(elseIf ? { elseIf } : {}), elseActions }] : [action]
    })
    return kept.length === items.length && kept.every((action, i) => action === items[i]) ? items : kept
  }
  if (p) {
    if (p.startNode && removed.has(p.startNode)) delete p.startNode
    for (const [id, events] of Object.entries(p.interactions)) {
      if (removed.has(id)) {
        delete p.interactions[id]
        clearAllPrototypeExtendedKeys(after, id)
        continue
      }
      const { kept, keptIndices } = retainPrunedEvents(events, prune)
      if (kept.length) p.interactions[id] = kept
      else delete p.interactions[id]
      if (keptIndices.length !== events.length) remapPrototypeExtendedKeys(after, id, keptIndices)
    }
  }
  // Imported prototype overrides are document-owned even without a root table.
  // Retain explicit empty overrides rather than resurrecting a template reaction.
  inspectNodeRows(after, (row, id) => {
    if (!row.instance) return
    const node = after.nodes[id]
    if (!node.instance) return
    for (const [overrideKey, fields] of Object.entries(node.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields)
      if (!events?.length) continue
      const { kept, keptIndices } = retainPrunedEvents(events, prune)
      if (kept !== events) {
        fields.prototypeInteractions = kept
        if (keptIndices.length !== events.length) remapInstanceOverrideExtendedKeys(after, node.id, overrideKey, keptIndices)
      }
    }
  })
}
/** A demoted frame can still be a visibility/scroll target or hotspot.
 * Only actions requiring a frame destination are removed. */
export function pruneDemotedFrameTargets(
  doc: DesignDocument,
  ids: readonly string[],
  kinds: readonly string[] = ['navigate', 'overlay', 'swap-overlay', 'swap-with', 'change-to'],
) {
  const demoted = new Set(ids)
  const disallowed = new Set(kinds)
  const prune = (items: PrototypeAction[]): PrototypeAction[] => {
    const kept = items.flatMap(action => {
      if (action.target && demoted.has(action.target) && disallowed.has(action.kind)) return []
      if (action.kind !== 'if') return [action]
      const thenActions = action.thenActions ? prune(action.thenActions) : undefined
      const elseIf = action.elseIf?.map(b => {
        const actions = prune(b.actions)
        return actions !== b.actions ? { ...b, actions } : b
      })
      const elseActions = action.elseActions ? prune(action.elseActions) : undefined
      return thenActions !== action.thenActions || elseActions !== action.elseActions ||
        (elseIf && elseIf.some((b, idx) => b !== action.elseIf?.[idx]))
        ? [{ ...action, thenActions, ...(elseIf ? { elseIf } : {}), elseActions }] : [action]
    })
    return kept.length === items.length && kept.every((action, i) => action === items[i]) ? items : kept
  }
  if (doc.prototype) for (const [id, events] of Object.entries(doc.prototype.interactions)) {
    const { kept, keptIndices } = retainPrunedEvents(events, prune, true)
    if (kept === events) continue
    if (kept.length) doc.prototype.interactions[id] = kept
    else delete doc.prototype.interactions[id]
    if (keptIndices.length !== events.length) remapPrototypeExtendedKeys(doc, id, keptIndices)
  }
  for (const node of Object.values(doc.nodes)) if (node.instance) {
    for (const [overrideKey, fields] of Object.entries(node.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields)
      if (!events?.length) continue
      const { kept, keptIndices } = retainPrunedEvents(events, prune, true)
      if (kept !== events) {
        fields.prototypeInteractions = kept
        if (keptIndices.length !== events.length) remapInstanceOverrideExtendedKeys(doc, node.id, overrideKey, keptIndices)
      }
    }
  }
}

export type PrototypePendingLink = {
  url: string
  openInNewTab: boolean
  serial: number
}
export type SketchOverlayMotion = { style: PrototypeTransitionStyle; duration: number; easing?: PrototypeEasing; springParams?: SpringParams; serial: number }
export type PrototypeState = {
  sketch?: true
  /** Self-visibility must preserve a hit region in the Sketch player. */
  sketchSelfVisibility?: Record<string, boolean>
  /** Preview-session circuit breaker for timer/navigation cycles. Restart preview to reset. */
  eventCount?: number
  current: string
  history: string[]
  /** Visited screens popped by player Back-step (`←` / Previous Frame) so
   * Forward-step (`→` / Next Frame) retraces the visited path instead of an
   * unvisited branch; cleared on new navigation or Restart (#6726). */
  forwardHistory?: string[]
  historyTransitions?: {style?: PrototypeTransitionStyle; duration: number; easing?: PrototypeEasing; springParams?: SpringParams}[]
  overlays: string[]
  values: Record<string, string | number | boolean>
  /** Collection mode active when each `values` entry was written. Without it,
   * switching modes re-applied an old value to the new mode. */
  valueModes?: Record<string, string>
  /** Collection (base or extended) that was resolving each `values` entry when written. */
  valueCollections?: Record<string, string>
  modeValues?: Record<string, Record<string, string | number | boolean>>
  /** Per-extended-collection runtime overrides (`variableId -> collectionId -> mode -> value`). */
  collectionModeValues?: Record<string, Record<string, Record<string, string | number | boolean>>>
  /** Runtime collection mode overrides set by `SET_VARIABLE_MODE` (`set-variable`). */
  activeModes?: Record<string, string>
  /** Runtime interactive component variant table: `ownerId` -> `variantComponentId`
   * for outer instances, or `${ownerId}::${originKey}` -> `variantComponentId`
   * for nested instances. */
  instanceStates?: Record<string, string>
  /** Runtime Sketch-style layer visibility overrides (`nodeId` -> `visible`). */
  layerVisibility?: Record<string, boolean>
  /** Runtime video/media playback state keyed by media target node id. */
  mediaRuntime?: Record<string, PrototypeMediaRuntime>
  /** Runtime timeline animation bridge state keyed by animation clipId. */
  animationRuntime?: Record<string, {
    clipId: string
    status: 'playing' | 'paused' | 'stopped'
    timeMs: number
    serial: number
  }>
  /** In-place `change-to` transition snapshot (for Smart Animate / Dissolve). */
  changeToTransition?: {
    root: string
    fromStates?: Record<string, string>
    serial: number
  }
  /** In-place `set-visibility` transition snapshot (smooth Sketch layer visibility fade). */
  visibilityTransition?: {
    root: string
    fromVisibility?: Record<string, boolean>
    serial: number
  }
  /** Active `while-hovering` / `while-pressing` end actions keyed by hotspot node id. */
  maintainedInteractions?: Record<string, {
    trigger: PrototypeTrigger
    endActions: PrototypeAction[]
    /** Component instance owner key for matching child hotspots across variant rematerialization. */
    ownerKey?: string
    /** Synthesized `change-to` revert baselines keyed by instance `stateKey`. */
    changeToReverts?: Array<{ stateKey: string; revertTo: string }>
    /** Synthesized `set-visibility` revert baselines for clean navigation unwind. */
    visibilityReverts?: Array<{ targetId: string; visible: boolean }>
    /** Exact overlays opened by this maintained hold so end closes only them, never stacked click overlays. */
    overlayCloses?: Array<{ token: number; targetId: string }>
  }[]>
  /** Controlled external URL awaiting explicit user confirmation in PrototypePlayer. */
  pendingLink?: PrototypePendingLink
  overlayPositions?: ((OverlayPosition & { sketchSource?: string; sketchAnchor?: Bounds; motion?: SketchOverlayMotion
    sketchHold?: 'while-hovering' | 'while-pressing'; figmaHold?: 'while-hovering' | 'while-pressing'; overlayToken?: number; toggle?: boolean; triggerId?: string; triggerAnchor?: Bounds }) | undefined)[]
  navigation?: { serial: number; preserveScroll: boolean }
  /** Runtime local container/frame/instance variable mode overrides (`nodeId -> collectionId -> mode`). */
  nodeVariableModes?: Record<string, Record<string, string>>
  scrollTarget?: string
  /** X/Y offset in design units for the active scroll-to request. */
  scrollOffset?: { x: number; y: number }
  scrollAlign?: { alignX?: PrototypeScrollAlign; alignY?: PrototypeScrollAlign }
  scrollRequest?: number
  /** Set when a smart-animate plan could not be built. The player crossfades opacity instead of sampling. */
  transitionFallback?: 'opacity'
  /** Whether the in-flight transition targets the base screen or an overlay. */
  transitionTarget?: 'screen' | 'overlay'
  transitionStyle?: PrototypeTransitionStyle
  transitionFrom?: string
  transitionSerial?: number
  transitionMs: number
  /** Stateful section navigation memory: sectionId -> last visited frameId inside that section. */
  sectionHistory?: Record<string, string>
  /** Easing of the in-flight transition (kernel curve-name set). */
  transitionEasing?: PrototypeEasing
  /** Spring physics parameters for the in-flight transition, if spring-based. */
  transitionSpringParams?: SpringParams
  /** Animation plan for the in-flight frame transition: decoded from the
   * kernel's plan tree (magic-move matches, dissolve sides, frame delta). */
  transition?: {
    from: string
    to: string
    magicMove: { id: string; from: number[]; to: number[] }[]
    dissolveStart: string[]
    dissolveEnd: string[]
    frameDelta: [number, number]
  }
}
/** Map a linear time fraction through a prototype easing curve before it
 * reaches the kernel's plan sampler (which takes raw progress). The cubic
 * anchors mirror the animation module's canonical eases; "spring" is the
 * same underdamped solver family with the default animation spring. */
export function prototypeEase(
  kind: PrototypeEasing | undefined,
  t: number,
  springParams?: SpringParams,
  durationMs = 1000,
): number {
  if (!Number.isFinite(t) || t <= 0) return 0
  if (t >= 1) return 1
  if (!kind || kind === 'linear') return t
  const named = /^ease-(in|out|in-out)-(sine|quad|cubic|quart|quint|expo|circ)$/.exec(kind)
  if (named) {
    const inward = (x: number) => {
      switch (named[2]) {
        case 'sine': return 1 - Math.cos(x * Math.PI / 2)
        case 'quad': return x * x
        case 'cubic': return x ** 3
        case 'quart': return x ** 4
        case 'quint': return x ** 5
        case 'expo': return x === 0 ? 0 : 2 ** (10 * x - 10)
        default: return 1 - Math.sqrt(Math.max(0, 1 - x * x))
      }
    }
    return named[1] === 'in' ? inward(t) : named[1] === 'out' ? 1 - inward(1-t) :
      t < .5 ? inward(2*t)/2 : 1-inward(2-2*t)/2
  }
  const sp = springParamsForEasing(kind, springParams)
  if (sp) {
    // Match `animation.rs::Easing::Spring::sample`: evaluate over the authored
    // transition duration and add linear endpoint convergence so slow or heavy
    // springs stay continuous through t = 1 without snapping on the last frame.
    const seconds = Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : 1
    const mass = Math.max(0.01, sp.mass)
    const omega = Math.sqrt(sp.stiffness / mass)
    const zeta = sp.damping / (2 * Math.sqrt(sp.stiffness * mass))
    const v0 = typeof sp.initialVelocity === 'number' && Number.isFinite(sp.initialVelocity) ? sp.initialVelocity : 0
    const evalSpring = (time: number) => {
      if (Math.abs(zeta - 1) < 1e-7) return 1 + (-1 + (v0 - omega) * time) * Math.exp(-omega * time)
      if (zeta < 1) {
        const wo = omega * Math.sqrt(1 - zeta * zeta)
        return 1 + Math.exp(-zeta * omega * time) * (-Math.cos(wo * time) + ((v0 - zeta * omega) / wo) * Math.sin(wo * time))
      }
      const q = Math.sqrt(zeta * zeta - 1)
      const r1 = -omega / (zeta + q)
      const r2 = -omega * (zeta + q)
      const c1 = (v0 + r2) / (r1 - r2)
      return 1 + c1 * Math.exp(r1 * time) + (-1 - c1) * Math.exp(r2 * time)
    }
    const end = evalSpring(seconds)
    return evalSpring(t * seconds) + t * (1 - end)
  }
  const bezier = (a: number, b: number, x: number) => {
    const q = 1 - x
    return 3 * q * q * x * a + 3 * q * x * x * b + x * x * x
  }
  // anchors follow the kernel/animation defaults (CSS canonical curves)
  const [x1, y1, x2, y2] = parseBezierEasing(kind) ??
    (kind === 'ease-in' ? [0.42, 0, 1, 1] : kind === 'ease-out' ? [0, 0, 0.58, 1] : [0.42, 0, 0.58, 1])
  let lo = 0,
    hi = 1
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2
    if (bezier(x1, x2, mid) < t) lo = mid
    else hi = mid
  }
  return bezier(y1, y2, (lo + hi) / 2)
}
/** Isolate a preview frame visually while retaining every graph/resource
 * owner required by native document admission and component resolution. */
export function prototypeFrameView(doc: DesignDocument, root: string, allowOverflow = false, parents = parentMapOf(doc)): {document: DesignDocument; pageId: string} {
  if (!doc.nodes[root]) throw new Error('原型目标已删除')
  const nodes={...doc.nodes};let at=root
  if (allowOverflow) nodes[root] = { ...nodes[root], clip: false }
  while (parents.has(at)) {
    const parent=parents.get(at)!, siblings=doc.nodes[parent]?.children || doc.pages.find(p=>p.id===parent)!.children
    for (const id of siblings) if(id!==at) nodes[id]={...nodes[id],visible:false}
    at=parent
  }
  if(!doc.pages.some(p=>p.id===at))throw new Error('原型目标不属于页面')
  return {document:{...doc,nodes},pageId:at}
}

/** Author the Sketch pin and keep an imported layer flag from resurrecting it. */
export function assignFixedToViewport(node: DesignNode, pinned: boolean, doc?: DesignDocument) {
  if (pinned) {
    delete node.stickyScroll
    if (doc && readSketchNodeBinding(doc, node, 'prototypeScrollBehavior') === 'sticky')
      deleteSketchNodeBinding(doc, node, 'prototypeScrollBehavior')
    node.fixedToViewport = true
  } else delete node.fixedToViewport
  const raw = doc ? readSketchNodeBinding(doc, node, 'sketchLayerFlags') : node.bindings?.sketchLayerFlags
  if (typeof raw !== 'string') return
  let flags: Record<string, unknown>
  try { flags = JSON.parse(raw) as Record<string, unknown> }
  catch { return }
  if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return
  if (pinned) {
    if (flags.isFixedToViewport === true) return
    flags.isFixedToViewport = true
  } else if (!Object.hasOwn(flags, 'isFixedToViewport')) return
  else delete flags.isFixedToViewport
  if (doc) {
    if (Object.keys(flags).length) setSketchNodeBinding(doc, node, 'sketchLayerFlags', JSON.stringify(flags))
    else deleteSketchNodeBinding(doc, node, 'sketchLayerFlags')
    return
  }
  const bindings = node.bindings ?? (node.bindings = {})
  if (Object.keys(flags).length) bindings.sketchLayerFlags = JSON.stringify(flags)
  else {
    delete bindings.sketchLayerFlags
    if (!Object.keys(bindings).length) delete node.bindings
  }
}

/** Split a scrolling frame into a moving view and a pinned overlay.
 * Pinned roots are hidden while the frame scrolls. Ancestors in the overlay
 * lose their own paint so they do not cover the scrolling content. */
export function prototypeFixedViews(
  doc: DesignDocument,
  root: string,
  allowOverflow = false,
  nested = false,
  useSketchViewport = true,
  viewportOverride?: Pick<Bounds, 'width' | 'height'>,
): { main: DesignDocument; fixed: DesignDocument; pageId: string; ids: string[]; topIds: string[] } | null {
  if (!doc.nodes[root]) throw new Error('原型目标已删除')
  const fixed: string[] = []
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node) return
    if (node.fixedToViewport === true) fixed.push(id)
    node.children.forEach(visit)
  }
  doc.nodes[root].children.forEach(visit)
  if (!fixed.length) return null
  const parents = parentMapOf(doc)
  const base = prototypeFrameView(doc, root, allowOverflow, parents)
  const chosen = new Set(fixed)
  const top = fixed.filter(id => {
    for (let at = parents.get(id); at && at !== root; at = parents.get(at))
      if (chosen.has(at)) return false
    return true
  })
  const pinned = new Set<string>()
  const collect = (id: string) => { pinned.add(id); doc.nodes[id]?.children.forEach(collect) }
  top.forEach(collect)
  const keep = new Set(pinned)
  for (const id of top) for (let at = parents.get(id); at; at = parents.get(at)) keep.add(at!)
  const fixedNodes = { ...base.document.nodes }
  const mainNodes = { ...base.document.nodes }
  for (const id of Object.keys(fixedNodes)) {
    if (!keep.has(id)) fixedNodes[id] = { ...fixedNodes[id], visible: false }
    else if (!pinned.has(id)) fixedNodes[id] = { ...fixedNodes[id], fills: [], strokes: [], effects: [] }
  }
  const viewport = viewportOverride ??
    (useSketchViewport && allowOverflow ? sketchViewport(doc, doc.nodes[root]) : undefined)
  pinFixedToViewport(base.document, root, top, fixedNodes, parents, viewport)
  for (const id of top) mainNodes[id] = { ...mainNodes[id], visible: false }
  const freezeAutoLayout = (nodes: Record<string, DesignNode>) => {
    for (const id of Object.keys(nodes)) {
      const node = nodes[id]
      if (!node) continue
      const hasLayout = !!node.layout
      const hasNonTextHug = node.kind !== 'text' && (node.sizing?.width === 'hug' || node.sizing?.height === 'hug')
      if (!hasLayout && !hasNonTextHug) continue
      const copy: DesignNode = { ...node }
      if (hasLayout) delete copy.layout
      if (hasNonTextHug && copy.sizing) {
        copy.sizing = {
          ...copy.sizing,
          width: copy.sizing.width === 'hug' ? 'fixed' : copy.sizing.width,
          height: copy.sizing.height === 'hug' ? 'fixed' : copy.sizing.height,
        }
      }
      nodes[id] = copy
    }
  }
  freezeAutoLayout(mainNodes)
  freezeAutoLayout(fixedNodes)
  const fixedPages = base.document.pages.map(page => page.id === base.pageId
    ? { ...page, background: 'color(srgb 0 0 0 / 0)' } : page)
  return {
    main: { ...base.document, nodes: mainNodes },
    fixed: { ...base.document, nodes: fixedNodes, pages: fixedPages },
    pageId: base.pageId, ids: [...pinned], topIds: top,
  }
}
/** Pinned layers are drawn on an unscrolled surface. A layer authored past the
 * scrolling frame's viewport (a fixed footer at the end of a long flow, or a
 * right-side bar) must move back onto the viewport edge its constraints name.
 * Layers already inside the viewport keep their authored position. */
function pinFixedToViewport(
  document: DesignDocument,
  root: string,
  top: string[],
  nodes: Record<string, DesignNode>,
  parents: Map<string, string>,
  viewport?: Pick<Bounds, 'width' | 'height'>,
) {
  type Matrix = [number, number, number, number, number, number]
  const identity: Matrix = [1, 0, 0, 1, 0, 0]
  const compose = (a: Matrix, b: Matrix): Matrix => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ]
  const invert = (m: Matrix): Matrix | null => {
    const det = m[0] * m[3] - m[1] * m[2]
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
    return [
      m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
      (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det,
    ]
  }
  const world = (id: string): Matrix => {
    const chain: DesignNode[] = []
    for (let at: string | undefined = id; at && document.nodes[at]; at = parents.get(at)) {
      chain.push(document.nodes[at])
      if (chain.length > 128) return identity
    }
    let matrix = identity
    for (let i = chain.length - 1; i >= 0; i--) matrix = compose(matrix, chain[i].transform as Matrix)
    return matrix
  }
  const point = (m: Matrix, x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })
  const box = (id: string, size?: Pick<Bounds, 'width' | 'height'>) => {
    const { width, height } = size ?? document.nodes[id]
    const m = world(id)
    const points = [[0, 0], [width, 0], [width, height], [0, height]]
      .map(([x, y]) => point(m, x, y))
    return {
      left: Math.min(...points.map(p => p.x)), top: Math.min(...points.map(p => p.y)),
      right: Math.max(...points.map(p => p.x)), bottom: Math.max(...points.map(p => p.y)),
    }
  }
  const rootNode = document.nodes[root]
  const authored = rootNode ? box(root) : undefined
  const view = rootNode && viewport && authored ? box(root, viewport) : authored
  if (!rootNode || !authored || !view || !(view.right > view.left) || !(view.bottom > view.top)) return
  for (const id of top) {
    const node = document.nodes[id]
    if (!node?.visible) continue
    const area = box(id)
    const vertical = node.constraints?.vertical
    const horizontal = node.constraints?.horizontal
    const bottomMargin = Math.max(0, authored.bottom - area.bottom)
    const topMargin = Math.max(0, area.top - authored.top)
    const rightMargin = Math.max(0, authored.right - area.right)
    const leftMargin = Math.max(0, area.left - authored.left)
    const resizedY = Math.abs((view.bottom - view.top) - (authored.bottom - authored.top)) > 1e-9
    const resizedX = Math.abs((view.right - view.left) - (authored.right - authored.left)) > 1e-9
    let dy = 0
    if (vertical === 'end' && (resizedY || area.bottom > view.bottom)) dy = view.bottom - bottomMargin - area.bottom
    else if (vertical === 'start' && area.top < view.top) dy = view.top + topMargin - area.top
    else if (vertical === 'center' && (resizedY || area.top < view.top || area.bottom > view.bottom))
      dy = view.top + (view.bottom - view.top) / 2 - (area.top + area.bottom) / 2
    else if (area.bottom <= view.top) dy = view.top - area.top
    else if (area.top >= view.bottom) dy = view.bottom - bottomMargin - area.bottom
    let dx = 0
    if (horizontal === 'end' && (resizedX || area.right > view.right)) dx = view.right - rightMargin - area.right
    else if (horizontal === 'start' && area.left < view.left) dx = view.left + leftMargin - area.left
    else if (horizontal === 'center' && (resizedX || area.left < view.left || area.right > view.right))
      dx = view.left + (view.right - view.left) / 2 - (area.left + area.right) / 2
    else if (area.right <= view.left) dx = view.left - area.left
    else if (area.left >= view.right) dx = view.right - rightMargin - area.right
    if (!dx && !dy) continue
    const parentId = parents.get(id)
    const local = invert(parentId ? world(parentId) : identity) ?? identity
    const transform = node.transform.slice() as DesignNode['transform']
    transform[4] += local[0] * dx + local[2] * dy
    transform[5] += local[1] * dx + local[3] * dy
    nodes[id] = { ...node, transform }
  }
}

function parentMapOf(doc: DesignDocument): Map<string, string> {
  const parents = new Map<string, string>()
  for (const page of doc.pages) for (const id of page.children) parents.set(id, page.id)
  for (const node of Object.values(doc.nodes)) for (const id of node.children) parents.set(id, node.id)
  return parents
}

function componentSetOf(doc: DesignDocument, componentId: string, parents = parentMapOf(doc)): DesignNode | undefined {
  const parentId = parents.get(componentId)
  const parent = parentId ? doc.nodes[parentId] : undefined
  return parent?.componentSet ? parent : undefined
}

function sameComponentFamily(doc: DesignDocument, aId: string, bId: string, parents: Map<string, string>): boolean {
  if (!doc.nodes[aId]?.component || !doc.nodes[bId]?.component) return false
  if (aId === bId) return true
  const setA = componentSetOf(doc, aId, parents)
  const setB = componentSetOf(doc, bId, parents)
  return !!setA && setA.id === setB?.id
}

/** Effective prototype reactions for a rendered layer: direct reactions on the
 * node itself, reactions on its template placement (`instanceOrigin.source`),
 * and reactions on its active variant main component (`instance.componentId`). */
export function normalizedOverrideInteractions(fields: Record<string, unknown> | undefined): Interaction[] | undefined {
  if (!fields || !Object.hasOwn(fields, 'prototypeInteractions')) return undefined
  const raw = fields.prototypeInteractions
  if (!Array.isArray(raw)) return undefined
  const out: Interaction[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return undefined
    const candidate = item as { trigger?: unknown; actions?: unknown }
    if (typeof candidate.trigger !== 'string' || !Array.isArray(candidate.actions)) return undefined
    if (candidate.actions.some(action => !action || typeof action !== 'object' || typeof (action as { kind?: unknown }).kind !== 'string')) return undefined
    out.push(item as Interaction)
  }
  return out
}

function instancePrototypeFields(doc: DesignDocument, node: DesignNode): Record<string, unknown> | undefined {
  const origin = node.instanceOrigin
  if (!origin) return node.instance?.overrides?.['$root']
  const overrides = doc.nodes[origin.owner]?.instance?.overrides
  return overrides?.[origin.key] ?? overrides?.[origin.source]
}

/** Resolve the owned store; never expose inherited master actions for editing. */
export function prototypeCanvasInteractions(doc: DesignDocument, id: string, includeInstanceOverride: boolean): Interaction[] | undefined {
  const node = includeInstanceOverride ? doc.nodes[id] : undefined
  if (node) {
    const fields = instancePrototypeFields(doc, node)
    const events = normalizedOverrideInteractions(fields)
    if (fields && events && (node.instanceOrigin || events.length))
      return fields.prototypeInteractions as Interaction[]
  }
  return doc.prototype?.interactions[id]
}

export function editablePrototypeWireInteractions(doc: DesignDocument, id: string): Interaction[] {
  if (isEffectivelyLocked(doc, id)) throw new Error('图层已锁定，无法编辑原型交互')
  const active = prototypeCanvasInteractions(doc, id, true)
  if (active) return active
  const prototype = doc.prototype ??= { interactions: {} }
  return prototype.interactions[id] = []
}

export function removePrototypeCanvasAction(doc: DesignDocument, id: string, eventIndex: number, actionIndex: number, includeInstanceOverride: boolean) {
  if (isEffectivelyLocked(doc, id)) throw new Error('图层已锁定，无法编辑原型交互')
  const list = prototypeCanvasInteractions(doc, id, includeInstanceOverride)
  const event = list?.[eventIndex]
  if (!list || !event?.actions[actionIndex]) return
  const direct = doc.prototype?.interactions[id]
  if (list !== direct && !doc.nodes[id]?.instanceOrigin && direct?.length && list.length === 1 &&
      event.actions.length === 1 && !event.endActions?.length)
    throw new Error('无法删除最后一条导入的实例交互：这会启用此前被覆盖的本地交互')
  event.actions.splice(actionIndex, 1)
  if (!event.actions.length && !event.endActions?.length) {
    list.splice(eventIndex, 1)
    shiftPrototypeExtendedKeysAfterRemove(doc, id, eventIndex)
  }
  if (list === direct && !list.length) delete doc.prototype!.interactions[id]
}

export function effectivePrototypeInteractions(doc: DesignDocument, id: string): Interaction[] {
  const node = doc.nodes[id]
  if (!node) return doc.prototype?.interactions[id] || []
  const override = normalizedOverrideInteractions(instancePrototypeFields(doc, node))
  if (override) {
    if (node.instanceOrigin || override.length) return hydratePrototypeExtendedKeys(doc, id, override)
    return hydratePrototypeExtendedKeys(doc, id, doc.prototype?.interactions[id] || [])
  }
  if (!doc.prototype) return []
  const sources = [id]
  if (node.instanceOrigin?.source && !sources.includes(node.instanceOrigin.source))
    sources.push(node.instanceOrigin.source)
  if (node.instance?.componentId && !sources.includes(node.instance.componentId))
    sources.push(node.instance.componentId)
  const out: Interaction[] = []
  const claimedTriggers = new Set<string>()
  const triggerKey = (item: Interaction) =>
    item.trigger === 'key'
      ? `key:${normalizePrototypeKey(item.key) ?? item.key ?? ''}`
      : item.trigger === 'on-media-hit'
        ? `on-media-hit:${item.mediaHitTimeMs ?? item.delayMs ?? 0}`
        : item.trigger
  for (const sourceId of sources) {
    const list = doc.prototype.interactions[sourceId]
    if (!list?.length) continue
    const hydrated = hydratePrototypeExtendedKeys(doc, sourceId, list)
    const resolved = resolveSketchAutoLinks(doc, hydrated, sourceId, id)
    const sourceClaimed: string[] = []
    for (const item of resolved) {
      const key = triggerKey(item)
      if (claimedTriggers.has(key)) continue
      out.push(item)
      sourceClaimed.push(key)
    }
    for (const key of sourceClaimed) claimedTriggers.add(key)
  }
  return out
}

/** A detached plain layer owns the same authored reactions, without baking a
 * relative Sketch automatic link to the current viewport order. */
export function prototypeInteractionsForDetach(
  doc: DesignDocument,
  id: string,
  targetDoc: DesignDocument = doc,
): Interaction[] {
  const node = doc.nodes[id]
  if (!node) return []
  const extendedKeys: Record<string, string> = {}
  const override = normalizedOverrideInteractions(instancePrototypeFields(doc, node))
  if (override) {
    const chosen = (node.instanceOrigin || override.length
      ? override : doc.prototype?.interactions[id] || []).map(event => cloneValue(event))
    chosen.forEach((event, index) => collectDetachedExtendedKey(doc, id, index, event, index, extendedKeys))
    writePrototypeExtendedKeysMap(targetDoc, id, extendedKeys)
    return chosen
  }
  const sources = new Set([id, node.instanceOrigin?.source, node.instance?.componentId])
  const out: Interaction[] = []
  for (const source of sources) {
    if (!source) continue
    const events = cloneValue(doc.prototype?.interactions[source] || [])
    for (let srcIdx = 0; srcIdx < events.length; srcIdx++) {
      const event = events[srcIdx]
      for (const action of [...allActions(event.actions), ...allActions(event.endActions || [])])
        if (isSketchAutoLink(action, source)) action.target = id
      collectDetachedExtendedKey(doc, source, srcIdx, event, out.length, extendedKeys)
      out.push(event)
    }
  }
  writePrototypeExtendedKeysMap(targetDoc, id, extendedKeys)
  return out
}

function semanticTemplatePaths(doc: DesignDocument, rootId: string): Map<string, string> {
  const result = new Map<string, string>()
  const walk = (id: string, path: string) => {
    const n = doc.nodes[id]
    if (!n) return
    result.set(path, id)
    if (id !== rootId && n.instance) return
    const counts = new Map<string, number>()
    for (const childId of n.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const label = `${child.kind}:${child.name}`
      const idx = counts.get(label) || 0
      counts.set(label, idx + 1)
      walk(childId, `${path}/${label}#${idx}`)
    }
  }
  walk(rootId, '')
  return result
}

function templateLayerKey(doc: DesignDocument, rootId: string, nodeId: string): string {
  if (nodeId === rootId) return '$root'
  const n = doc.nodes[nodeId]
  if (n.instanceOrigin) {
    const owner = doc.nodes[n.instanceOrigin.owner]
    return `${owner.componentKey || owner.id}/${n.instanceOrigin.key}`
  }
  return n.componentKey || nodeId
}

function semanticKeyRemap(doc: DesignDocument, fromComponentId: string, toComponentId: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!doc.nodes[fromComponentId]?.component || !doc.nodes[toComponentId]?.component) return map
  const fromPaths = semanticTemplatePaths(doc, fromComponentId)
  const toPaths = semanticTemplatePaths(doc, toComponentId)
  for (const [path, fromNodeId] of fromPaths) {
    const toNodeId = toPaths.get(path)
    if (!toNodeId) continue
    map.set(templateLayerKey(doc, fromComponentId, fromNodeId), templateLayerKey(doc, toComponentId, toNodeId))
  }
  return map
}

function remapVariantInstance(doc: DesignDocument, spec: ComponentInstance, targetId: string): ComponentInstance {
  const next = structuredClone(spec)
  const oldComp = doc.nodes[spec.componentId]
  const freshComp = doc.nodes[targetId]
  if (!freshComp?.component) return next
  next.componentId = targetId
  if (spec.slotContents) {
    next.slotContents = {}
    for (const [slotId, roots] of Object.entries(spec.slotContents)) {
      const slots = freshComp.component.slots || {}
      const matching = slots[slotId]
        ? [slotId]
        : Object.keys(slots).filter(k => slots[k].name === oldComp?.component?.slots?.[slotId]?.name)
      if (matching.length === 1 && !next.slotContents[matching[0]]) next.slotContents[matching[0]] = [...roots]
    }
  }
  if (oldComp?.component) {
    const keyMap = semanticKeyRemap(doc, oldComp.id, targetId)
    const moves: Array<{ from: string; to: string; value: Record<string, unknown> }> = []
    for (const [fromKey, toKey] of keyMap) {
      for (const [existingKey, fields] of Object.entries(spec.overrides)) {
        if (existingKey === fromKey) {
          moves.push({ from: existingKey, to: toKey, value: fields })
        } else if (fromKey !== '$root' && existingKey.startsWith(`${fromKey}/`)) {
          moves.push({ from: existingKey, to: `${toKey}${existingKey.slice(fromKey.length)}`, value: fields })
        }
      }
    }
    for (const m of moves) if (m.from !== m.to) delete next.overrides[m.from]
    for (const m of moves) next.overrides[m.to] = structuredClone(m.value)
    const propMoves: Array<{ from: string; to: string; value: string | boolean }> = []
    for (const [oldPropId, prop] of Object.entries(oldComp.component.properties)) {
      const targetPropId = Object.entries(freshComp.component.properties).find(
        ([, q]) => q.name === prop.name && q.kind === prop.kind,
      )?.[0]
      if (targetPropId && Object.hasOwn(spec.propertyValues, oldPropId))
        propMoves.push({ from: oldPropId, to: targetPropId, value: spec.propertyValues[oldPropId] })
    }
    for (const m of propMoves) if (m.from !== m.to) delete next.propertyValues[m.from]
    for (const m of propMoves) next.propertyValues[m.to] = m.value
  }
  return next
}

const MEDIA_MAX_TIME_SECONDS = 1e6

function playableVideoFill(node: DesignNode | undefined) {
  return node?.fills?.find(f => f.visible !== false && typeof f.video === 'string' && f.video.length > 0)
}

function nodeHasPlayableVideo(node: DesignNode | undefined): boolean {
  return !!playableVideoFill(node)
}

export function defaultPrototypeMediaRuntime(node: DesignNode | undefined): PrototypeMediaRuntime {
  const settings = playableVideoFill(node)?.videoSettings
  const autoplay = settings?.autoplay === true
  const rawTrimStart = settings?.trimStart
  const trimStart = typeof rawTrimStart === 'number' && Number.isFinite(rawTrimStart)
    ? Math.max(0, Math.min(MEDIA_MAX_TIME_SECONDS, rawTrimStart))
    : 0
  return {
    playing: autoplay,
    currentTime: trimStart,
    muted: settings?.muted ?? autoplay,
    serial: 0,
    seekSerial: 0,
  }
}

function clampPrototypeMediaTime(time: number, node: DesignNode | undefined, fallback: number): number {
  if (!Number.isFinite(time)) return fallback
  const settings = playableVideoFill(node)?.videoSettings
  const min = typeof settings?.trimStart === 'number' && Number.isFinite(settings.trimStart)
    ? Math.max(0, Math.min(MEDIA_MAX_TIME_SECONDS, settings.trimStart))
    : 0
  const max = typeof settings?.trimEnd === 'number' && Number.isFinite(settings.trimEnd) && settings.trimEnd >= min
    ? Math.min(MEDIA_MAX_TIME_SECONDS, settings.trimEnd)
    : MEDIA_MAX_TIME_SECONDS
  return Math.max(min, Math.min(max, time))
}

function resolveMediaTargetNodeId(
  doc: DesignDocument,
  activeRoot: string,
  hotspotId: string,
  explicitTarget?: string,
): string | undefined {
  if (explicitTarget) {
    return nodeHasPlayableVideo(doc.nodes[explicitTarget]) ? explicitTarget : undefined
  }
  if (nodeHasPlayableVideo(doc.nodes[hotspotId])) return hotspotId
  const queue = [activeRoot]
  const seen = new Set<string>()
  while (queue.length) {
    const cur = queue.shift()
    if (!cur || seen.has(cur)) continue
    seen.add(cur)
    const candidate = doc.nodes[cur]
    if (!candidate) continue
    if (candidate.visible && nodeHasPlayableVideo(candidate)) return cur
    queue.push(...candidate.children)
  }
  return undefined
}

function applyPrototypeMediaCommand(
  doc: DesignDocument,
  state: PrototypeState,
  hotspotId: string,
  action: PrototypeAction,
) {
  for (const value of [action.mediaSkipToTime, action.mediaSkipByAmount]) {
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MEDIA_MAX_TIME_SECONDS)) {
      throw new Error('Invalid prototype media time')
    }
  }
  const liveDoc = prototypeDocument(doc, state)
  const activeRoot = state.overlays[state.overlays.length - 1] ?? state.current
  const targetId = resolveMediaTargetNodeId(liveDoc, activeRoot, hotspotId, action.kind === 'media' ? action.target : undefined)
  if (!targetId) {
    throw new Error('当前画板没有可控制的视频媒体播放动作目标')
  }
  const targetNode = liveDoc.nodes[targetId]
  const defaultRuntime = defaultPrototypeMediaRuntime(targetNode)
  const map = (state.mediaRuntime ??= {})
  const prev = map[targetId] ?? defaultRuntime
  let playing = prev.playing
  let currentTime = clampPrototypeMediaTime(prev.currentTime, targetNode, defaultRuntime.currentTime)
  let muted = prev.muted
  switch (action.mediaAction) {
    case 'play':
      playing = true
      break
    case 'pause':
      playing = false
      break
    case 'toggle':
      playing = !playing
      break
    case 'stop':
      playing = false
      currentTime = defaultRuntime.currentTime
      break
    case 'mute':
      muted = true
      break
    case 'unmute':
      muted = false
      break
    case 'toggle-mute':
      muted = !muted
      break
    case 'forward':
    case 'next':
      currentTime = clampPrototypeMediaTime(currentTime + (action.mediaSkipByAmount ?? 5), targetNode, defaultRuntime.currentTime)
      break
    case 'rewind':
    case 'previous':
      currentTime = clampPrototypeMediaTime(currentTime - (action.mediaSkipByAmount ?? 5), targetNode, defaultRuntime.currentTime)
      break
    case 'seek':
      if (action.mediaSkipToTime !== undefined) {
        currentTime = clampPrototypeMediaTime(action.mediaSkipToTime, targetNode, defaultRuntime.currentTime)
      }
      break
  }
  if (action.mediaSkipToTime !== undefined && action.mediaAction !== 'seek') {
    currentTime = clampPrototypeMediaTime(action.mediaSkipToTime, targetNode, defaultRuntime.currentTime)
  } else if (
    action.mediaSkipByAmount !== undefined &&
    !['forward', 'next', 'rewind', 'previous'].includes(action.mediaAction || '')
  ) {
    currentTime = clampPrototypeMediaTime(currentTime + action.mediaSkipByAmount, targetNode, defaultRuntime.currentTime)
  }
  const seeking = ['stop', 'seek', 'forward', 'rewind', 'next', 'previous'].includes(action.mediaAction ?? '')
    || action.mediaSkipToTime !== undefined || action.mediaSkipByAmount !== undefined
  map[targetId] = { playing, currentTime, muted, serial: prev.serial + 1,
    seekSerial: (prev.seekSerial ?? 0) + Number(seeking) }
}

function resetPrototypeVideoNodes(
  state: PrototypeState,
  targets: ReadonlyArray<{ doc: DesignDocument; roots: readonly string[] }>,
) {
  const videos = new Map<string, DesignNode>()
  for (const { doc, roots } of targets) {
    const seen = new Set<string>()
    const visit = (id: string) => {
      if (!id || seen.has(id)) return
      const node = doc.nodes[id]
      if (!node) return
      seen.add(id)
      if (playableVideoFill(node)) videos.set(id, node)
      for (const childId of node.children) visit(childId)
    }
    for (const root of roots) visit(root)
  }
  if (!videos.size) return
  const runtime = state.mediaRuntime ??= {}
  for (const [id, node] of videos) {
    const defaults = defaultPrototypeMediaRuntime(node)
    const prev = runtime[id]
    runtime[id] = {
      playing: defaults.playing,
      currentTime: defaults.currentTime,
      muted: defaults.muted,
      serial: (prev?.serial ?? 0) + 1,
      seekSerial: (prev?.seekSerial ?? 0) + 1,
    }
  }
  if (!Object.keys(runtime).length) delete state.mediaRuntime
}

function resetPrototypeVideoState(doc: DesignDocument, state: PrototypeState, roots: string[]) {
  resetPrototypeVideoNodes(state, [{ doc, roots }])
}

function resetFrameInteractiveStates(doc: DesignDocument, state: PrototypeState, roots: string[]) {
  const hasInstances = !!state.instanceStates && Object.keys(state.instanceStates).length > 0
  const hasVisibility = !!state.layerVisibility && Object.keys(state.layerVisibility).length > 0
  if (!hasInstances && !hasVisibility) return
  const descendants = new Set<string>()
  const visit = (id: string) => {
    if (!id || descendants.has(id) || !doc.nodes[id]) return
    descendants.add(id)
    for (const childId of doc.nodes[id].children) visit(childId)
  }
  for (const root of roots) visit(root)
  if (state.instanceStates) {
    for (const key of Object.keys(state.instanceStates)) {
      const sep = key.indexOf('::')
      const ownerId = sep === -1 ? key : key.slice(0, sep)
      if (descendants.has(ownerId)) delete state.instanceStates[key]
    }
    if (!Object.keys(state.instanceStates).length) delete state.instanceStates
  }
  if (state.layerVisibility) {
    for (const key of Object.keys(state.layerVisibility)) {
      if (!descendants.has(key)) continue
      if (state.sketchSelfVisibility?.[key]) {
        const node = doc.nodes[key]
        const rule = node
          ? (sketchVisibility(doc, key) ??
            (node.instanceOrigin && sketchVisibility(doc, node.instanceOrigin.source)) ??
            (node.instance && sketchVisibility(doc, node.instance.componentId)))
          : undefined
        if (rule && node) {
          state.layerVisibility[key] = rule.mode === 'show' ? false : node.visible
          continue
        }
      }
      delete state.layerVisibility[key]
    }
    if (!Object.keys(state.layerVisibility).length) delete state.layerVisibility
  }
}

function resolveNodeInstanceOwnerKey(doc: DesignDocument, nodeId: string, parents = parentMapOf(doc)): string | undefined {
  let at: string | undefined = nodeId
  while (at && doc.nodes[at]) {
    const candidate = doc.nodes[at]
    if (candidate.instance) {
      if (candidate.instanceOrigin) {
        return `${candidate.instanceOrigin.owner}::${candidate.instanceOrigin.key}`
      }
      return candidate.id
    }
    at = parents.get(at)
  }
  return undefined
}

/** Instance owner key for a hotspot, including rematerialized nested instances. */
export function prototypeNodeOwnerKey(doc: DesignDocument, nodeId: string, parents = parentMapOf(doc)): string | undefined {
  return resolveNodeInstanceOwnerKey(doc, nodeId, parents)
}

/** Resolve an instance owner key (`ownerId` or `ownerId::originKey`) back to a
 * live instance node, so maintained triggers survive variant rematerialization. */
export function prototypeOwnerNodeId(doc: DesignDocument, ownerKey: string | undefined): string | undefined {
  if (!ownerKey) return undefined
  const sep = ownerKey.indexOf('::')
  if (sep === -1) return doc.nodes[ownerKey] ? ownerKey : undefined
  const ownerId = ownerKey.slice(0, sep)
  const originKey = ownerKey.slice(sep + 2)
  if (!ownerId || !originKey) return undefined
  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    if (node.instance && node.instanceOrigin?.owner === ownerId && node.instanceOrigin.key === originKey) return nodeId
  }
  return undefined
}

function resolveChangeToTargetInstance(
  doc: DesignDocument,
  triggeredId: string,
  targetVariantId: string,
): { stateKey: string; ownerId: string; originKey?: string; previousVariantId: string } {
  if (!doc.nodes[targetVariantId]?.component) throw new Error('交互组件目标变体不存在')
  const parents = parentMapOf(doc)
  let at: string | undefined = triggeredId
  while (at && doc.nodes[at]) {
    const candidate = doc.nodes[at]
    if (candidate.instance && sameComponentFamily(doc, candidate.instance.componentId, targetVariantId, parents)) {
      if (candidate.instanceOrigin) {
        return {
          stateKey: `${candidate.instanceOrigin.owner}::${candidate.instanceOrigin.key}`,
          ownerId: candidate.instanceOrigin.owner,
          originKey: candidate.instanceOrigin.key,
          previousVariantId: candidate.instance.componentId,
        }
      }
      return {
        stateKey: candidate.id,
        ownerId: candidate.id,
        previousVariantId: candidate.instance.componentId,
      }
    }
    at = parents.get(at)
  }
  throw new Error('当前图层不属于目标变体所在的组件集实例')
}

function collectSubtreeIds(doc: DesignDocument, roots: readonly string[]): Set<string> {
  const out = new Set<string>()
  const walk = (id: string) => {
    if (!id || out.has(id) || !doc.nodes[id]) return
    out.add(id)
    for (const child of doc.nodes[id].children) walk(child)
  }
  for (const r of roots) walk(r)
  return out
}

/** Upgrade active hold-trigger baselines when a permanent (non-hold) `change-to`
 * commits a new variant on `stateKey`, so releasing/leaving never clobbers a click toggle. */
function upgradeMaintainedChangeToBaseline(
  doc: DesignDocument,
  state: PrototypeState,
  stateKey: string,
  targetVariantId: string,
) {
  const maintained = state.maintainedInteractions
  if (!maintained) return
  const parents = parentMapOf(doc)
  for (const [hotspotId, entries] of Object.entries(maintained)) {
    const kept: typeof entries = []
    for (const entry of entries) {
      const hadSynth = entry.changeToReverts?.some(r => r.stateKey === stateKey) ?? false
      const nextReverts = entry.changeToReverts?.filter(r => r.stateKey !== stateKey)
      const nextActions = entry.endActions.filter(act => {
        if (act.kind !== 'change-to' || !act.target) return true
        if (hadSynth && entry.changeToReverts?.some(r => r.stateKey === stateKey && r.revertTo === act.target)) {
          return false
        }
        // Also suppress any authored hold-revert targeting the same component family on the same instance.
        if (entry.ownerKey === stateKey && sameComponentFamily(doc, act.target, targetVariantId, parents)) {
          return false
        }
        return true
      })
      if (nextActions.length) {
        kept.push({
          ...entry,
          endActions: nextActions,
          ...(nextReverts?.length ? { changeToReverts: nextReverts } : { changeToReverts: undefined }),
        })
      }
    }
    if (kept.length) maintained[hotspotId] = kept
    else delete maintained[hotspotId]
  }
  if (!Object.keys(maintained).length) delete state.maintainedInteractions
}

const UNWIND_SAFE_ACTION_KINDS = new Set<PrototypeAction['kind']>([
  'set-variable',
  'play-animation',
  'pause-animation',
  'stop-animation',
  'media',
  'set-visibility',
  'change-to',
])

function filterUnwindEndActions(actions: readonly PrototypeAction[]): PrototypeAction[] {
  const out: PrototypeAction[] = []
  for (const action of actions) {
    if (action.kind === 'if') {
      const thenActions = filterUnwindEndActions(action.thenActions ?? [])
      const elseActions = filterUnwindEndActions(action.elseActions ?? [])
      if (
        thenActions.length ||
        elseActions.length ||
        action.mediaAction ||
        action.mediaSkipByAmount !== undefined ||
        action.mediaSkipToTime !== undefined
      ) {
        out.push({ ...action, thenActions, elseActions })
      }
      continue
    }
    if (UNWIND_SAFE_ACTION_KINDS.has(action.kind)) out.push(action)
  }
  return out
}

/** Unwind active transient hold overrides (`while-hovering` / `while-pressing`)
 * when navigating away from a frame or closing an overlay, so hover/press states
 * never leak across navigation or stay stuck when returning. */
export function unwindMaintainedInteractions(
  doc: DesignDocument,
  state: PrototypeState,
  scopeRootIds?: readonly string[],
) {
  const scope = scopeRootIds ? collectSubtreeIds(doc, scopeRootIds) : undefined
  if (state.sketch && scope && state.overlayPositions?.length) {
    for (let idx = state.overlayPositions.length - 1; idx >= 0; idx--) {
      const pos = state.overlayPositions[idx]
      if (pos?.sketchSource && pos.sketchHold && scope.has(pos.sketchSource)) {
        const [removedOverlay] = state.overlays.splice(idx, 1)
        state.overlayPositions.splice(idx, 1)
        if (removedOverlay) unwindMaintainedInteractions(doc, state, [removedOverlay])
      }
    }
  }
  const maintained = state.maintainedInteractions
  if (!maintained) return
  const ownerIdOfKey = (key: string) => {
    const sep = key.indexOf('::')
    return sep === -1 ? key : key.slice(0, sep)
  }
  const toUnwind: Array<{ hotspotId: string; entry: NonNullable<PrototypeState['maintainedInteractions']>[string][number] }> = []
  for (const [hotspotId, entries] of Object.entries(maintained)) {
    const remaining: typeof entries = []
    for (const entry of entries) {
      const inScope = !scope ||
        scope.has(hotspotId) ||
        (entry.ownerKey !== undefined && scope.has(ownerIdOfKey(entry.ownerKey))) ||
        (entry.changeToReverts?.some(r => scope.has(ownerIdOfKey(r.stateKey))) ?? false)
      if (inScope) toUnwind.push({ hotspotId, entry })
      else remaining.push(entry)
    }
    if (remaining.length) maintained[hotspotId] = remaining
    else delete maintained[hotspotId]
  }
  if (!Object.keys(maintained).length) delete state.maintainedInteractions
  // Unwind inner holds (`while-pressing`) before outer holds (`while-hovering`)
  // so the deepest original baseline wins cleanly.
  toUnwind.sort((a, b) => (a.entry.trigger === 'while-pressing' ? -1 : b.entry.trigger === 'while-pressing' ? 1 : 0))
  for (const { hotspotId, entry } of toUnwind) {
    if (entry.overlayCloses?.length && state.overlays.length) {
      for (const close of entry.overlayCloses) {
        let slot = state.overlayPositions?.findIndex(pos => pos?.overlayToken === close.token) ?? -1
        if (slot < 0) {
          slot = state.overlays.findIndex((overlayId, idx) =>
            overlayId === close.targetId &&
            state.overlayPositions?.[idx]?.triggerId === hotspotId &&
            state.overlayPositions?.[idx]?.figmaHold === entry.trigger,
          )
        }
        if (slot >= 0) {
          const [removedOverlay] = state.overlays.splice(slot, 1)
          state.overlayPositions?.splice(slot, 1)
          if (removedOverlay) unwindMaintainedInteractions(doc, state, [removedOverlay])
        }
      }
    }
    const handledChangeToTargets = new Set<string>()
    if (entry.changeToReverts?.length && state.instanceStates) {
      for (const revert of entry.changeToReverts) {
        handledChangeToTargets.add(revert.revertTo)
        if (Object.hasOwn(state.instanceStates, revert.stateKey)) {
          state.instanceStates[revert.stateKey] = revert.revertTo
        }
      }
    }
    const handledVisibilityTargets = new Set<string>()
    if (entry.visibilityReverts?.length && state.layerVisibility) {
      for (const revert of entry.visibilityReverts) {
        handledVisibilityTargets.add(revert.targetId)
        state.layerVisibility[revert.targetId] = revert.visible
      }
    }
    if (!entry.endActions?.length) continue
    const safeActions = filterUnwindEndActions(entry.endActions).filter(act => {
      if (act.kind === 'change-to' && act.target && handledChangeToTargets.has(act.target)) return false
      if (act.kind === 'set-visibility' && act.target && handledVisibilityTargets.has(act.target)) return false
      return true
    })
    if (!safeActions.length) continue
    const liveDoc = prototypeDocument(doc, state)
    const ownerNodeId = prototypeOwnerNodeId(liveDoc, entry.ownerKey)
    const execId = liveDoc.nodes[hotspotId]
      ? hotspotId
      : ownerNodeId ?? (entry.ownerKey && liveDoc.nodes[entry.ownerKey] ? entry.ownerKey : (state.overlays.at(-1) ?? state.current))
    if (!execId || !liveDoc.nodes[execId]) continue
    try {
      const unwindInput = (state.eventCount ?? 0) >= 1024 ? { ...state, eventCount: 0 } : state
      const unwound = prototypeEvent(doc, unwindInput, execId, entry.trigger, { trigger: entry.trigger, actions: safeActions })
      state.values = unwound.values
      if (unwound.valueModes) state.valueModes = unwound.valueModes
      else delete state.valueModes
      if (unwound.valueCollections) state.valueCollections = unwound.valueCollections
      else delete state.valueCollections
      if (unwound.modeValues) state.modeValues = unwound.modeValues
      else delete state.modeValues
      if (unwound.collectionModeValues) state.collectionModeValues = unwound.collectionModeValues
      else delete state.collectionModeValues
      if (unwound.activeModes) state.activeModes = unwound.activeModes
      else delete state.activeModes
      if (unwound.nodeVariableModes) state.nodeVariableModes = unwound.nodeVariableModes
      else delete state.nodeVariableModes
      if (unwound.instanceStates) state.instanceStates = unwound.instanceStates
      else delete state.instanceStates
      if (unwound.layerVisibility) state.layerVisibility = unwound.layerVisibility
      else delete state.layerVisibility
      if (unwound.mediaRuntime) state.mediaRuntime = unwound.mediaRuntime
      else delete state.mediaRuntime
      if (unwound.animationRuntime) state.animationRuntime = unwound.animationRuntime
      else delete state.animationRuntime
    } catch (err) {
      void err
    }
  }
}

export function endPrototypeMaintainedTrigger(
  doc: DesignDocument,
  state: PrototypeState,
  id: string,
  trigger: 'while-hovering' | 'while-pressing',
  input?: { animationTimeMs?: Record<string, number> },
): PrototypeState {
  // The same hover/press trigger navigates permanently to a screen, but
  // presents a Sketch overlay only for the lifetime of that gesture.
  if (state.sketch) {
    const slot = state.overlayPositions?.findIndex(p => p?.sketchSource === id && p.sketchHold === trigger) ?? -1
    if (slot >= 0) {
      const removed = state.overlays[slot]
      state = { ...state, overlays: state.overlays.filter((_, i) => i !== slot),
        overlayPositions: (state.overlayPositions ?? []).filter((_, i) => i !== slot) }
      if (removed) unwindMaintainedInteractions(doc, state, [removed])
    }
  }
  const liveDoc = prototypeDocument(doc, state)
  const targetOwnerKey = resolveNodeInstanceOwnerKey(liveDoc, id)
  type MatchedRecord = {
    key: string
    entry: NonNullable<PrototypeState['maintainedInteractions']>[string][number]
  }
  const matched: MatchedRecord[] = []
  if (state.maintainedInteractions) {
    for (const [key, list] of Object.entries(state.maintainedInteractions)) {
      for (const entry of list) {
        if (entry.trigger !== trigger) continue
        const directMatch = key === id
        const ownerMatch = !!targetOwnerKey && (
          entry.ownerKey === targetOwnerKey ||
          (entry.changeToReverts?.some(r => r.stateKey === targetOwnerKey) ?? false)
        )
        if (directMatch || ownerMatch) {
          matched.push({ key, entry })
        }
      }
    }
  }
  const fallback: Array<{ key: string; entry: NonNullable<PrototypeState['maintainedInteractions']>[string][number] }> | undefined = !matched.length
    ? effectivePrototypeInteractions(liveDoc, id)
        .filter(interaction => interaction.trigger === trigger && interaction.endActions?.length)
        .map(interaction => ({ key: id, entry: { trigger, endActions: interaction.endActions! } }))
    : undefined
  const entries = matched.length ? matched : fallback
  if (!entries?.length) return state
  let current = structuredClone(state)
  // Remove matched entries from `current.maintainedInteractions`.
  if (current.maintainedInteractions) {
    const matchedKeys = new Set(entries.map(item => item.key))
    for (const key of matchedKeys) {
      const list = current.maintainedInteractions[key]
      if (!list) continue
      const remaining = list.filter(entry => entry.trigger !== trigger)
      if (remaining.length) current.maintainedInteractions[key] = remaining
      else delete current.maintainedInteractions[key]
    }
    if (!Object.keys(current.maintainedInteractions).length) delete current.maintainedInteractions
  }
  // If `while-hovering` ends while `while-pressing` is still active on the same
  // instance stateKey (drag-out while pressed), hand off the hover baseline to
  // the active `while-pressing` entry instead of reverting now and later letting
  // `pointerup` snap back into a deadlocked Hover state.
  const actionsToRun: Array<{ execId: string; actions: PrototypeAction[] }> = []
  let closedTargetedOverlay = false
  for (const { key, entry } of entries) {
    if (entry.overlayCloses?.length) {
      for (const close of entry.overlayCloses) {
        let slot = current.overlayPositions?.findIndex(pos => pos?.overlayToken === close.token) ?? -1
        if (slot < 0) {
          slot = current.overlays.findIndex((overlayId, idx) =>
            overlayId === close.targetId &&
            current.overlayPositions?.[idx]?.triggerId === key &&
            current.overlayPositions?.[idx]?.figmaHold === trigger,
          )
        }
        if (slot >= 0) {
          const [removedOverlay] = current.overlays.splice(slot, 1)
          current.overlayPositions?.splice(slot, 1)
          if (removedOverlay) unwindMaintainedInteractions(doc, current, [removedOverlay])
          closedTargetedOverlay = true
        }
      }
    }
    let remainingActions = entry.endActions
    if (trigger === 'while-hovering' && entry.changeToReverts?.length && current.maintainedInteractions) {
      const handedOffTargets = new Set<string>()
      for (const revert of entry.changeToReverts) {
        let handedOff = false
        for (const list of Object.values(current.maintainedInteractions)) {
          for (const other of list) {
            if (other.trigger !== 'while-pressing' || !other.changeToReverts?.length) continue
            for (const otherRev of other.changeToReverts) {
              if (otherRev.stateKey !== revert.stateKey) continue
              const oldTarget = otherRev.revertTo
              otherRev.revertTo = revert.revertTo
              for (const act of other.endActions) {
                if (act.kind === 'change-to' && act.target === oldTarget) {
                  act.target = revert.revertTo
                }
              }
              handedOff = true
            }
          }
        }
        if (handedOff) handedOffTargets.add(revert.revertTo)
      }
      if (handedOffTargets.size) {
        remainingActions = remainingActions.filter(act =>
          !(act.kind === 'change-to' && act.target && handedOffTargets.has(act.target)),
        )
      }
    }
    // Hover-and-press visibility: releasing hover while the press is still
    // active must not restore the layer early. Hand the revert to the active
    // while-pressing entry and run it on release instead.
    if (trigger === 'while-hovering' && entry.visibilityReverts?.length && current.maintainedInteractions) {
      const handedOffVisibility = new Set<string>()
      for (const revert of entry.visibilityReverts) {
        let handedOff = false
        for (const [otherKey, list] of Object.entries(current.maintainedInteractions)) {
          for (const other of list) {
            if (other.trigger !== 'while-pressing') continue
            if (otherKey !== key && !(entry.ownerKey && other.ownerKey === entry.ownerKey)) continue
            const reverts = (other.visibilityReverts ??= [])
            const existingRevert = reverts.find(item => item.targetId === revert.targetId)
            // The outer hover baseline wins when the press later releases.
            if (existingRevert) existingRevert.visible = revert.visible
            else reverts.push(structuredClone(revert))
            const actions = (other.endActions ??= [])
            const existingAction = actions.find(act => act.kind === 'set-visibility' && act.target === revert.targetId)
            if (existingAction) existingAction.value = revert.visible
            else actions.push({ kind: 'set-visibility', target: revert.targetId, value: revert.visible })
            handedOff = true
          }
        }
        if (handedOff) handedOffVisibility.add(revert.targetId)
      }
      if (handedOffVisibility.size) {
        remainingActions = remainingActions.filter(act =>
          !(act.kind === 'set-visibility' && act.target && handedOffVisibility.has(act.target)),
        )
      }
    }
    if (!remainingActions.length) continue
    // If a variant rematerialization replaced the original child node `key`,
    // dispatch the revert against the current hotspot `id` or the live owning
    // instance root (including nested `ownerId::originKey` keys).
    const ownerNodeId = prototypeOwnerNodeId(liveDoc, entry.ownerKey)
    const execId = liveDoc.nodes[key]
      ? key
      : liveDoc.nodes[id]
        ? id
        : ownerNodeId ?? (entry.ownerKey && liveDoc.nodes[entry.ownerKey] ? entry.ownerKey : key)
    actionsToRun.push({ execId, actions: remainingActions })
  }
  if (closedTargetedOverlay) current.eventCount = (current.eventCount ?? 0) + 1
  for (const { execId, actions } of actionsToRun) {
    current = prototypeEvent(doc, current, execId, trigger, { trigger, actions }, input)
  }
  return current
}

function boundsRelativeToFrame(doc: DesignDocument, nodeId: string, rootId: string): Bounds | undefined {
  if (!doc.nodes[nodeId] || !doc.nodes[rootId]) return undefined
  const parents = parentMapOf(doc)
  const chain: DesignNode[] = []
  let at: string | undefined = nodeId
  while (at && at !== rootId && chain.length < 128) {
    const node = doc.nodes[at]
    if (!node) return undefined
    chain.push(node)
    at = parents.get(at)
  }
  if (at !== rootId) return undefined
  type M = [number, number, number, number, number, number]
  const compose = (a: M, b: M): M => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ]
  let matrix: M = [1, 0, 0, 1, 0, 0]
  for (let i = chain.length - 1; i >= 0; i--) matrix = compose(matrix, chain[i].transform as M)
  const node = doc.nodes[nodeId]
  const points = [[0, 0], [node.width, 0], [node.width, node.height], [0, node.height]]
    .map(([x, y]) => ({ x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] }))
  const left = Math.min(...points.map(point => point.x))
  const top = Math.min(...points.map(point => point.y))
  return { x: left, y: top, width: Math.max(...points.map(point => point.x)) - left,
    height: Math.max(...points.map(point => point.y)) - top }
}

export function initialPrototype(doc: DesignDocument, preferred?: string, pageId?: string, sketch = false): PrototypeState {
  const current = defaultPrototypeStart(doc, preferred, pageId)
  if (!current || !doc.nodes[current]) throw new Error('请先创建画板并设置原型起点')
  const state: PrototypeState = { current, history: [], overlays: [], values: {}, transitionMs: 0 }
  if (sketch) state.sketch = true
  if (sketch && doc.prototype) {
    for (const node of Object.values(doc.nodes)) {
      const id = node.id
      const rule = sketchVisibility(doc, id) ??
        (node.instanceOrigin && sketchVisibility(doc, node.instanceOrigin.source)) ??
        (node.instance && sketchVisibility(doc, node.instance.componentId))
      if (!rule) continue
      ;(state.sketchSelfVisibility ??= {})[id] = true
      ;(state.layerVisibility ??= {})[id] = rule.mode === 'show' ? false : doc.nodes[id].visible
    }
  }
  return state
}
/** Arrow-key frame stepping keeps runtime variables, modes and component
 * states, resets the target scroll position, and unwinds transient holds so
 * hover/press overrides never leak onto the next screen. */
export function stepPrototypeFrameState(
  doc: DesignDocument,
  base: PrototypeState,
  fresh: PrototypeState,
  options?: {
    history?: string[]
    forwardHistory?: string[]
    historyTransitions?: PrototypeState['historyTransitions']
  },
): PrototypeState {
  const history = (options?.history ?? [...base.history, base.current]).slice(-256)
  const forwardHistory = options?.forwardHistory?.length ? options.forwardHistory.slice(-256) : undefined
  const historyTransitions = options && 'historyTransitions' in options
    ? options.historyTransitions
    : base.historyTransitions
      ? [...base.historyTransitions, { duration: 0 }].slice(-history.length)
      : undefined
  const next: PrototypeState = {
    ...fresh,
    values: structuredClone(base.values),
    ...(base.valueModes ? { valueModes: structuredClone(base.valueModes) } : {}),
    ...(base.valueCollections ? { valueCollections: structuredClone(base.valueCollections) } : {}),
    ...(base.modeValues ? { modeValues: structuredClone(base.modeValues) } : {}),
    ...(base.collectionModeValues ? { collectionModeValues: structuredClone(base.collectionModeValues) } : {}),
    ...(base.activeModes ? { activeModes: structuredClone(base.activeModes) } : {}),
    ...(base.nodeVariableModes ? { nodeVariableModes: structuredClone(base.nodeVariableModes) } : {}),
    ...(base.instanceStates ? { instanceStates: structuredClone(base.instanceStates) } : {}),
    ...(base.layerVisibility ? { layerVisibility: structuredClone(base.layerVisibility) } : {}),
    ...(base.mediaRuntime ? { mediaRuntime: structuredClone(base.mediaRuntime) } : {}),
    ...(base.animationRuntime ? { animationRuntime: structuredClone(base.animationRuntime) } : {}),
    ...(base.sectionHistory ? { sectionHistory: structuredClone(base.sectionHistory) } : {}),
    ...(base.maintainedInteractions ? { maintainedInteractions: structuredClone(base.maintainedInteractions) } : {}),
    ...(historyTransitions?.length ? { historyTransitions } : {}),
    ...(forwardHistory ? { forwardHistory } : {}),
    history,
    navigation: { serial: (base.navigation?.serial ?? 0) + 1, preserveScroll: false },
  }
  unwindMaintainedInteractions(doc, next)
  return next
}
/** Overlay positions are index-aligned with the overlay stack, even for
 * imported/older sessions that omitted default positioning slots. */
function appendPrototypeOverlayPosition(state: PrototypeState, position: NonNullable<PrototypeState['overlayPositions']>[number]) {
  const positions = state.overlayPositions ??= []
  // The caller has already pushed the overlay ID.
  const index = state.overlays.length - 1
  if (positions.length > index) positions.length = index
  while (positions.length < index) positions.push(undefined)
  positions.push(position)
}

function scopedPrototypeVariableModes(liveDoc: DesignDocument, triggerNodeId: string, state: PrototypeState): Record<string, string> {
  const scopeNodeId = liveDoc.nodes[triggerNodeId]
    ? triggerNodeId
    : (state.overlays[state.overlays.length - 1] ?? state.current)
  return effectiveVariableModesForNode(liveDoc, scopeNodeId)
}

function resolvedPrototypeCollectionMode(
  system: DesignSystem,
  collectionId: string,
  scopedModes: Record<string, string>,
): string | undefined {
  const col = system.collections[collectionId]
  const candidate = scopedModes[collectionId]
  if (candidate && col?.modes.includes(candidate)) return candidate
  return system.activeModes[collectionId] ?? col?.defaultMode
}

function clearModeBoundStates(doc: DesignDocument, state: PrototypeState, collection: string, scope?: string) {
  if (!scope || !state.instanceStates) return clearVariantBoundInstanceStates(doc, state, undefined, collection)
  // Nested binding lookup needs the complete pre-change owner snapshot.
  // Commit only invalidations that inherit the mode from this scope.
  const candidate = { ...state, instanceStates: { ...state.instanceStates } }
  clearVariantBoundInstanceStates(doc, candidate, undefined, collection)
  const keys = Object.keys(state.instanceStates).filter(key => candidate.instanceStates?.[key] === undefined)
  if (!keys.length) return
  const parents = parentMapOf(doc)
  const rendered = new Map<string, string>()
  for (const { id, instance, instanceOrigin } of Object.values(doc.nodes)) {
    if (instance && instanceOrigin) rendered.set(`${instanceOrigin.owner}::${instanceOrigin.key}`, id)
  }
  for (const key of keys) {
    let id: string | undefined = rendered.get(key) ?? key.split('::', 1)[0]
    const seen = new Set<string>()
    while (id && doc.nodes[id] && !seen.has(id)) {
      if (id === scope) {
        delete state.instanceStates[key]
        break
      }
      const node = doc.nodes[id]
      if (state.nodeVariableModes?.[id]?.[collection] || effectiveNodeVariableModes(node)?.[collection]) break
      if (node.instance && !Object.hasOwn(node.instance.overrides.$root ?? {}, 'variableModes') &&
          doc.nodes[node.instance.componentId]?.variableModes?.[collection]) break
      seen.add(id)
      id = parents.get(id)
    }
  }
  if (!Object.keys(state.instanceStates).length) delete state.instanceStates
}

export function prototypeEvent(
  doc: DesignDocument,
  state: PrototypeState,
  id: string,
  trigger: Interaction['trigger'],
  only?: Interaction,
  input?: { key?: string; animationTimeMs?: Record<string, number>; pointerDelayMs?: number },
): PrototypeState {
  if ((state.eventCount ?? 0) >= 1024) throw new Error('Prototype preview event budget exceeded; restart preview to reset')
  const next = structuredClone(state)
  let applied = false
  const budget = { steps: 0 }
  const initialLiveDoc = prototypeDocument(doc, next)
  const candidates = only ? [only] : effectivePrototypeInteractions(initialLiveDoc, id)
  for (const e of candidates) {
    if (!interactionMatches(e, trigger, input?.key, !!only)) continue
    // Direct callers simulate a complete event. The interactive player sends
    // one deadline at a time, with zero for the physical pointer boundary.
    if (input?.pointerDelayMs !== undefined && isPointerDelayTrigger(trigger) && (e.delayMs ?? 0) !== input.pointerDelayMs) continue
    if (e.condition) {
      const liveDoc = prototypeDocument(doc, next)
      const liveSystem = liveDoc.designSystem
      if (!liveSystem) throw new Error('条件变量不存在')
      const scopedModes = scopedPrototypeVariableModes(liveDoc, id, next)
      const actual = variableValue(liveSystem, e.condition.variable, scopedModes)
      if (!prototypeScalarsEqual(actual, e.condition.equals)) continue
    }
    validateLogicActions(doc, e.actions)
    if (!e.actions.length) continue
    if (!applied) {
      next.transition = undefined
      next.transitionMs = 0
      next.transitionEasing = undefined
      next.transitionSpringParams = undefined
      next.transitionStyle = undefined
      next.transitionTarget = undefined
      next.transitionFrom = undefined
      next.changeToTransition = undefined
      next.visibilityTransition = undefined
      applied = true
    }
    const synthesizedEndActions: PrototypeAction[] = []
    const synthesizedChangeToReverts: Array<{ stateKey: string; revertTo: string }> = []
    const synthesizedVisibilityReverts: Array<{ targetId: string; visible: boolean }> = []
    const synthesizedOverlayCloses: Array<{ token: number; targetId: string }> = []
    const ownerKeyForHold = resolveNodeInstanceOwnerKey(initialLiveDoc, id)
    const execute = (actions: PrototypeAction[]) => { for (const authored of actions) {
      tick(budget)
      const read = (varId: string) => {
        // Resolve expressions against the effective mode scope (trigger node ->
        // ancestors -> current frame -> page -> runtime activeModes -> default)
        // and active extended collection so expressions, conditions, and
        // rendered layers always observe the exact same active-mode value.
        const liveDoc = prototypeDocument(doc, next)
        const system = liveDoc.designSystem
        if (!system) throw new Error('条件变量不存在')
        const scopedModes = scopedPrototypeVariableModes(liveDoc, id, next)
        const variable = system.variables[varId]
        const activeCol = variable ? activeVariableCollection(system, varId, scopedModes) : undefined
        const activeMode = activeCol ? resolvedPrototypeCollectionMode(system, activeCol, scopedModes) : undefined
        const direct = next.values[varId]
        if (direct !== undefined) {
          const writtenMode = next.valueModes?.[varId]
          const writtenCol = next.valueCollections?.[varId] ?? variable?.collection
          if ((writtenMode === undefined || writtenMode === activeMode) &&
              (activeCol === undefined || writtenCol === activeCol)) return direct
        }
        if (activeCol && activeMode) {
          if (variable && activeCol !== variable.collection) {
            const extVal = next.collectionModeValues?.[varId]?.[activeCol]?.[activeMode]
            if (extVal !== undefined) return extVal
          }
          const modeVal = next.modeValues?.[varId]?.[activeMode]
          if (modeVal !== undefined && (!variable || activeCol === variable.collection)) return modeVal
        }
        return variableValue(system, varId, scopedModes)
      }
      if (authored.kind === 'if') {
        if (authored.mediaAction || authored.mediaSkipByAmount !== undefined || authored.mediaSkipToTime !== undefined) {
          applyPrototypeMediaCommand(doc, next, id, authored)
        }
        execute(selectConditionalBranch(authored, read, budget))
        continue
      }
      const a = authored.expression ? { ...authored, value: evaluate(authored.expression, read, budget) } : authored
      if (
        a.kind !== 'media' &&
        (a.mediaAction || a.mediaSkipByAmount !== undefined || a.mediaSkipToTime !== undefined)
      ) {
        applyPrototypeMediaCommand(doc, next, id, a)
      }
      const variable = (varId: string) => {
        const liveDoc = prototypeDocument(doc, next)
        const system = liveDoc.designSystem
        if (!system) throw new Error('过渡变量不存在')
        return variableValue(system, varId, scopedPrototypeVariableModes(liveDoc, id, next))
      }
      if (['navigate', 'swap-with', 'back', 'overlay', 'swap-overlay', 'change-to', 'scroll-to'].includes(a.kind)) {
        const authoredDuration = a.transitionDurationVar ? variable(a.transitionDurationVar) : a.durationMs
        if (authoredDuration !== undefined && (typeof authoredDuration !== 'number' || !Number.isFinite(authoredDuration) || authoredDuration < 0 || authoredDuration > 10000))
          throw new Error('过渡时长变量必须为 0–10000 毫秒')
        const authoredEasing = a.transitionEasingVar ? variable(a.transitionEasingVar) : a.easingCurve
        if (authoredEasing !== undefined && !isPrototypeEasing(authoredEasing)) throw new Error('过渡曲线变量不是支持的曲线名称')
        const motion = resolvePrototypeMotion(a, typeof authoredDuration === 'number' ? authoredDuration : undefined, authoredEasing)
        next.transitionMs = motion.durationMs
        next.transitionEasing = motion.easing
        next.transitionSpringParams = authoredSpring(a)
      }
      const isLayerVisible = (nodeId: string): boolean => {
        const node = doc.nodes[nodeId]
        if (!node) return false
        return (next.layerVisibility?.[nodeId] ?? node.visible) !== false
      }
      const docParents = parentMapOf(doc)
      const isEffectivelyVisible = (nodeId: string): boolean => {
        if (!doc.nodes[nodeId]) return false
        const seen = new Set<string>()
        let at: string | undefined = nodeId
        while (at && doc.nodes[at]) {
          if (seen.has(at)) return false
          seen.add(at)
          if (!isLayerVisible(at)) return false
          at = docParents.get(at)
        }
        return true
      }
      const sectionContainsVisible = (sectionId: string, nodeId: string): boolean => {
        const visit = (id: string, depth: number, seen: Set<string>): boolean => {
          if (depth > 64 || seen.has(id)) return false
          seen.add(id)
          if (id !== sectionId && !isLayerVisible(id)) return false
          if (id === nodeId) return true
          const node = doc.nodes[id]
          return !!node && node.children.some(childId => visit(childId, depth + 1, seen))
        }
        return visit(sectionId, 0, new Set())
      }
      const findSectionFrame = (sectionId: string, seen: Set<string>, depth: number): string | undefined => {
        if (depth > 64 || seen.has(sectionId)) return undefined
        const section = doc.nodes[sectionId]
        if (!section || section.kind !== 'section' || section.componentSet) return undefined
        seen.add(sectionId)
        const remembered = next.sectionHistory?.[sectionId]
        if (remembered && remembered !== sectionId) {
          const target = doc.nodes[remembered]
          if (target && target.kind !== 'section' && !target.componentSet &&
              isLayerVisible(remembered) && sectionContainsVisible(sectionId, remembered)) return remembered
        }
        for (const childId of section.children) {
          const child = doc.nodes[childId]
          if (child?.kind === 'frame' && !child.componentSet && !child.instanceOrigin && isLayerVisible(childId)) return childId
        }
        const visit = (id: string, at: number, visited: Set<string>): string | undefined => {
          if (at > 64 || visited.has(id)) return undefined
          const child = doc.nodes[id]
          if (!child || !isLayerVisible(id)) return undefined
          visited.add(id)
          if (child.kind === 'frame' && !child.componentSet && !child.instanceOrigin) return id
          if (child.kind === 'section') return child.componentSet ? undefined : findSectionFrame(id, seen, Math.max(depth, at) + 1)
          for (const nextId of child.children) {
            const found = visit(nextId, at + 1, visited)
            if (found) return found
          }
          return undefined
        }
        for (const childId of section.children) {
          const found = visit(childId, 0, new Set())
          if (found) return found
        }
        return undefined
      }
      const resolveSectionTarget = (targetId: string): string => {
        const targetNode = doc.nodes[targetId]
        if (!targetNode || targetNode.kind !== 'section' || targetNode.componentSet) return targetId
        return findSectionFrame(targetId, new Set(), 0) ?? targetId
      }
      const ancestorSections = (nodeId: string): string[] => {
        const found: string[] = []
        const visit = (id: string, sections: string[], depth: number, seen: Set<string>): boolean => {
          if (depth > 64 || seen.has(id)) return false
          const node = doc.nodes[id]
          if (!node) return false
          seen.add(id)
          if (id === nodeId) { found.push(...sections); return true }
          const nextSections = node.kind === 'section' && !node.componentSet ? [...sections, id] : sections
          for (const childId of node.children) if (visit(childId, nextSections, depth + 1, seen)) return true
          return false
        }
        for (const page of doc.pages) {
          for (const childId of page.children) if (visit(childId, [], 0, new Set())) return found
        }
        return found
      }
      const rememberSection = (nodeId: string) => {
        const entry = doc.nodes[nodeId]
        if (!entry || entry.kind === 'section' || !isEffectivelyVisible(nodeId)) return
        const sections = ancestorSections(nodeId)
        if (!sections.length) return
        next.sectionHistory ??= {}
        for (const sectionId of sections) next.sectionHistory[sectionId] = nodeId
      }
      const navigate = (rawTarget: string, style = a.transitionStyle, preserveScroll = false, keepForward = false) => {
        const target = resolveSectionTarget(rawTarget)
        const departing = next.current
        // Unwind any active transient hover/press holds before leaving so they
        // never leak onto the departing screen when returning via Back.
        unwindMaintainedInteractions(doc, next)
        if (departing !== target) rememberSection(departing)
        rememberSection(target)
        // Figma's Reset component state resets only the destination frame's
        // interactive state. Departing-frame variant/visibility/media memory
        // stays intact so Back can restore it.
        if (a.transitionResetInteractiveComponents === true) {
          resetFrameInteractiveStates(doc, next, [target])
        } else if (departing !== target && next.instanceStates && Object.keys(next.instanceStates).length > 0) {
          propagateCrossFrameInstanceStates(doc, prototypeDocument(doc, next), next, departing, target)
        }
        if (a.transitionResetVideoPosition === true) resetPrototypeVideoState(doc, next, [target])
        next.transitionFrom = departing
        next.changeToTransition = undefined
        next.visibilityTransition = undefined
        next.transitionStyle = style
        next.transitionTarget = 'screen'
        next.transitionSerial = (next.transitionSerial ?? 0) + 1
        if (style === 'none') next.transitionMs = 0
        next.transitionFallback = undefined
        const wantsSmartAnimate = style !== 'none' && (
          a.transitionShouldSmartAnimate === true ||
          (!style && a.transitionShouldSmartAnimate !== false)
        )
        const planned = wantsSmartAnimate
          ? planTransition(prototypeDocument(doc, next), departing, target)
          : undefined
        next.transition = planned
        if (!planned && !style && a.transitionShouldSmartAnimate !== false && next.transitionMs > 0)
          next.transitionFallback = 'opacity'
        next.current = target
        if (!keepForward) delete next.forwardHistory
        if (next.overlays.length) unwindMaintainedInteractions(doc, next, next.overlays)
        next.overlays = []; next.overlayPositions = []
        next.scrollTarget = undefined
        next.scrollOffset = undefined
        next.scrollAlign = undefined
        next.navigation = { serial: (next.navigation?.serial ?? 0) + 1,
          preserveScroll: a.transitionResetScrollPosition !== true && (preserveScroll || a.transitionPreserveScroll === true) }
      }
      if (a.kind === 'navigate' && !a.target) continue
      if (['navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to', 'set-visibility'].includes(a.kind) && !doc.nodes[a.target || ''])
        throw new Error('原型目标已删除')
      if (a.kind === 'media' && a.target && !doc.nodes[a.target])
        throw new Error('原型目标已删除')
      const openSketchOverlay = () => {
        const options = next.sketch ? sketchFlowOverlay(doc, doc.nodes[id]) : undefined
        const toggle = trigger === 'click' && options?.toggle === true
        const hold = trigger === 'hover' || trigger === 'while-hovering'
          ? 'while-hovering'
          : trigger === 'mouse-down' || trigger === 'while-pressing'
            ? 'while-pressing'
            : undefined
        const index = next.overlays.findIndex((target, i) =>
          target === a.target && next.overlayPositions?.[i]?.sketchSource === id)
        if (index !== -1) {
          if (toggle) {
            const [removed] = next.overlays.splice(index, 1)
            next.overlayPositions?.splice(index, 1)
            if (removed) unwindMaintainedInteractions(doc, next, [removed])
          }
          // Repeated taps/hovers from the same source must not stack duplicate copies.
          return
        }
        if (options?.closeExisting === true) {
          if (next.overlays.length) unwindMaintainedInteractions(doc, next, next.overlays)
          next.overlays = []; next.overlayPositions = []
        }
        if (next.overlays.length >= 16) throw new Error('弹层超过 16 层')
        if (a.transitionResetVideoPosition === true) resetPrototypeVideoState(doc, next, [a.target!])
        next.overlays.push(a.target!)
        appendPrototypeOverlayPosition(next, { origin: 'center', padding: 0, background: false,
          ...(next.sketch && { sketchSource: id, sketchHold: hold, toggle, motion: {
            style: a.transitionStyle ?? 'dissolve', duration: next.transitionMs,
            easing: next.transitionEasing,
            ...(next.transitionSpringParams ? { springParams: next.transitionSpringParams } : {}),
            serial: next.eventCount ?? 0,
          } }),
        })
      }
      switch (a.kind) {
        case 'media':
          applyPrototypeMediaCommand(doc, next, id, a)
          break
        case 'set-visibility': {
          const node = doc.nodes[id]
          const inherited = next.sketchSelfVisibility?.[id] && isSketchVisibility(a.target!, e) &&
            (node.instanceOrigin?.source === a.target || node.instance?.componentId === a.target)
          const targetId = inherited ? id : a.target!
          const beforeVisibility = next.layerVisibility ? { ...next.layerVisibility } : undefined
          const beforeVisDoc = prototypeDocument(doc, next)
          const currentVisible = next.layerVisibility?.[targetId] ?? beforeVisDoc.nodes[targetId].visible
          const nextVisible =
            a.value === true || a.value === 'show'
              ? true
              : a.value === false || a.value === 'hide'
                ? false
                : !currentVisible
          ;(next.layerVisibility ??= {})[targetId] = nextVisible
          if (
            nextVisible !== currentVisible &&
            a.transitionStyle !== 'none' &&
            a.durationMs !== 0 &&
            (next.sketch === true || (a.durationMs !== undefined && a.durationMs > 0))
          ) {
            const topOverlay = next.overlays[next.overlays.length - 1]
            let insideOverlay = !!topOverlay && (targetId === topOverlay || id === topOverlay)
            if (topOverlay && !insideOverlay) {
              const stack = [...(beforeVisDoc.nodes[topOverlay]?.children ?? [])]
              const seenOv = new Set<string>([topOverlay])
              while (stack.length) {
                const cur = stack.pop()
                if (!cur || seenOv.has(cur)) continue
                seenOv.add(cur)
                if (cur === targetId || cur === id) { insideOverlay = true; break }
                const curNode = beforeVisDoc.nodes[cur]
                if (curNode?.children.length) stack.push(...curNode.children)
              }
            }
            const serial = (next.transitionSerial ?? 0) + 1
            next.transitionSerial = serial
            next.transitionMs = a.durationMs ?? 200
            next.transitionEasing = a.easingCurve ?? 'ease-out'
            next.transitionStyle = a.transitionStyle ?? 'dissolve'
            next.transitionTarget = insideOverlay ? 'overlay' : 'screen'
            next.transitionFrom = undefined
            next.transition = undefined
            next.changeToTransition = undefined
            next.visibilityTransition = { root: insideOverlay ? topOverlay : next.current, fromVisibility: beforeVisibility, serial }
          }
          if (!only && (trigger === 'while-hovering' || trigger === 'while-pressing') && !e.endActions?.length) {
            // Keep a maintained entry even when the value is unchanged (for
            // example Hover-and-press showing an already visible layer): a
            // drag-out while pressed hands the hover baseline to this entry.
            synthesizedEndActions.push({ kind: 'set-visibility', target: targetId, value: currentVisible })
            synthesizedVisibilityReverts.push({ targetId, visible: currentVisible })
          }
          break
        }
        case 'swap-with': {
          // Replace the current screen in place without pushing onto the back history stack.
          const departing = next.current
          const resolvedTarget = a.target ? resolveSectionTarget(a.target) : departing
          if (a.target) navigate(a.target)
          if (!only && (trigger === 'while-hovering' || trigger === 'while-pressing') && !e.endActions?.length && departing !== resolvedTarget) {
            const reverseStyle = a.transitionStyle ? (REVERSE_TRANSITION_STYLE[a.transitionStyle] ?? a.transitionStyle) : undefined
            synthesizedEndActions.push({
              kind: 'swap-with',
              target: departing,
              ...(reverseStyle ? { transitionStyle: reverseStyle } : {}),
              ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
              ...(a.easingCurve ? { easingCurve: a.easingCurve } : {}),
              ...(a.springPreset ? { springPreset: a.springPreset } : {}),
              ...(a.springParams ? { springParams: a.springParams } : {}),
              ...(a.transitionShouldSmartAnimate !== undefined ? { transitionShouldSmartAnimate: a.transitionShouldSmartAnimate } : {}),
            })
          }
          break
        }
        case 'play-animation':
        case 'pause-animation':
        case 'stop-animation': {
          const clipId = a.clipId
          if (!clipId || !doc.animations?.some(c => c.id === clipId)) {
            throw new Error('原型引用的动画片段不存在')
          }
          const animMap = (next.animationRuntime ??= {})
          const prev = animMap[clipId]
          const nextSerial = (prev?.serial ?? 0) + 1
          if (a.kind === 'play-animation') {
            animMap[clipId] = {
              clipId,
              status: 'playing',
              timeMs: prev?.status === 'paused' ? prev.timeMs : 0,
              serial: nextSerial,
            }
          } else if (a.kind === 'pause-animation') {
            const liveTime = input?.animationTimeMs?.[clipId]
            const resolvedTime = prev?.status === 'playing' && typeof liveTime === 'number' && Number.isFinite(liveTime)
              ? Math.max(0, liveTime)
              : (prev?.timeMs ?? 0)
            animMap[clipId] = {
              clipId,
              status: 'paused',
              timeMs: resolvedTime,
              serial: nextSerial,
            }
          } else {
            animMap[clipId] = {
              clipId,
              status: 'stopped',
              timeMs: 0,
              serial: nextSerial,
            }
          }
          break
        }
        case 'navigate':
          // Opening a Sketch overlay is a property of the destination. A
          // manually chosen preview frame (only) still opens as a screen.
          if (!only && sketchOverlay(doc, doc.nodes[a.target!])) {
            openSketchOverlay()
            break
          }
          if (next.history.length >= 256) throw new Error('Prototype navigation history budget exceeded')
          while ((next.historyTransitions ??= []).length < next.history.length) next.historyTransitions.push({duration:0})
          next.historyTransitions.push({style:a.transitionStyle,duration:next.transitionMs,easing:next.transitionEasing,springParams:next.transitionSpringParams})
          next.history.push(next.current)
          navigate(a.target!)
          // #3153: `while-hovering` and `while-pressing` return to the original frame when the gesture ends.
          // Omit `transitionStyle` so `back` reverses `previous.style` instead of replaying the forward direction.
          if (!only && (trigger === 'while-hovering' || trigger === 'while-pressing') && !e.endActions?.length) {
            synthesizedEndActions.push({
              kind: 'back',
              ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
              ...(a.easingCurve ? { easingCurve: a.easingCurve } : {}),
              ...(a.transitionShouldSmartAnimate !== undefined ? { transitionShouldSmartAnimate: a.transitionShouldSmartAnimate } : {}),
            })
          }
          break
        case 'back':
          // Figma Back pops page navigation history, even when one or more
          // overlays are open, and returns to the previous ordinary frame with
          // every overlay dismissed. Swap overlay never pushes history, so
          // Back from a swapped nested overlay still lands on that frame.
          if (next.history.length) {
            let target: string | undefined
            let previous: NonNullable<PrototypeState['historyTransitions']>[number] | undefined
            while (next.history.length) {
              const candidate = next.history.pop()
              const candidateTransition = next.historyTransitions?.pop()
              if (candidate && doc.nodes[candidate] && isEffectivelyVisible(candidate)) {
                target = candidate
                previous = candidateTransition
                break
              }
            }
            if (target) {
              const departingFromBack = next.current
              // A spring authored on Back has its own settling time. A plain Back
              // continues to reverse the incoming transition, including its timing.
              const ownSpring = defaultSpringForEasing(next.transitionEasing)
              if (previous && !ownSpring && a.durationMs === undefined && !a.transitionDurationVar) next.transitionMs = previous.duration
              if (previous && a.easingCurve === undefined && !a.transitionEasingVar) next.transitionEasing=previous.easing
              // Back is a return, not a fresh screen: keep the prior scroll.
              // An explicit Smart Animate back link must not be replaced by the
              // reverse of the incoming slide/dissolve transition.
              const backStyle = a.transitionStyle ??
                (a.transitionShouldSmartAnimate === true ? undefined : previous?.style ? REVERSE_TRANSITION_STYLE[previous.style] : undefined)
              next.forwardHistory = [...(next.forwardHistory ?? []), departingFromBack].slice(-256)
              navigate(target, backStyle, true, true)
              if (previous && !ownSpring && a.springParams === undefined && a.springPreset === undefined && !a.transitionEasingVar)
                next.transitionSpringParams = previous.springParams
              next.overlays = []
              next.overlayPositions = []
              break
            }
          }
          // Without page history there is no previous frame to return to;
          // retain the in-frame fallback of dismissing only the top overlay.
          if (next.overlays.length) {
            const removedOverlay = next.overlays.pop()
            next.overlayPositions?.pop()
            if (removedOverlay) unwindMaintainedInteractions(doc, next, [removedOverlay])
          }
          break
        case 'overlay': {
          if (next.sketch && !a.overlayPosition &&
              (sketchOverlay(doc, doc.nodes[a.target!]) || sketchFlowOverlay(doc, doc.nodes[id])?.settings)) {
            openSketchOverlay()
            break
          }
          if (next.overlays.length >= 16) throw new Error('弹层超过 16 层')
          if (a.transitionResetInteractiveComponents === true) resetFrameInteractiveStates(doc, next, [a.target!])
          if (a.transitionResetVideoPosition === true) resetPrototypeVideoState(doc, next, [a.target!])
          const overlayStyle = a.transitionStyle ?? (next.transitionMs > 0 ? 'dissolve' : 'none')
          const overlayDuration = overlayStyle === 'none' ? 0 : next.transitionMs
          const serial = (next.transitionSerial ?? 0) + 1
          const motion: SketchOverlayMotion | undefined = overlayDuration > 0 && overlayStyle !== 'none'
            ? { style: overlayStyle, duration: overlayDuration, easing: next.transitionEasing,
              ...(next.transitionSpringParams ? { springParams: next.transitionSpringParams } : {}), serial }
            : undefined
          const triggerRoot = next.overlays.at(-1) ?? next.current
          const triggerAnchor = boundsRelativeToFrame(initialLiveDoc, id, triggerRoot) ??
            boundsRelativeToFrame(initialLiveDoc, id, next.current)
          const figmaHold = !only && (trigger === 'while-hovering' || trigger === 'while-pressing') ? trigger : undefined
          const overlayToken = serial
          const targetId = a.target ?? ''
          next.overlays.push(targetId)
          const position = resolveFigOverlayPosition(doc, targetId, a.overlayPosition)
          const placedPosition = position
            ? { ...position, overlayToken, triggerId: id, ...(triggerAnchor ? { triggerAnchor } : {}), ...(figmaHold ? { figmaHold } : {}) }
            : undefined
          appendPrototypeOverlayPosition(next,
            placedPosition
              ? (motion ? { ...placedPosition, motion } : placedPosition)
              : (motion || figmaHold)
                ? { origin: 'center', padding: 0, background: true, overlayToken, ...(motion ? { motion } : {}), triggerId: id, ...(triggerAnchor ? { triggerAnchor } : {}), ...(figmaHold ? { figmaHold } : {}) }
                : undefined,
          )
          next.transitionTarget = 'overlay'
          next.transitionSerial = serial
          // #3153 / #5057: `while-hovering` and `while-pressing` close ONLY the
          // overlay they opened when the gesture ends, never popping stacked modals.
          if (!only && (trigger === 'while-hovering' || trigger === 'while-pressing') && !e.endActions?.length) {
            synthesizedOverlayCloses.push({ token: overlayToken, targetId })
          }
          break
        }
        case 'swap-overlay': {
          const previousTop = next.overlays[next.overlays.length - 1]
          if (previousTop) unwindMaintainedInteractions(doc, next, [previousTop])
          if (a.transitionResetInteractiveComponents === true) {
            resetFrameInteractiveStates(doc, next, previousTop ? [previousTop, a.target!] : [a.target!])
          }
          if (a.transitionResetVideoPosition === true) resetPrototypeVideoState(doc, next, [a.target!])
          const wantsSmartAnimate = !!previousTop && previousTop !== a.target! && !a.transitionStyle &&
            a.transitionShouldSmartAnimate !== false && next.transitionMs > 0
          const planned = wantsSmartAnimate
            ? planTransition(prototypeDocument(doc, next), previousTop!, a.target!)
            : undefined
          const overlayStyle = planned
            ? undefined
            : (a.transitionStyle ?? (next.transitionMs > 0 ? 'dissolve' : 'none'))
          const overlayDuration = !overlayStyle || overlayStyle === 'none' ? 0 : next.transitionMs
          const serial = (next.transitionSerial ?? 0) + 1
          const motion: SketchOverlayMotion | undefined = overlayDuration > 0 && overlayStyle && overlayStyle !== 'none'
            ? { style: overlayStyle, duration: overlayDuration, easing: next.transitionEasing,
              ...(next.transitionSpringParams ? { springParams: next.transitionSpringParams } : {}), serial }
            : undefined
          const withMotion = (base: NonNullable<PrototypeState['overlayPositions']>[number]) =>
            base
              ? (motion ? { ...base, motion } : { ...base, motion: undefined })
              : motion
                ? { origin: 'center' as const, padding: 0, background: true, motion }
                : undefined
          if (next.overlays.length > 0) {
            const topIndex = next.overlays.length - 1
            const inheritedPosition = next.overlayPositions?.[topIndex]
            next.overlays[topIndex] = a.target!
            const positions = (next.overlayPositions ??= Array.from({ length: next.overlays.length }, () => undefined))
            while (positions.length < next.overlays.length) positions.push(undefined)
            const resolvedOverride = a.overlayPosition ? resolveFigOverlayPosition(doc, a.target!, a.overlayPosition) : undefined
            const mergedBase = resolvedOverride
              ? {
                  ...resolvedOverride,
                  ...(inheritedPosition?.overlayToken !== undefined ? { overlayToken: inheritedPosition.overlayToken } : {}),
                  ...(inheritedPosition?.triggerId ? { triggerId: inheritedPosition.triggerId } : {}),
                  ...(inheritedPosition?.triggerAnchor ? { triggerAnchor: inheritedPosition.triggerAnchor } : {}),
                  ...(inheritedPosition?.figmaHold ? { figmaHold: inheritedPosition.figmaHold } : {}),
                }
              : inheritedPosition
            positions[topIndex] = withMotion(mergedBase)
          } else {
            const swapAnchor = boundsRelativeToFrame(initialLiveDoc, id, next.current)
            const placed = withMotion(a.overlayPosition ? resolveFigOverlayPosition(doc, a.target!, a.overlayPosition) : undefined)
            next.overlays.push(a.target!)
            appendPrototypeOverlayPosition(next,
              placed ? { ...placed, triggerId: id, ...(swapAnchor ? { triggerAnchor: swapAnchor } : {}) } : placed,
            )
          }
          // Scope swap-overlay animation strictly to the overlay, never the base screen.
          next.transitionTarget = 'overlay'
          next.transitionStyle = a.transitionStyle
          next.transitionFrom = planned ? previousTop : undefined
          next.transition = planned
          next.changeToTransition = undefined
          next.transitionFallback = !planned && wantsSmartAnimate ? 'opacity' : undefined
          if (a.transitionStyle === 'none') next.transitionMs = 0
          next.transitionSerial = serial
          break
        }
        case 'close-overlay': {
          const removedOverlay = next.overlays.pop()
          next.overlayPositions?.pop()
          if (removedOverlay) unwindMaintainedInteractions(doc, next, [removedOverlay])
          break
        }
        case 'change-to': {
          const targetVariant = a.target
          if (!targetVariant) throw new Error('原型目标已删除')
          const beforeStates = next.instanceStates ? structuredClone(next.instanceStates) : undefined
          const beforeDoc = prototypeDocument(doc, next)
          const resolved = resolveChangeToTargetInstance(beforeDoc, id, targetVariant)
          const liveOwnerId = prototypeOwnerNodeId(beforeDoc, resolved.stateKey)
          const states = (next.instanceStates ??= {})
          if (a.transitionResetInteractiveComponents === true) {
            const nestedPrefix = resolved.originKey ? `${resolved.stateKey}/` : `${resolved.ownerId}::`
            for (const key of Object.keys(states)) {
              if (key.startsWith(nestedPrefix)) delete states[key]
            }
            const liveChildren = liveOwnerId ? beforeDoc.nodes[liveOwnerId]?.children : undefined
            if (liveChildren?.length) resetFrameInteractiveStates(beforeDoc, next, liveChildren)
          } else if (resolved.previousVariantId !== targetVariant) {
            // Migrate nested interactive states owned by this instance across variant key maps.
            const keyMap = semanticKeyRemap(doc, resolved.previousVariantId, targetVariant)
            const prefix = resolved.originKey ? `${resolved.stateKey}/` : `${resolved.ownerId}::`
            const moves: Array<[string, string, string]> = []
            for (const [k, val] of Object.entries(states)) {
              if (!k.startsWith(prefix)) continue
              const subKey = k.slice(prefix.length)
              const [head, ...rest] = subKey.split('/')
              const mappedHead = keyMap.get(head)
              if (mappedHead && mappedHead !== head) {
                moves.push([k, `${prefix}${[mappedHead, ...rest].join('/')}`, val])
              }
            }
            for (const [oldK] of moves) delete states[oldK]
            for (const [, newK, val] of moves) states[newK] = val
          }
          ;(next.instanceStates ??= {})[resolved.stateKey] = targetVariant
          const afterDoc = prototypeDocument(doc, next)
          if (a.transitionResetVideoPosition === true) {
            // The target variant is a definition, not the live playback
            // owner. Reset the affected instance's old/new materialized
            // children only; never fall back to the outer owner of a nest.
            const fallbackOwner = resolved.originKey ? undefined : resolved.ownerId
            const beforeInstanceRoot = liveOwnerId ?? fallbackOwner
            let laidOutAfterDoc = afterDoc
            try {
              laidOutAfterDoc = kernelLayout(afterDoc)
            } catch (err) {
              void err
            }
            const afterInstanceRoot = prototypeOwnerNodeId(laidOutAfterDoc, resolved.stateKey) ?? fallbackOwner
            resetPrototypeVideoNodes(next, [
              { doc: beforeDoc, roots: beforeInstanceRoot ? [beforeInstanceRoot] : [] },
              { doc: laidOutAfterDoc, roots: afterInstanceRoot ? [afterInstanceRoot] : [] },
            ])
          }
          if (!only && (trigger === 'while-hovering' || trigger === 'while-pressing') && !e.endActions?.length && resolved.previousVariantId !== targetVariant) {
            const reverseStyle = a.transitionStyle ? (REVERSE_TRANSITION_STYLE[a.transitionStyle] ?? a.transitionStyle) : undefined
            synthesizedEndActions.push({
              kind: 'change-to',
              target: resolved.previousVariantId,
              ...(reverseStyle ? { transitionStyle: reverseStyle } : {}),
              ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
              ...(a.easingCurve ? { easingCurve: a.easingCurve } : {}),
              ...(a.springPreset ? { springPreset: a.springPreset } : {}),
              ...(a.springParams ? { springParams: a.springParams } : {}),
              ...(a.transitionShouldSmartAnimate !== undefined ? { transitionShouldSmartAnimate: a.transitionShouldSmartAnimate } : {}),
            })
            synthesizedChangeToReverts.push({ stateKey: resolved.stateKey, revertTo: resolved.previousVariantId })
          } else if (trigger !== 'while-hovering' && trigger !== 'while-pressing') {
            // Permanent (e.g. click/key/after-delay) `change-to` upgrades the
            // baseline so any currently active hold revert cannot overwrite it.
            upgradeMaintainedChangeToBaseline(doc, next, resolved.stateKey, targetVariant)
          }
          const style = a.transitionStyle
          next.transitionStyle = style
          next.transitionFrom = undefined
          if (style === 'none') next.transitionMs = 0
          next.transitionSerial = (next.transitionSerial ?? 0) + 1
          next.transitionFallback = undefined
          const topOverlay = next.overlays[next.overlays.length - 1]
          let insideOverlay = !!topOverlay && (id === topOverlay || resolved.ownerId === topOverlay)
          if (topOverlay && !insideOverlay) {
            const seenOverlay = new Set<string>([topOverlay])
            const stack = [...(beforeDoc.nodes[topOverlay]?.children ?? [])]
            while (stack.length) {
              const cur = stack.pop()
              if (!cur || seenOverlay.has(cur)) continue
              seenOverlay.add(cur)
              if (cur === id || cur === resolved.ownerId) { insideOverlay = true; break }
              const curNode = beforeDoc.nodes[cur]
              if (curNode?.children.length) stack.push(...curNode.children)
            }
          }
          const activeRoot = insideOverlay ? topOverlay : next.current
          next.transitionTarget = insideOverlay ? 'overlay' : 'screen'
          if (resolved.previousVariantId !== targetVariant && next.transitionMs > 0) {
            next.changeToTransition = { root: activeRoot, fromStates: beforeStates, serial: next.transitionSerial }
            const wantsSmartAnimate = style !== 'none' && (
              a.transitionShouldSmartAnimate === true ||
              (!style && a.transitionShouldSmartAnimate !== false)
            )
            if (wantsSmartAnimate) {
              const planned = planTransitionPair(beforeDoc, afterDoc, resolved.previousVariantId, targetVariant)
              next.transition = planned
              if (!planned && !style && a.transitionShouldSmartAnimate !== false) next.transitionFallback = 'opacity'
            } else {
              next.transition = undefined
            }
          } else {
            next.changeToTransition = undefined
            next.transition = undefined
          }
          break
        }
        case 'open-link': {
          const safeUrl = resolveOpenLinkUrl(a, read, budget)
          next.pendingLink = {
            url: safeUrl,
            openInNewTab: a.openInNewTab !== false,
            serial: (next.pendingLink?.serial ?? 0) + 1,
          }
          break
        }
        case 'scroll-to':
          next.scrollTarget = a.target
          next.scrollOffset = a.scrollOffset ? { x: a.scrollOffset.x, y: a.scrollOffset.y } : undefined
          next.scrollAlign = (a.alignX || a.alignY) ? { alignX: a.alignX, alignY: a.alignY } : undefined
          next.scrollRequest = (next.scrollRequest ?? 0) + 1
          break
        case 'set-variable': {
          const varTarget = a.targetVariable || a.targetVariableData?.id || a.target
          const mode = a.targetVariableModeId || a.targetVariableData?.modeId
          const collectionId = a.targetVariableSetId || a.targetVariableSetKey
          if (!varTarget && a.value === undefined && mode && collectionId) {
            const collection = doc.designSystem?.collections[collectionId]
            if (!collection || !collection.modes.includes(mode)) throw new Error('原型变量模式不存在')
            if (a.targetNodeId && !doc.nodes[a.targetNodeId]) throw new Error('原型目标已删除')
            applyScopedVariableMode(next, collectionId, mode, a.targetNodeId)
            clearModeBoundStates(doc, next, collectionId, a.targetNodeId)
            break
          }
          const system = doc.designSystem
          const target = varTarget
          const v = target ? system?.variables[target] : undefined
          if (!system || !target || !v || a.value === undefined)
            throw new Error('原型变量无效')
          if ((v.kind === 'number' && (typeof a.value !== 'number' || !Number.isFinite(a.value))) ||
            (v.kind === 'timing' && (typeof a.value !== 'number' || !Number.isFinite(a.value) || a.value < 0 || a.value > 1e7)) ||
            (v.kind === 'easing' && !isPrototypeEasing(a.value)) ||
            (v.kind === 'boolean' && typeof a.value !== 'boolean') ||
            (v.kind === 'string' && typeof a.value !== 'string') ||
            (v.kind === 'color' && (typeof a.value !== 'string' || !validColor(a.value, !!doc.colorManagement)))) throw new Error('原型变量值类型不匹配')
          if (mode) {
            if (collectionId && !resolvesVariableCollection(system.collections, collectionId, v.collection)) {
              throw new Error('原型变量模式不存在')
            }
            const targetCol = collectionId ?? v.collection
            if (!system.collections[targetCol]?.modes.includes(mode)) throw new Error('原型变量模式不存在')
            if (targetCol === v.collection) {
              const modes = (next.modeValues ??= {})
              ;(modes[target] ??= {})[mode] = a.value
            } else {
              const byCol = ((next.collectionModeValues ??= {})[target] ??= {})
              ;(byCol[targetCol] ??= {})[mode] = a.value
            }
            // An explicit mode write must win over an earlier unscoped override
            // recorded for that same collection and mode.
            const recordedCol = next.valueCollections?.[target] ?? v.collection
            if (next.valueModes?.[target] === mode && recordedCol === targetCol && next.values[target] !== undefined) {
              delete next.values[target]
              delete next.valueModes[target]
              if (next.valueCollections) delete next.valueCollections[target]
            }
          } else {
            // Remember both the resolving collection (base or active extended
            // collection) and effective mode active in the trigger scope so
            // switching modes or collections restores each mode's value.
            const liveDoc = prototypeDocument(doc, next)
            const liveSystem = liveDoc.designSystem ?? system
            const scopedModes = scopedPrototypeVariableModes(liveDoc, id, next)
            const activeCol = activeVariableCollection(liveSystem, target, scopedModes)
            const activeMode = resolvedPrototypeCollectionMode(liveSystem, activeCol, scopedModes)
              ?? liveSystem.collections[activeCol]?.defaultMode ?? ''
            if (!activeMode) throw new Error('原型变量模式不存在')
            const previousMode = next.valueModes?.[target]
            const previousCol = next.valueCollections?.[target] ?? v.collection
            if (previousMode && (previousMode !== activeMode || previousCol !== activeCol) && next.values[target] !== undefined) {
              if (previousCol === v.collection) {
                ((next.modeValues ??= {})[target] ??= {})[previousMode] = next.values[target]
              } else {
                (((next.collectionModeValues ??= {})[target] ??= {})[previousCol] ??= {})[previousMode] = next.values[target]
              }
            }
            ;(next.valueModes ??= {})[target] = activeMode
            ;(next.valueCollections ??= {})[target] = activeCol
            next.values[target] = a.value
          }
          clearVariantBoundInstanceStates(doc, next, target, undefined)
          break
        }
      }
    } }
    execute(e.actions)
    if (!only && (trigger === 'while-hovering' || trigger === 'while-pressing')) {
      const endActions = e.endActions?.length ? e.endActions : synthesizedEndActions
      if (endActions.length || synthesizedOverlayCloses.length) {
        const list = ((next.maintainedInteractions ??= {})[id] ??= [])
        const filtered = list.filter(entry => entry.trigger !== trigger)
        filtered.push({
          trigger,
          endActions: structuredClone(endActions),
          ...(ownerKeyForHold ? { ownerKey: ownerKeyForHold } : {}),
          ...(synthesizedChangeToReverts.length ? { changeToReverts: structuredClone(synthesizedChangeToReverts) } : {}),
          ...(synthesizedVisibilityReverts.length ? { visibilityReverts: structuredClone(synthesizedVisibilityReverts) } : {}),
          ...(synthesizedOverlayCloses.length ? { overlayCloses: structuredClone(synthesizedOverlayCloses) } : {}),
        })
        next.maintainedInteractions[id] = filtered
      }
    }
  }
  if (next.sketch && !only && !input?.pointerDelayMs && (trigger === 'leave' || trigger === 'mouse-up')) {
    const holdMatch = trigger === 'leave' ? 'while-hovering' : 'while-pressing'
    const slot = next.overlayPositions?.findIndex(p => p?.sketchSource === id && p.sketchHold === holdMatch) ?? -1
    if (slot >= 0) {
      const [removedOverlay] = next.overlays.splice(slot, 1)
      next.overlayPositions!.splice(slot, 1)
      if (removedOverlay) unwindMaintainedInteractions(doc, next, [removedOverlay])
      applied = true
    }
  }
  if (applied) next.eventCount = (state.eventCount ?? 0) + 1
  return applied ? next : state
}
/** Decode the frame-pair animation plan from the kernel (best effort:
 * without the wasm module the transition simply carries no plan and the
 * player falls back to its CSS enter animation). */
function planTransition(doc: DesignDocument, from: string, to: string) {
  return planTransitionPair(doc, doc, from, to)
}
function planTransitionPair(beforeDoc: DesignDocument, afterDoc: DesignDocument, from: string, to: string) {
  if (from === to || !beforeDoc.nodes[from] || !afterDoc.nodes[to]) return undefined
  try {
    // One document on both sides is encoded once: the kernel reads the same bytes either way.
    const beforeJson = serializeDocumentJson(beforeDoc)
    return parseAnimationPlanJson(beforeJson, afterDoc === beforeDoc ? beforeJson : serializeDocumentJson(afterDoc), from, to)
  } catch (err) {
    void err
    // A failed smart-animate plan must not cancel the navigation itself.
    return undefined
  }
}

function parseAnimationPlanJson(beforeJson: string, afterJson: string, from: string, to: string): PrototypeState['transition'] {
  const plan = JSON.parse(animation_plan_json(beforeJson, afterJson, from, to))
  if (!plan || !Array.isArray(plan.magicMove) || !Array.isArray(plan.dissolveStart) || !Array.isArray(plan.dissolveEnd)) return undefined
  return {
    from, to,
    magicMove: (plan.magicMove as [string,number[],number[]][]).map(([id,fromMat,toMat])=>({id,from:fromMat,to:toMat})),
    dissolveStart: plan.dissolveStart as string[],
    dissolveEnd: plan.dissolveEnd as string[],
    frameDelta: plan.framePairDragTranslationDelta as [number,number],
  }
}

/** Plan a Smart Animate / hybrid directional transition directly against a baked
 * document JSON (such as `buildChangeToBakeDocument`), so `dissolveStart` and
 * `dissolveEnd` carry the baked node IDs present in that document. */
export function planBakedTransition(bakeDocJson: string, from: string, to: string): PrototypeState['transition'] {
  if (from === to) return undefined
  try {
    return parseAnimationPlanJson(bakeDocJson, bakeDocJson, from, to)
  } catch (err) {
    void err
    return undefined
  }
}

export function prototypeDocument(doc: DesignDocument, state: PrototypeState): DesignDocument {
  const hasVarOverrides = !!doc.designSystem && (
    Object.keys(state.values).length > 0 ||
    Object.keys(state.modeValues || {}).length > 0 ||
    Object.keys(state.collectionModeValues || {}).length > 0 ||
    Object.keys(state.activeModes || {}).length > 0
  )
  const instanceEntries = Object.entries(state.instanceStates || {})
  const visibilityEntries = Object.entries(state.layerVisibility || {})
  const nodeModeEntries = Object.entries(state.nodeVariableModes || {})
  const hasVariantBindings = hasAnyVariantAxisBinding(doc)
  if (!hasVarOverrides && !instanceEntries.length && !visibilityEntries.length && !nodeModeEntries.length && !hasVariantBindings) return doc
  let nodes = doc.nodes
  let designSystem = doc.designSystem
  const pages = applyRuntimePageVariableModes(doc.pages, state.activeModes)
  if (hasVarOverrides && designSystem) {
    designSystem = structuredClone(designSystem)
    if (state.activeModes) Object.assign(designSystem.activeModes, state.activeModes)
    // Mode-specific writes first; a later unscoped write targets only the
    // collection and mode it was recorded in and therefore wins without
    // freezing extended collections or other modes.
    for (const [id, modes] of Object.entries(state.modeValues || {})) {
      const variable = designSystem.variables[id]
      if (!variable) throw new Error('原型变量不存在')
      Object.assign(variable.values, modes)
    }
    for (const [id, byCol] of Object.entries(state.collectionModeValues || {})) {
      if (!designSystem.variables[id]) throw new Error('原型变量不存在')
      for (const [colId, modes] of Object.entries(byCol)) {
        const col = designSystem.collections[colId]
        if (!col) throw new Error('原型变量模式不存在')
        const targetMap = ((col.overrides ??= {})[id] ??= {})
        Object.assign(targetMap, modes)
      }
    }
    for (const [id, value] of Object.entries(state.values)) {
      const v = designSystem.variables[id]
      if (!v) throw new Error('原型变量不存在')
      const colId = state.valueCollections?.[id] ?? activeVariableCollection(designSystem, id)
      const c = designSystem.collections[colId]
      if (!c) throw new Error('原型变量模式不存在')
      const mode = state.valueModes?.[id] ?? designSystem.activeModes[colId] ?? c.defaultMode
      if (!c.modes.includes(mode)) throw new Error('原型变量模式不存在')
      if (colId === v.collection) {
        v.values[mode] = value
      } else {
        ((c.overrides ??= {})[id] ??= {})[mode] = value
      }
    }
  }
  if (instanceEntries.length) {
    nodes = { ...doc.nodes }
    // 1. Apply outer instance variant switches first so nested keys resolve against the active outer variant.
    for (const [key, targetVariantId] of instanceEntries) {
      if (key.includes('::')) continue
      const owner = nodes[key]
      const targetComp = nodes[targetVariantId]
      if (!owner?.instance || owner.instanceOrigin || !targetComp?.component) continue
      if (owner.instance.componentId === targetVariantId) continue
      for (const oldSlot of Object.keys(owner.instance.slotContents || {})) {
        const oldSlotKey = nodes[owner.instance.componentId]?.component?.slots?.[oldSlot]?.targetKey
        const newSlots = targetComp.component.slots || {}
        const newSlot = newSlots[oldSlot]
          ? oldSlot
          : Object.keys(newSlots).find(s => newSlots[s].name === nodes[owner.instance!.componentId]?.component?.slots?.[oldSlot]?.name)
        const newSlotKey = newSlot && targetComp.component.slots?.[newSlot]?.targetKey
        if (oldSlotKey && newSlotKey && oldSlotKey !== newSlotKey) {
          for (const [nodeId, candidate] of Object.entries(nodes)) {
            if (candidate.instanceOrigin?.owner === key && candidate.instanceOrigin.key === oldSlotKey) {
              nodes[nodeId] = { ...candidate, instanceOrigin: { ...candidate.instanceOrigin, key: newSlotKey } }
            }
          }
        }
      }
      const remapped = remapVariantInstance({ ...doc, nodes }, owner.instance, targetVariantId)
      nodes[key] = {
        ...owner,
        width: remapped.overrides.$root?.width !== undefined ? Number(remapped.overrides.$root.width) : targetComp.width,
        height: remapped.overrides.$root?.height !== undefined ? Number(remapped.overrides.$root.height) : targetComp.height,
        instance: remapped,
      }
    }
    // 2. Apply nested instance variant switches (`ownerId::originKey` -> `targetVariantId`)
    // shallowest-first so middle-layer swaps update `overrides[prefix].swapComponent`
    // before deeper nested slots resolve through `templateSubtreeNode`.
    const nestedEntries = instanceEntries
      .filter(([key]) => key.includes('::'))
      .sort(([a], [b]) => a.slice(a.indexOf('::') + 2).split('/').length - b.slice(b.indexOf('::') + 2).split('/').length)
    for (const [key, targetVariantId] of nestedEntries) {
      const sep = key.indexOf('::')
      const ownerId = key.slice(0, sep)
      const originKey = key.slice(sep + 2)
      const owner = nodes[ownerId]
      const targetComp = nodes[targetVariantId]
      if (!owner?.instance || owner.instanceOrigin || !targetComp?.component || !originKey) continue
      const templateSlot = templateSubtreeNode({ ...doc, nodes }, owner.instance.componentId, originKey, owner.instance.overrides)
      if (!templateSlot?.instance) continue
      const currentNestedId =
        typeof owner.instance.overrides[originKey]?.swapComponent === 'string'
          ? (owner.instance.overrides[originKey].swapComponent as string)
          : templateSlot.instance.componentId
      const instanceCopy = structuredClone(owner.instance)
      if (currentNestedId !== targetVariantId) {
        const subSpec: ComponentInstance = {
          componentId: currentNestedId,
          overrides: {},
          propertyValues: structuredClone(
            (instanceCopy.overrides[originKey]?.propertyValues as Record<string, string | boolean> | undefined) || {},
          ),
        }
        for (const [ovKey, ovFields] of Object.entries(instanceCopy.overrides)) {
          if (ovKey === originKey || ovKey.startsWith(`${originKey}/`)) {
            const rel = ovKey === originKey ? '$root' : ovKey.slice(originKey.length + 1)
            const copy = structuredClone(ovFields)
            if (rel === '$root') {
              delete copy.swapComponent
              delete copy.propertyValues
            }
            if (Object.keys(copy).length) subSpec.overrides[rel] = copy
          }
        }
        const remappedSub = remapVariantInstance({ ...doc, nodes }, subSpec, targetVariantId)
        for (const ovKey of Object.keys(instanceCopy.overrides)) {
          if (ovKey === originKey || ovKey.startsWith(`${originKey}/`)) delete instanceCopy.overrides[ovKey]
        }
        for (const [relKey, ovFields] of Object.entries(remappedSub.overrides)) {
          const fullKey = relKey === '$root' ? originKey : `${originKey}/${relKey}`
          instanceCopy.overrides[fullKey] = ovFields
        }
        instanceCopy.overrides[originKey] = {
          ...instanceCopy.overrides[originKey],
          swapComponent: targetVariantId,
          ...(Object.keys(remappedSub.propertyValues).length ? { propertyValues: remappedSub.propertyValues } : {}),
        }
      } else {
        instanceCopy.overrides[originKey] = {
          ...instanceCopy.overrides[originKey],
          swapComponent: targetVariantId,
        }
      }
      nodes[ownerId] = { ...owner, instance: instanceCopy }
      // Also update any currently materialized nested instance root in `nodes` so pre-layout callers observe the active variant immediately.
      for (const [nodeId, candidate] of Object.entries(nodes)) {
        if (candidate.instanceOrigin?.owner === ownerId && candidate.instanceOrigin.key === originKey && candidate.instance) {
          nodes[nodeId] = {
            ...candidate,
            width: targetComp.width,
            height: targetComp.height,
            instance: { ...candidate.instance, componentId: targetVariantId },
          }
        }
      }
    }
  }
  // Variant axes and layout must resolve against the same scoped modes.
  if (nodeModeEntries.length) {
    if (nodes === doc.nodes) nodes = { ...doc.nodes }
    for (const [nodeId, modes] of nodeModeEntries) {
      const target = nodes[nodeId]
      if (!target) continue
      const variableModes = { ...effectiveNodeVariableModes(target), ...modes }
      const spec = target.instance
      if (spec && !target.instanceOrigin && Object.hasOwn(spec.overrides.$root ?? {}, 'variableModes')) {
        const overrides = { ...spec.overrides, $root: { ...spec.overrides.$root, variableModes } }
        nodes[nodeId] = { ...target, instance: { ...spec, overrides } }
      } else nodes[nodeId] = { ...target, variableModes }
    }
  }
  if (hasVariantBindings && designSystem) {
    nodes = applyRuntimeVariantVariableBindings(
      { ...doc, pages, designSystem, nodes },
      nodes,
      designSystem,
      state.instanceStates,
      remapVariantInstance,
    )
  }
  if (visibilityEntries.length) {
    if (nodes === doc.nodes) nodes = { ...doc.nodes }
    for (const [nodeId, visible] of visibilityEntries) {
      const node = nodes[nodeId]
      if (!node) continue
      if (!state.sketchSelfVisibility?.[nodeId]) {
        nodes[nodeId] = { ...node, visible }
        const owner = node.instanceOrigin?.owner
        if (owner && nodes[owner]?.instance) {
          const instance = nodes[owner].instance!, key = node.instanceOrigin!.key
          const fields = { ...instance.overrides[key], visible }
          nodes[owner] = { ...nodes[owner], instance: { ...instance, overrides: { ...instance.overrides, [key]: fields } } }
        }
        continue
      }
      // Keep the layer really hidden so auto-layout Stacks reflow their
      // siblings and hidden subtrees cannot leave ghost GIFs/hotspots/events.
      const opacity = visible ? node.opacity : 0
      nodes[nodeId] = { ...node, visible, opacity }
      // The layout kernel rematerializes instances from their source. Carry
      // this temporary visibility through the same instance override key.
      const owner = node.instanceOrigin?.owner ?? (node.instance ? nodeId : undefined)
      if (owner && nodes[owner]?.instance) {
        const instance = nodes[owner].instance!, key = node.instanceOrigin?.key ?? '$root'
        const fields = { ...instance.overrides[key], opacity, visible }
        nodes[owner] = { ...nodes[owner], instance: { ...instance, overrides: { ...instance.overrides, [key]: fields } } }
      }
    }
  }
  return { ...doc, pages, ...(designSystem ? { designSystem } : {}), nodes }
}
