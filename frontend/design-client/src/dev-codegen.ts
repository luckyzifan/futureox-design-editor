import { exportDevCssCode as exportDesignCode } from './automation/export'
import type { AutoLayout, DesignDocument, DesignNode, Effect, GridTrack, Paint, Stroke } from './model'
import { convertCssLength } from './ruler-units'
import { decomposeLayerMatrix } from './rotation-field'
import {
  twCornerClass,
  twFontSizeClass,
  twFontWeightClass,
  twLineHeightClass,
  twRadiusClass,
  twSpacingClass,
  twTextDecoration,
} from './tailwind-code-utils'
import { resourceLimits } from './resource-budget'
import { SWIFTUI_VERTICAL_WRAP } from './dev-codegen-vertical-wrap'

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

type TraversalContext = {
  document: DesignDocument
  unit: DevCodeUnit
  scale: number
  remBase: number
  maxDepth: number
  maxNodes: number
  count: number
  visited: Set<string>
  usesVerticalWrap?: boolean
}

type Rgba = { r: number; g: number; b: number; a: number }

function round(value: number, places = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

function webUnit(unit: DevCodeUnit): DevCodeUnit {
  return unit === 'dp' ? 'px' : unit
}

export function formatUnitValue(pxValue: number, unit: DevCodeUnit, scale = 1, remBase = 16): string {
  const scaled = pxValue * scale
  if (!Number.isFinite(scaled)) return unit === 'rem' ? '0rem' : unit === 'pt' ? '0pt' : unit === 'dp' ? '0.dp' : '0px'
  if (unit === 'rem') return `${round(convertCssLength(scaled, 'rem', Math.max(1, remBase)), 4)}rem`
  if (unit === 'pt') return `${round(convertCssLength(scaled, 'pt'), 2)}pt`
  if (unit === 'dp') return `${round(scaled, 2)}.dp`
  return `${round(scaled, 2)}px`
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
  if (platform === 'swiftui') return variable.codeSyntax?.iOS
  if (platform === 'compose') return variable.codeSyntax?.ANDROID
  return variable.codeSyntax?.WEB
}

function safeComment(text: string): string {
  return text
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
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
  const srgb = /^color\(\s*(?:srgb|display-p3)\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)(?:\s*\/\s*([\d.e+-]+))?\s*\)$/i.exec(trimmed)
  if (srgb) {
    const r = Number(srgb[1]), g = Number(srgb[2]), b = Number(srgb[3])
    const a = srgb[4] === undefined ? 1 : Number(srgb[4])
    if ([r, g, b, a].every(Number.isFinite)) {
      return { r: Math.max(0, Math.min(1, r)), g: Math.max(0, Math.min(1, g)), b: Math.max(0, Math.min(1, b)), a: Math.max(0, Math.min(1, a)) }
    }
  }
  return undefined
}

function formatCssColor(color: string, opacity = 1): string {
  const rgba = parseColorRgba(color)
  if (!rgba) return color.trim().replace(/\s+/g, '_')
  const alpha = round(Math.max(0, Math.min(1, rgba.a * opacity)), 3)
  if (alpha >= 0.999 && /^#[0-9a-f]{6}$/i.test(color.trim())) return color.trim()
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
    return a < 0.999
      ? `Color(red: ${r}, green: ${g}, blue: ${b}, opacity: ${a})`
      : `Color(red: ${r}, green: ${g}, blue: ${b})`
  }
  return `Color(${JSON.stringify(hex)})`
}

