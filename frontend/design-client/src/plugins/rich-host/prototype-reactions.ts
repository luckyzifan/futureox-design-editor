import { validColor } from '../../color'
import { convertEncoded, parsePickerColor } from '../../color-field'
import { effectiveVariableModesForNode, variableValue, type VariableKind } from '../../design-system'
import { cloneValue } from '../../draft'
import { allParents } from '../../geometry'
import type { DesignDocument } from '../../model'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import {
  effectivePrototypeInteractions,
  isPrototypeEasing,
  isPrototypeVariableModeAction,
  normalizeSafePrototypeUrl,
  parseBezierEasing,
  prototypeActionVariableTarget,
  prototypeNeedsSchema12,
  SPRING_PRESETS,
  type Interaction,
  type PrototypeAction,
  type PrototypeEasing,
  type PrototypeMediaAction,
  type PrototypeTransitionStyle,
  type SpringParams,
} from '../../prototype'
import { PluginApiError } from './errors'
import { clearAllPrototypeExtendedKeys, hydratePrototypeExtendedKeys, writePrototypeInteractionKey } from '../../prototype-key-bindings'
import { expressionVariables, hasLogic, validateLogicActions, type ConditionalBranch, type Expr } from '../../prototype-logic'
import { resolvePrototypeMotion } from '../../prototype-motion'
import {
  composePrototypeKey,
  hasExtendedPrototypeTriggers,
  PROTOTYPE_TRIGGER_SCHEMA,
  splitPrototypeKey,
  type PrototypeKeyModifier,
} from '../../prototype-triggers'
import { prototypeInteractionNeedsSchema38 } from '../../schema-features'

type PluginErrorCode = 'invalid_value' | 'unsupported_api' | 'plugin_limit'
function fail(message: string, code: PluginErrorCode): never {
  throw Object.assign(new Error(message), { code })
}

const MAX_REACTIONS = 32
const MAX_ACTIONS = 16
const MAX_ID_LEN = 128
const MAX_DURATION_S = 10
const MAX_MEDIA_TIME_S = 1e6
const MAX_OFFSET = 1e7
const MAX_EXPR_DEPTH = 16
const MAX_EXPR_NODES = 256

const EASING_TO_FIGMA: Partial<Record<PrototypeEasing, string>> = {
  linear: 'LINEAR',
  'ease-in': 'EASE_IN',
  'ease-out': 'EASE_OUT',
  'ease-in-out': 'EASE_IN_AND_OUT',
  'gentle-spring': 'GENTLE',
  'quick-spring': 'QUICK',
  'bouncy-spring': 'BOUNCY',
  'slow-spring': 'SLOW',
}
const FIGMA_TO_EASING: Record<string, PrototypeEasing> = {
  LINEAR: 'linear',
  EASE_IN: 'ease-in',
  EASE_OUT: 'ease-out',
  EASE_IN_AND_OUT: 'ease-in-out',
  EASE_IN_BACK: 'cubic-bezier(0.36, 0, 0.66, -0.56)',
  EASE_OUT_BACK: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  EASE_IN_AND_OUT_BACK: 'cubic-bezier(0.68, -0.6, 0.32, 1.6)',
  GENTLE: 'gentle-spring',
  QUICK: 'quick-spring',
  BOUNCY: 'bouncy-spring',
  SLOW: 'slow-spring',
}
const SPRING_PRESET_FOR_EASING: Partial<Record<PrototypeEasing, keyof typeof SPRING_PRESETS>> = {
  'gentle-spring': 'gentle',
  'quick-spring': 'quick',
  'bouncy-spring': 'bouncy',
  'slow-spring': 'slow',
}

const DIRECTION_MAP = { left: 'LEFT', right: 'RIGHT', top: 'TOP', bottom: 'BOTTOM' } as const
const DIR_FROM_FIGMA: Record<string, 'left' | 'right' | 'top' | 'bottom'> = {
  LEFT: 'left', RIGHT: 'right', TOP: 'top', BOTTOM: 'bottom',
}

const MEDIA_TO_FIGMA: Partial<Record<PrototypeMediaAction, string>> = {
  play: 'PLAY',
  pause: 'PAUSE',
  toggle: 'TOGGLE_PLAY_PAUSE',
  stop: 'STOP',
  mute: 'MUTE',
  unmute: 'UNMUTE',
  'toggle-mute': 'TOGGLE_MUTE_UNMUTE',
  forward: 'SKIP_FORWARD',
  rewind: 'SKIP_BACKWARD',
  seek: 'SKIP_TO',
  next: 'SKIP_FORWARD',
  previous: 'SKIP_BACKWARD',
}
const FIGMA_TO_MEDIA: Record<string, PrototypeMediaAction> = {
  PLAY: 'play',
  PAUSE: 'pause',
  TOGGLE_PLAY_PAUSE: 'toggle',
  STOP: 'stop',
  MUTE: 'mute',
  UNMUTE: 'unmute',
  TOGGLE_MUTE_UNMUTE: 'toggle-mute',
  SKIP_FORWARD: 'forward',
  SKIP_BACKWARD: 'rewind',
  SKIP_TO: 'seek',
}

const NAMED_KEY_TO_CODE: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, Space: 32,
  PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Delete: 46,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117,
  F7: 118, F8: 119, F9: 120, F10: 121, F11: 122, F12: 123,
  '=': 187, '-': 189, '/': 191,
}
const CODE_TO_NAMED_KEY: Record<number, string> = Object.fromEntries(
  Object.entries(NAMED_KEY_TO_CODE).map(([key, code]) => [code, key]),
)
const MODIFIER_TO_CODE: Record<PrototypeKeyModifier, number> = {
  Cmd: 91,
  Ctrl: 17,
  Alt: 18,
  Shift: 16,
}
const CODE_TO_MODIFIER: Record<number, PrototypeKeyModifier> = {
  16: 'Shift',
  17: 'Ctrl',
  18: 'Alt',
  91: 'Cmd',
  93: 'Cmd',
}

function baseKeyToCode(baseKey: string): number | undefined {
  if (Object.hasOwn(NAMED_KEY_TO_CODE, baseKey)) return NAMED_KEY_TO_CODE[baseKey]
  if (baseKey.length === 1 && /^[a-z0-9]$/i.test(baseKey)) return baseKey.toUpperCase().charCodeAt(0)
  return undefined
}

function keyTriggerOf(key: string | undefined) {
  if (!key) return undefined
  const pad = /^Gamepad:(\d{1,2})$/.exec(key)
  if (pad) {
    const button = Number(pad[1])
    if (Number.isInteger(button) && button >= 0 && button <= 16)
      return { type: 'ON_KEY_DOWN', device: 'UNKNOWN_CONTROLLER', keyCodes: [button] }
  }
  const split = splitPrototypeKey(key)
  if (!split) return undefined
  const baseCode = baseKeyToCode(split.baseKey)
  if (baseCode === undefined) return undefined
  const keyCodes = [...split.modifiers.map(mod => MODIFIER_TO_CODE[mod]), baseCode]
  return { type: 'ON_KEY_DOWN', keyCodes }
}

function parseKeyCode(code: unknown): string | undefined {
  if (typeof code !== 'number' || !Number.isInteger(code)) return undefined
  if (Object.hasOwn(CODE_TO_NAMED_KEY, code)) return CODE_TO_NAMED_KEY[code]
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)) return String.fromCharCode(code)
  return undefined
}

function pointerDelay(event: Interaction): number {
  return typeof event.delayMs === 'number' && Number.isFinite(event.delayMs) && event.delayMs > 0
    ? event.delayMs / 1000
    : 0
}

