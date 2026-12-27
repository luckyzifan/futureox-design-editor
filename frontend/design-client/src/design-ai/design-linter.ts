/**
 * Pure deterministic offline Craft & Accessibility Linter for `DesignDocument`.
 *
 * Runs locally in zero LLM tokens to catch objective design quality defects
 * (WCAG 2.1 contrast failures, sub-12px text, cramped hit targets, off-grid
 * auto-layout spacing, unbound color tokens, and AI-slop clichés) and produce
 * structured findings plus 0..10 rubric scores that can seed the Design Jury.
 */

import { effectiveNodeVariableModes, variableValue, type DesignSystem } from '../design-system'
import { pageDivider, protectedPageIds } from '../fig-document'
import type { DesignDocument, DesignNode, Paint } from '../model'
import type { ColorSettings } from '../color'
import { convertEncoded } from '../color-field'
import { readSketchNodeBinding } from '../sketch-node-bindings'

export type LintSeverity = 'P0' | 'P1' | 'P2'

export type LintRuleId =
  | 'wcag-contrast'
  | 'min-font-size'
  | 'hit-target-size'
  | 'layout-rhythm'
  | 'unbound-color-token'
  | 'anti-ai-slop-palette'
  | 'anti-ai-slop-copy'
  | 'anti-ai-slop-emoji'

export interface DesignLintFinding {
  readonly rule: LintRuleId
  readonly severity: LintSeverity
  readonly nodeId: string
  readonly nodeName: string
  readonly message: string
  readonly suggestion: string
}

export interface DesignLintReport {
  readonly scannedNodes: number
  readonly maxScannedNodes: number
  readonly score: number
  readonly counts: { readonly p0: number; readonly p1: number; readonly p2: number }
  readonly byAxis: {
    readonly accessibility: number
    readonly brand: number
    readonly critic: number
    readonly copy: number
  }
  readonly findings: readonly DesignLintFinding[]
  readonly truncated: boolean
  readonly truncatedReason?: 'findings' | 'nodes' | 'time'
}

export interface LintDesignOptions {
  readonly pageId?: string
  readonly nodeIds?: readonly string[]
  readonly maxFindings?: number
  readonly rules?: readonly LintRuleId[]
  readonly contrast?: 'AA' | 'AAA'
  /** Bounded node scan budget (caller may narrow downward only; clamped to host ceiling). */
  readonly maxScannedNodes?: number
  /** Optional wall-clock scan time budget in ms (clamped to host ceiling). */
  readonly maxDurationMs?: number
}

export const MAX_LINT_FINDINGS = 200
export const DEFAULT_MAX_SCANNED_NODES = 2_000
export const MAX_SCANNED_NODES_CEILING = 5_000
export const DEFAULT_MAX_LINT_DURATION_MS = 250
export const MAX_LINT_DURATION_MS_CEILING = 1_000

interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
  /** Exact CIE Y of the authored space when channels are opaque. */
  readonly y?: number
}

const DEFAULT_CANVAS_BG: Rgba = { r: 245, g: 245, b: 245, a: 1 }

const INTERACTIVE_NAME_RE = /\b(btn|button|cta|input|field|tab|chip|switch|toggle|checkbox|radio|select)\b|按钮|输入框|开关|选项卡/i
const PLACEHOLDER_COPY_RE = /\b(lorem\s+ipsum|dolor\s+sit\s+amet|acme\s+corp|john\s+doe|foo\s+bar)\b/i
const SLOP_INDIGO_HEXES = new Set(['#6366f1', '#4f46e5', '#818cf8'])
const SLOP_PURPLE_HEXES = new Set(['#a855f7', '#9333ea', '#8b5cf6', '#7c3aed', '#ec4899', '#06b6d4'])
const EMOJI_RE = /\p{Extended_Pictographic}/gu

function transferToLinear(c: number): number {
  const abs = Math.abs(c)
  const linear = abs <= 0.04045 ? abs / 12.92 : ((abs + 0.055) / 1.055) ** 2.4
  return c < 0 ? -linear : linear
}

function linearToSrgb(c: number): number {
  const abs = Math.abs(c)
  const encoded = abs <= 0.0031308 ? 12.92 * abs : 1.055 * (abs ** (1 / 2.4)) - 0.055
  return c < 0 ? -encoded : encoded
}

function parseColorChannel(token: string): number {
  return token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token)
}

const COLOR_FN_RE =
  /^color\(\s*(srgb|srgb-linear|display-p3|display-p3-linear)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?)(?:\s*\/\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?))?\s*\)$/

/**
 * Parse CSS hex, `rgb()/rgba()`, or CSS Color 4 `color(srgb|srgb-linear|display-p3|display-p3-linear ...)`
 * into unclamped sRGB-scaled `{ r, g, b, a }` where `[0, 255]` spans sRGB gamut and wide-gamut
 * Display P3 colors retain distinct out-of-gamut coordinates for accurate color matching.
 */