function hexToComposeColor(hex: string, opacity = 1): string {
  const rgba = parseColorRgba(hex)
  if (rgba) {
    const byte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255)
    const a = byte(rgba.a * opacity)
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

function visibleStrokes(node: DesignNode): Stroke[] {
  return (node.strokes ?? []).filter(s => s.visible && s.paint?.visible && s.paint.opacity > 0 && s.width > 0)
}

function visibleEffects(node: DesignNode): Effect[] {
  return (node.effects ?? []).filter(e => e.visible)
}

function effectiveRadii(node: DesignNode): [number, number, number, number] {
  if (node.radii && node.radii.length === 4) {
    return [
      Math.max(0, node.radii[0] || 0),
      Math.max(0, node.radii[1] || 0),
      Math.max(0, node.radii[2] || 0),
      Math.max(0, node.radii[3] || 0),
    ]
  }
  const r = Math.max(0, node.cornerRadius ?? 0)
  return [r, r, r, r]
}

function uniformRadius(radii: [number, number, number, number]): boolean {
  return radii.every(r => Math.abs(r - radii[0]) <= 1e-6)
}

function visibleChildNodes(document: DesignDocument, node: DesignNode): DesignNode[] {
  if (node.booleanOperation) return []
  return (node.children ?? []).flatMap(id => {
    const child = document.nodes[id]
    return child && child.visible && !child.mask ? [child] : []
  })
}

function boundTokenNotes(document: DesignDocument, node: DesignNode, platform: DevCodePlatform): string[] {
  const notes: string[] = []
  for (const [path, varId] of Object.entries(node.bindings ?? {})) {
    const variable = document.designSystem?.variables[varId]
    if (!variable) continue
    const syntax = resolveTokenCodeSyntax(document, node, path, platform)
    notes.push(`${safeComment(path)}: ${safeComment(variable.name)}${syntax ? ` (${safeComment(syntax)})` : ''}`)
  }
  return notes
}

function indentLines(lines: string[], level: number): string[] {
  const prefix = '  '.repeat(level)
  return lines.map(line => (line ? prefix + line : line))
}

function formatTrackCss(track: GridTrack, unit: DevCodeUnit, scale: number, remBase: number): string {
  if (track.mode === 'hug') return 'auto'
  if (track.mode === 'flex') return `${round(track.value, 2)}fr`
  return formatUnitValue(track.value, unit, scale, remBase)
}

function tailwindGradientClass(paint: Paint): string | undefined {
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
  const stops = [...paint.stops]
    .sort((left, right) => left.offset - right.offset)
    .map(stop => `${formatCssColor(stop.color, paint.opacity)}_${round(stop.offset * 100, 1)}%`)
    .join(',')
  if (paint.kind === 'linear') {
    const cssAngle = round((((paint.angle ?? 180) + 90) % 360 + 360) % 360, 1)
    return `bg-[linear-gradient(${cssAngle}deg,${stops})]`
  }
  if (paint.kind === 'radial' || paint.kind === 'diamond') {
    return `bg-[radial-gradient(circle,${stops})]`
  }
  if (paint.kind === 'angular') {
    const cssAngle = round((((paint.angle ?? 0) + 90) % 360 + 360) % 360, 1)
    return `bg-[conic-gradient(from_${cssAngle}deg,${stops})]`
  }
  return undefined
}

/** Tailwind arbitrary color/size token values need a data-type hint whenever
 * the token is a CSS custom property (`var(--x)`), otherwise Tailwind cannot
 * tell a color from a length/font-size. */
function tailwindTokenValue(token: string, kind: 'color' | 'length'): string {
  const trimmed = token.trim()
  if (/^(?:color|length|family-name|image):/i.test(trimmed)) return trimmed
  if (/var\(/i.test(trimmed)) return `${kind}:${trimmed}`
  return trimmed
}

function tailwindColorTokenClass(prefix: string, token: string): string {
  return `${prefix}-[${tailwindTokenValue(token, 'color')}]`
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
    if (gap < 0 || lineGap < 0) {
      if (gap !== 0) classes.push(space('gap-x', Math.max(0, gap)))
      if (lineGap !== 0) classes.push(space('gap-y', Math.max(0, lineGap)))
    } else if (lineGap > 0 && lineGap !== gap) {
      classes.push(space('gap-x', gap), space('gap-y', lineGap))
    } else if (gap > 0) {
      classes.push(space('gap', gap))
    }
    return classes
  }
  if (gap < 0) {
    classes.push(horizontal ? `-space-x-[${fmt(Math.abs(gap))}]` : `-space-y-[${fmt(Math.abs(gap))}]`)
  } else if (gap > 0) {
    classes.push(space('gap', gap))
  }
  if (layout.wrap && lineGap !== gap) {
    if (lineGap < 0) {
      classes.push(horizontal ? `-space-y-[${fmt(Math.abs(lineGap))}]` : `-space-x-[${fmt(Math.abs(lineGap))}]`)
    } else if (lineGap > 0) {
      classes.push(horizontal ? space('gap-y', lineGap) : space('gap-x', lineGap))
    }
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

function tailwindTextFillClasses(node: DesignNode, document: DesignDocument): string[] {
  const classes: string[] = []
  const fillToken = resolveTokenCodeSyntax(document, node, 'fills.0.color', 'tailwind')
  if (fillToken) {
    classes.push(tailwindColorTokenClass(node.kind === 'text' ? 'text' : 'bg', fillToken))
    return classes
  }
  const fills = visibleFills(node)
  if (!fills.length) return classes
  if (node.kind === 'text') {
    const top = fills[fills.length - 1]
    if (top.kind === 'solid' && top.color) {
      classes.push(`text-[${formatCssColor(top.color, top.opacity)}]`)
    } else {
      const grad = tailwindGradientClass(top)
      if (grad) classes.push(grad, 'bg-clip-text', 'text-transparent')
    }
    return classes
  }
  if (fills.length === 1) {
    const top = fills[0]
    if (top.kind === 'solid' && top.color) {
      classes.push(`bg-[${formatCssColor(top.color, top.opacity)}]`)
    } else {
      const grad = tailwindGradientClass(top)
      if (grad) classes.push(grad)
      else classes.push(...tailwindImageClasses(top))
    }
    return classes
  }
  const layers = [...fills].reverse().flatMap(paint => {
    if (paint.kind === 'solid' && paint.color) {
      const col = formatCssColor(paint.color, paint.opacity)
      return [`linear-gradient(${col},${col})`]
    }
    if (paint.kind === 'image' && paint.image) {
      return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(paint.image)
        ? [`url('${paint.image}')`]
        : []
    }
    const grad = tailwindGradientClass(paint)
    return grad ? [grad.slice('bg-['.length, -1).replace(/^image:/, '')] : []
  })
  if (layers.length) classes.push(`bg-[image:${layers.join(',')}]`)
  return classes
}

function tailwindJustify(align: AutoLayout['justify']): string | undefined {
  switch (align) {
    case 'center':
    case 'unsafe-center':
      return 'justify-center'
    case 'end':
    case 'unsafe-end':
      return 'justify-end'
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

function tailwindImageClasses(paint: Paint): string[] {
  if (paint.kind !== 'image' || !paint.image) return []
  if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(paint.image)) return []
  const fit = paint.fit === 'contain' ? 'bg-contain' : paint.fit === 'stretch' ? 'bg-[length:100%_100%]' : 'bg-cover'
  return [`bg-[url('${paint.image}')]`, fit, 'bg-center', 'bg-no-repeat']
}

function tailwindTransformClasses(node: DesignNode): string[] {
  const { rotation, flipH, flipV } = decomposeLayerMatrix(node.transform)
  const classes: string[] = []
  if (Number.isFinite(rotation) && Math.abs(rotation) > 1e-4) classes.push(`rotate-[${round(rotation, 2)}deg]`)
  if (flipH) classes.push('-scale-x-100')
  if (flipV) classes.push('-scale-y-100')
  return classes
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
  const parentHasAutoLayout = !!parent?.layout && parent.layout.mode !== 'none'

  // Positioning relative to parent. Auto Layout containers with absolute
  // children must establish a containing block themselves.
  const absoluteChild = children.some(child => child.sizing?.absolute)
  classes.push(...tailwindTransformClasses(node))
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
  const wToken = resolveTokenCodeSyntax(document, node, 'width', 'tailwind')
  const hToken = resolveTokenCodeSyntax(document, node, 'height', 'tailwind')
  if (node.sizing?.width === 'fill') {
    classes.push('w-full')
    if (parent?.layout?.mode === 'horizontal') classes.push('flex-1')
  } else if (node.sizing?.width === 'hug') {
    classes.push('w-fit')
  } else if (node.sizing?.width === 'relative' && node.sizing.widthRatio) {
    classes.push(`w-[${round(node.sizing.widthRatio * 100, 2)}%]`)
  } else {
    classes.push(...tailwindLengthClasses('w', node.width, unit, scale, remBase, wToken))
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
  }

  if (node.sizing) {
    if (node.sizing.minWidth > 0.01) classes.push(...tailwindLengthClasses('min-w', node.sizing.minWidth, unit, scale, remBase))
    if (node.sizing.maxWidth > 0 && node.sizing.maxWidth < 1e6) classes.push(...tailwindLengthClasses('max-w', node.sizing.maxWidth, unit, scale, remBase))
    if (node.sizing.minHeight > 0.01) classes.push(...tailwindLengthClasses('min-h', node.sizing.minHeight, unit, scale, remBase))
    if (node.sizing.maxHeight > 0 && node.sizing.maxHeight < 1e6) classes.push(...tailwindLengthClasses('max-h', node.sizing.maxHeight, unit, scale, remBase))
    if (node.sizing.alignSelf) {
      const selfMap: Record<string, string> = {
        start: 'self-start',
        center: 'self-center',
        'unsafe-center': 'self-center',
        end: 'self-end',
        'unsafe-end': 'self-end',
        stretch: 'self-stretch',
      }
      if (selfMap[node.sizing.alignSelf]) classes.push(selfMap[node.sizing.alignSelf])
    }
    if (parent?.layout?.mode === 'grid') {
      if (node.sizing.columnSpan > 1) classes.push(`col-span-${Math.min(12, Math.round(node.sizing.columnSpan))}`)
      if (node.sizing.rowSpan > 1) classes.push(`row-span-${Math.min(12, Math.round(node.sizing.rowSpan))}`)
      if (node.sizing.columnStart && node.sizing.columnStart > 0) classes.push(`col-start-${Math.round(node.sizing.columnStart)}`)
      if (node.sizing.rowStart && node.sizing.rowStart > 0) classes.push(`row-start-${Math.round(node.sizing.rowStart)}`)
    }
  }

  // Auto-layout (Flex & CSS Grid)
  if (hasAutoLayout && node.layout) {
    const layout = node.layout
    const space = (prefix: string, px: number) => (unit === 'px'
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
      classes.push(...tailwindGapClasses(layout, true, fmt, space))
    } else {
      classes.push('flex')
      if (layout.mode === 'vertical') {
        classes.push(layout.reverseFlow ? 'flex-col-reverse' : 'flex-col')
      } else if (layout.reverseFlow) {
        classes.push('flex-row-reverse')
      }
      if (layout.wrap) classes.push('flex-wrap')
      const alignContent = tailwindAlignContent(layout)
      if (alignContent) classes.push(alignContent)
      const j = tailwindJustify(layout.justify)
      if (j) classes.push(j)
      const a = tailwindAlignItems(layout.align)
      if (a) classes.push(a)
      classes.push(...tailwindGapClasses(layout, layout.mode === 'horizontal', fmt, space))
    }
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
  classes.push(...tailwindTextFillClasses(node, document))

  // Borders / Strokes (uniform, individual side weights, alignment and variables)
  const strokes = visibleStrokes(node)
  if (strokes.length > 0) {
    const border = strokes[0]
    const strokeToken = resolveTokenCodeSyntax(document, node, 'strokes.0.paint.color', 'tailwind')
    const strokeColor = strokeToken
      ? tailwindTokenValue(strokeToken, 'color')
      : formatCssColor(border.paint.color, border.paint.opacity)
    const weights = node.strokeWeights ?? border.sideWeights
    if (border.align === 'outside' && !(weights && weights.some(w => w > 0))) {
      classes.push(border.dash?.trim() ? 'outline-dashed' : 'outline', `outline-[${fmt(border.width)}]`, `outline-[${strokeColor}]`, 'outline-offset-0')
    } else {
      if (weights && weights.some(w => w > 0)) {
        const [bt, br, bb, bl] = weights
        if (bt > 0) classes.push(`border-t-[${fmt(bt)}]`)
        if (br > 0) classes.push(`border-r-[${fmt(br)}]`)
        if (bb > 0) classes.push(`border-b-[${fmt(bb)}]`)
        if (bl > 0) classes.push(`border-l-[${fmt(bl)}]`)
      } else {
        classes.push(`border-[${fmt(border.width)}]`)
      }
      classes.push(`border-[${strokeColor}]`)
      if (border.align === 'center') comments.push('{/* Stroke align: center (CSS border is inside-aligned) */}')
      if (border.dash?.trim()) classes.push('border-dashed')
    }
    if (strokes.length > 1) {
      comments.push(`{/* Additional strokes: ${strokes.slice(1).map(s => `${fmt(s.width)} ${formatCssColor(s.paint.color, s.paint.opacity)}`).join('; ')} */}`)
    }
  }

  // Corner radii (ellipse, uniform, or individual corners)
  const radii = effectiveRadii(node)
  if (node.kind === 'ellipse') {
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
  }

  // Effects: shadows, inner shadows, blurs, backdrop-blur, liquid glass
  const effects = visibleEffects(node)
  const shadowParts: string[] = []
  for (const fx of effects) {
    if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
      const prefix = fx.kind === 'inner-shadow' ? 'inset_' : ''
      const col = formatCssColor(fx.color || '#000000', fx.opacity)
      shadowParts.push(`${prefix}${fmt(fx.x)}_${fmt(fx.y)}_${fmt(fx.radius)}_${fmt(fx.spread)}_${col}`)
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
    classes.push(`shadow-[${shadowParts.join(',')}]`)
  }

  // Opacity & Blend Mode
  if (node.opacity < 1) classes.push(`opacity-[${round(node.opacity, 3)}]`)
  if (node.blend && node.blend !== 'normal' && node.blend !== 'pass-through') {
    classes.push(`mix-blend-${node.blend}`)
  }

  // Text typography (pushed before the class attribute is assembled)
  if (node.kind === 'text') {
    const ts = node.textStyle
    const family = document.fonts?.[ts?.fontId ?? 'default']?.family
    if (family) classes.push(`font-[family-name:${family.replace(/\s+/g, '_').replace(/['"\\]/g, '')}]`)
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
    ? `className={\`${classes.join(' ')} \${${extraClassNameExpr}}\`.trim()}`
    : `className="${classes.join(' ')}"`

  const out: string[] = [...comments]
  if (node.kind === 'text') {
    out.push(`<p ${classAttr}>${escapeJsxText(node.text)}</p>`)
  } else if (children.length > 0) {
    out.push(`<div ${classAttr}>`)
    for (const child of children) {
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
  return nodes
    .map(n => {
      const compName = toComponentName(n.name)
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

function swiftFillExpr(document: DesignDocument, node: DesignNode, scale: number): string | undefined {
  const fillToken = resolveTokenCodeSyntax(document, node, 'fills.0.color', 'swiftui')
  if (fillToken) return fillToken
  const fills = visibleFills(node)
  if (!fills.length) return undefined
  const top = fills[fills.length - 1]
  if (top.kind === 'solid' && top.color) return hexToSwiftColor(top.color, top.opacity)
  if ((top.kind === 'linear' || top.kind === 'radial') && top.stops?.length >= 2) {
    const stops = top.stops
      .map(s => `.init(color: ${hexToSwiftColor(s.color, top.opacity)}, location: ${round(s.offset, 3)})`)
      .join(', ')
    if (top.kind === 'linear') {
      const [startPt, endPt] = swiftUnitPointsForAngle(top.angle ?? 180)
      return `LinearGradient(stops: [${stops}], startPoint: ${startPt}, endPoint: ${endPt})`
    }
    const radius = round((Math.max(node.width, node.height) / 2) * scale, 2)
    return `RadialGradient(stops: [${stops}], center: .center, startRadius: 0, endRadius: ${radius})`
  }
  return undefined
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

function swiftFrameModifier(node: DesignNode, scale: number): string | undefined {
  const w = round(node.width * scale, 2)
  const h = round(node.height * scale, 2)
  const sizing = node.sizing
  const widthMode = sizing?.width
  const heightMode = sizing?.height
  const minW = sizing && sizing.minWidth > 0.01 ? round(sizing.minWidth * scale, 2) : undefined
  const maxW = sizing && sizing.maxWidth > 0 && sizing.maxWidth < 1e6 ? round(sizing.maxWidth * scale, 2) : undefined
  const minH = sizing && sizing.minHeight > 0.01 ? round(sizing.minHeight * scale, 2) : undefined
  const maxH = sizing && sizing.maxHeight > 0 && sizing.maxHeight < 1e6 ? round(sizing.maxHeight * scale, 2) : undefined
  const flexible = widthMode === 'fill' || heightMode === 'fill'
    || minW !== undefined || maxW !== undefined || minH !== undefined || maxH !== undefined
  if (!flexible) {
    const fixed: string[] = []
    if (widthMode !== 'hug') fixed.push(`width: ${w}`)
    if (heightMode !== 'hug') fixed.push(`height: ${h}`)
    return fixed.length ? `.frame(${fixed.join(', ')})` : undefined
  }
  const args: string[] = []
  if (widthMode === 'fill') {
    if (minW !== undefined) args.push(`minWidth: ${minW}`)
    args.push('maxWidth: .infinity')
  } else if (widthMode === 'hug') {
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
  } else if (heightMode === 'hug') {
    if (minH !== undefined) args.push(`minHeight: ${minH}`)
    if (maxH !== undefined) args.push(`maxHeight: ${maxH}`)
  } else if (minH !== undefined || maxH !== undefined) {
    if (minH !== undefined) args.push(`minHeight: ${minH}`)
    args.push(`idealHeight: ${h}`)
    if (maxH !== undefined) args.push(`maxHeight: ${maxH}`)
  } else {
    args.push(`minHeight: ${h}`, `maxHeight: ${h}`)
  }
  return args.length ? `.frame(${args.join(', ')})` : undefined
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
  const fill = swiftFillExpr(document, node, scale)
  const shape = swiftShapeExpr(node, scale)
  const radii = effectiveRadii(node)
  const hasAutoLayout = !!node.layout && node.layout.mode !== 'none'

  if (node.kind === 'text') {
    const family = document.fonts?.[node.textStyle?.fontId ?? 'default']?.family ?? 'System'
    const fontSize = round(node.fontSize * scale, 2)
    lines.push(`Text(${escapeStringLiteral(node.text, false)})`)
    const weight = node.textStyle?.weight ?? 400
    const weightMod = weight !== 400 ? `.weight(${swiftFontWeight(weight)})` : ''
    lines.push(
      family === 'System'
        ? `  .font(.system(size: ${fontSize})${weightMod})`
        : `  .font(.custom(${JSON.stringify(family)}, size: ${fontSize})${weightMod})`,
    )
    if (node.textStyle?.italic) lines.push('  .italic()')
    const decoration = twTextDecoration(node)
    if (decoration.underline) lines.push('  .underline()')
    if (decoration.lineThrough) lines.push('  .strikethrough()')
    if (node.textStyle?.letterSpacing) lines.push(`  .tracking(${round(node.textStyle.letterSpacing * scale, 2)})`)
    if (node.textStyle?.align === 'center') lines.push('  .multilineTextAlignment(.center)')
    else if (node.textStyle?.align === 'end') lines.push('  .multilineTextAlignment(.trailing)')
    if (node.textStyle?.truncation === 'ending' && node.textStyle.maxLines) {
      lines.push(`  .lineLimit(${node.textStyle.maxLines})`)
    }
    if (fill) lines.push(`  .foregroundStyle(${fill})`)
  } else if (hasAutoLayout && node.layout?.mode === 'grid') {
    const layout = node.layout
    const hasSpans = children.some(c => (c.sizing?.columnSpan ?? 1) > 1 || (c.sizing?.rowSpan ?? 1) > 1)
    const spacing = round((layout.gap ?? 0) * scale, 2)
    if (hasSpans) {
      lines.push(`Grid(horizontalSpacing: ${spacing}, verticalSpacing: ${round((layout.lineGap || layout.gap || 0) * scale, 2)}) {`)
      const cols = Math.max(1, layout.gridColumns?.length || layout.columns || 1)
      let rowBuf: DesignNode[] = []
      let colAcc = 0
      const flushRow = () => {
        if (!rowBuf.length) return
        lines.push('  GridRow {')
        for (const child of rowBuf) {
          const rendered = renderSwiftUINode(ctx, child, depth + 1, node)
          if ((child.sizing?.columnSpan ?? 1) > 1) {
            rendered.push(`  .gridCellColumns(${Math.round(child.sizing!.columnSpan)})`)
          }
          lines.push(...indentLines(rendered, 2))
        }
        lines.push('  }')
        rowBuf = []
        colAcc = 0
      }
      for (const child of children) {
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
      lines.push(`LazyVGrid(columns: [${colSpecs.join(', ')}], spacing: ${round((layout.lineGap || layout.gap || 0) * scale, 2)}) {`)
      for (const child of children) {
        lines.push(...indentLines(renderSwiftUINode(ctx, child, depth + 1, node), 1))
      }
      if (!children.length) lines.push(`  // ${safeComment(node.name)}`)
      lines.push('}')
    }
  } else if (hasAutoLayout && (node.layout?.mode === 'horizontal' || node.layout?.mode === 'vertical')) {
    const layout = node.layout
    const isH = layout.mode === 'horizontal'
    const stack = isH ? 'HStack' : 'VStack'
    const alignment = isH
      ? (layout.align === 'center' ? '.center' : layout.align === 'end' ? '.bottom' : '.top')
      : (layout.align === 'center' ? '.center' : layout.align === 'end' ? '.trailing' : '.leading')
    if (!isH && layout.wrap) {
      ctx.usesVerticalWrap = true
      lines.push(`FutureoxVerticalFlow(rowGap: ${round(layout.gap * scale, 2)}, columnGap: ${round((layout.lineGap ?? layout.gap) * scale, 2)}, itemAlignment: "${layout.align}", justify: "${layout.justify}", distributeColumns: ${layout.alignContent === 'space-between'}, hugWidth: ${node.sizing?.width === 'hug'}) {`)
    } else lines.push(`${stack}(alignment: ${alignment}, spacing: ${round(layout.gap * scale, 2)}) {`)
    if (children.length > 0) {
      for (const child of children) {
        lines.push(...indentLines(renderSwiftUINode(ctx, child, depth + 1, node), 1))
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

  // Frame sizing (swiftui overloads cannot mix fixed width/height with min/max/fill)
  const frameModifier = swiftFrameModifier(node, scale)
  if (frameModifier) lines.push(`  ${frameModifier}`)

  // Container background & materials
  const effects = visibleEffects(node)
  const hasBackdropMaterial = effects.some(fx => fx.kind === 'background-blur' || fx.kind === 'glass')
  if (node.kind !== 'text' && (children.length > 0 || hasAutoLayout)) {
    if (hasBackdropMaterial) lines.push('  .background(.ultraThinMaterial)')
    if (fill) lines.push(`  .background(${fill})`)
  } else if (node.kind !== 'text' && hasBackdropMaterial) {
    lines.push('  .background(.ultraThinMaterial)')
  }

  // Clip shape / corner radius
  if (node.kind === 'ellipse' || radii.some(r => r > 0)) {
    lines.push(`  .clipShape(${shape})`)
  }

  // Border / stroke
  const strokes = visibleStrokes(node)
  if (strokes.length > 0) {
    const border = strokes[0]
    const strokeToken = resolveTokenCodeSyntax(document, node, 'strokes.0.paint.color', 'swiftui')
    const strokeColor = strokeToken ?? hexToSwiftColor(border.paint.color, border.paint.opacity)
    lines.push(`  .overlay(${shape}.stroke(${strokeColor}, lineWidth: ${round(border.width * scale, 2)}))`)
  }

  // Shadows, blur, glass notes
  for (const fx of effects) {
    if (fx.kind === 'shadow') {
      lines.push(
        `  .shadow(color: ${hexToSwiftColor(fx.color || '#000000', fx.opacity)}, radius: ${round(fx.radius * scale, 2)}, x: ${round(fx.x * scale, 2)}, y: ${round(fx.y * scale, 2)})`,
      )
    } else if (fx.kind === 'inner-shadow') {
      lines.push(
        `  // Inner shadow: color=${fx.color}, radius=${round(fx.radius * scale, 2)}, x=${round(fx.x * scale, 2)}, y=${round(fx.y * scale, 2)}`,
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

  if (parent && parent.layout && parent.layout.mode !== 'none' && node.sizing?.absolute) {
    lines.push(`  .offset(x: ${round((node.transform?.[4] ?? 0) * scale, 2)}, y: ${round((node.transform?.[5] ?? 0) * scale, 2)})`)
  }

  ctx.visited.delete(node.id)
  return lines
}

function composeShapeExpr(node: DesignNode, scale: number): string {
  if (node.kind === 'ellipse') return 'CircleShape'
  const radii = effectiveRadii(node).map(r => round(r * scale, 2)) as [number, number, number, number]
  if (radii.every(r => r === 0)) return 'RectangleShape'
  if (uniformRadius(radii)) return `RoundedCornerShape(${radii[0]}.dp)`
  return `RoundedCornerShape(topStart = ${radii[0]}.dp, topEnd = ${radii[1]}.dp, bottomEnd = ${radii[2]}.dp, bottomStart = ${radii[3]}.dp)`
}

function composeFillExpr(document: DesignDocument, node: DesignNode): { expr: string; isBrush: boolean } | undefined {
  const fillToken = resolveTokenCodeSyntax(document, node, 'fills.0.color', 'compose')
  if (fillToken) return { expr: fillToken, isBrush: false }
  const fills = visibleFills(node)
  if (!fills.length) return undefined
  const top = fills[fills.length - 1]
  if (top.kind === 'solid' && top.color) return { expr: hexToComposeColor(top.color, top.opacity), isBrush: false }
  if ((top.kind === 'linear' || top.kind === 'radial' || top.kind === 'angular' || top.kind === 'diamond') && top.stops?.length >= 2) {
    const colors = [...top.stops].sort((a, b) => a.offset - b.offset).map(s => hexToComposeColor(s.color, top.opacity)).join(', ')
    const fn = top.kind === 'linear' ? 'Brush.linearGradient' : top.kind === 'radial' ? 'Brush.radialGradient' : 'Brush.sweepGradient'
    return { expr: `${fn}(colors = listOf(${colors}))`, isBrush: true }
  }
  return undefined
}

function composeHorizontalArrangement(layout: AutoLayout, scale: number): string {
  const gap = round(layout.gap * scale, 2)
  switch (layout.justify) {
    case 'space-between': return 'Arrangement.SpaceBetween'
    case 'space-around': return 'Arrangement.SpaceAround'
    case 'space-evenly': return 'Arrangement.SpaceEvenly'
    case 'center':
    case 'unsafe-center':
      return gap > 0 ? `Arrangement.spacedBy(${gap}.dp, Alignment.CenterHorizontally)` : 'Arrangement.Center'
    case 'end':
    case 'unsafe-end':
      return gap > 0 ? `Arrangement.spacedBy(${gap}.dp, Alignment.End)` : 'Arrangement.End'
    default:
      return gap > 0 ? `Arrangement.spacedBy(${gap}.dp)` : 'Arrangement.Start'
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
  const parentHasAutoLayout = !!parent?.layout && parent.layout.mode !== 'none'
  const shape = composeShapeExpr(node, scale)
  const fill = composeFillExpr(document, node)
  const effects = visibleEffects(node)

  const mods: string[] = []
  if (parent && (!parentHasAutoLayout || node.sizing?.absolute)) {
    const ox = round((node.transform?.[4] ?? 0) * scale, 2)
    const oy = round((node.transform?.[5] ?? 0) * scale, 2)
    if (ox !== 0 || oy !== 0) mods.push(`.offset(x = ${ox}.dp, y = ${oy}.dp)`)
  }

  // Sizing modifiers
  const w = round(node.width * scale, 2)
  const h = round(node.height * scale, 2)
  if (node.sizing?.width === 'fill' && node.sizing?.height === 'fill') {
    mods.push('.fillMaxSize()')
  } else {
    if (node.sizing?.width === 'fill') mods.push('.fillMaxWidth()')
    else if (node.sizing?.width === 'hug') mods.push('.wrapContentWidth()')
    if (node.sizing?.height === 'fill') mods.push('.fillMaxHeight()')
    else if (node.sizing?.height === 'hug') mods.push('.wrapContentHeight()')
    if (
      (!node.sizing || node.sizing.width === 'fixed') &&
      (!node.sizing || node.sizing.height === 'fixed')
    ) {
      mods.push(`.size(width = ${w}.dp, height = ${h}.dp)`)
    } else {
      if (!node.sizing || node.sizing.width === 'fixed') mods.push(`.width(${w}.dp)`)
      if (!node.sizing || node.sizing.height === 'fixed') mods.push(`.height(${h}.dp)`)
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

  // Shadows before clip/background
  for (const fx of effects) {
    if (fx.kind === 'shadow') {
      mods.push(`.shadow(elevation = ${round(fx.radius * scale, 2)}.dp, shape = ${shape})`)
    }
  }

  if (shape !== 'RectangleShape') {
    mods.push(`.clip(${shape})`)
  }

  if (node.kind !== 'text' && fill) {
    mods.push(
      shape !== 'RectangleShape'
        ? `.background(${fill.expr}, ${shape})`
        : `.background(${fill.expr})`,
    )
  }

  const strokes = visibleStrokes(node)
  if (strokes.length > 0) {
    const border = strokes[0]
    const strokeToken = resolveTokenCodeSyntax(document, node, 'strokes.0.paint.color', 'compose')
    const strokeExpr = strokeToken ?? hexToComposeColor(border.paint.color, border.paint.opacity)
    mods.push(`.border(${round(border.width * scale, 2)}.dp, ${strokeExpr}, ${shape})`)
  }

  for (const fx of effects) {
    if (fx.kind === 'blur' || fx.kind === 'gaussian-blur') {
      mods.push(`.blur(${round(fx.radius * scale, 2)}.dp)`)
    } else if (fx.kind === 'background-blur' || fx.kind === 'glass') {
      out.push(`// ${fx.kind === 'glass' ? 'Glass' : 'Backdrop blur'} effect: radius=${round(fx.radius * scale, 2)}.dp (use Modifier.blur / RenderEffect on API 31+)`)
    }
  }

  if (hasAutoLayout && node.layout) {
    const [pt, pr, pb, pl] = node.layout.padding.map(v => round(v * scale, 2))
    if (pt || pr || pb || pl) {
      if (pt === pb && pr === pl && pt === pr) mods.push(`.padding(${pt}.dp)`)
      else mods.push(`.padding(start = ${pl}.dp, top = ${pt}.dp, end = ${pr}.dp, bottom = ${pb}.dp)`)
    }
  }

  if (node.opacity < 1) mods.push(`.alpha(${round(node.opacity, 3)}f)`)
  const transform = decomposeLayerMatrix(node.transform)
  if (Number.isFinite(transform.rotation) && Math.abs(transform.rotation) > 1e-4) {
    mods.push(`.rotate(${round(transform.rotation, 2)}f)`)
  }
  if (transform.flipH || transform.flipV) {
    mods.push(`.scale(scaleX = ${transform.flipH ? -1 : 1}f, scaleY = ${transform.flipV ? -1 : 1}f)`)
  }
  const modChain = `Modifier\n    ${mods.join('\n    ')}`

  if (node.kind === 'text') {
    const ts = node.textStyle
    const args: string[] = [
      `text = ${escapeStringLiteral(node.text, true)}`,
      `fontSize = ${round(node.fontSize * scale, 2)}.sp`,
    ]
    if (fill) {
      if (fill.isBrush) args.push(`style = TextStyle(brush = ${fill.expr})`)
      else args.push(`color = ${fill.expr}`)
    }
    if (ts?.weight && ts.weight !== 400) args.push(`fontWeight = FontWeight(${Math.round(ts.weight)})`)
    if (ts?.italic) args.push('fontStyle = FontStyle.Italic')
    const decoration = twTextDecoration(node)
    if (decoration.underline || decoration.lineThrough) {
      const values = [decoration.underline ? 'TextDecoration.Underline' : '', decoration.lineThrough ? 'TextDecoration.LineThrough' : ''].filter(Boolean)
      args.push(`textDecoration = ${values.length > 1 ? `TextDecoration.combine(listOf(${values.join(', ')}))` : values[0]}`)
    }
    if (ts?.letterSpacing) args.push(`letterSpacing = ${round(ts.letterSpacing * scale, 2)}.sp`)
    if (ts?.lineHeightPixels) args.push(`lineHeight = ${round(ts.lineHeightPixels * scale, 2)}.sp`)
    if (ts?.align === 'center') args.push('textAlign = TextAlign.Center')
    else if (ts?.align === 'end') args.push('textAlign = TextAlign.End')
    else if (ts?.align === 'justify') args.push('textAlign = TextAlign.Justify')
    if (ts?.truncation === 'ending' && ts.maxLines) args.push(`maxLines = ${ts.maxLines}`)
    args.push(`modifier = ${modChain}`)
    out.push(`Text(\n  ${args.join(',\n  ')}\n)`)
  } else if (hasAutoLayout && node.layout?.mode === 'grid') {
    const layout = node.layout
    const cols = Math.max(1, layout.gridColumns?.length || layout.columns || 1)
    const hGap = round((layout.gap ?? 0) * scale, 2)
    const vGap = round((layout.lineGap || layout.gap || 0) * scale, 2)
    out.push(`// Grid layout (${cols} columns)`)
    out.push(`LazyVerticalGrid(`)
    out.push(`  columns = GridCells.Fixed(${cols}),`)
    out.push(`  horizontalArrangement = Arrangement.spacedBy(${hGap}.dp),`)
    out.push(`  verticalArrangement = Arrangement.spacedBy(${vGap}.dp),`)
    out.push(`  modifier = ${modChain}`)
    out.push(`) {`)
    for (const child of children) {
      const span = Math.max(1, Math.round(child.sizing?.columnSpan ?? 1))
      const itemHead = span > 1 ? `  item(span = { GridItemSpan(${span}) }) {` : '  item {'
      out.push(itemHead)
      out.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 2))
      out.push('  }')
    }
    if (!children.length) out.push(`  // ${safeComment(node.name)}`)
    out.push('}')
  } else if (hasAutoLayout && node.layout?.mode === 'horizontal') {
    const layout = node.layout
    const comp = layout.wrap ? 'FlowRow' : 'Row'
    const vAlign = layout.align === 'center' ? 'Alignment.CenterVertically'
      : layout.align === 'end' ? 'Alignment.Bottom' : 'Alignment.Top'
    const headerArgs = [
      `horizontalArrangement = ${composeHorizontalArrangement(layout, scale)}`,
      layout.wrap
        ? `verticalArrangement = Arrangement.spacedBy(${round((layout.lineGap || layout.gap) * scale, 2)}.dp)`
        : `verticalAlignment = ${vAlign}`,
      `modifier = ${modChain}`,
    ]
    out.push(`${comp}(\n  ${headerArgs.join(',\n  ')}\n) {`)
    if (children.length > 0) {
      for (const child of children) {
        out.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 1))
      }
    } else {
      out.push(`  // ${safeComment(node.name)}`)
    }
    out.push('}')
  } else if (hasAutoLayout && node.layout?.mode === 'vertical') {
    const layout = node.layout
    const hAlign = layout.align === 'center' || layout.align === 'unsafe-center' ? 'Alignment.CenterHorizontally'
      : layout.align === 'end' || layout.align === 'unsafe-end' ? 'Alignment.End' : 'Alignment.Start'
    const cross = layout.alignContent === 'space-between' ? 'Arrangement.SpaceBetween' : `Arrangement.spacedBy(${round((layout.lineGap ?? layout.gap) * scale, 2)}.dp)`
    const headerArgs = [
      `verticalArrangement = ${composeVerticalArrangement(layout, scale)}`,
      ...(layout.wrap ? [`horizontalArrangement = ${cross}`, `itemHorizontalAlignment = ${hAlign}`] : [`horizontalAlignment = ${hAlign}`]),
      `modifier = ${modChain}`,
    ]
    out.push(`${layout.wrap ? 'FlowColumn' : 'Column'}(\n  ${headerArgs.join(',\n  ')}\n) {`)
    if (children.length > 0) {
      for (const child of children) {
        out.push(...indentLines(renderComposeNode(ctx, child, depth + 1, node), 1))
      }
    } else {
      out.push(`  // ${safeComment(node.name)}`)
    }
    out.push('}')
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

function convertCssUnits(css: string, unit: DevCodeUnit, scale: number, remBase: number): string {
  if (unit === 'px' && scale === 1) return css
  return css.replace(/var\(--[A-Za-z_0-9-]+\)|(-?\d+(?:\.\d+)?)px\b/g, (match, raw) => {
    if (raw === undefined) return match
    const n = Number(raw)
    if (!Number.isFinite(n)) return `${raw}px`
    return formatUnitValue(n, unit, scale, remBase)
  })
}

export function generateDevCode(document: DesignDocument, options: DevCodeOptions): string {
  const scale = options.unitScale && Number.isFinite(options.unitScale) && options.unitScale > 0 ? options.unitScale : 1
  const remBase = options.remBase && Number.isFinite(options.remBase) && options.remBase > 0 ? options.remBase : 16
  if (options.platform === 'css' || options.platform === 'scss') {
    const exported = exportDesignCode(document, {
      pageId: options.pageId,
      nodeIds: options.nodeIds,
      syntax: options.platform,
      keepBoxPaint: true,
      devColorTokens: options.platform === 'css',
    })
    const raw = options.platform === 'scss' ? exported.scss ?? exported.css : exported.css
    return convertCssUnits(raw, webUnit(options.unit), scale, remBase)
  }
  const nodes = options.nodeIds.map(id => document.nodes[id]).filter(Boolean)
  if (!nodes.length) return ''
  const maxDepth = Math.max(1, Math.min(resourceLimits().maxCodegenDepth, Math.floor(options.maxDepth ?? DEV_CODEGEN_LIMITS.maxDepth)))
  const maxNodes = Math.max(1, Math.min(resourceLimits().maxCodegenNodes * 4, Math.floor(options.maxNodes ?? DEV_CODEGEN_LIMITS.maxNodes)))
  const ctx: TraversalContext = {
    document,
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
    return ctx.usesVerticalWrap ? body + '\n' + SWIFTUI_VERTICAL_WRAP : body
  }
  return nodes.map(n => renderComposeNode(ctx, n, 0, undefined).join('\n')).join('\n\n')
}
