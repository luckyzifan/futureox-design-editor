import { cssLinearGradient, cssRadialGradient } from './automation/css-gradient'
import { exportDevCssCode as exportDesignCode } from './automation/export'
import { resolveDocumentFontFamily } from './font-family-resolution'
import { ancestorScaleFactorsForNode, applyAncestorScaleForDevCss, focusDevCss } from './dev-handoff'
import { allParents } from './geometry'
import { stackOrder } from './layer-order'
import type { AutoLayout, DesignDocument, DesignNode, Effect, GridTrack, Paint, SpatialPerspective, SpatialPose, Stroke, TextCase, TextRun } from './model'
import { convertCssLength } from './ruler-units'
import { decomposeLayerMatrix } from './rotation-field'
import {
  TAILWIND_BLEND_MODES,
  twBoundDarkDimension,
  twBoundVariable,
  twColorUtility,
  twCornerClass,
  twFontFamilyToken,
  twFontSizeClass,
  twFontWeightClass,
  twLineHeightClass,
  twRadiusClass,
  twSafeImageSource,
  twSpacingClass,
  twTextDecoration,
} from './tailwind-code-utils'
import {
  applyTextCaseLiteral,
  isSafeCodegenColor,
  resolveCodegenTextRuns,
  type CodegenTextSegment,
} from './dev-codegen-text'
import { sanitizeDevMobileCodeSyntax } from './dev-codegen-sanitize'
import { resourceLimits } from './resource-budget'
import { SWIFTUI_HORIZONTAL_WRAP, SWIFTUI_VERTICAL_WRAP } from './dev-codegen-vertical-wrap'

export type DevCodePlatform = 'css' | 'scss' | 'tailwind' | 'react-tailwind' | 'swiftui' | 'compose'
export type DevCodeUnit = 'px' | 'rem' | 'pt' | 'dp'

export const DEV_CODEGEN_LIMITS = {
  maxDepth: resourceLimits().maxCodegenDepth,
  maxNodes: resourceLimits().maxCodegenNodes,
} as const

export type DevCodeOptions = {
  pageId: string
  nodeIds: string[]
  platform: DevCodePlatform
  unit: DevCodeUnit
  unitScale?: number
  remBase?: number
  maxDepth?: number
  maxNodes?: number
}

export type DevCodeCompatibilityWarning = {
  id: string
  minVersion: string
  api: string
}

/** Detect target runtime/framework API requirements in generated Dev Mode code
 * so developers can verify project compatibility before copying snippets. */
export function devCodeCompatibilityWarnings(
  platform: DevCodePlatform | 'html',
  code: string,
): DevCodeCompatibilityWarning[] {
  if (platform !== 'compose' || !code) return []
  const warnings: DevCodeCompatibilityWarning[] = []
  if (/\.graphicsLayer\(\s*blendMode\s*=\s*BlendMode\./.test(code)) {
    warnings.push({
      id: 'compose-ui-1.9-blend-mode',
      minVersion: 'Compose UI 1.9+',
      api: 'graphicsLayer(blendMode = BlendMode.*)',
    })
  }
  return warnings
}

type TraversalContext = {
  document: DesignDocument
  parents: ReadonlyMap<string, string>
  unit: DevCodeUnit
  scale: number
  remBase: number
  maxDepth: number
  maxNodes: number
  count: number
  visited: Set<string>
  usesVerticalWrap?: boolean
  usesHorizontalWrap?: boolean
}

type Rgba = { r: number; g: number; b: number; a: number; p3?: boolean }

function round(value: number, places = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

function webUnit(unit: DevCodeUnit): DevCodeUnit {
  return unit === 'dp' ? 'px' : unit
}

export function formatUnitValue(pxValue: number, unit: DevCodeUnit, scale = 1, remBase = 16): string {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const safeRemBase = Number.isFinite(remBase) && remBase > 0 ? remBase : 16
  const scaled = pxValue * safeScale
  if (!Number.isFinite(scaled)) return unit === 'rem' ? '0rem' : unit === 'pt' ? '0pt' : unit === 'dp' ? '0.dp' : '0px'
  if (unit === 'rem') return `${round(convertCssLength(scaled, 'rem', Math.max(1, safeRemBase)), 4)}rem`
  if (unit === 'pt') return `${round(convertCssLength(scaled, 'pt'), 2)}pt`
  if (unit === 'dp') return `${round(scaled, 2)}.dp`
  return `${round(scaled, 2)}px`
}

/** Sanitize a WEB token before it enters a Tailwind class or JSX attribute.
 * Reject markup, quoting and declaration separators; template-literal
 * punctuation is escaped by the Tailwind/React emitters at render time. */
function sanitizeDevWebCodeSyntax(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/[\r\n\t]+/g, ' ').trim()
  if (!trimmed || trimmed.length > 256) return undefined
  if (/[\u0000-\u001f\u007f<>"'\\;]/.test(trimmed)) return undefined
  if (!/^[A-Za-z0-9_#%.,()+*/\[\]\-\s`${}]+$/.test(trimmed)) return undefined
  return trimmed.replace(/\s+/g, ' ')
}

export function resolveTokenCodeSyntax(
  document: DesignDocument,
  node: DesignNode,
  path: string,
  platform: DevCodePlatform,
): string | undefined {
  const varId = node.bindings?.[path]
  if (!varId) return undefined
  const variable = document.designSystem?.variables[varId]
  if (!variable) return undefined
  // Never fall back to WEB code syntax on iOS/Android: `var(--token)` is not
  // valid SwiftUI or Compose and leaked into comments and generated styles.
  // Sanitize every platform fail-closed before inserting into codegen output.
  if (platform === 'swiftui') return sanitizeDevMobileCodeSyntax(variable.codeSyntax?.iOS, 'swiftui')
  if (platform === 'compose') return sanitizeDevMobileCodeSyntax(variable.codeSyntax?.ANDROID, 'compose')
  return sanitizeDevWebCodeSyntax(variable.codeSyntax?.WEB)
}

function safeComment(text: string): string {
  return text
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\*\//g, '* /')
    .replace(/[{}]/g, '')
    .trim()
    .slice(0, 120)
}

function toComponentName(name: string): string {
  const parts = name
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1))
  const joined = parts.join('')
  if (!joined) return 'DesignComponent'
  return /^\d/.test(joined) ? `Component${joined}` : joined
}

function escapeJsxText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;')
}

function escapeStringLiteral(text: string, kotlin: boolean): string {
  const escaped = Array.from(text)
    .map(ch => {
      if (ch === '\\' || ch === '"' || (kotlin && ch === '$')) return `\\${ch}`
      if (ch === '\n') return '\\n'
      if (ch === '\r') return '\\r'
      if (ch === '\t') return '\\t'
      const code = ch.codePointAt(0) ?? 0
      if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
        // Swift has no \uXXXX escape; both targets accept scalar escapes but
        // only Kotlin uses four-digit \uXXXX syntax.
        return kotlin ? `\\u${code.toString(16).padStart(4, '0')}` : `\\u{${code.toString(16)}}`
      }
      return ch
    })
    .join('')
  return `"${escaped}"`
}

function parseColorRgba(color: string): Rgba | undefined {
  const trimmed = color.trim()
  const hexMatch = /^#([0-9a-f]{3,8})$/i.exec(trimmed)
  if (hexMatch) {
    const digits = hexMatch[1]
    if (![3, 4, 6, 8].includes(digits.length)) return undefined
    const step = digits.length <= 4 ? 1 : 2
    const channel = (idx: number) => {
      const raw = digits.slice(idx * step, idx * step + step)
      return parseInt(step === 1 ? raw + raw : raw, 16) / 255
    }
    const alpha = digits.length === 4 ? channel(3) : digits.length === 8 ? channel(3) : 1
    return { r: channel(0), g: channel(1), b: channel(2), a: alpha }
  }
  const rgb = /^rgba?\(\s*([\d.eE+-]+)\s*[, ]\s*([\d.eE+-]+)\s*[, ]\s*([\d.eE+-]+)(?:\s*[,/]\s*([\d.eE+-]+))?\s*\)$/i.exec(trimmed)
  if (rgb) {
    const r = Number(rgb[1]), g = Number(rgb[2]), b = Number(rgb[3])
    const a = rgb[4] === undefined ? 1 : Number(rgb[4])
    if ([r, g, b, a].every(Number.isFinite)) {
      return {
        r: Math.max(0, Math.min(1, r / 255)),
        g: Math.max(0, Math.min(1, g / 255)),
        b: Math.max(0, Math.min(1, b / 255)),
        a: Math.max(0, Math.min(1, a)),
      }
    }
  }
  const cs = /^color\(\s*(srgb|display-p3)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+))?\s*\)$/i.exec(trimmed)
  if (cs) {
    const p3 = cs[1].toLowerCase() === 'display-p3'
    const r = Number(cs[2]), g = Number(cs[3]), b = Number(cs[4])
    const a = cs[5] === undefined ? 1 : Number(cs[5])
    if ([r, g, b, a].every(Number.isFinite)) {
      return {
        r: Math.max(0, Math.min(1, r)),
        g: Math.max(0, Math.min(1, g)),
        b: Math.max(0, Math.min(1, b)),
        a: Math.max(0, Math.min(1, a)),
        ...(p3 ? { p3: true } : {}),
      }
    }
  }
  return undefined
}