export function parseCssColorUnclamped(raw: string | undefined): Rgba | null {
  if (!raw || typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16)
      const g = Number.parseInt(hex[1] + hex[1], 16)
      const b = Number.parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1
      if ([r, g, b, a].some(Number.isNaN)) return null
      return { r, g, b, a }
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16)
      const g = Number.parseInt(hex.slice(2, 4), 16)
      const b = Number.parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
      if ([r, g, b, a].some(Number.isNaN)) return null
      return { r, g, b, a }
    }
    return null
  }
  const colorMatch = COLOR_FN_RE.exec(s)
  if (colorMatch) {
    const space = colorMatch[1]
    const c1 = parseColorChannel(colorMatch[2])
    const c2 = parseColorChannel(colorMatch[3])
    const c3 = parseColorChannel(colorMatch[4])
    const a = colorMatch[5] === undefined ? 1 : parseColorChannel(colorMatch[5])
    if (![c1, c2, c3, a].every(Number.isFinite)) return null
    const clampedA = Math.max(0, Math.min(1, a))
    const opaque = clampedA >= 1
    const srgbY = (r: number, g: number, b: number) =>
      0.2126390058715104 * transferToLinear(r) +
      0.715168678767756 * transferToLinear(g) +
      0.0721923153607337 * transferToLinear(b)
    const p3Y = (r: number, g: number, b: number) =>
      0.2289745640697488 * transferToLinear(r) +
      0.6917385218365064 * transferToLinear(g) +
      0.079286914093745 * transferToLinear(b)
    if (space === 'srgb') {
      return { r: c1 * 255, g: c2 * 255, b: c3 * 255, a: clampedA, ...(opaque ? { y: srgbY(c1, c2, c3) } : {}) }
    }
    if (space === 'srgb-linear') {
      return {
        r: linearToSrgb(c1) * 255,
        g: linearToSrgb(c2) * 255,
        b: linearToSrgb(c3) * 255,
        a: clampedA,
        ...(opaque ? { y: 0.2126390058715104 * c1 + 0.715168678767756 * c2 + 0.0721923153607337 * c3 } : {}),
      }
    }
    const lr = space === 'display-p3' ? transferToLinear(c1) : c1
    const lg = space === 'display-p3' ? transferToLinear(c2) : c2
    const lb = space === 'display-p3' ? transferToLinear(c3) : c3
    // Exact CSS Color 4 linear Display P3 -> linear sRGB matrix (D65).
    const sr = 1.2249401762805586 * lr - 0.2249401762805588 * lg
    const sg = -0.0420569547096883 * lr + 1.0420569547096881 * lg
    const sb = -0.0196375545903344 * lr - 0.0786360455506324 * lg + 1.0982736001409668 * lb
    return {
      r: linearToSrgb(sr) * 255,
      g: linearToSrgb(sg) * 255,
      b: linearToSrgb(sb) * 255,
      a: clampedA,
      // Display P3 red is Y=0.22897; clamping through sRGB would report 0.2126.
      ...(opaque
        ? {
            y: space === 'display-p3'
              ? p3Y(c1, c2, c3)
              : 0.2289745640697488 * c1 + 0.6917385218365064 * c2 + 0.079286914093745 * c3,
          }
        : {}),
    }
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s)
  if (!m) return null
  const r = Math.max(0, Math.min(255, Number(m[1])))
  const g = Math.max(0, Math.min(255, Number(m[2])))
  const b = Math.max(0, Math.min(255, Number(m[3])))
  let a = 1
  if (m[4] !== undefined) {
    a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
  }
  if (![r, g, b, a].every(Number.isFinite)) return null
  return { r, g, b, a: Math.max(0, Math.min(1, a)) }
}

/** Parse CSS hex (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`), `rgb()/rgba()`, or `color(srgb|display-p3 ...)`. */
export function parseCssColor(raw: string | undefined): Rgba | null {
  const parsed = parseCssColorUnclamped(raw)
  if (!parsed) return null
  return {
    r: Math.max(0, Math.min(255, parsed.r)),
    g: Math.max(0, Math.min(255, parsed.g)),
    b: Math.max(0, Math.min(255, parsed.b)),
    a: parsed.a,
    ...(parsed.y !== undefined ? { y: parsed.y } : {}),
  }
}

type ContrastCompositing = 'legacy-srgb' | 'linear-srgb' | 'encoded-p3'

/** Match the local CPU renderer's supported SDR working spaces. Untagged
 * managed colors use the document's primaries; other profiles retain the
 * pre-existing conservative linter behavior until their conversion is supported. */
function contrastCompositing(settings: ColorSettings | undefined): ContrastCompositing {
  if (!settings || !['srgb', 'srgb-linear', 'display-p3', 'display-p3-linear'].includes(settings.documentSpace))
    return 'legacy-srgb'
  return settings.compositingSpace === 'display-p3' ? 'encoded-p3' : 'linear-srgb'
}

function parseContrastColor(raw: string | undefined, settings: ColorSettings | undefined): Rgba | null {
  if (contrastCompositing(settings) === 'legacy-srgb') return parseCssColor(raw)
  if (raw?.trim().startsWith('#') && settings && settings.documentSpace !== 'srgb') {
    const hex = parseCssColorUnclamped(raw)
    if (!hex) return null
    return parseCssColorUnclamped(`color(${settings.documentSpace} ${hex.r / 255} ${hex.g / 255} ${hex.b / 255} / ${hex.a})`)
  }
  // Preserve extended coordinates until the final working-space blend.
  return parseCssColorUnclamped(raw)
}