function triggerOf(event: Interaction) {
  switch (event.trigger) {
    case 'click': return { type: 'ON_CLICK' }
    case 'hover': return { type: 'MOUSE_ENTER', delay: pointerDelay(event), deprecatedVersion: false }
    case 'leave': return { type: 'MOUSE_LEAVE', delay: pointerDelay(event), deprecatedVersion: false }
    case 'drag': return { type: 'ON_DRAG' }
    case 'mouse-down': return { type: 'MOUSE_DOWN', delay: pointerDelay(event), deprecatedVersion: false }
    case 'mouse-up': return { type: 'MOUSE_UP', delay: pointerDelay(event), deprecatedVersion: false }
    case 'while-hovering': return { type: 'ON_HOVER', delay: pointerDelay(event), deprecatedVersion: false }
    case 'while-pressing': return { type: 'ON_PRESS', delay: pointerDelay(event), deprecatedVersion: false }
    case 'key': return keyTriggerOf(event.key)
    case 'after-delay': return { type: 'AFTER_TIMEOUT', timeout: (event.delayMs ?? 0) / 1000 }
    case 'on-media-hit': return { type: 'ON_MEDIA_HIT', mediaHitTime: (event.mediaHitTimeMs ?? event.delayMs ?? 0) / 1000 }
    case 'on-media-end': return { type: 'ON_MEDIA_END' }
  }
}

function exportEasing(easing: PrototypeEasing | undefined, springParams?: SpringParams) {
  if (!easing) return undefined
  const direct = EASING_TO_FIGMA[easing]
  if (direct) return { type: direct }
  if (easing === 'spring' || easing === 'custom-spring') {
    const sp = springParams ?? { mass: 1, stiffness: 170, damping: 18 }
    return { type: 'CUSTOM_SPRING', easingFunctionSpring: { mass: sp.mass, stiffness: sp.stiffness, damping: sp.damping } }
  }
  const bezier = parseBezierEasing(easing)
  if (bezier) {
    return {
      type: 'CUSTOM_CUBIC_BEZIER',
      easingFunctionCubicBezier: { x1: bezier[0], y1: bezier[1], x2: bezier[2], y2: bezier[3] },
    }
  }
  return undefined
}

function resolveVariableSafely(
  system: NonNullable<DesignDocument['designSystem']>,
  variableId: string,
  modes: Record<string, string>,
): string | number | boolean | undefined {
  if (!Object.hasOwn(system.variables, variableId)) return undefined
  try {
    return variableValue(system, variableId, modes)
  } catch {
    return undefined
  }
}

function exportTransition(action: PrototypeAction, ctx?: ReactionReadContext) {
  let durationMs = action.durationMs
  let easingCurve = action.easingCurve
  const system = ctx?.doc?.designSystem
  if (system && (action.transitionDurationVar || action.transitionEasingVar)) {
    const modes = ctx?.doc && ctx.nodeId && ctx.doc.nodes[ctx.nodeId]
      ? effectiveVariableModesForNode(ctx.doc, ctx.nodeId)
      : system.activeModes
    if (action.transitionDurationVar) {
      const resolved = resolveVariableSafely(system, action.transitionDurationVar, modes)
      if (typeof resolved === 'number' && Number.isFinite(resolved) && resolved >= 0 && resolved <= 10000) {
        durationMs = resolved
      }
    }
    if (action.transitionEasingVar) {
      const resolved = resolveVariableSafely(system, action.transitionEasingVar, modes)
      if (typeof resolved === 'string' && isPrototypeEasing(resolved)) {
        easingCurve = resolved
      }
    }
  }
  const motion = resolvePrototypeMotion(action, durationMs, easingCurve)
  if (motion.durationMs <= 0 || action.transitionStyle === 'none') return null
  const easing = exportEasing(motion.easing, action.springParams)
  if (!easing) return undefined
  const duration = motion.durationMs / 1000
  const style = action.transitionStyle
  if (!style) {
    if (action.transitionShouldSmartAnimate === false) return undefined
    return { type: 'SMART_ANIMATE', duration, easing }
  }
  if (style === 'dissolve') return { type: 'DISSOLVE', duration, easing }
  const directional = /^(slide-out|slide|move-in|move-out|push)-(left|right|top|bottom)$/.exec(style)
  if (!directional) return undefined
  const prefix = directional[1]
  const direction = DIRECTION_MAP[directional[2] as keyof typeof DIRECTION_MAP]
  const type = prefix === 'slide' ? 'SLIDE_IN'
    : prefix === 'slide-out' ? 'SLIDE_OUT'
    : prefix === 'move-in' ? 'MOVE_IN'
    : prefix === 'move-out' ? 'MOVE_OUT'
    : 'PUSH'
  return {
    type,
    direction,
    matchLayers: action.transitionShouldSmartAnimate === true,
    duration,
    easing,
  }
}

const EXPR_OP_TO_FIGMA: Record<string, string> = {
  add: 'ADDITION',
  subtract: 'SUBTRACTION',
  multiply: 'MULTIPLICATION',
  divide: 'DIVISION',
  eq: 'EQUALS',
  ne: 'NOT_EQUAL',
  lt: 'LESS_THAN',
  lte: 'LESS_THAN_OR_EQUAL',
  gt: 'GREATER_THAN',
  gte: 'GREATER_THAN_OR_EQUAL',
  and: 'AND',
  or: 'OR',
  not: 'NOT',
  negate: 'NEGATE',
  stringify: 'STRINGIFY',
  concat: 'CONCAT',
}
const FIGMA_TO_BINARY_OP: Record<string, Extract<Expr, { kind: 'binary' }>['op']> = {
  ADDITION: 'add',
  SUBTRACTION: 'subtract',
  MULTIPLICATION: 'multiply',
  DIVISION: 'divide',
  EQUALS: 'eq',
  NOT_EQUAL: 'ne',
  LESS_THAN: 'lt',
  LESS_THAN_OR_EQUAL: 'lte',
  GREATER_THAN: 'gt',
  GREATER_THAN_OR_EQUAL: 'gte',
  AND: 'and',
  OR: 'or',
  CONCAT: 'concat',
}
const FIGMA_TO_UNARY_OP: Record<string, Extract<Expr, { kind: 'unary' }>['op']> = {
  NOT: 'not',
  NEGATE: 'negate',
  STRINGIFY: 'stringify',
}

type ReactionReadContext = {
  doc?: DesignDocument
  nodeId?: string
  hydrated?: boolean
}

const HEX6_RE = /^#([0-9a-f]{6})$/i
const HEX8_RE = /^#([0-9a-f]{8})$/i
const HEX4_RE = /^#([0-9a-f]{4})$/i
const SRGB_COLOR_RE = /^color\(\s*srgb\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*\/\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?))?\s*\)$/i

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function parseColorToRgba(raw: string): { r: number; g: number; b: number; a: number } | undefined {
  const trimmed = raw.trim()
  const hex6 = HEX6_RE.exec(trimmed)
  if (hex6) {
    const digits = hex6[1]
    return {
      r: Number.parseInt(digits.slice(0, 2), 16) / 255,
      g: Number.parseInt(digits.slice(2, 4), 16) / 255,
      b: Number.parseInt(digits.slice(4, 6), 16) / 255,
      a: 1,
    }
  }
  const hex8 = HEX8_RE.exec(trimmed)
  if (hex8) {
    const digits = hex8[1]
    return {
      r: Number.parseInt(digits.slice(0, 2), 16) / 255,
      g: Number.parseInt(digits.slice(2, 4), 16) / 255,
      b: Number.parseInt(digits.slice(4, 6), 16) / 255,
      a: Number.parseInt(digits.slice(6, 8), 16) / 255,
    }
  }
  const srgb = SRGB_COLOR_RE.exec(trimmed)
  if (srgb) {
    const r = Number(srgb[1])
    const g = Number(srgb[2])
    const b = Number(srgb[3])
    const a = srgb[4] === undefined ? 1 : Number(srgb[4])
    if ([r, g, b, a].every(Number.isFinite)) {
      return { r: clampUnit(r), g: clampUnit(g), b: clampUnit(b), a: clampUnit(a) }
    }
  }
  const parsed = parsePickerColor(trimmed)
  if (parsed) {
    const rgb = parsed.space === 'srgb' ? parsed.rgb : convertEncoded(parsed.rgb, 'display-p3', 'srgb')
    const alpha = parsed.alpha ?? 1
    if (rgb.every(Number.isFinite) && Number.isFinite(alpha)) {
      return { r: clampUnit(rgb[0]), g: clampUnit(rgb[1]), b: clampUnit(rgb[2]), a: clampUnit(alpha) }
    }
  }
  return undefined
}