function formatCssColor(color: string, opacity = 1): string {
  const trimmed = color.trim()
  // Display-P3 paints must stay in their authored wide-gamut space instead
  // of being clipped to 8-bit sRGB. Underscores keep the value safe inside
  // Tailwind arbitrary classes and JSX attributes.
  const p3 = /^color\(\s*display-p3\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+))?\s*\)$/i.exec(trimmed)
  if (p3) {
    const channels = [Number(p3[1]), Number(p3[2]), Number(p3[3]), p3[4] === undefined ? 1 : Number(p3[4])]
    if (channels.every(Number.isFinite)) {
      const alpha = round(Math.max(0, Math.min(1, channels[3] * opacity)), 3)
      const body = `display-p3_${p3[1]}_${p3[2]}_${p3[3]}`
      return alpha >= 0.999 ? `color(${body})` : `color(${body}_/_${alpha})`
    }
  }
  const rgba = parseColorRgba(trimmed)
  if (!rgba) {
    const cleaned = trimmed.replace(/\s+/g, '_')
    // Unrecognized colors are passed through as CSS text; reject characters
    // that would break out of Tailwind arbitrary values or JSX/template output.
    if (!cleaned || /[`"'\\<>{}\[\];\u0000-\u001f\u007f\u2028\u2029]/.test(cleaned)) return 'transparent'
    return cleaned
  }
  const alpha = round(Math.max(0, Math.min(1, rgba.a * opacity)), 3)
  if (alpha >= 0.999 && /^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
  const r = Math.round(rgba.r * 255)
  const g = Math.round(rgba.g * 255)
  const b = Math.round(rgba.b * 255)
  return alpha >= 0.999 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`
}

function hexToSwiftColor(hex: string, opacity = 1): string {
  const rgba = parseColorRgba(hex)
  if (rgba) {
    const r = round(rgba.r, 3)
    const g = round(rgba.g, 3)
    const b = round(rgba.b, 3)
    const a = round(Math.max(0, Math.min(1, rgba.a * opacity)), 3)
    const space = rgba.p3 ? '.displayP3, ' : ''
    return a < 0.999
      ? `Color(${space}red: ${r}, green: ${g}, blue: ${b}, opacity: ${a})`
      : `Color(${space}red: ${r}, green: ${g}, blue: ${b})`
  }
  return `Color(${escapeStringLiteral(hex, false)})`
}

function hexToComposeColor(hex: string, opacity = 1): string {
  const rgba = parseColorRgba(hex)
  if (rgba) {
    const aNorm = Math.max(0, Math.min(1, rgba.a * opacity))
    if (rgba.p3) {
      return `Color(colorSpace = ColorSpaces.DisplayP3, red = ${round(rgba.r, 3)}f, green = ${round(rgba.g, 3)}f, blue = ${round(rgba.b, 3)}f, alpha = ${round(aNorm, 3)}f)`
    }
    const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255)
    const a = byte(aNorm)
    const r = byte(rgba.r)
    const g = byte(rgba.g)
    const b = byte(rgba.b)
    const argb = ((a << 24) | (r << 16) | (g << 8) | b) >>> 0
    return `Color(0x${argb.toString(16).toUpperCase().padStart(8, '0')})`
  }
  return 'Color(0xFF000000)'
}

function visibleFills(node: DesignNode): Paint[] {
  return (node.fills ?? []).filter(f => f.visible && f.opacity > 0)
}

function effectiveStrokeWidth(node: DesignNode, stroke: Stroke): number {
  const weights = node.strokeWeights ?? stroke.sideWeights
  if (weights && weights.some(value => value > 0)) return Math.max(...weights)
  return stroke.width
}

function visibleStrokes(node: DesignNode): Stroke[] {
  return (node.strokes ?? []).filter(s =>
    s.visible && s.paint?.visible && s.paint.opacity > 0 && effectiveStrokeWidth(node, s) > 0)
}

function visibleEffects(node: DesignNode): Effect[] {
  return (node.effects ?? []).filter(e => e.visible)
}

function isVisibleShadow(fx: Effect): boolean {
  if (!(fx.opacity > 0)) return false
  const parsed = parseColorRgba(fx.color || '#000000')
  return !parsed || parsed.a * fx.opacity > 0
}

function effectiveRadii(node: DesignNode): [number, number, number, number] {
  const radii: [number, number, number, number] = node.radii && node.radii.length === 4
    ? [
        Math.max(0, node.radii[0] || 0),
        Math.max(0, node.radii[1] || 0),
        Math.max(0, node.radii[2] || 0),
        Math.max(0, node.radii[3] || 0),
      ]
    : (() => {
        const r = Math.max(0, node.cornerRadius ?? 0)
        return [r, r, r, r]
      })()
  // 1e7 is the document's "fully rounded" sentinel. Clamp every corner to the
  // real pill limit so nonuniform corners and scaled units never emit a huge
  // arbitrary radius.
  const limit = Math.min(Math.max(0, node.width), Math.max(0, node.height)) / 2
  const clamp = (value: number) => {
    if (!Number.isFinite(value)) return 0
    if (limit > 0) return Math.min(value, limit)
    return value >= 1e7 ? 0 : value
  }
  return radii.map(clamp) as [number, number, number, number]
}

function uniformRadius(radii: [number, number, number, number]): boolean {
  return radii.every(r => Math.abs(r - radii[0]) <= 1e-6)
}

/** CSS clamps radii to half the shorter side, while 1e7 is the document's
 * no-limit sentinel. Resolve both before emitting web/Tailwind corner values. */
function webCornerRadii(node: DesignNode, radii: [number, number, number, number]): [number, number, number, number] {
  const limit = Math.min(Math.max(0, node.width), Math.max(0, node.height)) / 2
  return radii.map(radius => {
    const value = Number.isFinite(radius) ? Math.max(0, radius) : 0
    if (limit > 0) return Math.min(value, limit)
    return value >= 1e7 ? 0 : value
  }) as [number, number, number, number]
}

function tailwindCornerShapeClass(node: DesignNode): string | undefined {
  const cornerShapes = { rounded: 'round', angled: 'bevel', 'inside-square': 'notch', 'inside-arc': 'scoop' } as const
  const shapes = (node.cornerStyles ?? [node.cornerStyle]).map(style => style ? cornerShapes[style] : 'round')
  if (!shapes.some(shape => shape !== 'round')) return undefined
  const values = shapes.every(shape => shape === shapes[0]) ? [shapes[0]] : shapes
  return `[corner-shape:${values.join('_')}]`
}

function visibleChildNodes(document: DesignDocument, node: DesignNode): DesignNode[] {
  if (node.booleanOperation) return []
  return (node.children ?? []).flatMap(id => {
    const child = document.nodes[id]
    return child && child.visible && !child.mask && child.kind !== 'slice' ? [child] : []
  })
}

function boundTokenNotes(document: DesignDocument, node: DesignNode, platform: DevCodePlatform): string[] {
  const notes: string[] = []
  for (const [path, varId] of Object.entries(node.bindings ?? {})) {
    const variable = document.designSystem?.variables[varId]
    if (!variable) continue
    const syntax = resolveTokenCodeSyntax(document, node, path, platform)
    const rawSyntax = platform === 'swiftui'
      ? variable.codeSyntax?.iOS
      : platform === 'compose'
        ? variable.codeSyntax?.ANDROID
        : variable.codeSyntax?.WEB
    const suffix = syntax
      ? ` (${safeComment(syntax)})`
      : rawSyntax?.trim()
        ? ' (unsafe codeSyntax omitted)'
        : ''
    notes.push(`${safeComment(path)}: ${safeComment(variable.name)}${suffix}`)
  }
  return notes
}

/** Resolve effective total line height in design pixels when explicitly set via
 * `lineHeightPixels` or a non-default relative `lineHeight` multiplier. */
function resolveEffectiveLineHeightPx(node: DesignNode): number | undefined {
  const ts = node.textStyle
  if (!ts || ts.lineHeightAuto) return undefined
  if (ts.lineHeightPixels !== undefined && Number.isFinite(ts.lineHeightPixels) && ts.lineHeightPixels > 0) {
    return ts.lineHeightPixels
  }
  if (ts.lineHeight !== undefined && Number.isFinite(ts.lineHeight) && ts.lineHeight > 0 && Math.abs(ts.lineHeight - 1.35) > 1e-6) {
    return node.fontSize * ts.lineHeight
  }
  return undefined
}

function indentLines(lines: string[], level: number): string[] {
  const prefix = '  '.repeat(level)
  if (!prefix) return lines.slice()
  // Compose emits some multi-line constructor/modifier blocks as single
  // strings; split embedded newlines so nested children keep their alignment.
  return lines.flatMap(line => {
    if (!line) return ['']
    return line.split('\n').map(part => (part ? prefix + part : part))
  })
}

function escapeJsxAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeJsTemplateLiteral(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${')
}

function safeTextRunLink(link: string | undefined): string | undefined {
  if (!link || !/^(?:https?:|mailto:)/i.test(link)) return undefined
  return link
}

function tailwindTextRunClasses(document: DesignDocument, run: Partial<TextRun>, unit: DevCodeUnit, scale: number, remBase: number): string[] {
  const classes: string[] = []
  if (run.color && isSafeCodegenColor(run.color)) classes.push(twColorUtility('text', run.color))
  if (run.fontSize !== undefined) {
    classes.push(unit === 'px'
      ? twFontSizeClass(round(run.fontSize * scale, 2), 'px')
      : `text-[${formatUnitValue(run.fontSize, unit, scale, remBase)}]`)
  }
  if (run.weight !== undefined) classes.push(twFontWeightClass(run.weight))
  if (run.italic === true) classes.push('italic')
  else if (run.italic === false) classes.push('not-italic')
  if (run.underline) classes.push('underline')
  if (run.strikethrough) classes.push('line-through')
  if (run.letterSpacing !== undefined && run.letterSpacing !== 0) {
    classes.push(`tracking-[${formatUnitValue(run.letterSpacing, unit, scale, remBase)}]`)
  }
  if (run.lineHeight !== undefined) classes.push(`leading-[${round(run.lineHeight, 3)}]`)
  if (run.baselineOffset !== undefined && run.baselineOffset !== 0) {
    classes.push(`align-[${formatUnitValue(run.baselineOffset, unit, scale, remBase)}]`)
  }
  if (run.fontId) {
    const family = document.fonts?.[run.fontId]?.family
    const familyToken = family ? twFontFamilyToken(family) : undefined
    if (familyToken) classes.push(`font-[family-name:${familyToken}]`)
  }
  if (run.textCase === 'upper') classes.push('uppercase')
  else if (run.textCase === 'lower') classes.push('lowercase')
  else if (run.textCase === 'title') classes.push('capitalize')
  else if (run.textCase === 'smallCaps') classes.push('[font-variant-caps:small-caps]')
  else if (run.textCase === 'smallCapsForced') classes.push('[font-variant-caps:all-small-caps]')
  return classes
}

function reversesLayoutFlow(layout: AutoLayout | undefined | null): boolean {
  return Boolean(layout && layout.mode !== 'none' && stackOrder(layout) === 'first-on-top')
}

function sliceCodegenTextSegments(
  segments: readonly CodegenTextSegment[],
  sliceStart: number,
  sliceEnd: number,
): CodegenTextSegment[] {
  const out: CodegenTextSegment[] = []
  for (const segment of segments) {
    if (segment.end <= sliceStart || segment.start >= sliceEnd) continue
    const start = Math.max(segment.start, sliceStart)
    const end = Math.min(segment.end, sliceEnd)
    if (end <= start) continue
    out.push({
      index: out.length,
      start: start - sliceStart,
      end: end - sliceStart,
      text: segment.text.slice(start - segment.start, end - segment.start),
      run: segment.run,
    })
  }
  return out
}

function renderTailwindTextRuns(document: DesignDocument, segments: CodegenTextSegment[], unit: DevCodeUnit, scale: number, remBase: number): string {
  return segments.map(segment => {
    const classes = tailwindTextRunClasses(document, segment.run, unit, scale, remBase)
    const classAttr = classes.length ? ` className="${escapeJsxAttr(classes.join(' '))}"` : ''
    const content = escapeJsxText(segment.text)
    const link = safeTextRunLink(segment.run.link)
    return link
      ? `<a${classAttr} href="${escapeJsxAttr(link)}" rel="noopener noreferrer">${content}</a>`
      : `<span${classAttr}>${content}</span>`
  }).join('')
}

function renderTailwindListItems(
  document: DesignDocument,
  node: DesignNode,
  unit: DevCodeUnit,
  scale: number,
  remBase: number,
): string {
  const segments = resolveCodegenTextRuns(node)
  const text = node.text
  const items: string[] = []
  let start = 0
  while (start <= text.length) {
    const nextBreak = text.indexOf('\n', start)
    const end = nextBreak < 0 ? text.length : nextBreak
    if (segments && end > start) {
      const lineSegments = sliceCodegenTextSegments(segments, start, end)
      const content = lineSegments.length
        ? renderTailwindTextRuns(document, lineSegments, unit, scale, remBase)
        : escapeJsxText(text.slice(start, end))
      items.push(`<li>${content}</li>`)
    } else {
      items.push(`<li>${escapeJsxText(text.slice(start, end))}</li>`)
    }
    if (nextBreak < 0) break
    start = nextBreak + 1
  }
  return items.join('')
}

function formatTrackCss(track: GridTrack, unit: DevCodeUnit, scale: number, remBase: number): string {
  const fmt = (px: number) => formatUnitValue(px, unit, scale, remBase)
  if (track.min !== undefined || track.max !== undefined) {
    if (track.mode === 'flex') {
      const min = track.min === undefined ? fmt(0) : fmt(track.min)
      const max = track.max === undefined ? `${round(track.value, 2)}fr` : fmt(track.max)
      return `minmax(${min},${max})`
    }
    if (track.mode === 'hug') {
      const min = track.min === undefined ? 'auto' : fmt(track.min)
      const max = track.max === undefined ? 'auto' : fmt(track.max)
      return `minmax(${min},${max})`
    }
    return `minmax(${fmt(track.min ?? track.value)},${fmt(track.max ?? track.value)})`
  }
  if (track.mode === 'hug') return 'auto'
  if (track.mode === 'flex') return `${round(track.value, 2)}fr`
  return fmt(track.value)
}

function tailwindGradientClass(paint: Paint, width: number, height: number): string | undefined {
  const interpolation = paint.colorInterpolation && paint.colorInterpolation !== 'rgb'
    ? `_in_${paint.colorInterpolation}`
    : ''
  if (paint.kind === 'mesh') {
    if (!paint.mesh?.points?.length) return undefined
    const layers = paint.mesh.points.slice(0, 64).map(point => {
      const x = round(Math.max(0, Math.min(1, point.x)) * 100, 1)
      const y = round(Math.max(0, Math.min(1, point.y)) * 100, 1)
      const color = formatCssColor(point.color, paint.opacity * (point.opacity ?? 1))
      return `radial-gradient(circle_at_${x}%_${y}%,${color}_0%,transparent_68%)`
    })
    return `bg-[${layers.join(',')}]`
  }
  if (!paint.stops || paint.stops.length < 2) return undefined
  const stopObjects = [...paint.stops]
    .sort((left, right) => left.offset - right.offset)
    .map(stop => ({ offset: stop.offset, color: formatCssColor(stop.color, paint.opacity) }))
  const stops = stopObjects
    .map(stop => `${stop.color}_${round(stop.offset * 100, 1)}%`)
    .join(',')
  if (paint.kind === 'linear') {
    if (paint.transform) {
      const transformed = cssLinearGradient(width, height, paint.angle, paint.transform, stopObjects, paint.colorInterpolation)
      return transformed ? `bg-[${transformed.replace(/\s+/g, '_')}]` : undefined
    }
    const cssAngle = round((((paint.angle ?? 180) + 90) % 360 + 360) % 360, 1)
    return `bg-[linear-gradient(${cssAngle}deg${interpolation},${stops})]`
  }
  if (paint.kind === 'radial') {
    if (paint.transform) {
      const transformed = cssRadialGradient(stopObjects, paint.transform, paint.colorInterpolation)
      return transformed ? `bg-[${transformed.replace(/\s+/g, '_')}]` : undefined
    }
    return `bg-[radial-gradient(circle${interpolation},${stops})]`
  }
  if (paint.kind === 'diamond') {
    return `bg-[radial-gradient(circle${interpolation},${stops})]`
  }
  if (paint.kind === 'angular') {
    const cssAngle = round((((paint.angle ?? 0) + 90) % 360 + 360) % 360, 1)
    return `bg-[conic-gradient(from_${cssAngle}deg${interpolation},${stops})]`
  }
  return undefined
}

/** Tailwind arbitrary color/size token values need a data-type hint whenever
 * the token is a CSS custom property (`var(--x)`), otherwise Tailwind cannot
 * tell a color from a length/font-size. */
function tailwindTokenValue(token: string, kind: 'color' | 'length'): string {
  const trimmed = token.trim().replace(/\s+/g, '_')
  if (/^(?:color|length|family-name|image):/i.test(trimmed)) return trimmed
  if (/var\(/i.test(trimmed)) return `${kind}:${trimmed}`
  return trimmed
}

function tailwindColorTokenClass(prefix: string, token: string, opacity = 1): string {
  return twColorUtility(prefix, token, opacity)
}

function tailwindLengthClasses(prefix: string, px: number, unit: DevCodeUnit, scale: number, remBase: number, token?: string): string[] {
  if (token) return [`${prefix}-[${tailwindTokenValue(token, 'length')}]`]
  const scaled = px * scale
  if (unit === 'px') return [twSpacingClass(prefix, round(scaled, 2))]
  const formatted = formatUnitValue(px, unit, scale, remBase)
  return [`${prefix}-[${formatted}]`]
}

function tailwindGapClasses(
  layout: AutoLayout,
  horizontal: boolean,
  fmt: (px: number) => string,
  space: (prefix: string, px: number) => string,
): string[] {
  const classes: string[] = []
  const gap = layout.gap ?? 0
  const lineGap = layout.lineGap ?? 0
  if (layout.mode === 'grid') {
    // Grid tracks have independent column (x = gap) and row (y = lineGap)
    // gaps. Negative CSS gaps are invalid, so clamp only that axis and keep an
    // explicit zero when the other axis is positive.
    const colGap = Number.isFinite(gap) ? Math.max(0, gap) : 0
    const rowGap = Number.isFinite(lineGap) ? Math.max(0, lineGap) : 0
    if (colGap === 0 && rowGap === 0) return classes
    if (colGap > 0 && rowGap > 0 && colGap === rowGap) {
      classes.push(space('gap', colGap))
    } else {
      classes.push(space('gap-x', colGap), space('gap-y', rowGap))
    }
    return classes
  }
  const mainGap = Number.isFinite(gap) ? Math.max(0, gap) : 0
  const crossGap = Number.isFinite(lineGap) ? Math.max(0, lineGap) : 0
  if (!layout.wrap) {
    // Single-line Flex only exposes its main-axis gap; keep the shorthand so
    // existing non-wrapping output stays stable.
    if (gap < 0) {
      classes.push(horizontal ? `-space-x-[${fmt(Math.abs(gap))}]` : `-space-y-[${fmt(Math.abs(gap))}]`)
    } else if (mainGap > 0) {
      classes.push(space('gap', mainGap))
    }
    return classes
  }
  if (gap < 0) {
    classes.push(horizontal ? `-space-x-[${fmt(Math.abs(gap))}]` : `-space-y-[${fmt(Math.abs(gap))}]`)
  }
  if (mainGap === 0 && crossGap === 0 && !(lineGap < 0)) return classes
  if (mainGap > 0 && crossGap > 0 && mainGap === crossGap) {
    classes.push(space('gap', mainGap))
    return classes
  }
  if (!(gap < 0)) classes.push(space(horizontal ? 'gap-x' : 'gap-y', mainGap))
  if (lineGap < 0) {
    classes.push(horizontal ? `-space-y-[${fmt(Math.abs(lineGap))}]` : `-space-x-[${fmt(Math.abs(lineGap))}]`)
  } else {
    classes.push(space(horizontal ? 'gap-y' : 'gap-x', crossGap))
  }
  return classes
}

function tailwindAlignContent(layout: AutoLayout): string | undefined {
  const value: string | undefined = layout.alignContent ?? layout.sketchWrapAlignment
    ?? (layout.wrap && (layout.align === 'unsafe-center' || layout.align === 'unsafe-end') ? layout.align : undefined)
  switch (value) {
    case 'start': return 'content-start'
    case 'center':
    case 'unsafe-center': return 'content-center'
    case 'end':
    case 'unsafe-end': return 'content-end'
    case 'space-between': return 'content-between'
    case 'space-around': return 'content-around'
    case 'space-evenly': return 'content-evenly'
    case 'stretch': return 'content-stretch'
    default: return undefined
  }
}

function tailwindTextFillClasses(node: DesignNode, document: DesignDocument, parents?: ReadonlyMap<string, string>): string[] {
  const classes: string[] = []
  const indexedFills = (node.fills ?? [])
    .map((paint, index) => ({ paint, index }))
    .filter(({ paint }) => paint.visible && paint.opacity > 0)
  if (!indexedFills.length) return classes
  if (node.kind === 'text') {
    const topEntry = indexedFills[indexedFills.length - 1]
    const bound = twBoundVariable(document, node, `fills.${topEntry.index}.color`, parents)
    const fillToken = resolveTokenCodeSyntax(document, node, `fills.${topEntry.index}.color`, 'tailwind') ?? bound.syntax
    if (fillToken) {
      classes.push(tailwindColorTokenClass('text', fillToken, topEntry.paint.opacity))
      if (bound.dark) classes.push(`dark:${twColorUtility('text', bound.dark, topEntry.paint.opacity)}`)
      return classes
    }
    const top = topEntry.paint
    if (top.kind === 'solid' && top.color) {
      classes.push(`text-[${formatCssColor(top.color, top.opacity)}]`)
    } else {
      const grad = tailwindGradientClass(top, node.width, node.height)
      if (grad) classes.push(grad, 'bg-clip-text', 'text-transparent')
    }
    if (bound.dark) classes.push(`dark:${twColorUtility('text', bound.dark, top.opacity)}`)
    return classes
  }
  if (indexedFills.length === 1) {
    const only = indexedFills[0]
    const bound = twBoundVariable(document, node, `fills.${only.index}.color`, parents)
    const fillToken = resolveTokenCodeSyntax(document, node, `fills.${only.index}.color`, 'tailwind') ?? bound.syntax
    if (fillToken && only.paint.kind === 'solid') {
      classes.push(tailwindColorTokenClass('bg', fillToken, only.paint.opacity))
      if (bound.dark) classes.push(`dark:${twColorUtility('bg', bound.dark, only.paint.opacity)}`)
      return classes
    }
    const top = only.paint
    if (top.kind === 'solid' && top.color) {
      classes.push(`bg-[${formatCssColor(top.color, top.opacity)}]`)
    } else {
      const grad = tailwindGradientClass(top, node.width, node.height)
      if (grad) classes.push(grad)
      else classes.push(...tailwindImageClasses(top, document))
    }
    if (bound.dark) classes.push(`dark:${twColorUtility('bg', bound.dark, top.opacity)}`)
    return classes
  }
  const bottom = indexedFills[0]
  const bottomBound = bottom.paint.kind === 'solid' ? twBoundVariable(document, node, `fills.${bottom.index}.color`, parents) : {}
  const bottomToken = bottom.paint.kind === 'solid'
    ? (resolveTokenCodeSyntax(document, node, `fills.${bottom.index}.color`, 'tailwind') ?? bottomBound.syntax)
    : undefined
  const useBaseBackgroundColor = bottom.paint.kind === 'solid' && Boolean(bottomToken || bottomBound.dark)
  if (useBaseBackgroundColor) {
    if (bottomToken) classes.push(tailwindColorTokenClass('bg', bottomToken, bottom.paint.opacity))
    else if (bottom.paint.color) classes.push(`bg-[${formatCssColor(bottom.paint.color, bottom.paint.opacity)}]`)
    if (bottomBound.dark) classes.push(`dark:${twColorUtility('bg', bottomBound.dark, bottom.paint.opacity)}`)
  }
  const imageEntries = useBaseBackgroundColor ? indexedFills.slice(1) : indexedFills
  const layers = [...imageEntries].reverse().flatMap(({ paint, index }) => {
    if (paint.kind === 'solid' && paint.color) {
      const token = resolveTokenCodeSyntax(document, node, `fills.${index}.color`, 'tailwind')
      const col = token
        ? (paint.opacity >= 0.999 ? token.replace(/\s+/g, '_') : `color-mix(in_srgb,${token.replace(/\s+/g, '_')}_${round(paint.opacity * 100)}%,transparent)`)
        : formatCssColor(paint.color, paint.opacity)
      return [`linear-gradient(${col},${col})`]
    }
    if (paint.kind === 'image' && paint.image) {
      const source = twSafeImageSource(paint.image, document)
      return source ? [`url('${source.replace(/'/g, '%27')}')`] : []
    }
    const grad = tailwindGradientClass(paint, node.width, node.height)
    return grad ? [grad.slice('bg-['.length, -1).replace(/^image:/, '')] : []
  })
  if (layers.length) classes.push(`bg-[image:${layers.join(',')}]`)
  return classes
}

function tailwindJustify(align: AutoLayout['justify']): string | undefined {
  switch (align) {
    case 'start':
      return 'justify-start'
    case 'center':
    case 'unsafe-center':
      return 'justify-center'
    case 'end':
    case 'unsafe-end':
      return 'justify-end'
    case 'stretch':
      return 'justify-stretch'
    case 'space-between':
      return 'justify-between'
    case 'space-around':
      return 'justify-around'
    case 'space-evenly':
      return 'justify-evenly'
    default:
      return undefined
  }
}

function tailwindAlignItems(align: AutoLayout['align']): string | undefined {
  switch (align) {
    case 'start':
      return 'items-start'
    case 'center':
    case 'unsafe-center':
      return 'items-center'
    case 'end':
    case 'unsafe-end':
      return 'items-end'
    case 'stretch':
      return 'items-stretch'
    case 'baseline':
      return 'items-baseline'
    default:
      return undefined
  }
}

const TAILWIND_SELF_ALIGN: Readonly<Record<string, string>> = {
  start: 'start',
  center: 'center',
  'unsafe-center': 'center',
  end: 'end',
  'unsafe-end': 'end',
  stretch: 'stretch',
}

function tailwindImageClasses(paint: Paint, document: DesignDocument): string[] {
  if (paint.kind !== 'image' || !paint.image) return []
  const source = twSafeImageSource(paint.image, document)
  if (!source) return []
  const fit = paint.fit === 'contain' ? 'bg-contain' : paint.fit === 'stretch' ? 'bg-[length:100%_100%]' : 'bg-cover'
  return [`bg-[url('${source.replace(/'/g, '%27')}')]`, fit, 'bg-center', 'bg-no-repeat']
}

function tailwindTransformClasses(node: DesignNode): string[] {
  const [a = 1, b = 0, c = 0, d = 1] = node.transform
  const { rotation, flipH, flipV } = decomposeLayerMatrix(node.transform)
  const classes: string[] = []
  if (Number.isFinite(rotation) && Math.abs(rotation) > 1e-4) classes.push(`rotate-[${round(rotation, 2)}deg]`)
  const sx = (flipH ? -1 : 1) * Math.hypot(a, b)
  const sy = (flipV ? -1 : 1) * Math.hypot(c, d)
  const near = (v: number, target: number) => Math.abs(v - target) <= 1e-4
  if (near(sx, sy) && !near(sx, 1) && !near(sx, -1)) {
    classes.push(`scale-[${round(sx, 2)}]`)
  } else {
    if (near(sx, -1)) classes.push('-scale-x-100')
    else if (!near(sx, 1)) classes.push(`scale-x-[${round(sx, 2)}]`)
    if (near(sy, -1)) classes.push('-scale-y-100')
    else if (!near(sy, 1)) classes.push(`scale-y-[${round(sy, 2)}]`)
  }
  return classes
}

/** Active 3D pose/perspective mirroring the CSS exporter: invisible effects are skipped. */
function visibleSpatial(node: DesignNode): { pose?: SpatialPose; perspective?: SpatialPerspective; preserve3d: boolean } {
  const spatial = node.spatial
  if (!spatial) return { preserve3d: false }
  const pose = spatial.pose?.visible ? spatial.pose : undefined
  const perspective = spatial.perspective?.visible ? spatial.perspective : undefined
  return {
    ...(pose ? { pose } : {}),
    ...(perspective ? { perspective } : {}),
    preserve3d: !!spatial.preserve3d,
  }
}

function formatSpatialOrigin(origin: readonly [number, number]): string {
  return `${round(origin[0] * 100, 4)}%_${round(origin[1] * 100, 4)}%`
}

function tailwindSpatialClasses(node: DesignNode, fmt: (px: number) => string): { classes: string[]; comments: string[] } {
  const spatial = node.spatial
  const { pose, perspective, preserve3d } = visibleSpatial(node)
  const classes: string[] = []
  const comments: string[] = []
  if (!spatial) return { classes, comments }
  if (perspective) {
    classes.push(`perspective-[${fmt(perspective.distance)}]`)
    if (perspective.origin) classes.push(`[perspective-origin:${formatSpatialOrigin(perspective.origin)}]`)
  }
  if (preserve3d) classes.push('[transform-style:preserve-3d]')
  if (pose) {
    if (pose.depth) classes.push(`translate-z-[${fmt(pose.depth)}]`)
    if (pose.rotateX) classes.push(`rotate-x-[${round(pose.rotateX, 2)}deg]`)
    if (pose.rotateY) classes.push(`rotate-y-[${round(pose.rotateY, 2)}deg]`)
    if (pose.rotateZ) classes.push(`rotate-z-[${round(pose.rotateZ, 2)}deg]`)
    if (Math.abs(pose.origin[0] - 0.5) > 1e-6 || Math.abs(pose.origin[1] - 0.5) > 1e-6) {
      classes.push(`[transform-origin:${formatSpatialOrigin(pose.origin)}]`)
    }
    if (!pose.backfaceVisible) classes.push('backface-hidden')
    if (pose.extrusion && pose.extrusion.depth > 0) {
      comments.push(`{/* 3D extrusion: depth=${fmt(pose.extrusion.depth)}${pose.extrusion.color ? `, side=${safeComment(pose.extrusion.color)}` : ''}, lighting=${round(pose.extrusion.lighting ?? 0.5, 3)} (stacked geometry or 3D renderer required) */}`)
    }
  }
  if (spatial.perspective && !spatial.perspective.visible) comments.push('{/* Perspective: hidden */}')
  if (spatial.pose && !spatial.pose.visible) comments.push('{/* 3D transform: hidden */}')
  return { classes, comments }
}

function splitLeadingJsxComments(lines: string[]): { comments: string[]; body: string[] } {
  const comments: string[] = []
  let index = 0
  while (index < lines.length) {
    const match = /^\s*\{\/\*(.*?)\*\/\}\s*$/.exec(lines[index])
    if (!match) break
    comments.push(`// ${match[1].trim()}`)
    index += 1
  }
  return { comments, body: lines.slice(index) }
}

function renderTailwindNode(
  ctx: TraversalContext,
  node: DesignNode,
  depth: number,
  parent: DesignNode | undefined,
  extraClassNameExpr?: string,
): string[] {
  if (depth >= ctx.maxDepth || ctx.count >= ctx.maxNodes) {
    return ['{/* ... truncated (codegen depth/node limit) */}']
  }
  if (ctx.visited.has(node.id)) {
    return [`{/* cycle skipped: ${safeComment(node.name)} */}`]
  }
  ctx.visited.add(node.id)
  ctx.count += 1

  const { document, unit, scale, remBase } = ctx
  const fmt = (px: number) => formatUnitValue(px, unit, scale, remBase)
  const classes: string[] = []
  const comments: string[] = []
  const children = visibleChildNodes(document, node)
  const hasAutoLayout = !!node.layout && node.layout.mode !== 'none'
  const flowChildren = hasAutoLayout ? children.filter(child => !child.sizing?.absolute) : children
  const absoluteChildren = hasAutoLayout ? children.filter(child => !!child.sizing?.absolute) : []
  const parentHasAutoLayout = !!parent?.layout && parent.layout.mode !== 'none'

  // Positioning relative to parent. Auto Layout containers with absolute
  // children must establish a containing block themselves.
  const absoluteChild = children.some(child => child.sizing?.absolute)
  const transformClasses = tailwindTransformClasses(node)
  if (transformClasses.length) classes.push('origin-top-left', ...transformClasses)
  const spatialClasses = tailwindSpatialClasses(node, fmt)
  classes.push(...spatialClasses.classes)
  comments.push(...spatialClasses.comments)
  if (children.length > 0 && (!hasAutoLayout || absoluteChild)) {
    classes.push('relative')
  }
  const lengthClass = (prefix: string, px: number) => (unit === 'px'
    ? twSpacingClass(prefix, round(px * scale, 2))
    : `${prefix}-[${fmt(px)}]`)
  if (parent && (!parentHasAutoLayout || node.sizing?.absolute)) {
    classes.push('absolute')
    if ((node.transform?.[4] ?? 0) !== 0) classes.push(lengthClass('left', node.transform?.[4] ?? 0))
    if ((node.transform?.[5] ?? 0) !== 0) classes.push(lengthClass('top', node.transform?.[5] ?? 0))
  }

  // Sizing (width, height, min/max, alignSelf, grid spans)
  const ancestorScale = ancestorScaleFactorsForNode(node)
  const wToken = resolveTokenCodeSyntax(document, node, 'width', 'tailwind')
  const hToken = resolveTokenCodeSyntax(document, node, 'height', 'tailwind')
  const darkWidth = twBoundDarkDimension(document, node, 'width', node.width, ctx.parents, ancestorScale.sx)
  const darkHeight = twBoundDarkDimension(document, node, 'height', node.height, ctx.parents, ancestorScale.sy)
  if (node.sizing?.width === 'fill') {
    classes.push('w-full')
    if (parent?.layout?.mode === 'horizontal') classes.push('flex-1')
  } else if (node.sizing?.width === 'hug') {
    classes.push('w-fit')
  } else if (node.sizing?.width === 'relative' && node.sizing.widthRatio) {
    classes.push(`w-[${round(node.sizing.widthRatio * 100, 2)}%]`)
  } else {
    classes.push(...tailwindLengthClasses('w', node.width, unit, scale, remBase, wToken))
    if (darkWidth !== undefined) {
      classes.push(...tailwindLengthClasses('w', darkWidth, unit, scale, remBase).map(c => `dark:${c}`))
    }
  }

  if (node.sizing?.height === 'fill') {
    classes.push('h-full')
    if (parent?.layout?.mode === 'vertical') classes.push('flex-1')
  } else if (node.sizing?.height === 'hug') {
    classes.push('h-fit')
  } else if (node.sizing?.height === 'relative' && node.sizing.heightRatio) {
    classes.push(`h-[${round(node.sizing.heightRatio * 100, 2)}%]`)
  } else {
    classes.push(...tailwindLengthClasses('h', node.height, unit, scale, remBase, hToken))
    if (darkHeight !== undefined) {
      classes.push(...tailwindLengthClasses('h', darkHeight, unit, scale, remBase).map(c => `dark:${c}`))
    }
  }

  if (node.sizing) {
    if (node.sizing.minWidth > 0.01) classes.push(...tailwindLengthClasses('min-w', node.sizing.minWidth, unit, scale, remBase))
    if (node.sizing.maxWidth > 0 && node.sizing.maxWidth < 1e6) classes.push(...tailwindLengthClasses('max-w', node.sizing.maxWidth, unit, scale, remBase))
    if (node.sizing.minHeight > 0.01) classes.push(...tailwindLengthClasses('min-h', node.sizing.minHeight, unit, scale, remBase))
    if (node.sizing.maxHeight > 0 && node.sizing.maxHeight < 1e6) classes.push(...tailwindLengthClasses('max-h', node.sizing.maxHeight, unit, scale, remBase))
    const alignSelf = node.sizing.alignSelf ? TAILWIND_SELF_ALIGN[node.sizing.alignSelf] : undefined
    if (alignSelf) classes.push(`self-${alignSelf}`)
    const justifySelf = node.sizing.justifySelf ? TAILWIND_SELF_ALIGN[node.sizing.justifySelf] : undefined
    if (justifySelf) classes.push(`justify-self-${justifySelf}`)
    if (parent?.layout?.mode === 'grid') {
      if (Number.isFinite(node.sizing.columnSpan) && Math.round(node.sizing.columnSpan) > 1) classes.push(`col-span-${Math.round(node.sizing.columnSpan)}`)
      if (Number.isFinite(node.sizing.rowSpan) && Math.round(node.sizing.rowSpan) > 1) classes.push(`row-span-${Math.round(node.sizing.rowSpan)}`)
      if (node.sizing.columnStart && node.sizing.columnStart > 0) classes.push(`col-start-${Math.round(node.sizing.columnStart)}`)
      if (node.sizing.rowStart && node.sizing.rowStart > 0) classes.push(`row-start-${Math.round(node.sizing.rowStart)}`)
    }
  }

  // Auto-layout (Flex & CSS Grid)
  if (hasAutoLayout && node.layout) {
    const layout = node.layout
    const space = (prefix: string, px: number) => (px === 0
      ? `${prefix}-0`
      : unit === 'px'
        ? twSpacingClass(prefix, round(px * scale, 2))
        : `${prefix}-[${fmt(px)}]`)
    if (layout.mode === 'grid') {
      classes.push('grid')
      if (layout.gridColumns?.length) {
        classes.push(`grid-cols-[${layout.gridColumns.map(t => formatTrackCss(t, unit, scale, remBase)).join('_')}]`)
      } else {
        classes.push(`grid-cols-${Math.max(1, layout.columns || 1)}`)
      }
      if (layout.gridRows?.length) {
        classes.push(`grid-rows-[${layout.gridRows.map(t => formatTrackCss(t, unit, scale, remBase)).join('_')}]`)
      }
    } else {
      const reversed = reversesLayoutFlow(layout)
      classes.push('flex')
      if (layout.mode === 'vertical') {
        classes.push(reversed ? 'flex-col-reverse' : 'flex-col')
      } else if (reversed) {
        classes.push('flex-row-reverse')
      }
      if (layout.wrap) classes.push('flex-wrap')
      const alignContent = tailwindAlignContent(layout)
      if (alignContent) classes.push(alignContent)
    }
    classes.push(...tailwindGapClasses(layout, layout.mode === 'horizontal', fmt, space))
    const j = tailwindJustify(layout.justify)
    if (j) classes.push(j)
    const a = tailwindAlignItems(layout.align)
    if (a) classes.push(a)
    if (layout.bordersAffectLayout) classes.push('box-border')
    const [pt, pr, pb, pl] = layout.padding
    if (pt || pr || pb || pl) {
      if (pt === pb && pr === pl && pt === pr) classes.push(space('p', pt))
      else if (pt === pb && pr === pl) classes.push(space('px', pr), space('py', pt))
      else {
        if (pt) classes.push(space('pt', pt))
        if (pr) classes.push(space('pr', pr))
        if (pb) classes.push(space('pb', pb))
        if (pl) classes.push(space('pl', pl))
      }
    }
  }
  if (node.clip && children.length > 0) classes.push('overflow-hidden')

  // Fills (solid, layered fills, gradients/image paints, text gradient clip and variables)
  classes.push(...tailwindTextFillClasses(node, document, ctx.parents))

  // Borders / Strokes (topmost visible stroke matches canvas stacking order)
  const strokes = visibleStrokes(node)
  if (strokes.length > 0) {
    const border = strokes[strokes.length - 1]
    const remainingStrokes = strokes.slice(0, -1).reverse()
    const strokeIndex = node.strokes?.indexOf(border) ?? -1
    const isSolidStroke = border.paint.kind === 'solid'
    const strokePath = isSolidStroke && strokeIndex >= 0 ? `strokes.${strokeIndex}.paint.color` : undefined
    const strokeBound = strokePath ? twBoundVariable(document, node, strokePath, ctx.parents) : {}
    const strokeToken = strokePath
      ? (resolveTokenCodeSyntax(document, node, strokePath, 'tailwind') ?? strokeBound.syntax)
      : undefined
    const strokeGradClass = !isSolidStroke ? tailwindGradientClass(border.paint, node.width, node.height) : undefined
    const strokeGradExpr = strokeGradClass ? strokeGradClass.slice('bg-['.length, -1) : undefined
    const strokeColor = isSolidStroke ? formatCssColor(border.paint.color, border.paint.opacity) : undefined
    const strokeClasses = (prefix: 'border' | 'outline') => [
      strokeToken ? tailwindColorTokenClass(prefix, strokeToken, border.paint.opacity) : `${prefix}-[${strokeColor}]`,
      ...(strokeBound.dark ? [`dark:${twColorUtility(prefix, strokeBound.dark, border.paint.opacity)}`] : []),
    ]
    const weights = node.strokeWeights ?? border.sideWeights
    const sideWeights = weights && weights.some(w => w > 0) ? weights : undefined
    if (node.kind === 'text') {
      if (isSolidStroke) {
        const width = sideWeights ? Math.max(...sideWeights) : border.width
        const alpha = Math.max(0, Math.min(1, border.paint.opacity))
        const tokenColor = (token: string) => {
          const cleaned = token.replace(/\s+/g, '_')
          if (alpha >= 0.999) return cleaned
          return `color-mix(in_srgb,${cleaned}_${round(alpha * 100)}%,transparent)`
        }
        const colorCss = strokeToken
          ? tokenColor(strokeToken)
          : formatCssColor(border.paint.color, border.paint.opacity)
        classes.push(`[-webkit-text-stroke:${fmt(width)}_${colorCss}]`)
        if (strokeBound.dark) {
          const darkCss = /^var\(/i.test(strokeBound.dark.trim())
            ? tokenColor(strokeBound.dark)
            : formatCssColor(strokeBound.dark, border.paint.opacity)
          classes.push(`dark:[-webkit-text-stroke:${fmt(width)}_${darkCss}]`)
        }
      } else {
        comments.push(`{/* Gradient text stroke (${safeComment(border.paint.kind)}) is not supported by CSS -webkit-text-stroke */}`)
      }
    } else if (!isSolidStroke) {
      if (strokeGradExpr) {
        if (sideWeights) {
          const [bt, br, bb, bl] = sideWeights
          if (bt > 0) classes.push(`border-t-[${fmt(bt)}]`)
          if (br > 0) classes.push(`border-r-[${fmt(br)}]`)
          if (bb > 0) classes.push(`border-b-[${fmt(bb)}]`)
          if (bl > 0) classes.push(`border-l-[${fmt(bl)}]`)
        } else {
          classes.push(`border-[${fmt(border.width)}]`)
        }
        classes.push(`[border-image:${strokeGradExpr}_1]`)
        comments.push(`{/* Gradient stroke (${safeComment(border.paint.kind)}): approximated via CSS border-image (does not follow border-radius) */}`)
      } else {
        comments.push(`{/* ${safeComment(border.paint.kind)} stroke omitted (no solid CSS border fallback) */}`)
      }
    } else if (border.align === 'outside' && !sideWeights) {
      classes.push(border.dash?.trim() ? 'outline-dashed' : 'outline', `outline-[${fmt(border.width)}]`, ...strokeClasses('outline'), 'outline-offset-0')
    } else {
      if (sideWeights) {
        const [bt, br, bb, bl] = sideWeights
        if (bt > 0) classes.push(`border-t-[${fmt(bt)}]`)
        if (br > 0) classes.push(`border-r-[${fmt(br)}]`)
        if (bb > 0) classes.push(`border-b-[${fmt(bb)}]`)
        if (bl > 0) classes.push(`border-l-[${fmt(bl)}]`)
      } else {
        classes.push(`border-[${fmt(border.width)}]`)
      }
      classes.push(...strokeClasses('border'))
      if (border.align === 'center') comments.push('{/* Stroke align: center (CSS border is inside-aligned) */}')
      if (border.dash?.trim()) classes.push('border-dashed')
    }
    if (remainingStrokes.length > 0) {
      const describeStroke = (s: Stroke) => s.paint.kind === 'solid'
        ? `${fmt(s.width)} ${formatCssColor(s.paint.color, s.paint.opacity)}`
        : `${fmt(s.width)} ${safeComment(s.paint.kind)} gradient`
      comments.push(`{/* Additional strokes: ${remainingStrokes.map(describeStroke).join('; ')} */}`)
    }
  }

  // Corner radii (ellipse, uniform, or individual corners)
  const radii = webCornerRadii(node, effectiveRadii(node))
  const radiusLimit = Math.min(Math.max(0, node.width), Math.max(0, node.height)) / 2
  const pill = radiusLimit > 0 && radii.every(r => r >= radiusLimit - 1e-6)
  if (node.kind === 'ellipse' || pill) {
    classes.push('rounded-full')
  } else if (radii.some(r => r > 0)) {
    if (unit === 'px') {
      if (uniformRadius(radii)) {
        const r = twRadiusClass(round(radii[0] * scale, 2), round(node.width * scale, 2), round(node.height * scale, 2))
        if (r) classes.push(r)
      } else {
        if (radii[0] > 0) classes.push(twCornerClass('tl', round(radii[0] * scale, 2)))
        if (radii[1] > 0) classes.push(twCornerClass('tr', round(radii[1] * scale, 2)))
        if (radii[2] > 0) classes.push(twCornerClass('br', round(radii[2] * scale, 2)))
        if (radii[3] > 0) classes.push(twCornerClass('bl', round(radii[3] * scale, 2)))
      }
    } else if (uniformRadius(radii)) {
      classes.push(`rounded-[${fmt(radii[0])}]`)
    } else {
      if (radii[0] > 0) classes.push(`rounded-tl-[${fmt(radii[0])}]`)
      if (radii[1] > 0) classes.push(`rounded-tr-[${fmt(radii[1])}]`)
      if (radii[2] > 0) classes.push(`rounded-br-[${fmt(radii[2])}]`)
      if (radii[3] > 0) classes.push(`rounded-bl-[${fmt(radii[3])}]`)
    }
    const cornerShape = tailwindCornerShapeClass(node)
    if (cornerShape) classes.push(cornerShape)
  }

  // Effects: shadows, inner shadows, blurs, backdrop-blur, liquid glass
  const effects = visibleEffects(node)
  const shadowParts: string[] = []
  const textShadow = node.kind === 'text'
  for (const fx of effects) {
    if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
      if (!isVisibleShadow(fx)) continue
      if (textShadow) {
        // CSS text-shadow has no inset form and no spread parameter.
        if (fx.kind === 'inner-shadow') continue
        const col = formatCssColor(fx.color || '#000000', fx.opacity)
        shadowParts.push(`${fmt(fx.x)}_${fmt(fx.y)}_${fmt(fx.radius)}_${col}`)
      } else {
        const prefix = fx.kind === 'inner-shadow' ? 'inset_' : ''
        const col = formatCssColor(fx.color || '#000000', fx.opacity)
        shadowParts.push(`${prefix}${fmt(fx.x)}_${fmt(fx.y)}_${fmt(fx.radius)}_${fmt(fx.spread)}_${col}`)
      }
    } else if (fx.kind === 'blur' || fx.kind === 'gaussian-blur') {
      classes.push(`blur-[${fmt(fx.radius)}]`)
    } else if (fx.kind === 'background-blur') {
      classes.push(`backdrop-blur-[${fmt(fx.radius)}]`)
    } else if (fx.kind === 'glass') {
      classes.push(`backdrop-blur-[${fmt(fx.radius > 0 ? fx.radius : 16)}]`)
      const g = fx.glass
      comments.push(
        `{/* Glass material: radius=${fmt(fx.radius)}${g ? `, depth=${round(g.depth, 2)}, refraction=${round(g.refraction, 2)}, dispersion=${round(g.dispersion, 2)}` : ''} */}`,
      )
    } else if (fx.kind === 'noise' || fx.kind === 'texture' || fx.kind === 'motion-blur' || fx.kind === 'zoom-blur') {
      comments.push(`{/* ${fx.kind} effect approximated; native parameters remain in source */}`)
    }
  }
  if (shadowParts.length > 0) {
    classes.push(textShadow ? `[text-shadow:${shadowParts.join(',')}]` : `shadow-[${shadowParts.join(',')}]`)
  }

  // Opacity & Blend Mode
  if (node.opacity < 1) classes.push(`opacity-[${round(node.opacity, 3)}]`)
  if (node.blend && TAILWIND_BLEND_MODES.has(node.blend)) {
    classes.push(`mix-blend-${node.blend}`)
  }

  // Text typography (pushed before the class attribute is assembled)
  if (node.kind === 'text') {
    const ts = node.textStyle
    const family = resolveDocumentFontFamily(document, ts?.fontId)
    const familyToken = family ? twFontFamilyToken(family) : undefined
    if (familyToken) classes.push(`font-[family-name:${familyToken}]`)
    if (unit === 'px') classes.push(twFontSizeClass(round(node.fontSize * scale, 2), 'px'))
    else classes.push(`text-[${fmt(node.fontSize)}]`)
    if (ts?.weight && ts.weight !== 400) classes.push(twFontWeightClass(ts.weight))
    if (ts?.italic) classes.push('italic')
    const leading = unit === 'px'
      ? twLineHeightClass(ts?.lineHeight ?? 0, ts?.lineHeightPixels !== undefined ? round(ts.lineHeightPixels * scale, 2) : undefined, 'px')
      : (ts?.lineHeightPixels !== undefined ? `leading-[${fmt(ts.lineHeightPixels)}]`
        : ts?.lineHeight && Math.abs(ts.lineHeight - 1.35) > 1e-6 ? `leading-[${round(ts.lineHeight, 3)}]` : undefined)
    if (leading) classes.push(leading)
    if (ts?.letterSpacing) classes.push(`tracking-[${fmt(ts.letterSpacing)}]`)
    if (ts?.align === 'center') classes.push('text-center')
    else if (ts?.align === 'end') classes.push('text-right')
    else if (ts?.align === 'justify') classes.push('text-justify')
    if (ts?.textCase === 'upper') classes.push('uppercase')
    else if (ts?.textCase === 'lower') classes.push('lowercase')
    else if (ts?.textCase === 'title') classes.push('capitalize')
    else if (ts?.textCase === 'smallCaps') classes.push('[font-variant-caps:small-caps]')
    else if (ts?.textCase === 'smallCapsForced') classes.push('[font-variant-caps:all-small-caps]')
    if (ts?.truncation === 'ending') {
      classes.push(ts.maxLines && ts.maxLines > 1 ? `line-clamp-${ts.maxLines}` : 'truncate')
    }
    const decoration = twTextDecoration(node)
    if (decoration.underline && decoration.lineThrough) classes.push('[text-decoration-line:underline_line-through]')
    else if (decoration.underline) classes.push('underline')
    else if (decoration.lineThrough) classes.push('line-through')
  }

  // Token binding comments
  const tokens = boundTokenNotes(document, node, 'tailwind')
  if (tokens.length > 0) {
    comments.push(`{/* Tokens: ${tokens.join('; ')} */}`)
  }

  const classAttr = extraClassNameExpr
    ? `className={\`${escapeJsTemplateLiteral(classes.join(' '))} \${${extraClassNameExpr}}\`.trim()}`
    : `className="${escapeJsxAttr(classes.join(' '))}"`

  const out: string[] = [...comments]
  if (node.kind === 'text') {
    const listKind = node.textStyle?.list
    if (listKind === 'bullet' || listKind === 'ordered') {
      const listTag = listKind === 'ordered' ? 'ol' : 'ul'
      const listClasses = [...classes, listKind === 'ordered' ? 'list-decimal' : 'list-disc', 'list-inside']
      const listClassAttr = extraClassNameExpr
        ? `className={\`${escapeJsTemplateLiteral(listClasses.join(' '))} \${${extraClassNameExpr}}\`.trim()}`
        : `className="${escapeJsxAttr(listClasses.join(' '))}"`
      const items = renderTailwindListItems(document, node, unit, scale, remBase)
      out.push(`<${listTag} ${listClassAttr}>${items}</${listTag}>`)
    } else {
      const segments = resolveCodegenTextRuns(node)
      const content = segments
        ? renderTailwindTextRuns(document, segments, unit, scale, remBase)
        : escapeJsxText(node.text)
      out.push(`<p ${classAttr}>${content}</p>`)
    }
  } else if (children.length > 0) {
    const orderedChildren = node.layout?.mode === 'grid' && reversesLayoutFlow(node.layout)
      ? [...children].reverse()
      : children
    out.push(`<div ${classAttr}>`)
    for (const child of orderedChildren) {
      out.push(...indentLines(renderTailwindNode(ctx, child, depth + 1, node), 1))
    }
    out.push('</div>')
  } else {
    out.push(`<div ${classAttr} />`)
  }

  ctx.visited.delete(node.id)
  return out
}

function generateReactTailwind(ctx: TraversalContext, nodes: DesignNode[], wrapComponent: boolean): string {
  if (!wrapComponent) {
    return nodes
      .map(n => {
        const { comments, body } = splitLeadingJsxComments(renderTailwindNode(ctx, n, 0, undefined))
        return [...comments, ...body].join('\n')
      })
      .join('\n\n')
  }
  const usedNames = new Set<string>()
  const uniqueComponentName = (base: string): string => {
    if (!usedNames.has(base)) {
      usedNames.add(base)
      return base
    }
    let sequence = 2
    while (usedNames.has(`${base}${sequence}`)) sequence += 1
    const name = `${base}${sequence}`
    usedNames.add(name)
    return name
  }
  return nodes
    .map(n => {
      const compName = uniqueComponentName(toComponentName(n.name))
      const { comments, body } = splitLeadingJsxComments(renderTailwindNode(ctx, n, 0, undefined, 'className'))
      const bodyLines = body.length ? body : ['<></>']
      return [
        `export interface ${compName}Props {`,
        `  className?: string`,
        `}`,
        ``,
        `export function ${compName}({ className = '' }: ${compName}Props) {`,
        ...comments.map(comment => `  ${comment}`),
        `  return (`,
        ...indentLines(bodyLines, 2),
        `  )`,
        `}`,
      ].join('\n')
    })
    .join('\n\n')
}

function swiftFontWeight(weight: number): string {
  if (weight <= 150) return '.ultraLight'
  if (weight <= 250) return '.thin'
  if (weight <= 350) return '.light'
  if (weight <= 450) return '.regular'
  if (weight <= 550) return '.medium'
  if (weight <= 650) return '.semibold'
  if (weight <= 750) return '.bold'
  if (weight <= 850) return '.heavy'
  return '.black'
}

function swiftUnitPointsForAngle(angleDeg: number): [string, string] {
  const rad = (angleDeg * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const sx = round(0.5 - dx * 0.5, 2)
  const sy = round(0.5 - dy * 0.5, 2)
  const ex = round(0.5 + dx * 0.5, 2)
  const ey = round(0.5 + dy * 0.5, 2)
  if (sx === 0 && sy === 0.5 && ex === 1 && ey === 0.5) return ['.leading', '.trailing']
  if (sx === 0.5 && sy === 0 && ex === 0.5 && ey === 1) return ['.top', '.bottom']
  if (sx === 0 && sy === 0 && ex === 1 && ey === 1) return ['.topLeading', '.bottomTrailing']
  return [`UnitPoint(x: ${sx}, y: ${sy})`, `UnitPoint(x: ${ex}, y: ${ey})`]
}

function swiftShapeExpr(node: DesignNode, scale: number): string {
  if (node.kind === 'ellipse') return 'Ellipse()'
  const radii = effectiveRadii(node).map(r => round(r * scale, 2)) as [number, number, number, number]
  if (radii.every(r => r === 0)) return 'Rectangle()'
  if (uniformRadius(radii)) return `RoundedRectangle(cornerRadius: ${radii[0]}, style: .continuous)`
  return `UnevenRoundedRectangle(topLeadingRadius: ${radii[0]}, bottomLeadingRadius: ${radii[3]}, bottomTrailingRadius: ${radii[2]}, topTrailingRadius: ${radii[1]})`
}

function visibleFillEntries(node: DesignNode): { paint: Paint; index: number }[] {
  return (node.fills ?? []).flatMap((paint, index) => (paint.visible && paint.opacity > 0 ? [{ paint, index }] : []))
}

function swiftPaintExpr(paint: Paint, node: DesignNode, scale: number): { expr: string; note?: string } | undefined {
  if (paint.kind === 'solid' && paint.color) return { expr: hexToSwiftColor(paint.color, paint.opacity) }
  if ((paint.kind === 'linear' || paint.kind === 'radial' || paint.kind === 'angular' || paint.kind === 'diamond') && paint.stops?.length >= 2) {
    const stops = [...paint.stops]
      .sort((left, right) => left.offset - right.offset)
      .map(s => `.init(color: ${hexToSwiftColor(s.color, paint.opacity)}, location: ${round(s.offset, 3)})`)
      .join(', ')
    if (paint.kind === 'linear') {
      const [startPt, endPt] = swiftUnitPointsForAngle(paint.angle ?? 180)
      return { expr: `LinearGradient(stops: [${stops}], startPoint: ${startPt}, endPoint: ${endPt})` }
    }
    if (paint.kind === 'angular') {
      const startAngle = round((((paint.angle ?? 0) % 360) + 360) % 360, 2)
      return {
        expr: `AngularGradient(stops: [${stops}], center: .center, startAngle: .degrees(${startAngle}), endAngle: .degrees(${round(startAngle + 360, 2)}))`,
      }
    }
    const radius = round((Math.max(node.width, node.height) / 2) * scale, 2)
    return {
      expr: `RadialGradient(stops: [${stops}], center: .center, startRadius: 0, endRadius: ${radius})`,
      ...(paint.kind === 'diamond' ? { note: 'Diamond gradient approximated with RadialGradient (SwiftUI has no native diamond gradient)' } : {}),
    }
  }
  if (paint.kind === 'mesh' && paint.mesh?.points?.length) {
    const pts = paint.mesh.points.slice(0, 16)
    const cols = Math.max(1, Math.round(paint.mesh.columns || 1))
    const rows = Math.max(1, Math.round(paint.mesh.rows || 1))
    const note = `Mesh gradient (${cols}x${rows}, ${paint.mesh.points.length} points) approximated with LinearGradient; on iOS 18+ use MeshGradient(width: ${cols}, height: ${rows}, ...)`
    if (pts.length === 1) {
      return { expr: hexToSwiftColor(pts[0].color, paint.opacity * (pts[0].opacity ?? 1)), note }
    }
    const stops = pts
      .map((pt, idx) => `.init(color: ${hexToSwiftColor(pt.color, paint.opacity * (pt.opacity ?? 1))}, location: ${round(idx / (pts.length - 1), 3)})`)
      .join(', ')
    return {
      expr: `LinearGradient(stops: [${stops}], startPoint: .topLeading, endPoint: .bottomTrailing)`,
      note,
    }
  }
  return undefined
}

/** Bottom-to-top paint layers, matching CSS background-image stacking. */
function swiftFillLayers(document: DesignDocument, node: DesignNode, scale: number): { layers: string[]; notes: string[] } {
  const layers: string[] = []
  const notes: string[] = []
  for (const { paint, index } of visibleFillEntries(node)) {
    const token = paint.kind === 'solid'
      ? resolveTokenCodeSyntax(document, node, `fills.${index}.color`, 'swiftui')
      : undefined
    if (token) {
      layers.push(token)
      continue
    }
    const resolved = swiftPaintExpr(paint, node, scale)
    if (resolved) {
      layers.push(resolved.expr)
      if (resolved.note) notes.push(resolved.note)
    }
  }
  return { layers, notes }
}

function strokeDashValues(dash: string | undefined, scale: number): { values: number[]; invalid: boolean } {
  if (!dash?.trim()) return { values: [], invalid: false }
  const parts = dash.trim().split(/[\s,]+/).filter(Boolean)
  if (!parts.length) return { values: [], invalid: false }
  const values: number[] = []
  for (const part of parts) {
    const n = Number(part)
    if (!Number.isFinite(n) || n < 0) return { values: [], invalid: true }
    values.push(round(n * scale, 2))
  }
  return { values, invalid: false }
}

function swiftBlendMode(blend: DesignNode['blend']): string | undefined {
  const map: Record<string, string> = {
    multiply: '.multiply',
    screen: '.screen',
    overlay: '.overlay',
    darken: '.darken',
    lighten: '.lighten',
    'color-dodge': '.colorDodge',
    'color-burn': '.colorBurn',
    'hard-light': '.hardLight',
    'soft-light': '.softLight',
    difference: '.difference',
    exclusion: '.exclusion',
    hue: '.hue',
    saturation: '.saturation',
    color: '.color',
    luminosity: '.luminosity',
    'plus-lighter': '.plusLighter',
    'plus-darker': '.plusDarker',
  }
  return map[blend]
}

/** SwiftUI 3D pose modifiers. SwiftUI has no preserve-3d or backface-visibility
 * modifiers, so those remain explicit comments instead of being dropped. */
function swiftSpatialModifiers(node: DesignNode, scale: number): string[] {
  const spatial = node.spatial
  if (!spatial) return []
  const lines: string[] = []
  const { pose, perspective, preserve3d } = visibleSpatial(node)
  if (preserve3d) lines.push('  // preserve3d: SwiftUI has no direct preserve-3d modifier; compose layers inside a ZStack')
  if (perspective?.origin) lines.push(`  // perspective origin: ${formatSpatialOrigin(perspective.origin).replace('_', ' ')}`)
  if (pose) {
    const [ox, oy] = pose.origin
    const center = Math.abs(ox - 0.5) < 1e-6 && Math.abs(oy - 0.5) < 1e-6
    const anchor = center ? '.center' : `UnitPoint(x: ${round(ox, 4)}, y: ${round(oy, 4)})`
    const relativePerspective = perspective
      ? round(Math.max(0.01, Math.min(1, Math.max(node.width, node.height) / Math.max(1, perspective.distance))), 3)
      : undefined
    const perspectiveArg = relativePerspective !== undefined ? `, perspective: ${relativePerspective}` : ''
    const rotations: [number, number, number][] = [
      [pose.rotateX, 1, 0],
      [pose.rotateY, 0, 1],
      [pose.rotateZ, 0, 0],
    ]
    for (const [angle, x, y] of rotations) {
      if (!angle) continue
      const z = x === 0 && y === 0 ? 1 : 0
      lines.push(`  .rotation3DEffect(.degrees(${round(angle, 2)}), axis: (x: ${x}, y: ${y}, z: ${z}), anchor: ${anchor}${perspectiveArg})`)
    }
    if (pose.depth) lines.push(`  .offset(z: ${round(pose.depth * scale, 2)})`)
    if (!pose.backfaceVisible) lines.push('  // backface hidden: SwiftUI has no direct backface-visibility modifier')
    if (pose.extrusion && pose.extrusion.depth > 0) {
      lines.push(`  // 3D extrusion: depth=${round(pose.extrusion.depth * scale, 2)}${pose.extrusion.color ? `, side=${safeComment(pose.extrusion.color)}` : ''}, lighting=${round(pose.extrusion.lighting ?? 0.5, 3)}`)
    }
  } else if (perspective) {
    lines.push(`  // perspective: distance=${round(perspective.distance * scale, 2)} (apply with .rotation3DEffect perspective in SwiftUI)`)
  }
  if (spatial.perspective && !spatial.perspective.visible) lines.push('  // perspective: hidden')
  if (spatial.pose && !spatial.pose.visible) lines.push('  // 3D transform: hidden')
  return lines
}

function swiftContainerFrameAlignment(
  node: DesignNode,
  hasAutoLayout: boolean,
  hasChildren: boolean,
): string | undefined {
  if (hasAutoLayout && node.layout) {
    const layout = node.layout
    const hAxis = (value: string | undefined): 'leading' | 'center' | 'trailing' => {
      if (value === 'center' || value === 'unsafe-center' || value === 'space-around' || value === 'space-evenly') return 'center'
      if (value === 'end' || value === 'unsafe-end') return 'trailing'
      return 'leading'
    }
    const vAxis = (value: string | undefined): 'top' | 'center' | 'bottom' => {
      if (value === 'center' || value === 'unsafe-center' || value === 'space-around' || value === 'space-evenly') return 'center'
      if (value === 'end' || value === 'unsafe-end') return 'bottom'
      return 'top'
    }
    let h: 'leading' | 'center' | 'trailing'
    let v: 'top' | 'center' | 'bottom'
    if (layout.mode === 'vertical') {
      h = hAxis(layout.wrap ? (layout.alignContent ?? layout.sketchWrapAlignment ?? 'start') : layout.align)
      v = vAxis(layout.justify)
    } else if (layout.mode === 'horizontal') {
      h = hAxis(layout.justify)
      v = vAxis(layout.wrap ? (layout.alignContent ?? layout.sketchWrapAlignment ?? layout.align) : layout.align)
    } else {
      h = hAxis(layout.justify)
      v = vAxis(layout.align)
    }
    if (v === 'top') return h === 'leading' ? '.topLeading' : h === 'trailing' ? '.topTrailing' : '.top'
    if (v === 'bottom') return h === 'leading' ? '.bottomLeading' : h === 'trailing' ? '.bottomTrailing' : '.bottom'
    return h === 'leading' ? '.leading' : h === 'trailing' ? '.trailing' : '.center'
  }
  return hasChildren ? '.topLeading' : undefined
}

function swiftRelativeRatios(node: DesignNode): { widthRatio?: number; heightRatio?: number } {
  const sizing = node.sizing
  if (!sizing) return {}
  const widthRatio = sizing.width === 'relative' && sizing.widthRatio !== undefined && Number.isFinite(sizing.widthRatio) && sizing.widthRatio > 0
    ? round(Math.max(0, Math.min(1, sizing.widthRatio)), 4)
    : undefined
  const heightRatio = sizing.height === 'relative' && sizing.heightRatio !== undefined && Number.isFinite(sizing.heightRatio) && sizing.heightRatio > 0
    ? round(Math.max(0, Math.min(1, sizing.heightRatio)), 4)
    : undefined
  return { ...(widthRatio !== undefined ? { widthRatio } : {}), ...(heightRatio !== undefined ? { heightRatio } : {}) }
}

function swiftFrameModifier(node: DesignNode, scale: number, alignment?: string): string | undefined {
  const w = round(node.width * scale, 2)
  const h = round(node.height * scale, 2)
  const sizing = node.sizing
  const { widthRatio, heightRatio } = swiftRelativeRatios(node)
  const widthMode = widthRatio !== undefined ? 'relative' : sizing?.width
  const heightMode = heightRatio !== undefined ? 'relative' : sizing?.height
  const minW = sizing && sizing.minWidth > 0.01 ? round(sizing.minWidth * scale, 2) : undefined
  const maxW = sizing && sizing.maxWidth > 0 && sizing.maxWidth < 1e6 ? round(sizing.maxWidth * scale, 2) : undefined
  const minH = sizing && sizing.minHeight > 0.01 ? round(sizing.minHeight * scale, 2) : undefined
  const maxH = sizing && sizing.maxHeight > 0 && sizing.maxHeight < 1e6 ? round(sizing.maxHeight * scale, 2) : undefined
  const flexible = widthMode === 'fill' || heightMode === 'fill'
    || minW !== undefined || maxW !== undefined || minH !== undefined || maxH !== undefined
  const alignArg = alignment && alignment !== '.center' ? `alignment: ${alignment}` : undefined
  if (!flexible) {
    const fixed: string[] = []
    if (widthMode !== 'hug' && widthMode !== 'relative') fixed.push(`width: ${w}`)
    if (heightMode !== 'hug' && heightMode !== 'relative') fixed.push(`height: ${h}`)
    if (!fixed.length) return undefined
    if (alignArg) fixed.push(alignArg)
    return `.frame(${fixed.join(', ')})`
  }
  const args: string[] = []
  if (widthMode === 'fill') {
    if (minW !== undefined) args.push(`minWidth: ${minW}`)
    args.push('maxWidth: .infinity')
  } else if (widthMode === 'hug' || widthMode === 'relative') {
    if (minW !== undefined) args.push(`minWidth: ${minW}`)
    if (maxW !== undefined) args.push(`maxWidth: ${maxW}`)
  } else if (minW !== undefined || maxW !== undefined) {
    if (minW !== undefined) args.push(`minWidth: ${minW}`)
    args.push(`idealWidth: ${w}`)
    if (maxW !== undefined) args.push(`maxWidth: ${maxW}`)
  } else {
    args.push(`minWidth: ${w}`, `maxWidth: ${w}`)
  }
  if (heightMode === 'fill') {
    if (minH !== undefined) args.push(`minHeight: ${minH}`)
    args.push('maxHeight: .infinity')
  } else if (heightMode === 'hug' || heightMode === 'relative') {
    if (minH !== undefined) args.push(`minHeight: ${minH}`)
    if (maxH !== undefined) args.push(`maxHeight: ${maxH}`)
  } else if (minH !== undefined || maxH !== undefined) {
    if (minH !== undefined) args.push(`minHeight: ${minH}`)
    args.push(`idealHeight: ${h}`)
    if (maxH !== undefined) args.push(`maxHeight: ${maxH}`)
  } else {
    args.push(`minHeight: ${h}`, `maxHeight: ${h}`)
  }
  if (!args.length) return undefined
  if (alignArg) args.push(alignArg)
  return `.frame(${args.join(', ')})`
}

function swiftTextRunLines(
  document: DesignDocument,
  node: DesignNode,
  segments: CodegenTextSegment[],
  scale: number,
  baseFill: string | undefined,
): string[] {
  const baseFamily = document.fonts?.[node.textStyle?.fontId ?? 'default']?.family ?? 'System'
  const baseWeight = node.textStyle?.weight ?? 400
  const baseSize = round(node.fontSize * scale, 2)
  const baseDecoration = twTextDecoration(node)
  const lines: string[] = []
  segments.forEach((segment, index) => {
    const run = segment.run
    const runText = applyTextCaseLiteral(segment.text, run.textCase)
    const family = run.fontId ? (document.fonts?.[run.fontId]?.family ?? baseFamily) : baseFamily
    const fontSize = run.fontSize !== undefined ? round(run.fontSize * scale, 2) : baseSize
    const weight = run.weight ?? baseWeight
    const weightMod = run.weight !== undefined || weight !== 400 ? `.weight(${swiftFontWeight(weight)})` : ''
    const mods: string[] = [
      family === 'System'
        ? `.font(.system(size: ${fontSize})${weightMod})`
        : `.font(.custom(${escapeStringLiteral(family, false)}, size: ${fontSize})${weightMod})`,
    ]
    if (run.italic ?? node.textStyle?.italic) mods.push('.italic()')
    const underline = run.underline !== undefined ? run.underline : baseDecoration.underline
    const lineThrough = run.strikethrough !== undefined ? run.strikethrough : baseDecoration.lineThrough
    if (underline) mods.push('.underline()')
    if (lineThrough) mods.push('.strikethrough()')
    const tracking = run.letterSpacing ?? node.textStyle?.letterSpacing
    if (tracking) mods.push(`.tracking(${round(tracking * scale, 2)})`)
    if (run.baselineOffset) mods.push(`.baselineOffset(${round(run.baselineOffset * scale, 2)})`)
    if (run.color && parseColorRgba(run.color)) mods.push(`.foregroundStyle(${hexToSwiftColor(run.color)})`)
    else if (baseFill) mods.push(`.foregroundStyle(${baseFill})`)
    lines.push(`${index === 0 ? '' : '+ '}Text(${escapeStringLiteral(runText, false)})`)
    for (const mod of mods) lines.push(`  ${mod}`)
  })
  return lines
}

function renderSwiftUINode(
  ctx: TraversalContext,
  node: DesignNode,
  depth: number,
  parent: DesignNode | undefined,
): string[] {
  if (depth >= ctx.maxDepth || ctx.count >= ctx.maxNodes) {
    return ['// ... truncated (codegen depth/node limit)']
  }
  if (ctx.visited.has(node.id)) {
    return [`// cycle skipped: ${safeComment(node.name)}`]
  }
  ctx.visited.add(node.id)
  ctx.count += 1

  const { document, scale } = ctx
  const lines: string[] = []
  const tokens = boundTokenNotes(document, node, 'swiftui')
  for (const note of tokens) lines.push(`// Token ${note}`)

  const children = visibleChildNodes(document, node)
  const { layers: fillLayers, notes: fillNotes } = swiftFillLayers(document, node, scale)
  for (const note of fillNotes) lines.push(`// ${note}`)
  const fill = fillLayers[fillLayers.length - 1]
  const shape = swiftShapeExpr(node, scale)
  const radii = effectiveRadii(node)
  const hasAutoLayout = !!node.layout && node.layout.mode !== 'none'
  const flowChildren = hasAutoLayout ? children.filter(child => !child.sizing?.absolute) : children
  const absoluteChildren = hasAutoLayout ? children.filter(child => !!child.sizing?.absolute) : []

  if (node.kind === 'text') {
    const segments = resolveCodegenTextRuns(node)
    const listKind = node.textStyle?.list
    const family = document.fonts?.[node.textStyle?.fontId ?? 'default']?.family ?? 'System'
    const fontSize = round(node.fontSize * scale, 2)
    const weight = node.textStyle?.weight ?? 400
    const weightMod = weight !== 400 ? `.weight(${swiftFontWeight(weight)})` : ''
    const baseFontMod = family === 'System'
      ? `.font(.system(size: ${fontSize})${weightMod})`
      : `.font(.custom(${escapeStringLiteral(family, false)}, size: ${fontSize})${weightMod})`
    const decoration = twTextDecoration(node)
    if (listKind === 'bullet' || listKind === 'ordered') {
      const paragraphs = node.text.split('\n')
      const itemGap = round((node.textStyle?.paragraphSpacing && node.textStyle.paragraphSpacing > 0 ? node.textStyle.paragraphSpacing : 4) * scale, 2)
      const markerGap = round(6 * scale, 2)
      lines.push(`// List: ${listKind}`)
      lines.push(`VStack(alignment: .leading, spacing: ${itemGap}) {`)
      let cursor = 0
      paragraphs.forEach((itemText, idx) => {
        const start = cursor
        const end = start + itemText.length
        cursor = end + 1
        const marker = listKind === 'ordered' ? `${idx + 1}.` : '•'
        lines.push(`  HStack(alignment: .firstTextBaseline, spacing: ${markerGap}) {`)
        lines.push(`    Text(${escapeStringLiteral(marker, false)})`)
        const lineSegments = segments && end > start ? sliceCodegenTextSegments(segments, start, end) : undefined
        if (lineSegments && lineSegments.length) {
          lines.push('    (')
          lines.push(...indentLines(swiftTextRunLines(document, node, lineSegments, scale, fill), 3))
          lines.push('    )')
        } else {
          lines.push(`    Text(${escapeStringLiteral(itemText, false)})`)
          if (node.textStyle?.italic) lines.push('      .italic()')
          if (decoration.underline) lines.push('      .underline()')
          if (decoration.lineThrough) lines.push('      .strikethrough()')
          if (node.textStyle?.letterSpacing) lines.push(`      .tracking(${round(node.textStyle.letterSpacing * scale, 2)})`)
        }
        lines.push('  }')
      })
      lines.push('}')
      lines.push(`  ${baseFontMod}`)
    } else if (segments) {
      if (fillLayers.length > 1) lines.push(`  // Text uses the top fill; ${fillLayers.length - 1} underlying fill(s) omitted`)
      lines.push('(')
      lines.push(...indentLines(swiftTextRunLines(document, node, segments, scale, fill), 1))
      lines.push(')')
    } else {
      lines.push(`Text(${escapeStringLiteral(node.text, false)})`)
      lines.push(`  ${baseFontMod}`)
      if (node.textStyle?.italic) lines.push('  .italic()')
      if (decoration.underline) lines.push('  .underline()')
      if (decoration.lineThrough) lines.push('  .strikethrough()')
      if (node.textStyle?.letterSpacing) lines.push(`  .tracking(${round(node.textStyle.letterSpacing * scale, 2)})`)
    }
    const effectiveLineHeight = resolveEffectiveLineHeightPx(node)
    if (effectiveLineHeight !== undefined) {
      const extraSpacing = round(Math.max(0, effectiveLineHeight - node.fontSize) * scale, 2)
      lines.push(`  .lineSpacing(${extraSpacing})`)
    }
    if (node.textStyle?.align === 'center') lines.push('  .multilineTextAlignment(.center)')
    else if (node.textStyle?.align === 'end') lines.push('  .multilineTextAlignment(.trailing)')
    if (node.textStyle?.textCase === 'upper') lines.push('  .textCase(.uppercase)')
    else if (node.textStyle?.textCase === 'lower') lines.push('  .textCase(.lowercase)')
    else if (node.textStyle?.textCase === 'title' || node.textStyle?.textCase === 'smallCaps' || node.textStyle?.textCase === 'smallCapsForced') {
      lines.push(`  // textCase: ${safeComment(node.textStyle.textCase)} (SwiftUI has no direct textCase equivalent)`)
    }
    if (node.textStyle?.truncation === 'ending') {
      const limit = node.textStyle.maxLines && Number.isFinite(node.textStyle.maxLines) && node.textStyle.maxLines > 0
        ? Math.round(node.textStyle.maxLines)
        : 1
      lines.push(`  .lineLimit(${limit})`)
    }
    if ((listKind === 'bullet' || listKind === 'ordered' || !segments) && fill) lines.push(`  .foregroundStyle(${fill})`)
  } else if (hasAutoLayout && node.layout?.mode === 'grid') {
    const layout = node.layout
    const orderedChildren = reversesLayoutFlow(layout) ? [...flowChildren].reverse() : flowChildren
    const hasSpans = orderedChildren.some(c => (c.sizing?.columnSpan ?? 1) > 1 || (c.sizing?.rowSpan ?? 1) > 1)
    const spacing = round((layout.gap ?? 0) * scale, 2)
    if (hasSpans) {
      lines.push(`Grid(horizontalSpacing: ${spacing}, verticalSpacing: ${round((layout.lineGap ?? layout.gap ?? 0) * scale, 2)}) {`)
      const cols = Math.max(1, layout.gridColumns?.length || layout.columns || 1)
      let rowBuf: DesignNode[] = []
      let colAcc = 0
      const flushRow = () => {
        if (!rowBuf.length) return
        lines.push('  GridRow {')
        for (const child of rowBuf) {
          const rendered = renderSwiftUINode(ctx, child, depth + 1, node)
          const span = Math.round(child.sizing?.columnSpan ?? 1)
          const rowSpan = Math.round(child.sizing?.rowSpan ?? 1)
          if (span > 1) {
            rendered.push(`  .gridCellColumns(${span})`)
          }
          if (rowSpan > 1) {
            rendered.push(`  // rowSpan: ${rowSpan} (SwiftUI Grid has no native row-span modifier; compose nested rows or custom Layout)`)
          }
          lines.push(...indentLines(rendered, 2))
        }
        lines.push('  }')
        rowBuf = []
        colAcc = 0
      }
      for (const child of orderedChildren) {
        const span = Math.max(1, Math.round(child.sizing?.columnSpan ?? 1))
        if (colAcc > 0 && colAcc + span > cols) flushRow()
        rowBuf.push(child)
        colAcc += span
        if (colAcc >= cols) flushRow()
      }
      flushRow()
      lines.push('}')
    } else {
      const colSpecs = layout.gridColumns?.length
        ? layout.gridColumns.map(t =>
          t.mode === 'fixed'
            ? `GridItem(.fixed(${round(t.value * scale, 2)}), spacing: ${spacing})`
            : `GridItem(.flexible(), spacing: ${spacing})`)
        : Array.from({ length: Math.max(1, layout.columns || 1) }, () => `GridItem(.flexible(), spacing: ${spacing})`)
      lines.push(`LazyVGrid(columns: [${colSpecs.join(', ')}], spacing: ${round((layout.lineGap ?? layout.gap ?? 0) * scale, 2)}) {`)
      for (const child of orderedChildren) {
        lines.push(...indentLines(renderSwiftUINode(ctx, child, depth + 1, node), 1))
      }
      if (!orderedChildren.length) lines.push(`  // ${safeComment(node.name)}`)
      lines.push('}')
    }
  } else if (hasAutoLayout && (node.layout?.mode === 'horizontal' || node.layout?.mode === 'vertical')) {
    const layout = node.layout
    const orderedChildren = reversesLayoutFlow(layout) ? [...flowChildren].reverse() : flowChildren
    const isH = layout.mode === 'horizontal'
    const stack = isH ? 'HStack' : 'VStack'
    const alignment = isH
      ? (layout.align === 'center' || layout.align === 'unsafe-center' ? '.center'
        : layout.align === 'end' || layout.align === 'unsafe-end' ? '.bottom' : '.top')
      : (layout.align === 'center' || layout.align === 'unsafe-center' ? '.center'
        : layout.align === 'end' || layout.align === 'unsafe-end' ? '.trailing' : '.leading')
    if (isH && layout.wrap) {
      ctx.usesHorizontalWrap = true
      lines.push(`FutureoxHorizontalFlow(columnGap: ${round(layout.gap * scale, 2)}, rowGap: ${round((layout.lineGap ?? layout.gap) * scale, 2)}, itemAlignment: ${escapeStringLiteral(layout.align, false)}, justify: ${escapeStringLiteral(layout.justify, false)}, distributeRows: ${layout.alignContent === 'space-between'}, hugHeight: ${node.sizing?.height === 'hug'}) {`)
    } else if (!isH && layout.wrap) {
      ctx.usesVerticalWrap = true
      lines.push(`FutureoxVerticalFlow(rowGap: ${round(layout.gap * scale, 2)}, columnGap: ${round((layout.lineGap ?? layout.gap) * scale, 2)}, itemAlignment: ${escapeStringLiteral(layout.align, false)}, justify: ${escapeStringLiteral(layout.justify, false)}, distributeColumns: ${layout.alignContent === 'space-between'}, hugWidth: ${node.sizing?.width === 'hug'}) {`)
    } else lines.push(`${stack}(alignment: ${alignment}, spacing: ${round(layout.gap * scale, 2)}) {`)
    if (orderedChildren.length > 0) {
      const spaceBetween = layout.justify === 'space-between'
      for (let index = 0; index < orderedChildren.length; index += 1) {
        lines.push(...indentLines(renderSwiftUINode(ctx, orderedChildren[index], depth + 1, node), 1))
        if (spaceBetween && index < orderedChildren.length - 1) lines.push('  Spacer()')
      }
    } else {
      lines.push(`  // ${safeComment(node.name)}`)
    }
    lines.push('}')
  } else if (children.length > 0) {
    lines.push('ZStack(alignment: .topLeading) {')
    for (const child of children) {
      const rendered = renderSwiftUINode(ctx, child, depth + 1, node)
      const ox = round((child.transform?.[4] ?? 0) * scale, 2)
      const oy = round((child.transform?.[5] ?? 0) * scale, 2)
      if (ox !== 0 || oy !== 0) rendered.push(`  .offset(x: ${ox}, y: ${oy})`)
      lines.push(...indentLines(rendered, 1))
    }
    lines.push('}')
  } else if (fillLayers.length > 1) {
    lines.push('ZStack {')
    for (const layer of fillLayers) lines.push(`  ${shape}.fill(${layer})`)
    lines.push('}')
  } else {
    lines.push(shape)
    if (fill) lines.push(`  .fill(${fill})`)
  }

  // Padding (before frame/background so it applies inside the container)
  if (hasAutoLayout && node.layout) {
    const [pt, pr, pb, pl] = node.layout.padding.map(v => round(v * scale, 2))
    if (pt || pr || pb || pl) {
      if (pt === pb && pr === pl && pt === pr) lines.push(`  .padding(${pt})`)
      else lines.push(`  .padding(EdgeInsets(top: ${pt}, leading: ${pl}, bottom: ${pb}, trailing: ${pr}))`)
    }
  }

  // Frame sizing (preserve container main/cross alignment instead of SwiftUI's
  // default .center frame alignment so fixed auto-layout frames keep flow origin)
  const frameAlignment = node.kind === 'text'
    ? undefined
    : swiftContainerFrameAlignment(node, hasAutoLayout, children.length > 0)
  const frameModifier = swiftFrameModifier(node, scale, frameAlignment)
  if (frameModifier) lines.push(`  ${frameModifier}`)
  const relativeRatios = swiftRelativeRatios(node)
  if (relativeRatios.widthRatio !== undefined) {
    lines.push(`  // Relative width: ${round(relativeRatios.widthRatio * 100, 2)}% (iOS 17+ .containerRelativeFrame; use GeometryReader on older OS)`)
    lines.push(`  .containerRelativeFrame(.horizontal) { length, _ in length * ${relativeRatios.widthRatio} }`)
  }
  if (relativeRatios.heightRatio !== undefined) {
    lines.push(`  // Relative height: ${round(relativeRatios.heightRatio * 100, 2)}% (iOS 17+ .containerRelativeFrame; use GeometryReader on older OS)`)
    lines.push(`  .containerRelativeFrame(.vertical) { length, _ in length * ${relativeRatios.heightRatio} }`)
  }

  // Container background & materials (apply corner shape directly to background
  // when clip is false so rounded unclipped containers do not crop overflow)
  const effects = visibleEffects(node)
  const hasBackdropMaterial = effects.some(fx => fx.kind === 'background-blur' || fx.kind === 'glass')
  const hasShapeCorner = node.kind === 'ellipse' || radii.some(r => r > 0)
  if (node.kind !== 'text' && (children.length > 0 || hasAutoLayout)) {
    if (hasBackdropMaterial) {
      lines.push(!node.clip && hasShapeCorner ? `  .background(.ultraThinMaterial, in: ${shape})` : '  .background(.ultraThinMaterial)')
    }
    if (fillLayers.length > 1) {
      lines.push('  .background {', '    ZStack {')
      for (const layer of fillLayers) lines.push(`      ${shape}.fill(${layer})`)
      lines.push('    }', '  }')
    } else if (fill) {
      lines.push(!node.clip && hasShapeCorner ? `  .background(${shape}.fill(${fill}))` : `  .background(${fill})`)
    }
  } else if (node.kind !== 'text' && hasBackdropMaterial) {
    lines.push(!node.clip && hasShapeCorner ? `  .background(.ultraThinMaterial, in: ${shape})` : '  .background(.ultraThinMaterial)')
  }

  // Absolute-positioned children ("Ignore Auto Layout") float in the container's
  // top-leading local coordinate space without taking a stack/grid flow slot.
  if (hasAutoLayout && absoluteChildren.length > 0) {
    const orderedAbs = reversesLayoutFlow(node.layout) ? [...absoluteChildren].reverse() : absoluteChildren
    lines.push('  .overlay(alignment: .topLeading) {')
    if (orderedAbs.length > 1) lines.push('    ZStack(alignment: .topLeading) {')
    const itemIndent = orderedAbs.length > 1 ? 3 : 2
    for (const child of orderedAbs) {
      const rendered = renderSwiftUINode(ctx, child, depth + 1, node)
      const ox = round((child.transform?.[4] ?? 0) * scale, 2)
      const oy = round((child.transform?.[5] ?? 0) * scale, 2)
      if (ox !== 0 || oy !== 0) rendered.push(`  .offset(x: ${ox}, y: ${oy})`)
      lines.push(...indentLines(rendered, itemIndent))
    }
    if (orderedAbs.length > 1) lines.push('    }')
    lines.push('  }')
  }

  // Clipping is governed by node.clip independently of corner radius.
  if (node.clip) {
    lines.push(hasShapeCorner ? `  .clipShape(${shape})` : '  .clipped()')
  }

  // Border / stroke (topmost visible stroke matches canvas paint order)
  const strokes = visibleStrokes(node)
  if (strokes.length > 0) {
    const border = strokes[strokes.length - 1]
    const remainingStrokes = strokes.slice(0, -1).reverse()
    const strokeIndex = node.strokes?.indexOf(border) ?? -1
    const strokeToken = border.paint.kind === 'solid' && strokeIndex >= 0
      ? resolveTokenCodeSyntax(document, node, `strokes.${strokeIndex}.paint.color`, 'swiftui')
      : undefined
    const strokePaint = border.paint.kind === 'solid'
      ? { expr: strokeToken ?? hexToSwiftColor(border.paint.color, border.paint.opacity) }
      : swiftPaintExpr(border.paint, node, scale)
    if (strokePaint?.note) lines.push(`  // ${strokePaint.note}`)
    const dash = strokeDashValues(border.dash, scale)
    const weights = node.strokeWeights ?? border.sideWeights
    const uniformWeights = !!weights && weights.some(w => w > 0) && weights.every(w => Math.abs(w - weights[0]) <= 1e-6)
    if (!strokePaint) {
      lines.push(`  // ${safeComment(border.paint.kind)} stroke omitted`)
    } else if (weights && weights.some(w => w > 0) && !uniformWeights && !weights.every(w => w === 0)) {
      const sideWidths = weights.map(w => round(Math.max(0, w) * scale, 2)) as [number, number, number, number]
      lines.push(`  // Side-specific stroke (top, right, bottom, left): ${sideWidths.join(', ')}`)
      const w = round(node.width * scale, 2)
      const h = round(node.height * scale, 2)
      const edges: [string, number, [number, number], [number, number]][] = [
        ['top', sideWidths[0], [0, 0], [w, 0]],
        ['trailing', sideWidths[1], [w, 0], [w, h]],
        ['bottom', sideWidths[2], [0, h], [w, h]],
        ['leading', sideWidths[3], [0, 0], [0, h]],
      ]
      for (const [edge, width, start, end] of edges) {
        if (!(width > 0)) continue
        const style = `StrokeStyle(lineWidth: ${width}${dash.values.length ? `, dash: [${dash.values.join(', ')}]` : ''})`
        lines.push(
          `  .overlay(alignment: .${edge}) {`,
          '    Path { path in',
          `      path.move(to: CGPoint(x: ${start[0]}, y: ${start[1]}))`,
          `      path.addLine(to: CGPoint(x: ${end[0]}, y: ${end[1]}))`,
          '    }',
          `    .stroke(${strokePaint.expr}, style: ${style})`,
          '  }',
        )
      }
    } else {
      const width = uniformWeights && weights ? weights[0] : border.width
      const lineWidth = round(width * scale, 2)
      if (dash.values.length) {
        lines.push(`  .overlay(${shape}.stroke(${strokePaint.expr}, style: StrokeStyle(lineWidth: ${lineWidth}, dash: [${dash.values.join(', ')}])))`)
      } else {
        lines.push(`  .overlay(${shape}.stroke(${strokePaint.expr}, lineWidth: ${lineWidth}))`)
      }
    }
    if (dash.invalid) lines.push(`  // Dashed stroke pattern could not be parsed: ${safeComment(border.dash)}`)
    if (remainingStrokes.length > 0) {
      const describeStroke = (s: Stroke) => {
        const expr = s.paint.kind === 'solid'
          ? hexToSwiftColor(s.paint.color, s.paint.opacity)
          : (swiftPaintExpr(s.paint, node, scale)?.expr ?? `${safeComment(s.paint.kind)} gradient`)
        return `${round(s.width * scale, 2)} ${expr}`
      }
      lines.push(`  // Additional strokes omitted: ${remainingStrokes.map(describeStroke).join('; ')}`)
    }
  }

  // Shadows, blur, glass notes
  for (const fx of effects) {
    if (fx.kind === 'shadow') {
      if (!isVisibleShadow(fx)) continue
      lines.push(
        `  .shadow(color: ${hexToSwiftColor(fx.color || '#000000', fx.opacity)}, radius: ${round(fx.radius * scale, 2)}, x: ${round(fx.x * scale, 2)}, y: ${round(fx.y * scale, 2)})`,
      )
    } else if (fx.kind === 'inner-shadow') {
      if (!isVisibleShadow(fx)) continue
      lines.push(
        `  // Inner shadow: color=${safeComment(fx.color ?? '')}, radius=${round(fx.radius * scale, 2)}, x=${round(fx.x * scale, 2)}, y=${round(fx.y * scale, 2)}`,
      )
    } else if (fx.kind === 'blur' || fx.kind === 'gaussian-blur') {
      lines.push(`  .blur(radius: ${round(fx.radius * scale, 2)})`)
    } else if (fx.kind === 'glass') {
      lines.push(`  // Glass material: blur=${round(fx.radius * scale, 2)}`)
    }
  }

  if (node.opacity < 1) lines.push(`  .opacity(${round(node.opacity, 3)})`)
  const blend = swiftBlendMode(node.blend)
  if (blend) lines.push(`  .blendMode(${blend})`)
  const transform = decomposeLayerMatrix(node.transform)
  if (Number.isFinite(transform.rotation) && Math.abs(transform.rotation) > 1e-4) {
    lines.push(`  .rotationEffect(.degrees(${round(transform.rotation, 2)}))`)
  }
  if (transform.flipH || transform.flipV) {
    lines.push(`  .scaleEffect(x: ${transform.flipH ? -1 : 1}, y: ${transform.flipV ? -1 : 1})`)
  }
  lines.push(...swiftSpatialModifiers(node, scale))

  ctx.visited.delete(node.id)
  return lines
}

const COMPOSE_OVAL_SHAPE = 'GenericShape { size, _ -> addOval(Rect(Offset.Zero, size)) }'

function composeShapeExpr(node: DesignNode, scale: number): string {
  if (node.kind === 'ellipse') {
    return Math.abs(node.width - node.height) <= 1e-3 ? 'CircleShape' : COMPOSE_OVAL_SHAPE
  }
  const radii = effectiveRadii(node).map(r => round(r * scale, 2)) as [number, number, number, number]
  if (radii.every(r => r === 0)) return 'RectangleShape'
  if (uniformRadius(radii)) return `RoundedCornerShape(${radii[0]}.dp)`
  return `RoundedCornerShape(topStart = ${radii[0]}.dp, topEnd = ${radii[1]}.dp, bottomEnd = ${radii[2]}.dp, bottomStart = ${radii[3]}.dp)`
}

function composeLinearOffsets(angleDeg: number, width: number, height: number, scale: number): [string, string] {
  const norm = (((angleDeg % 360) + 360) % 360)
  if (Math.abs(norm) < 1e-4 || Math.abs(norm - 360) < 1e-4) {
    return ['Offset(0f, 0f)', 'Offset(Float.POSITIVE_INFINITY, 0f)']
  }
  if (Math.abs(norm - 90) < 1e-4) {
    return ['Offset(0f, 0f)', 'Offset(0f, Float.POSITIVE_INFINITY)']
  }
  if (Math.abs(norm - 180) < 1e-4) {
    return ['Offset(Float.POSITIVE_INFINITY, 0f)', 'Offset(0f, 0f)']
  }
  if (Math.abs(norm - 270) < 1e-4) {
    return ['Offset(0f, Float.POSITIVE_INFINITY)', 'Offset(0f, 0f)']
  }
  const rad = (norm * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const w = Math.max(1, width * scale)
  const h = Math.max(1, height * scale)
  const sx = round((0.5 - dx * 0.5) * w, 2)
  const sy = round((0.5 - dy * 0.5) * h, 2)
  const ex = round((0.5 + dx * 0.5) * w, 2)
  const ey = round((0.5 + dy * 0.5) * h, 2)
  return [`Offset(${sx}f, ${sy}f)`, `Offset(${ex}f, ${ey}f)`]
}

function composePaintExpr(paint: Paint, node: DesignNode, scale: number): { expr: string; isBrush: boolean; note?: string } | undefined {
  if (paint.kind === 'solid' && paint.color) return { expr: hexToComposeColor(paint.color, paint.opacity), isBrush: false }
  if ((paint.kind === 'linear' || paint.kind === 'radial' || paint.kind === 'angular' || paint.kind === 'diamond') && paint.stops?.length >= 2) {
    const colorStops = [...paint.stops]
      .sort((a, b) => a.offset - b.offset)
      .map(s => `${round(Math.max(0, Math.min(1, Number.isFinite(s.offset) ? s.offset : 0)), 3)}f to ${hexToComposeColor(s.color, paint.opacity)}`)
      .join(', ')
    if (paint.kind === 'linear') {
      const [start, end] = composeLinearOffsets(paint.angle ?? 180, node.width, node.height, scale)
      return { expr: `Brush.linearGradient(colorStops = arrayOf(${colorStops}), start = ${start}, end = ${end})`, isBrush: true }
    }
    if (paint.kind === 'angular') {
      const normAngle = round((((paint.angle ?? 0) % 360) + 360) % 360, 2)
      return {
        expr: `Brush.sweepGradient(colorStops = arrayOf(${colorStops}))`,
        isBrush: true,
        ...(normAngle !== 0 ? { note: `Angular gradient start angle: ${normAngle}° (Compose sweepGradient starts at 0° / 3 o'clock)` } : {}),
      }
    }
    return {
      expr: `Brush.radialGradient(colorStops = arrayOf(${colorStops}))`,
      isBrush: true,
      ...(paint.kind === 'diamond' ? { note: 'Diamond gradient approximated with Brush.radialGradient' } : {}),
    }
  }
  if (paint.kind === 'mesh' && paint.mesh?.points?.length) {
    const pts = paint.mesh.points.slice(0, 16)
    const cols = Math.max(1, Math.round(paint.mesh.columns || 1))
    const rows = Math.max(1, Math.round(paint.mesh.rows || 1))
    const note = `Mesh gradient (${cols}x${rows}, ${paint.mesh.points.length} points) approximated with Brush.linearGradient (use a custom Compose ShaderBrush for exact mesh interpolation)`
    if (pts.length === 1) {
      return { expr: hexToComposeColor(pts[0].color, paint.opacity * (pts[0].opacity ?? 1)), isBrush: false, note }
    }
    const colorStops = pts
      .map((pt, idx) => `${round(idx / (pts.length - 1), 3)}f to ${hexToComposeColor(pt.color, paint.opacity * (pt.opacity ?? 1))}`)
      .join(', ')
    return {
      expr: `Brush.linearGradient(colorStops = arrayOf(${colorStops}), start = Offset.Zero, end = Offset.Infinite)`,
      isBrush: true,
      note,
    }
  }
  return undefined
}

/** Bottom-to-top paint layers, matching CSS background-image stacking. */
function composeFillLayers(document: DesignDocument, node: DesignNode, scale: number): { layers: { expr: string; isBrush: boolean }[]; notes: string[] } {
  const layers: { expr: string; isBrush: boolean }[] = []
  const notes: string[] = []
  for (const { paint, index } of visibleFillEntries(node)) {
    const token = paint.kind === 'solid'
      ? resolveTokenCodeSyntax(document, node, `fills.${index}.color`, 'compose')
      : undefined
    if (token) {
      layers.push({ expr: token, isBrush: false })
      continue
    }
    const layer = composePaintExpr(paint, node, scale)
    if (layer) {
      layers.push({ expr: layer.expr, isBrush: layer.isBrush })
      if (layer.note) notes.push(layer.note)
    }
  }
  return { layers, notes }
}

function composeBlendMode(blend: DesignNode['blend']): string | undefined {
  const map: Record<string, string> = {
    multiply: 'Multiply',
    screen: 'Screen',
    overlay: 'Overlay',
    darken: 'Darken',
    lighten: 'Lighten',
    'color-dodge': 'ColorDodge',
    'color-burn': 'ColorBurn',
    'hard-light': 'HardLight',
    'soft-light': 'SoftLight',
    difference: 'Difference',
    exclusion: 'Exclusion',
    hue: 'Hue',
    saturation: 'Saturation',
    color: 'Color',
    luminosity: 'Luminosity',
    'plus-lighter': 'Plus',
  }
  return map[blend]
}

function composeHorizontalArrangement(layout: AutoLayout, scale: number): string {
  const gap = round(layout.gap * scale, 2)
  switch (layout.justify) {
    case 'space-between': return 'Arrangement.SpaceBetween'
    case 'space-around': return 'Arrangement.SpaceAround'
    case 'space-evenly': return 'Arrangement.SpaceEvenly'
    case 'center':
    case 'unsafe-center':
      return gap !== 0 ? `Arrangement.spacedBy(${gap}.dp, Alignment.CenterHorizontally)` : 'Arrangement.Center'
    case 'end':
    case 'unsafe-end':
      return gap !== 0 ? `Arrangement.spacedBy(${gap}.dp, Alignment.End)` : 'Arrangement.End'
    default:
      return gap !== 0 ? `Arrangement.spacedBy(${gap}.dp)` : 'Arrangement.Start'
  }
}

function composeVerticalArrangement(layout: AutoLayout, scale: number): string {
  const gap = round(layout.gap * scale, 2)
  switch (layout.justify) {
    case 'space-between': return 'Arrangement.SpaceBetween'
    case 'space-around': return 'Arrangement.SpaceAround'
    case 'space-evenly': return 'Arrangement.SpaceEvenly'
    case 'center':
    case 'unsafe-center':
      return gap !== 0 ? `Arrangement.spacedBy(${gap}.dp, Alignment.CenterVertically)` : 'Arrangement.Center'
    case 'end':
    case 'unsafe-end':
      return gap !== 0 ? `Arrangement.spacedBy(${gap}.dp, Alignment.Bottom)` : 'Arrangement.Bottom'
    default:
      return gap !== 0 ? `Arrangement.spacedBy(${gap}.dp)` : 'Arrangement.Top'
  }
}

function composeCrossAxisArrangement(layout: AutoLayout, horizontal: boolean, scale: number): string {
  const crossAlign: string | undefined = layout.alignContent ?? layout.sketchWrapAlignment
  const crossGap = round((layout.lineGap ?? layout.gap ?? 0) * scale, 2)
  switch (crossAlign) {
    case 'space-between': return 'Arrangement.SpaceBetween'
    case 'space-around': return 'Arrangement.SpaceAround'
    case 'space-evenly': return 'Arrangement.SpaceEvenly'
    case 'center':
    case 'unsafe-center':
      return crossGap !== 0
        ? `Arrangement.spacedBy(${crossGap}.dp, ${horizontal ? 'Alignment.CenterVertically' : 'Alignment.CenterHorizontally'})`
        : 'Arrangement.Center'
    case 'end':
    case 'unsafe-end':
      return crossGap !== 0
        ? `Arrangement.spacedBy(${crossGap}.dp, ${horizontal ? 'Alignment.Bottom' : 'Alignment.End'})`
        : (horizontal ? 'Arrangement.Bottom' : 'Arrangement.End')
    default:
      return `Arrangement.spacedBy(${crossGap}.dp)`
  }
}

function composeFontFamilyInfo(
  document: DesignDocument,
  fontId: string | undefined,
): { expr: string; comment?: string } | undefined {
  if (!fontId) return undefined
  const family = document.fonts?.[fontId]?.family ?? (fontId !== 'default' ? fontId : undefined)
  if (!family || !family.trim()) return undefined
  const cleaned = safeComment(family)
  if (!cleaned) return undefined
  const lower = cleaned.toLowerCase()
  const generic = /mono|code|courier|consolas|menlo|fira code|jetbrains/i.test(lower)
    ? 'FontFamily.Monospace'
    : (/serif|georgia|times|garamond|playfair|merriweather/i.test(lower) && !/sans/i.test(lower))
      ? 'FontFamily.Serif'
      : /cursive|script|hand|brush/i.test(lower)
        ? 'FontFamily.Cursive'
        : 'FontFamily.SansSerif'
  if (lower === 'monospace' || lower === 'serif' || lower === 'sans-serif' || lower === 'cursive' || lower === 'system-ui') {
    return { expr: generic }
  }
  const resName = lower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'custom_font'
  return {
    expr: `${generic} /* ${cleaned} */`,
    comment: `// Font family: ${cleaned} (load bundled font via FontFamily(Font(R.font.${resName})))`,
  }
}

function composeTextLiteral(text: string, textCase: TextCase | undefined, comments: string[]): string {
  const literal = escapeStringLiteral(text, true)
  const addComment = (note: string) => {
    if (!comments.includes(note)) comments.push(note)
  }
  if (textCase === 'upper') return `${literal}.uppercase()`
  if (textCase === 'lower') return `${literal}.lowercase()`
  if (textCase === 'title') {
    addComment('// textCase: title approximated by capitalizing the generated literal')
    return escapeStringLiteral(applyTextCaseLiteral(text, 'title'), true)
  }
  if (textCase === 'smallCaps' || textCase === 'smallCapsForced') {
    addComment(`// textCase: ${textCase} is not directly supported by Compose Text`)
  }
  return literal
}

function composeAnnotatedTextExpr(
  document: DesignDocument,
  node: DesignNode,
  segments: CodegenTextSegment[],
  scale: number,
  comments: string[],
): string {
  const baseDecoration = twTextDecoration(node)
  const lines: string[] = ['buildAnnotatedString {']
  for (const segment of segments) {
    const run = segment.run
    const style: string[] = []
    if (run.color && parseColorRgba(run.color)) style.push(`color = ${hexToComposeColor(run.color)}`)
    if (run.weight !== undefined) style.push(`fontWeight = FontWeight(${Math.round(run.weight)})`)
    if (run.italic !== undefined) style.push(`fontStyle = ${run.italic ? 'FontStyle.Italic' : 'FontStyle.Normal'}`)
    if (run.underline !== undefined || run.strikethrough !== undefined) {
      const underline = run.underline !== undefined ? run.underline : baseDecoration.underline
      const lineThrough = run.strikethrough !== undefined ? run.strikethrough : baseDecoration.lineThrough
      const decorations = [
        underline ? 'TextDecoration.Underline' : '',
        lineThrough ? 'TextDecoration.LineThrough' : '',
      ].filter(Boolean)
      style.push(`textDecoration = ${decorations.length === 0
        ? 'TextDecoration.None'
        : decorations.length === 1 ? decorations[0] : `TextDecoration.combine(listOf(${decorations.join(', ')}))`}`)
    }
    if (run.fontSize !== undefined) style.push(`fontSize = ${round(run.fontSize * scale, 2)}.sp`)
    if (run.fontId) {
      const runFont = composeFontFamilyInfo(document, run.fontId)
      if (runFont) {
        style.push(`fontFamily = ${runFont.expr}`)
        if (runFont.comment && !comments.includes(runFont.comment)) comments.push(runFont.comment)
      }
    }
    if (run.letterSpacing !== undefined && run.letterSpacing !== 0) {
      style.push(`letterSpacing = ${round(run.letterSpacing * scale, 2)}.sp`)
    }
    if (run.baselineOffset && Number.isFinite(run.baselineOffset)) {
      const refSize = node.fontSize > 0 && Number.isFinite(node.fontSize)
        ? node.fontSize
        : (run.fontSize && run.fontSize > 0 && Number.isFinite(run.fontSize) ? run.fontSize : 16)
      const ratio = round(run.baselineOffset / refSize, 3)
      if (ratio !== 0) style.push(`baselineShift = BaselineShift(${ratio}f)`)
    }
    const effectiveCase = run.textCase === 'original' ? undefined : (run.textCase ?? node.textStyle?.textCase)
    const appendExpr = `append(${composeTextLiteral(segment.text, effectiveCase, comments)})`
    if (style.length) {
      lines.push(`    withStyle(SpanStyle(${style.join(', ')})) {`)
      lines.push(`      ${appendExpr}`)
      lines.push('    }')
    } else {
      lines.push(`    ${appendExpr}`)
    }
  }
  lines.push('  }')
  return lines.join('\n')
}

/** Compose maps the spatial pose and perspective to a single graphicsLayer block. */
function composeSpatial(
  node: DesignNode,
  scale: number,
): { modifier?: string; notes: string[] } {
  const spatial = node.spatial
  if (!spatial) return { notes: [] }
  const { pose, perspective, preserve3d } = visibleSpatial(node)
  const props: string[] = []
  const notes: string[] = []
  if (preserve3d) notes.push('// preserve3d: Compose has no direct preserve-3d modifier; keep nested 3D layers in one graphicsLayer hierarchy')
  if (pose) {
    if (pose.rotateX) props.push(`rotationX = ${round(pose.rotateX, 2)}f`)
    if (pose.rotateY) props.push(`rotationY = ${round(pose.rotateY, 2)}f`)
    if (pose.rotateZ) props.push(`rotationZ = ${round(pose.rotateZ, 2)}f`)
    if (pose.depth) props.push(`translationZ = ${round(pose.depth * scale, 2)}f`)
    if (Math.abs(pose.origin[0] - 0.5) > 1e-6 || Math.abs(pose.origin[1] - 0.5) > 1e-6) {
      props.push(`transformOrigin = TransformOrigin(${round(pose.origin[0], 4)}f, ${round(pose.origin[1], 4)}f)`)
    }
    if (!pose.backfaceVisible) notes.push('// backface hidden: Compose has no direct backfaceVisibility; cull backfacing layers in a custom draw pass')
    if (pose.extrusion && pose.extrusion.depth > 0) {
      notes.push(`// 3D extrusion: depth=${round(pose.extrusion.depth * scale, 2)}${pose.extrusion.color ? `, side=${safeComment(pose.extrusion.color)}` : ''}, lighting=${round(pose.extrusion.lighting ?? 0.5, 3)}`)
    }
  }
  if (perspective) {
    props.push(`cameraDistance = ${round(perspective.distance * scale, 2)}f`)
    if (perspective.origin) notes.push(`// perspective origin: ${formatSpatialOrigin(perspective.origin).replace('_', ' ')} (Compose graphicsLayer has no direct vanishing-point property)`)
  } else if (spatial.perspective && !spatial.perspective.visible) {
    notes.push('// perspective: hidden')
  }
  if (spatial.pose && !spatial.pose.visible) notes.push('// 3D transform: hidden')
  if (!props.length) return { notes }
  return {
    modifier: `.graphicsLayer {\n      ${props.join('\n      ')}\n    }`,
    notes,
  }
}

function renderComposeNode(
  ctx: TraversalContext,
  node: DesignNode,
  depth: number,
  parent: DesignNode | undefined,
): string[] {
  if (depth >= ctx.maxDepth || ctx.count >= ctx.maxNodes) {
    return ['// ... truncated (codegen depth/node limit)']
  }
  if (ctx.visited.has(node.id)) {
    return [`// cycle skipped: ${safeComment(node.name)}`]
  }
  ctx.visited.add(node.id)
  ctx.count += 1

  const { document, scale } = ctx
  const out: string[] = []
  const tokens = boundTokenNotes(document, node, 'compose')
  for (const note of tokens) out.push(`// Token ${note}`)

  const children = visibleChildNodes(document, node)
  const hasAutoLayout = !!node.layout && node.layout.mode !== 'none'
  const flowChildren = hasAutoLayout ? children.filter(child => !child.sizing?.absolute) : children
  const absoluteChildren = hasAutoLayout ? children.filter(child => !!child.sizing?.absolute) : []
  const parentHasAutoLayout = !!parent?.layout && parent.layout.mode !== 'none'
  const shape = composeShapeExpr(node, scale)
  const { layers: fillLayers, notes: fillNotes } = composeFillLayers(document, node, scale)
  for (const note of fillNotes) out.push(`// ${note}`)
  const fill = fillLayers[fillLayers.length - 1]
  const effects = visibleEffects(node)
  const spatial = composeSpatial(node, scale)
  out.push(...spatial.notes)

  const mods: string[] = []
  if (parent && (!parentHasAutoLayout || node.sizing?.absolute)) {
    const ox = round((node.transform?.[4] ?? 0) * scale, 2)
    const oy = round((node.transform?.[5] ?? 0) * scale, 2)
    if (ox !== 0 || oy !== 0) mods.push(`.offset(x = ${ox}.dp, y = ${oy}.dp)`)
  }

  // Sizing modifiers (supports fixed, fill, hug, and relative fractions)
  const w = round(node.width * scale, 2)
  const h = round(node.height * scale, 2)
  if (node.sizing?.width === 'fill' && node.sizing?.height === 'fill') {
    mods.push('.fillMaxSize()')
  } else {
    const wMode = node.sizing?.width ?? 'fixed'
    const hMode = node.sizing?.height ?? 'fixed'
    const wRel = wMode === 'relative' && node.sizing?.widthRatio !== undefined && Number.isFinite(node.sizing.widthRatio) && node.sizing.widthRatio > 0
      ? round(Math.max(0, Math.min(1, node.sizing.widthRatio)), 4)
      : undefined
    const hRel = hMode === 'relative' && node.sizing?.heightRatio !== undefined && Number.isFinite(node.sizing.heightRatio) && node.sizing.heightRatio > 0
      ? round(Math.max(0, Math.min(1, node.sizing.heightRatio)), 4)
      : undefined
    if (wMode === 'fill') mods.push('.fillMaxWidth()')
    else if (wMode === 'hug') mods.push('.wrapContentWidth()')
    else if (wRel !== undefined) mods.push(`.fillMaxWidth(${wRel}f)`)
    if (hMode === 'fill') mods.push('.fillMaxHeight()')
    else if (hMode === 'hug') mods.push('.wrapContentHeight()')
    else if (hRel !== undefined) mods.push(`.fillMaxHeight(${hRel}f)`)
    const wFixed = wMode === 'fixed' || (wMode === 'relative' && wRel === undefined)
    const hFixed = hMode === 'fixed' || (hMode === 'relative' && hRel === undefined)
    if (wFixed && hFixed) {
      mods.push(`.size(width = ${w}.dp, height = ${h}.dp)`)
    } else {
      if (wFixed) mods.push(`.width(${w}.dp)`)
      if (hFixed) mods.push(`.height(${h}.dp)`)
    }
  }
  if (node.sizing) {
    const minW = node.sizing.minWidth > 0.01 ? `min = ${round(node.sizing.minWidth * scale, 2)}.dp` : ''
    const maxW = node.sizing.maxWidth > 0 && node.sizing.maxWidth < 1e6 ? `max = ${round(node.sizing.maxWidth * scale, 2)}.dp` : ''
    if (minW || maxW) mods.push(`.widthIn(${[minW, maxW].filter(Boolean).join(', ')})`)
    const minH = node.sizing.minHeight > 0.01 ? `min = ${round(node.sizing.minHeight * scale, 2)}.dp` : ''
    const maxH = node.sizing.maxHeight > 0 && node.sizing.maxHeight < 1e6 ? `max = ${round(node.sizing.maxHeight * scale, 2)}.dp` : ''
    if (minH || maxH) mods.push(`.heightIn(${[minH, maxH].filter(Boolean).join(', ')})`)
  }

  // Whole-layer transforms, opacity, blend mode and blur apply outside-in in
  // Compose, so they must precede shadow/clip/background/border/padding to
  // transform and composite the node's own paint as well as its children.
  if (spatial.modifier) mods.push(spatial.modifier)
  const transform = decomposeLayerMatrix(node.transform)
  if (Number.isFinite(transform.rotation) && Math.abs(transform.rotation) > 1e-4) {
    mods.push(`.rotate(${round(transform.rotation, 2)}f)`)
  }
  if (transform.flipH || transform.flipV) {
    mods.push(`.scale(scaleX = ${transform.flipH ? -1 : 1}f, scaleY = ${transform.flipV ? -1 : 1}f)`)
  }
  if (node.opacity < 1) mods.push(`.alpha(${round(node.opacity, 3)}f)`)
  const blend = composeBlendMode(node.blend)
  if (blend) {
    out.push(`// Requires Compose UI 1.9+ (androidx.compose.ui:ui:1.9.0+) for graphicsLayer(blendMode = BlendMode.${blend}); Compose UI 1.7/1.8 projects must upgrade or draw via drawWithContent/Canvas`)
    mods.push(`.graphicsLayer(blendMode = BlendMode.${blend})`)
  }
  for (const fx of effects) {
    if (fx.kind === 'blur' || fx.kind === 'gaussian-blur') {
      mods.push(`.blur(${round(fx.radius * scale, 2)}.dp)`)
    } else if (fx.kind === 'background-blur' || fx.kind === 'glass') {
      out.push(`// ${fx.kind === 'glass' ? 'Glass' : 'Backdrop blur'} effect: radius=${round(fx.radius * scale, 2)}.dp (use Modifier.blur / RenderEffect on API 31+)`)
    }
  }

  // Shadows before clip/background
  for (const fx of effects) {
    if (fx.kind === 'shadow') {
      if (!isVisibleShadow(fx)) continue
      mods.push(`.shadow(elevation = ${round(fx.radius * scale, 2)}.dp, shape = ${shape})`)
    } else if (fx.kind === 'inner-shadow') {
      if (!isVisibleShadow(fx)) continue
      out.push(`// Inner shadow: color=${safeComment(formatCssColor(fx.color || '#000000', fx.opacity))}, radius=${round(fx.radius * scale, 2)}.dp, x=${round(fx.x * scale, 2)}.dp, y=${round(fx.y * scale, 2)}.dp (approximate with clipped inner shadow draw)`)
    }
  }

  if (node.clip) {
    mods.push(shape !== 'RectangleShape' ? `.clip(${shape})` : '.clipToBounds()')
  }

  if (node.kind !== 'text' && fillLayers.length > 0) {
    if (fillLayers.length > 1) out.push('// Layered fills: bottom -> top')
    for (const layer of fillLayers) {
      mods.push(
        shape !== 'RectangleShape'
          ? `.background(${layer.expr}, ${shape})`
          : `.background(${layer.expr})`,
      )
    }
  }

  const strokes = visibleStrokes(node)
  if (strokes.length > 0) {
    const border = strokes[strokes.length - 1]
    const remainingStrokes = strokes.slice(0, -1).reverse()
    const strokeIndex = node.strokes?.indexOf(border) ?? -1
    const strokeToken = border.paint.kind === 'solid' && strokeIndex >= 0
      ? resolveTokenCodeSyntax(document, node, `strokes.${strokeIndex}.paint.color`, 'compose')
      : undefined
    const strokePaint = border.paint.kind === 'solid'
      ? { expr: strokeToken ?? hexToComposeColor(border.paint.color, border.paint.opacity), isBrush: false }
      : composePaintExpr(border.paint, node, scale)
    if (strokePaint?.note) out.push(`// ${strokePaint.note}`)
    const dash = strokeDashValues(border.dash, scale)
    const weights = node.strokeWeights ?? border.sideWeights
    const uniformWeights = !!weights && weights.some(w => w > 0) && weights.every(w => Math.abs(w - weights[0]) <= 1e-6)
    const pathEffect = dash.values.length
      ? `PathEffect.dashPathEffect(floatArrayOf(${dash.values.map(value => `${value}.dp.toPx()`).join(', ')}))`
      : undefined
    const cap = border.cap === 'round' ? 'StrokeCap.Round' : border.cap === 'square' ? 'StrokeCap.Square' : 'StrokeCap.Butt'
    if (!strokePaint) {
      out.push(`// ${safeComment(border.paint.kind)} border omitted`)
    } else if (weights && weights.some(w => w > 0) && !uniformWeights && !weights.every(w => w === 0)) {
      const sideWidths = weights.map(w => round(Math.max(0, w) * scale, 2)) as [number, number, number, number]
      out.push(`// Side-specific border (top, right, bottom, left): ${sideWidths.map(value => `${value}.dp`).join(', ')}`)
      const paintArg = strokePaint.isBrush ? `brush = ${strokePaint.expr}` : `color = ${strokePaint.expr}`
      const edges: [number, string, string][] = [
        [sideWidths[0], 'Offset(0f, 0f)', 'Offset(size.width, 0f)'],
        [sideWidths[1], 'Offset(size.width, 0f)', 'Offset(size.width, size.height)'],
        [sideWidths[2], 'Offset(0f, size.height)', 'Offset(size.width, size.height)'],
        [sideWidths[3], 'Offset(0f, 0f)', 'Offset(0f, size.height)'],
      ]
      const drawLines = edges
        .filter(([width]) => width > 0)
        .map(([width, start, end]) => `      drawLine(${paintArg}, start = ${start}, end = ${end}, strokeWidth = ${width}.dp.toPx(), cap = ${cap}${pathEffect ? `, pathEffect = ${pathEffect}` : ''})`)
      if (drawLines.length) mods.push(`.drawBehind {\n${drawLines.join('\n')}\n    }`)
    } else if (pathEffect) {
      const width = uniformWeights && weights ? weights[0] : border.width
      const paintArg = strokePaint.isBrush ? `brush = ${strokePaint.expr}` : `color = ${strokePaint.expr}`
      mods.push(`.drawBehind {\n      drawOutline(outline = ${shape}.createOutline(size, layoutDirection, this), ${paintArg}, style = Stroke(width = ${round(width * scale, 2)}.dp.toPx(), pathEffect = ${pathEffect}))\n    }`)
    } else {
      const width = uniformWeights && weights ? weights[0] : border.width
      mods.push(
        strokePaint.isBrush
          ? `.border(width = ${round(width * scale, 2)}.dp, brush = ${strokePaint.expr}, shape = ${shape})`
          : `.border(${round(width * scale, 2)}.dp, ${strokePaint.expr}, ${shape})`,
      )
    }
    if (dash.invalid) out.push(`// Dashed stroke pattern could not be parsed: ${safeComment(border.dash)}`)
    if (remainingStrokes.length > 0) {
      const describeBorder = (s: Stroke) => {
        const expr = s.paint.kind === 'solid'
          ? hexToComposeColor(s.paint.color, s.paint.opacity)
          : (composePaintExpr(s.paint, node, scale)?.expr ?? `${safeComment(s.paint.kind)} gradient`)
        return `${round(s.width * scale, 2)}.dp ${expr}`
      }
      out.push(`// Additional borders omitted: ${remainingStrokes.map(describeBorder).join('; ')}`)
    }
  }

  let paddingMod: string | undefined
  if (hasAutoLayout && node.layout) {
    const [pt, pr, pb, pl] = node.layout.padding.map(v => round(v * scale, 2))
    if (pt || pr || pb || pl) {
      paddingMod = pt === pb && pr === pl && pt === pr
        ? `.padding(${pt}.dp)`
        : `.padding(start = ${pl}.dp, top = ${pt}.dp, end = ${pr}.dp, bottom = ${pb}.dp)`
      if (absoluteChildren.length === 0) mods.push(paddingMod)
    }
  }

  const modChain = mods.length > 0 ? `Modifier\n    ${mods.join('\n    ')}` : 'Modifier'
  const hasAbsoluteOverlay = hasAutoLayout && absoluteChildren.length > 0
  const flowModChain = hasAbsoluteOverlay
    ? `Modifier\n    .fillMaxSize()${paddingMod ? `\n    ${paddingMod}` : ''}`
    : modChain
  const wrapComposeAbsoluteOverlay = (flowLines: string[]) => {
    if (!hasAbsoluteOverlay) {
      out.push(...flowLines)
      return
    }
    const orderedAbs = reversesLayoutFlow(node.layout) ? [...absoluteChildren].reverse() : absoluteChildren
    out.push(`Box(\n  modifier = ${modChain}\n) {`)
    out.push(...indentLines(flowLines, 1))
    for (const child of orderedAbs) {
      out.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 1))
    }
    out.push('}')
  }

  if (node.kind === 'text') {
    const ts = node.textStyle
    const listKind = ts?.list
    const textComments: string[] = []
    const segments = resolveCodegenTextRuns(node)
    if (fillLayers.length > 1) textComments.push(`// Text uses the top fill; ${fillLayers.length - 1} underlying fill(s) omitted`)
    const sharedTextArgs: string[] = [
      `fontSize = ${round(node.fontSize * scale, 2)}.sp`,
    ]
    const fontFamilyInfo = composeFontFamilyInfo(document, ts?.fontId)
    if (fontFamilyInfo) {
      sharedTextArgs.push(`fontFamily = ${fontFamilyInfo.expr}`)
      if (fontFamilyInfo.comment && !textComments.includes(fontFamilyInfo.comment)) {
        textComments.push(fontFamilyInfo.comment)
      }
    }
    if (fill) {
      if (fill.isBrush) sharedTextArgs.push(`style = TextStyle(brush = ${fill.expr})`)
      else sharedTextArgs.push(`color = ${fill.expr}`)
    }
    if (ts?.weight && ts.weight !== 400) sharedTextArgs.push(`fontWeight = FontWeight(${Math.round(ts.weight)})`)
    if (ts?.italic) sharedTextArgs.push('fontStyle = FontStyle.Italic')
    const decoration = twTextDecoration(node)
    if (decoration.underline || decoration.lineThrough) {
      const values = [decoration.underline ? 'TextDecoration.Underline' : '', decoration.lineThrough ? 'TextDecoration.LineThrough' : ''].filter(Boolean)
      sharedTextArgs.push(`textDecoration = ${values.length > 1 ? `TextDecoration.combine(listOf(${values.join(', ')}))` : values[0]}`)
    }
    if (ts?.letterSpacing) sharedTextArgs.push(`letterSpacing = ${round(ts.letterSpacing * scale, 2)}.sp`)
    const effectiveLineHeight = resolveEffectiveLineHeightPx(node)
    if (effectiveLineHeight !== undefined) sharedTextArgs.push(`lineHeight = ${round(effectiveLineHeight * scale, 2)}.sp`)
    if (ts?.align === 'center') sharedTextArgs.push('textAlign = TextAlign.Center')
    else if (ts?.align === 'end') sharedTextArgs.push('textAlign = TextAlign.End')
    else if (ts?.align === 'justify') sharedTextArgs.push('textAlign = TextAlign.Justify')
    if (ts?.truncation === 'ending') {
      sharedTextArgs.push('overflow = TextOverflow.Ellipsis')
      const limit = ts.maxLines && Number.isFinite(ts.maxLines) && ts.maxLines > 0
        ? Math.round(ts.maxLines)
        : 1
      sharedTextArgs.push(`maxLines = ${limit}`)
    }
    if (listKind === 'bullet' || listKind === 'ordered') {
      const paragraphs = node.text.split('\n')
      const itemGap = round((ts?.paragraphSpacing && ts.paragraphSpacing > 0 ? ts.paragraphSpacing : 4) * scale, 2)
      const markerGap = round(6 * scale, 2)
      const markerStyleArgs = sharedTextArgs.filter(arg =>
        arg.startsWith('fontSize =') || arg.startsWith('fontFamily =') || arg.startsWith('color =') || arg.startsWith('style =') || arg.startsWith('fontWeight ='))
      out.push(...textComments)
      out.push(`// List: ${listKind}`)
      out.push(`Column(\n  verticalArrangement = Arrangement.spacedBy(${itemGap}.dp),\n  modifier = ${modChain}\n) {`)
      let cursor = 0
      paragraphs.forEach((itemText, idx) => {
        const start = cursor
        const end = start + itemText.length
        cursor = end + 1
        const marker = listKind === 'ordered' ? `${idx + 1}.` : '•'
        const lineSegments = segments && end > start ? sliceCodegenTextSegments(segments, start, end) : undefined
        const itemExpr = lineSegments && lineSegments.length
          ? composeAnnotatedTextExpr(document, node, lineSegments, scale, textComments)
          : composeTextLiteral(itemText, ts?.textCase, textComments)
        out.push(`  Row(horizontalArrangement = Arrangement.spacedBy(${markerGap}.dp)) {`)
        out.push(`    Text(\n      text = ${escapeStringLiteral(marker, true)},\n      ${markerStyleArgs.join(',\n      ')}\n    )`)
        out.push(`    Text(\n      text = ${itemExpr},\n      ${sharedTextArgs.join(',\n      ')}\n    )`)
        out.push('  }')
      })
      out.push('}')
    } else {
      const textExpr = segments
        ? composeAnnotatedTextExpr(document, node, segments, scale, textComments)
        : composeTextLiteral(node.text, ts?.textCase, textComments)
      const args: string[] = [`text = ${textExpr}`, ...sharedTextArgs, `modifier = ${modChain}`]
      out.push(...textComments)
      out.push(`Text(\n  ${args.join(',\n  ')}\n)`)
    }
  } else if (hasAutoLayout && node.layout?.mode === 'grid') {
    const layout = node.layout
    const orderedChildren = reversesLayoutFlow(layout) ? [...flowChildren].reverse() : flowChildren
    const cols = Math.max(1, layout.gridColumns?.length || layout.columns || 1)
    const hGap = round((layout.gap ?? 0) * scale, 2)
    const vGap = round((layout.lineGap ?? layout.gap ?? 0) * scale, 2)
    const flowLines: string[] = [
      `// Grid layout (${cols} columns)`,
      'LazyVerticalGrid(',
      `  columns = GridCells.Fixed(${cols}),`,
      `  horizontalArrangement = Arrangement.spacedBy(${hGap}.dp),`,
      `  verticalArrangement = Arrangement.spacedBy(${vGap}.dp),`,
      `  modifier = ${flowModChain}`,
      ') {',
    ]
    for (const child of orderedChildren) {
      const span = Math.max(1, Math.round(child.sizing?.columnSpan ?? 1))
      const rowSpan = Math.round(child.sizing?.rowSpan ?? 1)
      const itemHead = span > 1 ? `  item(span = { GridItemSpan(${span}) }) {` : '  item {'
      flowLines.push(itemHead)
      if (rowSpan > 1) {
        flowLines.push(`    // rowSpan: ${rowSpan} (Compose LazyVerticalGrid has no native row-span modifier)`)
      }
      flowLines.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 2))
      flowLines.push('  }')
    }
    if (!orderedChildren.length) flowLines.push(`  // ${safeComment(node.name)}`)
    flowLines.push('}')
    wrapComposeAbsoluteOverlay(flowLines)
  } else if (hasAutoLayout && node.layout?.mode === 'horizontal') {
    const layout = node.layout
    const orderedChildren = reversesLayoutFlow(layout) ? [...flowChildren].reverse() : flowChildren
    const comp = layout.wrap ? 'FlowRow' : 'Row'
    const vAlign = layout.align === 'center' || layout.align === 'unsafe-center' ? 'Alignment.CenterVertically'
      : layout.align === 'end' || layout.align === 'unsafe-end' ? 'Alignment.Bottom' : 'Alignment.Top'
    const headerArgs = [
      `horizontalArrangement = ${composeHorizontalArrangement(layout, scale)}`,
      ...(layout.wrap
        ? [
            `verticalArrangement = ${composeCrossAxisArrangement(layout, true, scale)}`,
            `itemVerticalAlignment = ${vAlign}`,
          ]
        : [`verticalAlignment = ${vAlign}`]),
      `modifier = ${flowModChain}`,
    ]
    const flowLines: string[] = [`${comp}(\n  ${headerArgs.join(',\n  ')}\n) {`]
    if (orderedChildren.length > 0) {
      for (const child of orderedChildren) {
        flowLines.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 1))
      }
    } else {
      flowLines.push(`  // ${safeComment(node.name)}`)
    }
    flowLines.push('}')
    wrapComposeAbsoluteOverlay(flowLines)
  } else if (hasAutoLayout && node.layout?.mode === 'vertical') {
    const layout = node.layout
    const orderedChildren = reversesLayoutFlow(layout) ? [...flowChildren].reverse() : flowChildren
    const hAlign = layout.align === 'center' || layout.align === 'unsafe-center' ? 'Alignment.CenterHorizontally'
      : layout.align === 'end' || layout.align === 'unsafe-end' ? 'Alignment.End' : 'Alignment.Start'
    const cross = composeCrossAxisArrangement(layout, false, scale)
    const headerArgs = [
      `verticalArrangement = ${composeVerticalArrangement(layout, scale)}`,
      ...(layout.wrap ? [`horizontalArrangement = ${cross}`, `itemHorizontalAlignment = ${hAlign}`] : [`horizontalAlignment = ${hAlign}`]),
      `modifier = ${flowModChain}`,
    ]
    const flowLines: string[] = [`${layout.wrap ? 'FlowColumn' : 'Column'}(\n  ${headerArgs.join(',\n  ')}\n) {`]
    if (orderedChildren.length > 0) {
      for (const child of orderedChildren) {
        flowLines.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 1))
      }
    } else {
      flowLines.push(`  // ${safeComment(node.name)}`)
    }
    flowLines.push('}')
    wrapComposeAbsoluteOverlay(flowLines)
  } else {
    out.push(`Box(\n  modifier = ${modChain}\n) {`)
    if (children.length > 0) {
      for (const child of children) {
        out.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 1))
      }
    } else {
      out.push(`  // ${safeComment(node.name)}`)
    }
    out.push('}')
  }

  ctx.visited.delete(node.id)
  return out
}