function compositeOver(fg: Rgba, bg: Rgba, mode: ContrastCompositing = 'legacy-srgb'): Rgba {
  const a = Math.max(0, Math.min(1, fg.a))
  if (a === 1) return { ...fg, a }
  if (a === 0) return { ...bg, a: 1 }
  if (mode === 'legacy-srgb') return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
  const f: [number, number, number] = [fg.r / 255, fg.g / 255, fg.b / 255]
  const b: [number, number, number] = [bg.r / 255, bg.g / 255, bg.b / 255]
  const mix = (left: readonly number[], right: readonly number[]) =>
    [left[0] * a + right[0] * (1 - a), left[1] * a + right[1] * (1 - a), left[2] * a + right[2] * (1 - a)] as [number, number, number]
  if (mode === 'encoded-p3') {
    const p3 = mix(convertEncoded(f, 'srgb', 'display-p3'), convertEncoded(b, 'srgb', 'display-p3'))
    const [r, g, blue] = convertEncoded(p3, 'display-p3', 'srgb')
    const y = .2289745640697488 * transferToLinear(p3[0]) + .6917385218365064 * transferToLinear(p3[1]) + .079286914093745 * transferToLinear(p3[2])
    return { r: r * 255, g: g * 255, b: blue * 255, a: 1, y }
  }
  const [r, g, blue] = mix(f.map(transferToLinear), b.map(transferToLinear))
  const y = .2126390058715104 * r + .715168678767756 * g + .0721923153607337 * blue
  return { r: linearToSrgb(r) * 255, g: linearToSrgb(g) * 255, b: linearToSrgb(blue) * 255, a: 1, y }
}

function linearizeChannel(channel8: number): number {
  const s = Math.max(0, Math.min(1, channel8 / 255))
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.1 relative luminance in `[0, 1]`. */
export function relativeLuminance(rgb: { r: number; g: number; b: number }): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  )
}

function luminanceOf(color: Rgba): number {
  return color.y !== undefined ? Math.max(0, color.y) : relativeLuminance(color)
}