function isDirectColorLiteral(raw: string): boolean {
  const trimmed = raw.trim()
  return HEX6_RE.test(trimmed) || HEX8_RE.test(trimmed) || SRGB_COLOR_RE.test(trimmed)
}

function exportScalarVariableData(
  value: string | number | boolean,
  expectedKind?: VariableKind,
): Record<string, unknown> | undefined {
  if (typeof value === 'boolean') return { type: 'BOOLEAN', resolvedType: 'BOOLEAN', value }
  if (typeof value === 'number') return { type: 'FLOAT', resolvedType: 'FLOAT', value }
  if (expectedKind === 'color' || (expectedKind === undefined && isDirectColorLiteral(value))) {
    const rgba = parseColorToRgba(value)
    if (rgba) return { type: 'COLOR', resolvedType: 'COLOR', value: rgba }
    if (expectedKind === 'color') return undefined
  }
  return { type: 'STRING', resolvedType: 'STRING', value }
}

function exportExpr(
  expr: Expr,
  depth = 0,
  expectedKind?: VariableKind,
): Record<string, unknown> | undefined {
  if (depth > MAX_EXPR_DEPTH) return undefined
  switch (expr.kind) {
    case 'literal':
      return exportScalarVariableData(expr.value, expectedKind)
    case 'variable':
      return { type: 'VARIABLE_ALIAS', value: { type: 'VARIABLE_ALIAS', id: expr.id } }
    case 'unary': {
      const fn = EXPR_OP_TO_FIGMA[expr.op]
      const arg = exportExpr(expr.arg, depth + 1)
      return fn && arg ? { type: 'EXPRESSION', value: { expressionFunction: fn, expressionArguments: [arg] } } : undefined
    }
    case 'binary': {
      const fn = EXPR_OP_TO_FIGMA[expr.op]
      const left = exportExpr(expr.left, depth + 1)
      const right = exportExpr(expr.right, depth + 1)
      return fn && left && right ? { type: 'EXPRESSION', value: { expressionFunction: fn, expressionArguments: [left, right] } } : undefined
    }
    case 'ternary': {
      const cond = exportExpr(expr.cond, depth + 1)
      const thenExpr = exportExpr(expr.thenExpr, depth + 1, expectedKind)
      const elseExpr = exportExpr(expr.elseExpr, depth + 1, expectedKind)
      return cond && thenExpr && elseExpr
        ? { type: 'EXPRESSION', value: { expressionFunction: 'TERNARY', expressionArguments: [cond, thenExpr, elseExpr] } }
        : undefined
    }
  }
}

function exportAction(
  action: PrototypeAction,
  depth = 0,
  ctx?: ReactionReadContext,
): Record<string, unknown> | undefined {
  if (depth > MAX_EXPR_DEPTH) return undefined
  if (action.kind !== 'media' && (action.mediaAction || action.mediaSkipByAmount !== undefined || action.mediaSkipToTime !== undefined)) {
    return undefined
  }
  switch (action.kind) {
    case 'back':
      return { type: 'BACK' }
    case 'close-overlay':
      return { type: 'CLOSE' }
    case 'open-link': {
      // Dynamic linkParam expressions have no Figma Plugin API URL representation;
      // fail closed (omit) instead of silently dropping linkParam on read-modify-write.
      if (action.linkParam !== undefined) return undefined
      const safeUrl = normalizeSafePrototypeUrl(action.url)
      if (!safeUrl) return undefined
      return {
        type: 'URL',
        url: safeUrl,
        ...(action.openInNewTab !== undefined ? { openInNewTab: action.openInNewTab } : {}),
      }
    }
    case 'navigate':
    case 'overlay':
    case 'swap-overlay':
    case 'swap-with':
    case 'change-to':
    case 'scroll-to': {
      if (!action.target) return undefined
      const transition = exportTransition(action, ctx)
      if (transition === undefined) return undefined
      const navigation = action.kind === 'navigate' ? 'NAVIGATE'
        : action.kind === 'overlay' ? 'OVERLAY'
        : action.kind === 'swap-with' ? 'SWAP_WITH'
        : action.kind === 'change-to' ? 'SWAP_STATE'
        : action.kind === 'scroll-to' ? 'SCROLL_TO'
        : 'SWAP'
      const base: Record<string, unknown> = {
        type: 'NODE',
        destinationId: action.target,
        navigation,
        transition,
        preserveScrollPosition: action.transitionPreserveScroll === true && action.transitionResetScrollPosition !== true,
      }
      if (action.transitionResetScrollPosition === true) base.resetScrollPosition = true
      if (action.transitionResetInteractiveComponents !== undefined) {
        base.resetInteractiveComponents = action.transitionResetInteractiveComponents
      }
      if (action.transitionResetVideoPosition !== undefined) {
        base.resetVideoPosition = action.transitionResetVideoPosition
      }
      if ((action.kind === 'overlay' || action.kind === 'swap-overlay') && action.overlayPosition?.origin === 'manual') {
        base.overlayRelativePosition = { x: action.overlayPosition.x ?? 0, y: action.overlayPosition.y ?? 0 }
      }
      if (action.kind === 'scroll-to' && action.scrollOffset) {
        base.overlayRelativePosition = { x: action.scrollOffset.x, y: action.scrollOffset.y }
      }
      return base
    }
    case 'set-variable': {
      if (isPrototypeVariableModeAction(action)) {
        // Container-scoped targetNodeId has no Figma Plugin API SET_VARIABLE_MODE
        // representation; fail closed instead of widening scope to global mode.
        if (!action.targetVariableSetId || !action.targetVariableModeId || action.targetNodeId !== undefined) return undefined
        return {
          type: 'SET_VARIABLE_MODE',
          variableCollectionId: action.targetVariableSetId,
          variableModeId: action.targetVariableModeId,
        }
      }
      const variableId = prototypeActionVariableTarget(action)
      if (!variableId) return undefined
      const expectedKind = ctx?.doc?.designSystem?.variables?.[variableId]?.kind
      const variableValue = action.expression
        ? exportExpr(action.expression, depth + 1, expectedKind)
        : action.value !== undefined
          ? exportScalarVariableData(action.value, expectedKind)
          : undefined
      if (!variableValue) return undefined
      return { type: 'SET_VARIABLE', variableId, variableValue }
    }
    case 'if': {
      if (!action.expression || !Array.isArray(action.thenActions)) return undefined
      const condition = exportExpr(action.expression, depth + 1)
      if (!condition) return undefined
      const thenMapped = action.thenActions.map(child => exportAction(child, depth + 1, ctx))
      if (!thenMapped.every(item => item !== undefined)) return undefined
      const blocks: Array<Record<string, unknown>> = [{ condition, actions: thenMapped }]
      if (action.elseIf?.length) {
        for (const branch of action.elseIf) {
          const branchCond = exportExpr(branch.condition, depth + 1)
          if (!branchCond || !Array.isArray(branch.actions)) return undefined
          const branchActions = branch.actions.map(child => exportAction(child, depth + 1, ctx))
          if (!branchActions.every(item => item !== undefined)) return undefined
          blocks.push({ condition: branchCond, actions: branchActions })
        }
      }
      if (action.elseActions?.length) {
        const elseMapped = action.elseActions.map(child => exportAction(child, depth + 1, ctx))
        if (!elseMapped.every(item => item !== undefined)) return undefined
        blocks.push({ actions: elseMapped })
      }
      return { type: 'CONDITIONAL', conditionalBlocks: blocks }
    }
    case 'media': {
      const figmaAction = action.mediaAction ? MEDIA_TO_FIGMA[action.mediaAction] : undefined
      if (!figmaAction) return undefined
      return {
        type: 'UPDATE_MEDIA_RUNTIME',
        destinationId: action.target ?? null,
        mediaAction: figmaAction,
        ...(action.mediaSkipByAmount !== undefined ? { amountToSkip: action.mediaSkipByAmount } : {}),
        ...(action.mediaSkipToTime !== undefined ? { newTimestamp: action.mediaSkipToTime } : {}),
      }
    }
    default:
      return undefined
  }
}