const CSS_UNIT_CONVERSION_TOKEN = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|url\((?:[^()"']+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')*\)|#\{\$([A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF-]*)\}px\b|\$[A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF-]*|var\(--[A-Za-z_0-9-]+\)|--[A-Za-z_][\w-]*|(-?\d+(?:\.\d+)?)px\b/gi

function formatScssLengthVar(ident: string, unit: DevCodeUnit, scale: number, remBase: number): string {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const safeRemBase = Number.isFinite(remBase) && remBase > 0 ? remBase : 16
  const targetUnit = unit === 'dp' ? 'px' : unit
  if (targetUnit === 'rem') {
    const base = Math.max(1, safeRemBase)
    const factor = safeScale / base
    if (Math.abs(factor - 1) <= 1e-9) return `#{$${ident}}rem`
    const rounded = round(factor, 6)
    if (Math.abs(rounded * base - safeScale) <= 1e-9) return `#{$${ident} * ${rounded}}rem`
    const scaledExpr = Math.abs(safeScale - 1) <= 1e-9 ? `$${ident}` : `$${ident} * ${round(safeScale, 4)}`
    return `calc(#{${scaledExpr}}rem / ${round(base, 4)})`
  }
  const factor = targetUnit === 'pt' ? convertCssLength(safeScale, 'pt') : safeScale
  if (Math.abs(factor - 1) <= 1e-9) return `#{$${ident}}${targetUnit}`
  return `#{$${ident} * ${round(factor, 6)}}${targetUnit}`
}

export function convertCssUnits(css: string, unit: DevCodeUnit, scale: number, remBase: number): string {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const safeRemBase = Number.isFinite(remBase) && remBase > 0 ? remBase : 16
  if (unit === 'px' && safeScale === 1) return css
  // Skip constructs whose `px` text is not a CSS length: SCSS/CSS identifiers
  // ($spacing-16px, --gap-16px), quoted strings, comments and url(...) tokens.
  // Convert SCSS pixel interpolations (`#{$space-md}px`) alongside numeric
  // lengths while leaving unitless variable declarations and uses intact.
  CSS_UNIT_CONVERSION_TOKEN.lastIndex = 0
  return css.replace(CSS_UNIT_CONVERSION_TOKEN, (match, scssVar, raw) => {
    if (scssVar !== undefined) return formatScssLengthVar(scssVar, unit, safeScale, safeRemBase)
    if (raw === undefined) return match
    const n = Number(raw)
    if (!Number.isFinite(n)) return `${raw}px`
    return formatUnitValue(n, unit, safeScale, safeRemBase)
  })
}

export function generateDevCode(document: DesignDocument, options: DevCodeOptions): string {
  const scale = options.unitScale && Number.isFinite(options.unitScale) && options.unitScale > 0 ? options.unitScale : 1
  const remBase = options.remBase && Number.isFinite(options.remBase) && options.remBase > 0 ? options.remBase : 16
  const parents = allParents(document)
  const scaledDocument = applyAncestorScaleForDevCss(document, options.nodeIds, parents)
  if (options.platform === 'css' || options.platform === 'scss') {
    const exported = exportDesignCode(scaledDocument, {
      pageId: options.pageId,
      nodeIds: options.nodeIds,
      syntax: options.platform,
      keepBoxPaint: true,
      devColorTokens: options.platform === 'css',
    })
    const raw = options.platform === 'scss' ? exported.scss ?? exported.css : exported.css
    return convertCssUnits(focusDevCss(raw), webUnit(options.unit), scale, remBase)
  }
  const nodes = options.nodeIds
    .map(id => scaledDocument.nodes[id])
    .filter((node): node is DesignNode => Boolean(node) && node.kind !== 'slice')
  if (!nodes.length) return ''
  const rawMaxDepth = typeof options.maxDepth === 'number' && Number.isFinite(options.maxDepth)
    ? options.maxDepth
    : DEV_CODEGEN_LIMITS.maxDepth
  const rawMaxNodes = typeof options.maxNodes === 'number' && Number.isFinite(options.maxNodes)
    ? options.maxNodes
    : DEV_CODEGEN_LIMITS.maxNodes
  const maxDepth = Math.max(1, Math.min(resourceLimits().maxCodegenDepth, Math.floor(rawMaxDepth)))
  const maxNodes = Math.max(1, Math.min(resourceLimits().maxCodegenNodes * 4, Math.floor(rawMaxNodes)))
  const ctx: TraversalContext = {
    document: scaledDocument,
    parents,
    unit: webUnit(options.unit),
    scale,
    remBase,
    maxDepth,
    maxNodes,
    count: 0,
    visited: new Set<string>(),
  }
  if (options.platform === 'tailwind') {
    return generateReactTailwind(ctx, nodes, false)
  }
  if (options.platform === 'react-tailwind') {
    return generateReactTailwind(ctx, nodes, true)
  }
  if (options.platform === 'swiftui') {
    const body = nodes.map(n => renderSwiftUINode(ctx, n, 0, undefined).join('\n')).join('\n\n')
    const helpers = [
      ...(ctx.usesHorizontalWrap ? [SWIFTUI_HORIZONTAL_WRAP] : []),
      ...(ctx.usesVerticalWrap ? [SWIFTUI_VERTICAL_WRAP] : []),
    ]
    return helpers.length ? body + '\n' + helpers.join('\n') : body
  }
  return nodes.map(n => renderComposeNode(ctx, n, 0, undefined).join('\n')).join('\n\n')
}