/** WCAG 2.1 contrast ratio in `[1, 21]`. */
export function wcagContrastRatio(fg: Rgba, bg: Rgba, mode: ContrastCompositing = 'legacy-srgb'): number {
  const opaqueBg = bg.a < 1 ? compositeOver(bg, DEFAULT_CANVAS_BG, mode) : bg
  const effectiveFg = fg.a < 1 ? compositeOver(fg, opaqueBg, mode) : fg
  const l1 = luminanceOf(effectiveFg)
  const l2 = luminanceOf(opaqueBg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function normalizeHex6(raw: string | undefined): string | null {
  const parsed = parseCssColor(raw)
  if (!parsed) return null
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0')
  return `#${hex(parsed.r)}${hex(parsed.g)}${hex(parsed.b)}`
}

function safeVariableValue(
  system: DesignSystem | undefined,
  id: string | undefined,
  modes: Record<string, string>,
): string | number | boolean | undefined {
  if (!system || !id) return undefined
  try {
    return variableValue(system, id, modes)
  } catch {
    return undefined
  }
}

function resolveBoundString(
  system: DesignSystem | undefined,
  modes: Record<string, string>,
  ...ids: (string | undefined)[]
): string | undefined {
  for (const id of ids) {
    const value = safeVariableValue(system, id, modes)
    if (typeof value === 'string') return value
  }
  return undefined
}

function resolveBoundNumber(
  system: DesignSystem | undefined,
  modes: Record<string, string>,
  ...ids: (string | undefined)[]
): number | undefined {
  for (const id of ids) {
    const value = safeVariableValue(system, id, modes)
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

function isLayerStyleOverridden(doc: DesignDocument, node: DesignNode): boolean {
  return node.sketchLayerStyleOverridden === true || readSketchNodeBinding(doc, node, 'sketchLayerStyleOverridden') === 'true'
}

function isTextStyleOverridden(doc: DesignDocument, node: DesignNode): boolean {
  return node.sketchTextStyleOverridden === true || readSketchNodeBinding(doc, node, 'sketchTextStyleOverridden') === 'true'
}

function activeSharedStyle(
  doc: DesignDocument,
  node: DesignNode,
  system: DesignSystem | undefined,
  refKey: 'fills' | 'textStyle',
  expectedKind: 'paint' | 'text',
): DesignSystem['styles'][string] | undefined {
  if (!system) return undefined
  if (refKey === 'fills' && isLayerStyleOverridden(doc, node)) return undefined
  if (refKey === 'textStyle' && isTextStyleOverridden(doc, node)) return undefined
  const styleId = node.styleRefs?.[refKey]
  if (!styleId) return undefined
  const style = system.styles[styleId]
  return style?.kind === expectedKind ? style : undefined
}

function sharedStyleValueObject(
  style: DesignSystem['styles'][string] | undefined,
): Record<string, unknown> | undefined {
  if (!style || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) return undefined
  return style.value as Record<string, unknown>
}

function resolvedNodeFills(
  doc: DesignDocument,
  node: DesignNode,
  system: DesignSystem | undefined,
): {
  fills: readonly Pick<Paint, 'kind' | 'visible' | 'color' | 'opacity' | 'stops'>[]
  styleBindings?: Record<string, string>
  fromTextStyle?: boolean
} {
  const paintStyle = activeSharedStyle(doc, node, system, 'fills', 'paint')
  const textStyle = node.kind === 'text' ? activeSharedStyle(doc, node, system, 'textStyle', 'text') : undefined
  const textVal = sharedStyleValueObject(textStyle)
  if (textVal && textVal.includeColor !== false && typeof textVal.color === 'string' && textVal.color.length > 0) {
    return {
      fills: [{ kind: 'solid', color: textVal.color, opacity: 1, visible: true, stops: [] }],
      styleBindings: paintStyle?.bindings,
      fromTextStyle: true,
    }
  }
  if (paintStyle && Array.isArray(paintStyle.value)) {
    return { fills: paintStyle.value as Paint[], styleBindings: paintStyle.bindings }
  }
  return { fills: node.fills }
}

function effectiveNodeOpacity(doc: DesignDocument, node: DesignNode, system: DesignSystem | undefined, modes: Record<string, string>): number {
  const textStyle = node.kind === 'text' ? activeSharedStyle(doc, node, system, 'textStyle', 'text') : undefined
  const bound = resolveBoundNumber(system, modes, node.bindings?.opacity, textStyle?.bindings?.opacity)
  if (bound !== undefined) return Math.max(0, Math.min(1, bound))
  const fillStyleId = !isLayerStyleOverridden(doc, node) ? node.styleRefs?.fills : undefined
  const sharedCtx = fillStyleId
    ? (system?.sketchContainers?.sharedStyleContext as Record<string, { opacity?: unknown }> | undefined)?.[fillStyleId]
    : undefined
  if (typeof sharedCtx?.opacity === 'number' && Number.isFinite(sharedCtx.opacity) && sharedCtx.opacity >= 0 && sharedCtx.opacity <= 1) {
    return sharedCtx.opacity
  }
  return node.opacity ?? 1
}

function effectiveTextTypography(
  doc: DesignDocument,
  node: DesignNode,
  system: DesignSystem | undefined,
  modes: Record<string, string>,
): { fontSize: number; weight: number } {
  const textStyle = activeSharedStyle(doc, node, system, 'textStyle', 'text')
  const styleVal = sharedStyleValueObject(textStyle)
  const boundFontSize = resolveBoundNumber(system, modes, node.bindings?.fontSize, textStyle?.bindings?.fontSize)
  const styleFontSize =
    typeof styleVal?.fontSize === 'number' && Number.isFinite(styleVal.fontSize) && styleVal.fontSize > 0 && styleVal.fontSize <= 1e7
      ? styleVal.fontSize
      : undefined
  const fontSize = boundFontSize !== undefined
    ? Math.max(1, Math.min(4096, boundFontSize))
    : (styleFontSize ?? (Number.isFinite(node.fontSize) ? node.fontSize : 14))
  const boundWeight = resolveBoundNumber(
    system,
    modes,
    node.bindings?.['textStyle.weight'],
    textStyle?.bindings?.['textStyle.weight'],
  )
  const styleWeight = typeof styleVal?.weight === 'number' && Number.isFinite(styleVal.weight) ? styleVal.weight : undefined
  const weight = boundWeight ?? styleWeight ?? (typeof node.textStyle?.weight === 'number' && Number.isFinite(node.textStyle.weight) ? node.textStyle.weight : 400)
  return { fontSize, weight }
}

interface TopSolidFillInfo {
  readonly color: Rgba
  readonly fillIndex: number | null
}

function resolveFillOpacity(
  node: DesignNode,
  system: DesignSystem | undefined,
  modes: Record<string, string>,
  styleBindings: Record<string, string> | undefined,
  index: number,
  paintOpacity: number | undefined,
): number {
  const boundFillOpacity = resolveBoundNumber(
    system,
    modes,
    node.bindings?.[`fills.${index}.opacity`],
    styleBindings?.[`fills.${index}.opacity`],
  )
  return boundFillOpacity !== undefined
    ? Math.max(0, Math.min(1, boundFillOpacity))
    : Math.max(0, Math.min(1, paintOpacity ?? 1))
}

function topVisibleSolidFillInfo(
  doc: DesignDocument,
  node: DesignNode,
  system: DesignSystem | undefined,
  modes: Record<string, string>,
  settings: ColorSettings | undefined,
  effectiveOpacity: number,
): TopSolidFillInfo | null {
  const { fills, styleBindings, fromTextStyle } = resolvedNodeFills(doc, node, system)
  if (!Array.isArray(fills) || fills.length === 0) return null
  for (let i = fills.length - 1; i >= 0; i--) {
    const p = fills[i]
    if (!p || !p.visible) continue
    const fillOpacity = resolveFillOpacity(node, system, modes, styleBindings, i, p.opacity)
    const layerAlpha = Math.max(0, Math.min(1, fillOpacity * effectiveOpacity))
    if (layerAlpha <= 0.01) continue
    // Stop scanning if a visible non-solid fill (gradient/image/mesh/etc.) sits on top:
    // never penetrate an occluding paint to read a covered underlying solid fill.
    if (p.kind !== 'solid') return null
    const effectiveColor =
      resolveBoundString(system, modes, node.bindings?.[`fills.${i}.color`], styleBindings?.[`fills.${i}.color`]) ?? p.color
    const base = parseContrastColor(effectiveColor, settings)
    if (!base) continue
    const alpha = Math.max(0, Math.min(1, base.a * layerAlpha))
    if (alpha <= 0.01) continue
    return {
      color: { r: base.r, g: base.g, b: base.b, a: alpha, ...(alpha === 1 && base.y !== undefined ? { y: base.y } : {}) },
      fillIndex: fromTextStyle ? null : i,
    }
  }
  return null
}

function estimateGradientSurface(
  stops: readonly { offset: number; color: string }[],
  layerAlpha: number,
  baseBg: Rgba | null,
  settings: ColorSettings | undefined,
  composition: ContrastCompositing,
): Rgba | null {
  if (!Array.isArray(stops) || stops.length === 0) return null
  const resolved: Rgba[] = []
  for (const stop of stops) {
    const parsed = parseContrastColor(stop?.color, settings)
    if (!parsed) return null
    const alpha = Math.max(0, Math.min(1, parsed.a * layerAlpha))
    if (alpha >= 1) {
      resolved.push({ r: parsed.r, g: parsed.g, b: parsed.b, a: 1, ...(parsed.y !== undefined ? { y: parsed.y } : {}) })
    } else if (baseBg) {
      resolved.push(compositeOver({ ...parsed, a: alpha }, baseBg, composition))
    } else {
      return null
    }
  }
  let minL = Infinity
  let maxL = -Infinity
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let sumY = 0
  let allHaveY = true
  for (const c of resolved) {
    const l = luminanceOf(c)
    if (l < minL) minL = l
    if (l > maxL) maxL = l
    sumR += c.r
    sumG += c.g
    sumB += c.b
    if (c.y !== undefined) sumY += c.y
    else allHaveY = false
  }
  // If gradient spans light-to-dark (contrast across stops > 2.5:1), the background
  // behind a child depends on spatial position — treat as unknown rather than guessing.
  if ((maxL + 0.05) / (minL + 0.05) > 2.5) return null
  const n = resolved.length
  return {
    r: sumR / n,
    g: sumG / n,
    b: sumB / n,
    a: 1,
    ...(allHaveY ? { y: sumY / n } : {}),
  }
}

function resolveSurfaceBackground(
  doc: DesignDocument,
  node: DesignNode,
  inheritedBg: Rgba | null,
  system: DesignSystem | undefined,
  modes: Record<string, string>,
  settings: ColorSettings | undefined,
  composition: ContrastCompositing,
  effectiveOpacity: number,
): Rgba | null {
  const { fills, styleBindings } = resolvedNodeFills(doc, node, system)
  if (!Array.isArray(fills) || fills.length === 0) return inheritedBg
  let current: Rgba | null = inheritedBg
  for (let i = 0; i < fills.length; i++) {
    const p = fills[i]
    if (!p || !p.visible) continue
    const fillOpacity = resolveFillOpacity(node, system, modes, styleBindings, i, p.opacity)
    const layerAlpha = Math.max(0, Math.min(1, fillOpacity * effectiveOpacity))
    if (layerAlpha <= 0.01) continue
    if (p.kind === 'solid') {
      const effectiveColor =
        resolveBoundString(system, modes, node.bindings?.[`fills.${i}.color`], styleBindings?.[`fills.${i}.color`]) ?? p.color
      const base = parseContrastColor(effectiveColor, settings)
      if (!base) continue
      const alpha = Math.max(0, Math.min(1, base.a * layerAlpha))
      if (alpha <= 0.01) continue
      const solid: Rgba = { r: base.r, g: base.g, b: base.b, a: alpha, ...(alpha === 1 && base.y !== undefined ? { y: base.y } : {}) }
      if (alpha >= 1) current = solid
      else if (current) current = compositeOver(solid, current, composition)
    } else if (p.kind === 'linear' || p.kind === 'radial' || p.kind === 'angular' || p.kind === 'diamond') {
      current = estimateGradientSurface(p.stops, layerAlpha, current, settings, composition)
    } else {
      // Image / mesh / pattern / shader paint occludes underlying fills with spatially varying pixels.
      current = null
    }
  }
  return current
}

function minimumVisibleTextFontSize(
  node: DesignNode,
  baseFontSize: number,
  system: DesignSystem | undefined,
  modes: Record<string, string>,
): number {
  const runs = node.textRuns
  if (!runs?.length) return baseFontSize
  const text = node.text || ''
  let minSize = Infinity
  let end = 0
  for (const [index, run] of runs.entries()) {
    if (/\S/.test(text.slice(end, run.start))) {
      minSize = Math.min(minSize, baseFontSize)
    }
    end = Math.max(end, run.end)
    if (!/\S/.test(text.slice(run.start, run.end))) continue
    const boundSize = resolveBoundNumber(system, modes, node.bindings?.[`textRuns.${index}.fontSize`])
    const runSize = boundSize !== undefined
      ? Math.max(1, Math.min(4096, boundSize))
      : (typeof run.fontSize === 'number' && Number.isFinite(run.fontSize) && run.fontSize > 0 ? run.fontSize : baseFontSize)
    minSize = Math.min(minSize, runSize)
  }
  if (/\S/.test(text.slice(end))) {
    minSize = Math.min(minSize, baseFontSize)
  }
  return Number.isFinite(minSize) ? minSize : baseFontSize
}

/** The kernel materializes explicit run colors as their own solid paints,
 * except when a non-solid layer fill supplies the text appearance. */
function worstTextContrast(
  doc: DesignDocument,
  node: DesignNode, own: Rgba | null, bg: Rgba, system: DesignSystem | undefined,
  modes: Record<string, string>, fontSize: number, weight: number, contrast: 'AA' | 'AAA' | undefined,
  settings: ColorSettings | undefined, mode: ContrastCompositing, effectiveOpacity: number,
): { ratio: number; minRatio: number; severity: LintSeverity } | undefined {
  let worst: { ratio: number; minRatio: number; severity: LintSeverity } | undefined
  const consider = (color: Rgba | null, size: number, w: number) => {
    if (!color || color.a <= 0.01) return
    const isLarge = size >= 24 || (size >= 56 / 3 && w >= 700)
    const minRatio = contrast === 'AAA' ? (isLarge ? 4.5 : 7) : (isLarge ? 3 : 4.5)
    const ratio = wcagContrastRatio(color, bg, mode)
    if (ratio < minRatio && (!worst || ratio < worst.ratio))
      worst = { ratio, minRatio, severity: ratio < (isLarge ? 2.5 : 3.0) ? 'P0' : 'P1' }
  }
  const runs = node.textRuns
  if (!runs?.length) { consider(own, fontSize, weight); return worst }
  const text = node.text || ''
  const nonSolid = resolvedNodeFills(doc, node, system).fills?.some(p => p.visible && p.opacity > 0 && p.kind !== 'solid')
  let end = 0
  for (const [index, run] of runs.entries()) {
    if (/\S/.test(text.slice(end, run.start))) consider(own, fontSize, weight)
    end = run.end
    if (!/\S/.test(text.slice(run.start, run.end))) continue
    const boundColor = safeVariableValue(system, node.bindings?.[`textRuns.${index}.color`], modes)
    const override = nonSolid ? null : parseContrastColor(typeof boundColor === 'string' ? boundColor : run.color, settings)
    const color = override ? { ...override, a: override.a * effectiveOpacity } : own
    consider(color, run.fontSize ?? fontSize, run.weight ?? weight)
  }
  if (/\S/.test(text.slice(end))) consider(own, fontSize, weight)
  return worst
}

function isMultipleOf4(value: number): boolean {
  if (!Number.isFinite(value) || value === 0) return true
  const rem = Math.abs(value % 4)
  return rem < 1e-4 || Math.abs(rem - 4) < 1e-4
}

function hasColorTokens(doc: DesignDocument): boolean {
  const vars = doc.designSystem?.variables
  if (!vars) return false
  return Object.values(vars).some(v => v?.kind === 'color')
}

function clampScore(value: number): number {
  return Math.round(Math.max(0, Math.min(10, value)) * 10) / 10
}

const SEVERITY_ORDER: Record<LintSeverity, number> = { P0: 0, P1: 1, P2: 2 }

/**
 * Deterministically lint a `DesignDocument` (or a single page / node subset).
 */
export function lintDesignDocument(
  doc: DesignDocument,
  options: LintDesignOptions = {},
): DesignLintReport {
  const rawMaxFindings = options.maxFindings ?? MAX_LINT_FINDINGS
  const cap = Number.isFinite(rawMaxFindings)
    ? Math.max(1, Math.min(MAX_LINT_FINDINGS, Math.floor(rawMaxFindings)))
    : MAX_LINT_FINDINGS
  const rawNodeBudget = options.maxScannedNodes ?? DEFAULT_MAX_SCANNED_NODES
  const maxScannedNodes = Number.isFinite(rawNodeBudget)
    ? Math.max(1, Math.min(MAX_SCANNED_NODES_CEILING, Math.floor(rawNodeBudget)))
    : DEFAULT_MAX_SCANNED_NODES
  const rawTimeBudget = options.maxDurationMs ?? DEFAULT_MAX_LINT_DURATION_MS
  const maxDurationMs = Number.isFinite(rawTimeBudget)
    ? Math.max(1, Math.min(MAX_LINT_DURATION_MS_CEILING, Math.floor(rawTimeBudget)))
    : DEFAULT_MAX_LINT_DURATION_MS
  const startedAt = Date.now()

  const findings: DesignLintFinding[] = []
  const rules = options.rules && new Set(options.rules)
  let truncated = false
  let truncatedReason: DesignLintReport['truncatedReason']
  let budgetExhausted = false
  let scannedNodes = 0
  let visitedCount = 0
  let unboundColorReports = 0
  let emojiTextNodes = 0
  let firstEmojiNode: DesignNode | null = null
  const docHasColorTokens = hasColorTokens(doc)

  const markTruncated = (reason: 'findings' | 'nodes' | 'time') => {
    truncated = true
    if (!truncatedReason || reason !== 'findings') truncatedReason = reason
    if (reason === 'nodes' || reason === 'time') budgetExhausted = true
  }

  const push = (finding: DesignLintFinding) => {
    if (rules && !rules.has(finding.rule)) return
    if (findings.length >= cap) {
      markTruncated('findings')
      return
    }
    findings.push(finding)
  }

  const hiddenPages = protectedPageIds(doc)
  const visiblePages = doc.pages.filter(p => !hiddenPages.has(p.id) && !pageDivider(p))
  const targetPages = options.pageId
    ? visiblePages.filter(p => p.id === options.pageId)
    : visiblePages

  const filterSet = options.nodeIds && options.nodeIds.length > 0 ? new Set(options.nodeIds) : null
  const visited = new Set<string>()
  const baseModes = doc.designSystem?.activeModes ?? {}
  const composition = contrastCompositing(doc.colorManagement)

  function nextModes(node: DesignNode, inheritedModes: Record<string, string>): Record<string, string> {
    if (!doc.designSystem) return inheritedModes
    const replacesModes = node.instance && !node.instanceOrigin &&
      Object.hasOwn(node.instance.overrides.$root ?? {}, 'variableModes')
    const templateModes = node.instance && !node.instanceOrigin && !replacesModes
      ? doc.nodes[node.instance.componentId]?.variableModes : undefined
    const local = effectiveNodeVariableModes(node)
    return local || templateModes ? { ...inheritedModes, ...templateModes, ...local } : inheritedModes
  }

  function inspectNode(
    node: DesignNode,
    inheritedBg: Rgba | null,
    inheritedModes: Record<string, string>,
    inheritedOpacity: number,
    inScope: boolean,
  ): void {
    if (budgetExhausted || !node || !node.visible || visited.has(node.id)) return
    visitedCount += 1
    if ((visitedCount & 63) === 0 && Date.now() - startedAt >= maxDurationMs) {
      markTruncated('time')
      return
    }
    visited.add(node.id)

    const modes = nextModes(node, inheritedModes)
    const active = inScope || (filterSet ? filterSet.has(node.id) : true)
    const ownOpacity = effectiveNodeOpacity(doc, node, doc.designSystem, modes)
    const effectiveOpacity = Math.max(0, Math.min(1, inheritedOpacity * ownOpacity))
    // Completely transparent layers (and their subtrees) are visually invisible.
    if (effectiveOpacity <= 0.01) return
    const ownSolidInfo = topVisibleSolidFillInfo(doc, node, doc.designSystem, modes, doc.colorManagement, effectiveOpacity)
    const ownSolid = ownSolidInfo?.color ?? null
    const surfaceBg = node.kind !== 'text'
      ? resolveSurfaceBackground(doc, node, inheritedBg, doc.designSystem, modes, doc.colorManagement, composition, effectiveOpacity)
      : inheritedBg

    if (active) {
      if (scannedNodes >= maxScannedNodes) {
        markTruncated('nodes')
        return
      }
      scannedNodes += 1

      // 1. Text typography, contrast, placeholder copy, and emoji overuse.
      if (node.kind === 'text') {
        const { fontSize, weight } = effectiveTextTypography(doc, node, doc.designSystem, modes)
        const minFontSize = minimumVisibleTextFontSize(node, fontSize, doc.designSystem, modes)
        if (minFontSize < 12) {
          push({
            rule: 'min-font-size',
            severity: minFontSize < 10 ? 'P0' : 'P1',
            nodeId: node.id,
            nodeName: node.name,
            message: `Text size ${minFontSize}px is below the 12px readability floor.`,
            suggestion: 'Increase fontSize to at least 12px for captions or 14px for body copy.',
          })
        }

        const failure = inheritedBg
          ? worstTextContrast(
              doc,
              node,
              ownSolid,
              inheritedBg,
              doc.designSystem,
              modes,
              fontSize,
              weight,
              options.contrast,
              doc.colorManagement,
              composition,
              effectiveOpacity,
            )
          : undefined
        if (failure) {
          const { ratio, minRatio, severity } = failure
          push({
            rule: 'wcag-contrast',
            severity,
            nodeId: node.id,
            nodeName: node.name,
            message: `Contrast ratio ${ratio.toFixed(2)}:1 fails WCAG ${options.contrast ?? 'AA'} (${minRatio.toFixed(1)}:1 required).`,
            suggestion: 'Darken the text fill or increase background contrast to meet WCAG AA.',
          })
        }

        const text = (node.text || '').trim()
        if (text && PLACEHOLDER_COPY_RE.test(text)) {
          push({
            rule: 'anti-ai-slop-copy',
            severity: 'P1',
            nodeId: node.id,
            nodeName: node.name,
            message: `Placeholder copy detected ("${text.slice(0, 48)}").`,
            suggestion: 'Replace filler text with realistic domain copy.',
          })
        }
        if (text) {
          const emojiMatches = text.match(EMOJI_RE)
          if (emojiMatches && emojiMatches.length > 0 && text.length <= 48) {
            emojiTextNodes += 1
            if (!firstEmojiNode) firstEmojiNode = node
          }
        }
      }

      // 2. Interactive hit target height check.
      if (
        (node.kind === 'frame' || node.kind === 'rectangle' || node.kind === 'group') &&
        INTERACTIVE_NAME_RE.test(node.name || '') &&
        Number.isFinite(node.height) &&
        node.height > 0 &&
        node.height < 28
      ) {
        push({
          rule: 'hit-target-size',
          severity: 'P1',
          nodeId: node.id,
          nodeName: node.name,
          message: `Interactive control height ${Math.round(node.height)}px is below 28px minimum.`,
          suggestion: 'Increase control height to >= 32px on desktop or >= 44px on mobile.',
        })
      }

      // 3. Auto-layout 4px rhythm grid check.
      if (node.layout && node.layout.mode !== 'none') {
        const offValues: string[] = []
        const effectiveGap = resolveBoundNumber(doc.designSystem, modes, node.bindings?.['layout.gap']) ?? node.layout.gap
        const effectiveLineGap = resolveBoundNumber(doc.designSystem, modes, node.bindings?.['layout.lineGap']) ?? node.layout.lineGap
        if (!isMultipleOf4(effectiveGap)) offValues.push(`gap=${effectiveGap}`)
        if (!isMultipleOf4(effectiveLineGap)) offValues.push(`lineGap=${effectiveLineGap}`)
        if (Array.isArray(node.layout.padding)) {
          node.layout.padding.forEach((p, idx) => {
            const effectivePadding =
              resolveBoundNumber(doc.designSystem, modes, node.bindings?.[`layout.padding.${idx}`]) ?? p
            if (!isMultipleOf4(effectivePadding)) offValues.push(`padding[${idx}]=${effectivePadding}`)
          })
        }
        if (offValues.length > 0) {
          push({
            rule: 'layout-rhythm',
            severity: 'P2',
            nodeId: node.id,
            nodeName: node.name,
            message: `Auto Layout spacing is off the 4px rhythm grid (${offValues.join(', ')}).`,
            suggestion: 'Snap gap and padding values to multiples of 4px (e.g., 8, 12, 16, 24).',
          })
        }
      }

      // 4. Unbound hardcoded solid fill when document defines color variables.
      if (docHasColorTokens && ownSolidInfo && unboundColorReports < 20) {
        const activePaintStyle = activeSharedStyle(doc, node, doc.designSystem, 'fills', 'paint')
        const activeTextStyle = node.kind === 'text'
          ? activeSharedStyle(doc, node, doc.designSystem, 'textStyle', 'text')
          : undefined
        const textStyleVal = sharedStyleValueObject(activeTextStyle)
        const hasTextStyleColor = Boolean(
          textStyleVal &&
          textStyleVal.includeColor !== false &&
          typeof textStyleVal.color === 'string' &&
          textStyleVal.color.length > 0,
        )
        const topIndex = ownSolidInfo.fillIndex
        const boundColorId = topIndex !== null
          ? (node.bindings?.[`fills.${topIndex}.color`] ?? node.bindings?.[`fills.${topIndex}`])
          : undefined
        const boundColorVar = boundColorId ? doc.designSystem?.variables?.[boundColorId] : undefined
        const hasBoundTopFillColor = Boolean(
          boundColorId && (!boundColorVar || boundColorVar.kind === 'color'),
        )
        const hasFillBinding =
          Boolean(activePaintStyle) ||
          hasTextStyleColor ||
          hasBoundTopFillColor
        if (!hasFillBinding) {
          unboundColorReports += 1
          push({
            rule: 'unbound-color-token',
            severity: 'P2',
            nodeId: node.id,
            nodeName: node.name,
            message: 'Hardcoded solid fill is not bound to any document color variable or style.',
            suggestion: 'Bind fills to an existing semantic color variable from the design system.',
          })
        }
      }

      // 5. Anti-AI-slop default Tailwind indigo/purple gradient check.
      for (const fill of node.fills || []) {
        if (!fill || !fill.visible) continue
        if (fill.kind === 'linear' && Array.isArray(fill.stops) && fill.stops.length >= 2) {
          const stopHexes = fill.stops.map(s => normalizeHex6(s.color)).filter((h): h is string => !!h)
          const hasIndigo = stopHexes.some(h => SLOP_INDIGO_HEXES.has(h))
          const hasPurpleCyan = stopHexes.some(h => SLOP_PURPLE_HEXES.has(h))
          if (hasIndigo && hasPurpleCyan) {
            push({
              rule: 'anti-ai-slop-palette',
              severity: 'P2',
              nodeId: node.id,
              nodeName: node.name,
              message: 'Generic Tailwind indigo-to-purple/cyan AI cliché gradient detected.',
              suggestion: 'Replace with an intentional brand surface palette or restrained neutral depth.',
            })
            break
          }
        }
      }
    }

    for (const childId of node.children || []) {
      if (budgetExhausted) break
      const child = doc.nodes[childId]
      if (child) inspectNode(child, surfaceBg, modes, effectiveOpacity, active)
    }
  }

  for (const page of targetPages) {
    if (budgetExhausted) break
    const pageColor = parseContrastColor(page.background, doc.colorManagement) ?? DEFAULT_CANVAS_BG
    const pageBg = composition !== 'legacy-srgb' && pageColor.a < 1 ? compositeOver(pageColor, DEFAULT_CANVAS_BG, composition) : pageColor
    const pageModes = doc.designSystem && page.variableModes ? { ...baseModes, ...page.variableModes } : baseModes
    for (const rootId of page.children || []) {
      if (budgetExhausted) break
      const root = doc.nodes[rootId]
      if (root) inspectNode(root, pageBg, pageModes, 1, filterSet === null)
    }
  }

  if (emojiTextNodes >= 3 && firstEmojiNode) {
    const n: DesignNode = firstEmojiNode
    push({
      rule: 'anti-ai-slop-emoji',
      severity: 'P2',
      nodeId: n.id,
      nodeName: n.name,
      message: `Emoji used as UI iconography across ${emojiTextNodes} short labels.`,
      suggestion: 'Replace decorative emoji icons with crisp vector icons matching stroke weight.',
    })
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])

  let p0 = 0
  let p1 = 0
  let p2 = 0
  let a11yPenalty = 0
  let brandPenalty = 0
  let criticPenalty = 0
  let copyPenalty = 0

  for (const f of findings) {
    if (f.severity === 'P0') p0 += 1
    else if (f.severity === 'P1') p1 += 1
    else p2 += 1

    const weight = f.severity === 'P0' ? 2.5 : f.severity === 'P1' ? 1.2 : 0.45
    if (f.rule === 'wcag-contrast' || f.rule === 'min-font-size' || f.rule === 'hit-target-size') {
      a11yPenalty += weight
    } else if (f.rule === 'unbound-color-token' || f.rule === 'anti-ai-slop-palette') {
      brandPenalty += weight
    } else if (f.rule === 'anti-ai-slop-copy') {
      copyPenalty += weight
    } else {
      criticPenalty += weight
    }
  }

  const byAxis = {
    accessibility: clampScore(10 - a11yPenalty),
    brand: clampScore(10 - brandPenalty),
    critic: clampScore(10 - criticPenalty - a11yPenalty * 0.25),
    copy: clampScore(10 - copyPenalty),
  }

  // Weighted composite matching Design Jury weights (0.4 critic + 0.2 brand + 0.2 a11y + 0.2 copy).
  const score = clampScore(
    byAxis.critic * 0.4 +
    byAxis.brand * 0.2 +
    byAxis.accessibility * 0.2 +
    byAxis.copy * 0.2,
  )

  return {
    scannedNodes,
    maxScannedNodes,
    score,
    counts: { p0, p1, p2 },
    byAxis,
    findings,
    truncated,
    ...(truncatedReason ? { truncatedReason } : {}),
  }
}