function normalizeReadContext(
  context?: DesignDocument | ReactionReadContext,
): ReactionReadContext | undefined {
  if (!context) return undefined
  if ('nodes' in context && 'pages' in context) return { doc: context }
  return context
}

/** Export whole representable interactions: changing the action list changes the reaction. */
export function readNavigationReactions(
  events: readonly Interaction[],
  context?: DesignDocument | ReactionReadContext,
) {
  const ctx = normalizeReadContext(context)
  const hydrated = ctx?.doc && ctx.nodeId && !ctx.hydrated
    ? hydratePrototypeExtendedKeys(ctx.doc, ctx.nodeId, events)
    : events
  return hydrated.flatMap(event => {
    if (event.condition || (!event.actions.length && !event.endActions?.length)) return []
    const trigger = triggerOf(event)
    if (!trigger) return []
    const actions = event.actions.map(action => exportAction(action, 0, ctx))
    if (!actions.every(action => action !== undefined)) return []
    let endActions: Array<Record<string, unknown>> | undefined
    if (event.endActions?.length) {
      if (event.trigger !== 'while-hovering' && event.trigger !== 'while-pressing') return []
      const mappedEnd = event.endActions.map(action => exportAction(action, 0, ctx))
      if (!mappedEnd.every(action => action !== undefined)) return []
      endActions = mappedEnd as Array<Record<string, unknown>>
    }
    return [{
      trigger,
      actions,
      ...(actions.length ? { action: actions[0] } : {}),
      ...(endActions?.length ? { endActions } : {}),
    }]
  })
}

export function readNodeNavigationReactions(doc: DesignDocument, nodeId: string) {
  return readNavigationReactions(effectivePrototypeInteractions(doc, nodeId), { doc, nodeId, hydrated: true })
}

function parsePointerDelayMs(trigger: Record<string, unknown>): { ok: true; delayMs?: number } | { ok: false } {
  if (trigger.delay === undefined) return { ok: true }
  if (typeof trigger.delay !== 'number' || !Number.isFinite(trigger.delay) || trigger.delay < 0 || trigger.delay > 1000) {
    return { ok: false }
  }
  return { ok: true, ...(trigger.delay > 0 ? { delayMs: Math.round(trigger.delay * 1000) } : {}) }
}

function parseTrigger(value: unknown): { trigger: Interaction['trigger']; delayMs?: number; mediaHitTimeMs?: number; key?: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const trigger = value as Record<string, unknown>
  switch (trigger.type) {
    case 'ON_CLICK': return { trigger: 'click' }
    case 'MOUSE_ENTER':
    case 'MOUSE_LEAVE':
    case 'MOUSE_DOWN':
    case 'MOUSE_UP':
    case 'ON_HOVER':
    case 'ON_PRESS': {
      const parsedDelay = parsePointerDelayMs(trigger)
      if (!parsedDelay.ok) return null
      const kind: Interaction['trigger'] =
        trigger.type === 'MOUSE_ENTER' ? 'hover'
        : trigger.type === 'MOUSE_LEAVE' ? 'leave'
        : trigger.type === 'MOUSE_DOWN' ? 'mouse-down'
        : trigger.type === 'MOUSE_UP' ? 'mouse-up'
        : trigger.type === 'ON_HOVER' ? 'while-hovering'
        : 'while-pressing'
      return parsedDelay.delayMs !== undefined
        ? { trigger: kind, delayMs: parsedDelay.delayMs }
        : { trigger: kind }
    }
    case 'ON_DRAG': return { trigger: 'drag' }
    case 'ON_KEY_DOWN': {
      const codes = trigger.keyCodes
      if (!Array.isArray(codes) || codes.length < 1 || codes.length > 5) return null
      const device = trigger.device
      if (device !== undefined && device !== 'KEYBOARD') {
        if (typeof device !== 'string' || codes.length !== 1) return null
        const button = codes[0]
        if (typeof button !== 'number' || !Number.isInteger(button) || button < 0 || button > 16) return null
        return { trigger: 'key', key: `Gamepad:${button}` }
      }
      const modifiers: PrototypeKeyModifier[] = []
      const seenMods = new Set<PrototypeKeyModifier>()
      let baseKey: string | undefined
      for (const code of codes) {
        if (typeof code !== 'number' || !Number.isInteger(code)) return null
        if (Object.hasOwn(CODE_TO_MODIFIER, code)) {
          const mod = CODE_TO_MODIFIER[code]
          if (seenMods.has(mod)) return null
          seenMods.add(mod)
          modifiers.push(mod)
          continue
        }
        const parsedBase = parseKeyCode(code)
        if (!parsedBase || baseKey !== undefined) return null
        baseKey = parsedBase
      }
      if (!baseKey) return null
      const composed = composePrototypeKey(modifiers, baseKey)
      return composed ? { trigger: 'key', key: composed } : null
    }
    case 'AFTER_TIMEOUT': {
      const timeout = typeof trigger.timeout === 'number' && Number.isFinite(trigger.timeout) && trigger.timeout >= 0 && trigger.timeout <= 1000
        ? trigger.timeout : null
      return timeout === null ? null : { trigger: 'after-delay', delayMs: Math.round(timeout * 1000) }
    }
    case 'ON_MEDIA_HIT': {
      const hitTime = typeof trigger.mediaHitTime === 'number' && Number.isFinite(trigger.mediaHitTime) && trigger.mediaHitTime >= 0 && trigger.mediaHitTime <= 1000
        ? trigger.mediaHitTime : null
      return hitTime === null ? null : { trigger: 'on-media-hit', mediaHitTimeMs: Math.round(hitTime * 1000) }
    }
    case 'ON_MEDIA_END': return { trigger: 'on-media-end' }
    default: return null
  }
}

function validId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > MAX_ID_LEN) {
    fail(`${label} must be a non-empty string`, 'invalid_value')
  }
  return value
}

function parseEasing(raw: unknown): { easing: PrototypeEasing; springPreset?: PrototypeAction['springPreset']; springParams?: SpringParams } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('Reaction transition easing is invalid', 'invalid_value')
  }
  const obj = raw as Record<string, unknown>
  const type = String(obj.type ?? '')
  if (Object.hasOwn(FIGMA_TO_EASING, type)) {
    const easing = FIGMA_TO_EASING[type]
    const preset = SPRING_PRESET_FOR_EASING[easing]
    return preset ? { easing, springPreset: preset, springParams: { ...SPRING_PRESETS[preset] } } : { easing }
  }
  if (type === 'CUSTOM_CUBIC_BEZIER') {
    const fn = obj.easingFunctionCubicBezier
    if (!fn || typeof fn !== 'object' || Array.isArray(fn)) {
      fail('CUSTOM_CUBIC_BEZIER requires easingFunctionCubicBezier', 'invalid_value')
    }
    const { x1, y1, x2, y2 } = fn as Record<string, unknown>
    if (
      typeof x1 !== 'number' || !Number.isFinite(x1) || x1 < 0 || x1 > 1 ||
      typeof x2 !== 'number' || !Number.isFinite(x2) || x2 < 0 || x2 > 1 ||
      typeof y1 !== 'number' || !Number.isFinite(y1) || Math.abs(y1) > 10 ||
      typeof y2 !== 'number' || !Number.isFinite(y2) || Math.abs(y2) > 10
    ) {
      fail('CUSTOM_CUBIC_BEZIER control points are out of range', 'invalid_value')
    }
    return { easing: `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})` }
  }
  if (type === 'CUSTOM_SPRING') {
    const fn = obj.easingFunctionSpring
    if (!fn || typeof fn !== 'object' || Array.isArray(fn)) {
      fail('CUSTOM_SPRING requires easingFunctionSpring', 'invalid_value')
    }
    const { mass, stiffness, damping } = fn as Record<string, unknown>
    if (
      typeof mass !== 'number' || !Number.isFinite(mass) || mass < 0.01 || mass > 100 ||
      typeof stiffness !== 'number' || !Number.isFinite(stiffness) || stiffness < 1 || stiffness > 10000 ||
      typeof damping !== 'number' || !Number.isFinite(damping) || damping < 0.1 || damping > 1000
    ) {
      fail('CUSTOM_SPRING physics parameters are out of range', 'invalid_value')
    }
    return { easing: 'custom-spring', springPreset: 'custom', springParams: { mass, stiffness, damping } }
  }
  fail('Reaction transition easing is not supported', 'unsupported_api')
}

function applyTransition(next: PrototypeAction, rawTransition: unknown, allowDirectional: boolean) {
  if (rawTransition === undefined) return
  if (rawTransition === null) {
    next.durationMs = 0
    next.transitionStyle = 'none'
    return
  }
  if (typeof rawTransition !== 'object' || Array.isArray(rawTransition)) {
    fail('Reaction transition must be an object or null', 'invalid_value')
  }
  const transition = rawTransition as Record<string, unknown>
  const duration = typeof transition.duration === 'number' && Number.isFinite(transition.duration) && transition.duration >= 0 && transition.duration <= MAX_DURATION_S
    ? transition.duration : null
  if (duration === null) fail('Reaction transition duration is invalid', 'invalid_value')
  const { easing, springPreset, springParams } = parseEasing(transition.easing)
  const type = String(transition.type ?? '')
  let style: PrototypeTransitionStyle | undefined
  let smartAnimate: boolean | undefined
  if (type === 'DISSOLVE') {
    style = 'dissolve'
  } else if (type === 'SMART_ANIMATE') {
    style = undefined
  } else if (['MOVE_IN', 'MOVE_OUT', 'PUSH', 'SLIDE_IN', 'SLIDE_OUT'].includes(type)) {
    if (!allowDirectional) fail('Directional transition is not supported for this navigation kind', 'unsupported_api')
    const dir = DIR_FROM_FIGMA[String(transition.direction ?? '')]
    if (!dir) fail('Reaction directional transition requires valid direction', 'invalid_value')
    const prefix = type === 'SLIDE_IN' ? 'slide'
      : type === 'SLIDE_OUT' ? 'slide-out'
      : type === 'MOVE_IN' ? 'move-in'
      : type === 'MOVE_OUT' ? 'move-out'
      : 'push'
    style = `${prefix}-${dir}` as PrototypeTransitionStyle
    if (transition.matchLayers !== undefined) {
      if (typeof transition.matchLayers !== 'boolean') fail('matchLayers must be a boolean', 'invalid_value')
      smartAnimate = transition.matchLayers
    }
  } else {
    fail('Reaction transition type is not supported', 'unsupported_api')
  }
  if (duration > 0) {
    next.durationMs = Math.round(duration * 1000)
    next.easingCurve = easing
    if (springPreset) next.springPreset = springPreset
    if (springParams) next.springParams = springParams
    if (style !== undefined) next.transitionStyle = style
    else delete next.transitionStyle
    if (smartAnimate !== undefined) next.transitionShouldSmartAnimate = smartAnimate
  } else {
    next.durationMs = 0
    next.transitionStyle = 'none'
  }
}

function formatColorChannel(channel: number): string {
  const rounded = Math.round(channel * 1e6) / 1e6
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

function rgbaToColor(value: Record<string, unknown>): string {
  const r = value.r, g = value.g, b = value.b
  const a = value.a === undefined ? 1 : value.a
  if (
    typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r > 1 ||
    typeof g !== 'number' || !Number.isFinite(g) || g < 0 || g > 1 ||
    typeof b !== 'number' || !Number.isFinite(b) || b < 0 || b > 1 ||
    typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > 1
  ) {
    fail('Color variable value must have finite r/g/b/a channels in 0..1', 'invalid_value')
  }
  const hex = (channel: number) => Math.round(channel * 255).toString(16).padStart(2, '0')
  return a >= 0.9999
    ? `#${hex(r)}${hex(g)}${hex(b)}`
    : `color(srgb ${formatColorChannel(r)} ${formatColorChannel(g)} ${formatColorChannel(b)} / ${formatColorChannel(a)})`
}

function normalizeColorString(raw: string): string {
  const trimmed = raw.trim()
  const hex8 = HEX8_RE.exec(trimmed)
  if (hex8) {
    const digits = hex8[1]
    return rgbaToColor({
      r: Number.parseInt(digits.slice(0, 2), 16) / 255,
      g: Number.parseInt(digits.slice(2, 4), 16) / 255,
      b: Number.parseInt(digits.slice(4, 6), 16) / 255,
      a: Number.parseInt(digits.slice(6, 8), 16) / 255,
    })
  }
  const hex4 = HEX4_RE.exec(trimmed)
  if (hex4) {
    const digits = hex4[1]
    return rgbaToColor({
      r: Number.parseInt(digits[0] + digits[0], 16) / 255,
      g: Number.parseInt(digits[1] + digits[1], 16) / 255,
      b: Number.parseInt(digits[2] + digits[2], 16) / 255,
      a: Number.parseInt(digits[3] + digits[3], 16) / 255,
    })
  }
  if (!validColor(trimmed, true)) fail('COLOR variableData string is invalid', 'invalid_value')
  return trimmed
}

function parseExprOrValue(raw: unknown, depth: number, budget: { nodes: number }): Expr {
  if (depth > MAX_EXPR_DEPTH || ++budget.nodes > MAX_EXPR_NODES) {
    fail('Reaction expression exceeds depth or node budget', 'plugin_limit')
  }
  if (typeof raw === 'boolean' || typeof raw === 'string') return { kind: 'literal', value: raw }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || Math.abs(raw) > 1e12) fail('Reaction numeric literal out of range', 'invalid_value')
    return { kind: 'literal', value: raw }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('Reaction variable value must be a scalar or VariableData object', 'invalid_value')
  }
  const obj = raw as Record<string, unknown>
  switch (obj.type) {
    case 'BOOLEAN':
      if (typeof obj.value !== 'boolean') fail('BOOLEAN variableData requires boolean value', 'invalid_value')
      return { kind: 'literal', value: obj.value }
    case 'FLOAT':
      if (typeof obj.value !== 'number' || !Number.isFinite(obj.value) || Math.abs(obj.value) > 1e12) {
        fail('FLOAT variableData requires finite numeric value', 'invalid_value')
      }
      return { kind: 'literal', value: obj.value }
    case 'STRING':
      if (typeof obj.value !== 'string') fail('STRING variableData requires string value', 'invalid_value')
      return { kind: 'literal', value: obj.value }
    case 'COLOR':
      if (typeof obj.value === 'string') return { kind: 'literal', value: normalizeColorString(obj.value) }
      if (obj.value && typeof obj.value === 'object' && !Array.isArray(obj.value)) {
        return { kind: 'literal', value: rgbaToColor(obj.value as Record<string, unknown>) }
      }
      fail('COLOR variableData value is invalid', 'invalid_value')
    case 'VARIABLE_ALIAS': {
      const alias = obj.value && typeof obj.value === 'object' && !Array.isArray(obj.value)
        ? (obj.value as Record<string, unknown>).id
        : obj.id
      return { kind: 'variable', id: validId(alias, 'variable alias id') }
    }
    case 'EXPRESSION': {
      const body = obj.value
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        fail('EXPRESSION variableData requires object value', 'invalid_value')
      }
      const { expressionFunction, expressionArguments } = body as Record<string, unknown>
      if (typeof expressionFunction !== 'string' || !Array.isArray(expressionArguments)) {
        fail('EXPRESSION requires expressionFunction and expressionArguments', 'invalid_value')
      }
      if (expressionFunction === 'TERNARY') {
        if (expressionArguments.length !== 3) fail('TERNARY expression requires 3 arguments', 'invalid_value')
        return {
          kind: 'ternary',
          cond: parseExprOrValue(expressionArguments[0], depth + 1, budget),
          thenExpr: parseExprOrValue(expressionArguments[1], depth + 1, budget),
          elseExpr: parseExprOrValue(expressionArguments[2], depth + 1, budget),
        }
      }
      if (Object.hasOwn(FIGMA_TO_UNARY_OP, expressionFunction)) {
        if (expressionArguments.length !== 1) fail(`${expressionFunction} expression requires 1 argument`, 'invalid_value')
        return {
          kind: 'unary',
          op: FIGMA_TO_UNARY_OP[expressionFunction],
          arg: parseExprOrValue(expressionArguments[0], depth + 1, budget),
        }
      }
      if (Object.hasOwn(FIGMA_TO_BINARY_OP, expressionFunction)) {
        if (expressionArguments.length !== 2) fail(`${expressionFunction} expression requires 2 arguments`, 'invalid_value')
        return {
          kind: 'binary',
          op: FIGMA_TO_BINARY_OP[expressionFunction],
          left: parseExprOrValue(expressionArguments[0], depth + 1, budget),
          right: parseExprOrValue(expressionArguments[1], depth + 1, budget),
        }
      }
      fail(`Unsupported expression function: ${expressionFunction}`, 'unsupported_api')
    }
    default:
      fail('Unsupported VariableData type', 'unsupported_api')
  }
}

function parseOffset(raw: unknown, label: string): { x: number; y: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${label} must be an object`, 'invalid_value')
  const { x, y } = raw as Record<string, unknown>
  if (
    typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > MAX_OFFSET ||
    typeof y !== 'number' || !Number.isFinite(y) || Math.abs(y) > MAX_OFFSET
  ) {
    fail(`${label} coordinates are out of range`, 'invalid_value')
  }
  return { x, y }
}

function parseAction(item: unknown, depth: number, exprBudget: { nodes: number }): PrototypeAction {
  if (depth > MAX_EXPR_DEPTH) fail('Reaction action nesting exceeds limit', 'plugin_limit')
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    fail('Reaction action must be an object', 'invalid_value')
  }
  const action = item as Record<string, unknown>
  switch (action.type) {
    case 'BACK':
      return { kind: 'back' }
    case 'CLOSE':
      return { kind: 'close-overlay' }
    case 'URL': {
      const safe = normalizeSafePrototypeUrl(typeof action.url === 'string' ? action.url : undefined)
      if (!safe) fail('URL reaction requires a safe http, https, or mailto URL', 'invalid_value')
      const next: PrototypeAction = { kind: 'open-link', url: safe }
      if (typeof action.openInNewTab === 'boolean') next.openInNewTab = action.openInNewTab
      return next
    }
    case 'NODE': {
      const destinationId = validId(action.destinationId, 'destinationId')
      const navigation = String(action.navigation ?? '')
      let kind: PrototypeAction['kind']
      if (navigation === 'NAVIGATE') kind = 'navigate'
      else if (navigation === 'OVERLAY') kind = 'overlay'
      else if (navigation === 'SWAP' || navigation === 'SWAP_OVERLAY') kind = 'swap-overlay'
      else if (navigation === 'SWAP_WITH') kind = 'swap-with'
      else if (navigation === 'SWAP_STATE' || navigation === 'CHANGE_TO') kind = 'change-to'
      else if (navigation === 'SCROLL_TO') kind = 'scroll-to'
      else fail('Reaction NODE navigation kind is not supported', 'unsupported_api')

      const next: PrototypeAction = { kind, target: destinationId }
      applyTransition(next, action.transition, kind !== 'change-to' && kind !== 'scroll-to')
      if (action.preserveScrollPosition === true) {
        next.transitionPreserveScroll = true
        next.transitionResetScrollPosition = false
      }
      if (action.resetScrollPosition === true) {
        next.transitionResetScrollPosition = true
        next.transitionPreserveScroll = false
      }
      if (typeof action.resetInteractiveComponents === 'boolean') {
        next.transitionResetInteractiveComponents = action.resetInteractiveComponents
      }
      if (typeof action.resetVideoPosition === 'boolean') {
        next.transitionResetVideoPosition = action.resetVideoPosition
      }
      if ((kind === 'overlay' || kind === 'swap-overlay') && action.overlayRelativePosition !== undefined) {
        const offset = parseOffset(action.overlayRelativePosition, 'overlayRelativePosition')
        next.overlayPosition = { origin: 'manual', x: offset.x, y: offset.y, padding: 0, background: true }
      }
      if (kind === 'scroll-to') {
        const rawOffset = action.scrollOffset ?? action.overlayRelativePosition
        if (rawOffset !== undefined) next.scrollOffset = parseOffset(rawOffset, 'scrollOffset')
      }
      return next
    }
    case 'SET_VARIABLE': {
      const variableId = validId(action.variableId, 'variableId')
      if (action.variableValue === undefined) fail('SET_VARIABLE requires variableValue', 'invalid_value')
      const parsed = parseExprOrValue(action.variableValue, depth + 1, exprBudget)
      if (parsed.kind === 'literal') {
        return { kind: 'set-variable', target: variableId, value: parsed.value }
      }
      return { kind: 'set-variable', target: variableId, expression: parsed }
    }
    case 'SET_VARIABLE_MODE': {
      const collectionId = validId(action.variableCollectionId, 'variableCollectionId')
      const modeId = validId(action.variableModeId, 'variableModeId')
      return { kind: 'set-variable', targetVariableSetId: collectionId, targetVariableModeId: modeId }
    }
    case 'CONDITIONAL': {
      const blocks = action.conditionalBlocks
      if (!Array.isArray(blocks) || blocks.length < 1) {
        fail('CONDITIONAL requires at least one conditional block', 'invalid_value')
      }
      if (blocks.length > 34) {
        fail('CONDITIONAL blocks exceed limit', 'plugin_limit')
      }
      const first = blocks[0]
      if (!first || typeof first !== 'object' || Array.isArray(first)) {
        fail('Conditional block must be an object', 'invalid_value')
      }
      const firstBlock = first as Record<string, unknown>
      if (firstBlock.condition === undefined || firstBlock.condition === null) {
        fail('First conditional block requires a condition', 'invalid_value')
      }
      if (!Array.isArray(firstBlock.actions) || firstBlock.actions.length > MAX_ACTIONS) {
        fail('Conditional block actions are invalid', 'invalid_value')
      }
      const expression = parseExprOrValue(firstBlock.condition, depth + 1, exprBudget)
      const thenActions = firstBlock.actions.map(child => parseAction(child, depth + 1, exprBudget))
      const elseIf: ConditionalBranch[] = []
      let elseActions: PrototypeAction[] = []
      for (let index = 1; index < blocks.length; index++) {
        const rawBlock = blocks[index]
        if (!rawBlock || typeof rawBlock !== 'object' || Array.isArray(rawBlock)) {
          fail('Conditional block must be an object', 'invalid_value')
        }
        const block = rawBlock as Record<string, unknown>
        if (!Array.isArray(block.actions) || block.actions.length > MAX_ACTIONS) {
          fail('Conditional block actions are invalid', 'invalid_value')
        }
        const mappedActions = block.actions.map(child => parseAction(child, depth + 1, exprBudget))
        if (block.condition === undefined || block.condition === null) {
          if (index !== blocks.length - 1) {
            fail('Unconditional else block must be the last conditional block', 'invalid_value')
          }
          elseActions = mappedActions
        } else {
          if (elseIf.length >= 32) {
            fail('CONDITIONAL else-if branches exceed limit', 'plugin_limit')
          }
          elseIf.push({
            condition: parseExprOrValue(block.condition, depth + 1, exprBudget),
            actions: mappedActions,
          })
        }
      }
      return {
        kind: 'if',
        expression,
        thenActions,
        ...(elseIf.length ? { elseIf } : {}),
        elseActions,
      }
    }
    case 'UPDATE_MEDIA_RUNTIME': {
      const mediaKey = String(action.mediaAction ?? '')
      if (!Object.hasOwn(FIGMA_TO_MEDIA, mediaKey)) {
        fail('UPDATE_MEDIA_RUNTIME mediaAction is not supported', 'unsupported_api')
      }
      const next: PrototypeAction = { kind: 'media', mediaAction: FIGMA_TO_MEDIA[mediaKey] }
      if (action.destinationId !== undefined && action.destinationId !== null) {
        next.target = validId(action.destinationId, 'destinationId')
      }
      if (action.amountToSkip !== undefined) {
        if (typeof action.amountToSkip !== 'number' || !Number.isFinite(action.amountToSkip) || action.amountToSkip < 0 || action.amountToSkip > MAX_MEDIA_TIME_S) {
          fail('UPDATE_MEDIA_RUNTIME amountToSkip is invalid', 'invalid_value')
        }
        next.mediaSkipByAmount = action.amountToSkip
      }
      if (action.newTimestamp !== undefined) {
        if (typeof action.newTimestamp !== 'number' || !Number.isFinite(action.newTimestamp) || action.newTimestamp < 0 || action.newTimestamp > MAX_MEDIA_TIME_S) {
          fail('UPDATE_MEDIA_RUNTIME newTimestamp is invalid', 'invalid_value')
        }
        next.mediaSkipToTime = action.newTimestamp
      }
      return next
    }
    default:
      fail('Reaction action type is not supported', 'unsupported_api')
  }
}

/** Parse Figma Reaction arrays into local prototype interactions with strict
 * fail-closed validation on unsupported actions, transitions, or bounds. */
export function writeNavigationReactions(value: unknown): Interaction[] {
  if (!Array.isArray(value)) fail('Reactions must be an array', 'invalid_value')
  if (value.length > MAX_REACTIONS) fail('Reactions are limited to 32 entries', 'plugin_limit')
  const events: Interaction[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('Reaction must be an object', 'invalid_value')
    }
    const reaction = raw as Record<string, unknown>
    const parsed = parseTrigger(reaction.trigger)
    if (!parsed) fail('Reaction trigger is not supported', 'unsupported_api')
    const rawActions = Array.isArray(reaction.actions) ? reaction.actions : reaction.action ? [reaction.action] : []
    if (rawActions.length > MAX_ACTIONS) fail('Reaction actions are limited to 16 entries', 'plugin_limit')
    const exprBudget = { nodes: 0 }
    const actions = rawActions.map(item => parseAction(item, 0, exprBudget))
    let endActions: PrototypeAction[] | undefined
    if (reaction.endActions !== undefined) {
      if (parsed.trigger !== 'while-hovering' && parsed.trigger !== 'while-pressing') {
        fail('Reaction endActions are only supported on ON_HOVER and ON_PRESS triggers', 'invalid_value')
      }
      if (!Array.isArray(reaction.endActions) || reaction.endActions.length > MAX_ACTIONS) {
        fail('Reaction endActions are invalid', 'invalid_value')
      }
      endActions = reaction.endActions.map(item => parseAction(item, 0, exprBudget))
    }
    if (!actions.length && !endActions?.length) fail('Reaction needs at least one action', 'invalid_value')
    const event: Interaction = { trigger: parsed.trigger, actions }
    if (endActions?.length) event.endActions = endActions
    if (parsed.delayMs !== undefined) event.delayMs = parsed.delayMs
    if (parsed.mediaHitTimeMs !== undefined) event.mediaHitTimeMs = parsed.mediaHitTimeMs
    if (parsed.key !== undefined) event.key = parsed.key
    events.push(event)
  }
  return events
}

function hasTransitionStyle(list?: readonly PrototypeAction[]): boolean {
  return !!list?.some(action =>
    action.transitionStyle !== undefined ||
    hasTransitionStyle(action.thenActions) ||
    action.elseIf?.some(branch => hasTransitionStyle(branch.actions)) ||
    hasTransitionStyle(action.elseActions),
  )
}

const NODE_TARGETED_REACTION_KINDS = new Set([
  'navigate', 'overlay', 'swap-overlay', 'swap-with', 'change-to', 'scroll-to', 'set-visibility', 'media',
])
const SAME_PAGE_TARGET_KINDS = new Set([
  'navigate', 'overlay', 'swap-overlay', 'swap-with', 'scroll-to', 'set-visibility', 'media',
])

/** Parse plugin reactions payload, converting validation failures to `PluginApiError`. */
export function parsePluginReactions(raw: unknown): Interaction[] {
  try {
    return writeNavigationReactions(raw)
  } catch (error) {
    const rawCode = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    const code = typeof rawCode === 'string' ? rawCode : 'invalid_value'
    throw new PluginApiError(code, error instanceof Error ? error.message : String(error))
  }
}

/** Fail-closed host guard for `setReactions`: enforces host existence, non-volatile
 * node identity (rejecting `instanceOrigin`), effective/ancestor lock, protected/read-only
 * library page boundaries on both host and targets, and unified `not_found` target checks
 * across all node-targeted action kinds (including nested `CONDITIONAL` blocks). */
export function validateSetReactionsTarget(
  doc: DesignDocument,
  nodeId: string,
  events: readonly Interaction[],
  allowLockedIds?: ReadonlySet<string>,
): void {
  const hostNode = doc.nodes[nodeId]
  if (!hostNode) throw new PluginApiError('not_found', 'Node does not exist')
  if (hostNode.instanceOrigin) {
    throw new PluginApiError('instance_structure', 'Cannot set reactions directly on generated instance internals')
  }
  const parents = allParents(doc)
  let current: string | undefined = nodeId
  const seen = new Set<string>()
  while (current && doc.nodes[current]) {
    if (seen.has(current)) throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
    seen.add(current)
    if (doc.nodes[current].locked && !allowLockedIds?.has(current)) {
      throw new PluginApiError('locked_node', `Node ${current} is locked`)
    }
    current = parents.get(current)
  }
  const protectedScope = createProtectedNodeScope(doc, parents)
  const hostProtected = protectedNodeReason(doc, nodeId, protectedScope)
  if (hostProtected === 'library' || hostProtected === 'page') {
    throw new PluginApiError('protected_page', 'Cannot set reactions on a protected or read-only library layer')
  }
  const pageIds = new Set(doc.pages.map(page => page.id))
  const pageIdForNode = (id: string): string | undefined => {
    let cur: string | undefined = id
    const visited = new Set<string>()
    while (cur && doc.nodes[cur]) {
      if (visited.has(cur)) throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      visited.add(cur)
      cur = parents.get(cur)
    }
    return cur && pageIds.has(cur) ? cur : undefined
  }
  const hostPageId = pageIdForNode(nodeId)
  const variables = doc.designSystem?.variables
  const collections = doc.designSystem?.collections
  const validateVariableExists = (variableId: string | undefined, label: string) => {
    if (!variableId || !variables || !Object.hasOwn(variables, variableId)) {
      throw new PluginApiError('not_found', `${label} does not exist`)
    }
  }
  const validateExprVariables = (expr: Expr | undefined) => {
    if (!expr) return
    for (const ref of expressionVariables(expr)) {
      validateVariableExists(ref.id, 'Reaction expression variable')
    }
  }
  const validateTargetNode = (targetId: string, requireSamePage: boolean) => {
    const targetNode = doc.nodes[targetId]
    if (!targetNode) {
      throw new PluginApiError('not_found', 'Reaction destination node does not exist')
    }
    const targetProtected = protectedNodeReason(doc, targetId, protectedScope)
    if (targetProtected === 'library' || targetProtected === 'page') {
      throw new PluginApiError('protected_page', 'Reaction destination cannot target a protected or read-only library layer')
    }
    if (targetNode.instanceOrigin) {
      throw new PluginApiError('instance_structure', 'Reaction destination cannot target generated instance internals')
    }
    if (requireSamePage) {
      const targetPageId = pageIdForNode(targetId)
      if (!hostPageId || targetPageId !== hostPageId) {
        throw new PluginApiError('invalid_value', 'Reaction destination must be on the same page as the host node')
      }
    }
  }
  const validateActions = (actions: readonly PrototypeAction[], depth = 0) => {
    if (depth > MAX_EXPR_DEPTH) return
    for (const action of actions) {
      if (action.transitionDurationVar) {
        validateVariableExists(action.transitionDurationVar, 'Reaction transition duration variable')
      }
      if (action.transitionEasingVar) {
        validateVariableExists(action.transitionEasingVar, 'Reaction transition easing variable')
      }
      if (action.kind === 'if') {
        validateExprVariables(action.expression)
        if (action.thenActions) validateActions(action.thenActions, depth + 1)
        if (action.elseIf) {
          for (const branch of action.elseIf) {
            validateExprVariables(branch.condition)
            validateActions(branch.actions, depth + 1)
          }
        }
        if (action.elseActions) validateActions(action.elseActions, depth + 1)
        continue
      }
      if (action.kind === 'open-link') {
        validateExprVariables(action.linkParam)
        continue
      }
      if (action.kind === 'set-variable') {
        if (isPrototypeVariableModeAction(action)) {
          const collectionId = action.targetVariableSetId
          const modeId = action.targetVariableModeId
          const collection = collectionId && collections && Object.hasOwn(collections, collectionId)
            ? collections[collectionId]
            : undefined
          if (!collection) {
            throw new PluginApiError('not_found', 'Reaction variable collection does not exist')
          }
          if (!modeId || !collection.modes.includes(modeId)) {
            throw new PluginApiError('not_found', 'Reaction variable mode does not exist in collection')
          }
          if (action.targetNodeId) validateTargetNode(action.targetNodeId, true)
          continue
        }
        const variableId = prototypeActionVariableTarget(action)
        validateVariableExists(variableId, 'Reaction variable')
        validateExprVariables(action.expression)
        continue
      }
      if (NODE_TARGETED_REACTION_KINDS.has(action.kind) && action.target) {
        validateTargetNode(action.target, SAME_PAGE_TARGET_KINDS.has(action.kind))
      }
    }
  }
  for (const event of events) {
    if (event.condition?.variable) {
      validateVariableExists(event.condition.variable, 'Reaction condition variable')
    }
    validateActions(event.actions)
    if (event.endActions) validateActions(event.endActions)
    try {
      validateLogicActions(doc, event.actions)
      if (event.endActions) validateLogicActions(doc, event.endActions)
    } catch (err) {
      throw new PluginApiError('invalid_value', err instanceof Error ? err.message : 'Invalid reaction logic')
    }
  }
}

/** Apply parsed plugin reactions to `draft.prototype.interactions[nodeId]`,
 * persisting extended keyboard shortcuts in `prototypeExtendedKeys` with
 * Rust-valid kernel fallbacks and promoting `draft.schemaVersion` as needed. */
export function applyNodeNavigationReactions(
  draft: DesignDocument,
  nodeId: string,
  events: readonly Interaction[],
): void {
  clearAllPrototypeExtendedKeys(draft, nodeId)
  const hostNode = draft.nodes[nodeId]
  const hasRootOverride = !!(
    hostNode?.instance &&
    !hostNode.instanceOrigin &&
    hostNode.instance.overrides.$root &&
    Object.hasOwn(hostNode.instance.overrides.$root, 'prototypeInteractions')
  )
  if (!events.length) {
    if (draft.prototype) delete draft.prototype.interactions[nodeId]
    if (hasRootOverride && hostNode?.instance) {
      const overrides = { ...hostNode.instance.overrides }
      overrides.$root = { ...overrides.$root, prototypeInteractions: [] }
      hostNode.instance = { ...hostNode.instance, overrides }
    }
    return
  }
  const copied = events.map(event => cloneValue(event))
  if (hasRootOverride && hostNode?.instance) {
    const overrides = { ...hostNode.instance.overrides }
    overrides.$root = { ...overrides.$root, prototypeInteractions: copied }
    hostNode.instance = { ...hostNode.instance, overrides }
    if (draft.prototype) delete draft.prototype.interactions[nodeId]
  } else {
    draft.prototype ??= { interactions: {} }
    draft.prototype.interactions[nodeId] = copied
  }
  copied.forEach((event, index) => {
    if (event.trigger === 'key' && event.key) {
      writePrototypeInteractionKey(draft, nodeId, index, event.key, event)
    }
  })
  if (draft.schemaVersion < 4) draft.schemaVersion = 4
  const probeDoc = { ...draft, prototype: { ...(draft.prototype ?? { interactions: {} }), interactions: { [nodeId]: copied } } }
  if (prototypeNeedsSchema12(probeDoc) && draft.schemaVersion < 12) draft.schemaVersion = 12
  if (hasExtendedPrototypeTriggers(probeDoc) && draft.schemaVersion < PROTOTYPE_TRIGGER_SCHEMA) {
    draft.schemaVersion = PROTOTYPE_TRIGGER_SCHEMA
  }
  for (const event of copied) {
    if ((hasLogic(event.actions) || (event.endActions && hasLogic(event.endActions))) && draft.schemaVersion < 15) {
      draft.schemaVersion = 15
    }
    if ((hasTransitionStyle(event.actions) || hasTransitionStyle(event.endActions)) && draft.schemaVersion < 20) {
      draft.schemaVersion = 20
    }
    if (prototypeInteractionNeedsSchema38(event) && draft.schemaVersion < 38) {
      draft.schemaVersion = 38
    }
  }
}
