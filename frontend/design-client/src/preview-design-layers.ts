/**
 * "Copy as Design Layers": pure-local conversion of the running interactive
 * code preview snapshot into editable native layers.
 *
 * The converter maps computed preview boxes, typography, backgrounds, borders,
 * shadows, SVG paths and Flex/Grid containers into native frames, text,
 * vectors, effects and auto layout. Pasting into the current document matches
 * compatible local design variables and restores component instances from
 * local Code Connect mappings. Nothing here contacts a network service.
 */
import { validColor } from './color'
import { downgradeColorForDocument, parseCssColorEntry } from './color-field'
import {
  codeConnectMappingReferenceStatus,
  listCodeConnectMappings,
  type CodeConnectMapping,
} from './code-connect'
import * as Components from './components'
import { variantMembers, variantOwner } from './sketch-variants'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import type { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { allParents } from './geometry'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  INDIVIDUAL_STROKE_SCHEMA,
  node,
  paint,
  stroke,
  supportsIndividualStrokes,
  uid,
  validateDocument,
  type AutoLayout,
  type DesignDocument,
  type DesignNode,
  type Effect,
  type Paint,
  type Point,
  type Stroke,
} from './model'
import { pathNetwork } from './path-network'
import { bindingKindsForProperty, variableVisibleForBinding } from './variable-editing'
import {
  CODE_PREVIEW_LIMITS,
  snapshotFromPreviewSource,
  type CodePreviewSource,
  type PreviewLayerSnapshot,
  type PreviewSnapshotNode,
  type PreviewSnapshotStyle,
  type PreviewSnapshotVectorPath,
} from './code-preview-source'

const PREVIEW_LAYER_TEXT = {
  'zh-CN': {
    defaultName: '代码预览',
    missingFont: (family: string) => `缺少本地字体 ${family}，文字使用默认字体`,
    vectorFallback: '无法解析的矢量路径已回退为矩形',
    truncated: '预览图层超过本地节点上限，已截断',
    protectedPage: '受保护页面为只读，无法粘贴预览图层',
  },
  en: {
    defaultName: 'Code preview',
    missingFont: (family: string) => `Local font ${family} is unavailable; text uses the default font`,
    vectorFallback: 'Unparseable vector path fell back to a rectangle',
    truncated: 'Preview layers exceeded the local node limit and were truncated',
    protectedPage: 'Protected pages are read-only and cannot receive pasted preview layers',
  },
} as const

export type PreviewLayerBuildOptions = {
  readonly name?: string
  readonly locale?: 'zh-CN' | 'en'
  readonly origin?: Point
  readonly maxNodes?: number
  readonly matchVariables?: boolean
  readonly restoreComponents?: boolean
  readonly mappings?: readonly CodeConnectMapping[]
  readonly resolveFontId?: (family: string) => string | undefined
}

export type PreviewLayerConversion = {
  readonly document: DesignDocument
  readonly roots: readonly string[]
  readonly nodeIds: readonly string[]
  readonly layerCount: number
  readonly autoLayoutCount: number
  readonly textCount: number
  readonly vectorCount: number
  readonly shadowCount: number
  readonly boundVariables: number
  readonly codeConnectInstances: readonly string[]
  readonly warnings: readonly string[]
}

export type PastePreviewDesignLayersOptions = PreviewLayerBuildOptions

type BuildReport = {
  layerCount: number
  autoLayoutCount: number
  textCount: number
  vectorCount: number
  shadowCount: number
  boundVariables: number
  codeConnectInstances: string[]
  warnings: string[]
  nodeIds: string[]
  layers: string[]
  missingFonts: Set<string>
  truncated: boolean
}

type ResolvedComponent = { componentId: string; componentName: string; mappingKey: string }

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function parsePx(value: string | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim().toLowerCase()
  if (!trimmed || trimmed === 'normal' || trimmed === 'auto' || trimmed === 'none' || trimmed === 'fit-content') return null
  const match = /^(-?(?:\d+|\d*\.\d+))(px|pt|rem|em|%)?$/.exec(trimmed)
  if (!match) return null
  const numeric = Number(match[1])
  if (!Number.isFinite(numeric)) return null
  const unit = match[2] ?? 'px'
  if (unit === 'px') return numeric
  if (unit === 'pt') return numeric * (4 / 3)
  if (unit === 'rem' || unit === 'em') return numeric * 16
  return null
}

function parseOpacity(value: string | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim().toLowerCase()
  const match = /^(-?(?:\d+|\d*\.\d+))(%?)$/.exec(trimmed)
  if (!match) return null
  const numeric = Number(match[1])
  if (!Number.isFinite(numeric)) return null
  const scaled = match[2] === '%' ? numeric / 100 : numeric
  return clampNumber(scaled, 0, 1)
}

function parseLineHeight(value: string | undefined, fontSize: number): number | null {
  if (!value) return null
  const trimmed = value.trim().toLowerCase()
  if (!trimmed || trimmed === 'normal') return null
  const pctMatch = /^(-?(?:\d+|\d*\.\d+))%$/.exec(trimmed)
  if (pctMatch) {
    const pct = Number(pctMatch[1])
    if (Number.isFinite(pct) && pct > 0) return clampNumber(pct / 100, 0.1, 10)
    return null
  }
  const unitlessMatch = /^(-?(?:\d+|\d*\.\d+))$/.exec(trimmed)
  if (unitlessMatch) {
    const multiplier = Number(unitlessMatch[1])
    if (Number.isFinite(multiplier) && multiplier > 0) return clampNumber(multiplier, 0.1, 10)
    return null
  }
  const linePx = parsePx(trimmed)
  if (linePx !== null && linePx > 0) return clampNumber(linePx / fontSize, 0.1, 10)
  return null
}

function splitTopLevelArgs(inner: string): string[] | null {
  const args: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return null
    } else if (ch === ',' && depth === 0) {
      args.push(inner.slice(start, i).trim())
      start = i + 1
    }
  }
  if (depth !== 0) return null
  args.push(inner.slice(start).trim())
  return args
}

function extractBalancedColorFunction(text: string): string | null {
  const pattern = /(?<![\w-])(?:color-mix|rgba?|hsla?|color|oklch|oklab)\s*\(/gi
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const open = text.indexOf('(', match.index)
    if (open < 0) continue
    let depth = 0
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === '(') depth += 1
      else if (text[i] === ')') {
        depth -= 1
        if (depth === 0) return text.slice(match.index, i + 1)
      }
    }
  }
  return null
}

function parseColorMixStop(stopText: string): { colorText: string; percent?: number } | null {
  const trimmed = stopText.trim()
  if (!trimmed) return null
  const trailingPct = /^([\s\S]+?)\s+(-?(?:\d+|\d*\.\d+))%$/.exec(trimmed)
  if (trailingPct) {
    const pct = Number(trailingPct[2])
    if (!Number.isFinite(pct)) return null
    return { colorText: trailingPct[1].trim(), percent: pct }
  }
  const leadingPct = /^(-?(?:\d+|\d*\.\d+))%\s+([\s\S]+)$/.exec(trimmed)
  if (leadingPct) {
    const pct = Number(leadingPct[1])
    if (!Number.isFinite(pct)) return null
    return { colorText: leadingPct[2].trim(), percent: pct }
  }
  return { colorText: trimmed }
}

function parseColorMix(text: string, managed: boolean): { color: string; alpha: number } | null {
  if (!/^color-mix\s*\(/i.test(text) || !text.endsWith(')')) return null
  const open = text.indexOf('(')
  const inner = text.slice(open + 1, -1)
  const args = splitTopLevelArgs(inner)
  if (!args || args.length !== 3) return null
  if (!/^in\s+srgb$/i.test(args[0])) return null
  const first = parseColorMixStop(args[1])
  const second = parseColorMixStop(args[2])
  if (!first || !second) return null
  const firstTransparent = first.colorText.toLowerCase() === 'transparent'
  const secondTransparent = second.colorText.toLowerCase() === 'transparent'
  if (firstTransparent === secondTransparent) return null
  const colored = firstTransparent ? second : first
  const transparent = firstTransparent ? first : second
  const weight = colored.percent !== undefined
    ? colored.percent / 100
    : transparent.percent !== undefined
      ? 1 - transparent.percent / 100
      : 0.5
  const innerColor = parseColor(colored.colorText, managed)
  if (!innerColor) return null
  const alpha = innerColor.alpha * clampNumber(weight, 0, 1)
  return alpha > 0 ? { color: innerColor.color, alpha } : null
}

function parseColor(raw: string | undefined, managed = false): { color: string; alpha: number } | null {
  const text = raw?.trim()
  if (!text) return null
  const lower = text.toLowerCase()
  if (lower === 'transparent' || lower === 'none' || lower === 'initial' || lower === 'inherit') return null
  if (
    /^rgba?\(\s*[^,)]+,\s*[^,)]+,\s*[^,)]+,\s*0+(?:\.0+)?%?\s*\)$/i.test(text) ||
    /^rgba?\([^/)]+\/\s*0+(?:\.0+)?%?\s*\)$/i.test(text)
  ) return null
  if (/^color-mix\s*\(/i.test(text)) {
    return parseColorMix(text, managed)
  }
  const entry = parseCssColorEntry(text, '', 8)
  if (!entry) return null
  const rawAlpha = entry.opacity === undefined ? 1 : Number(entry.opacity) / 100
  const alpha = Number.isFinite(rawAlpha) ? clampNumber(rawAlpha, 0, 1) : 1
  if (alpha <= 0) return null
  const baseColor = entry.opacity !== undefined && /^color\(/i.test(entry.color)
    ? entry.color.replace(/\s*\/[^)]+\)$/, ')')
    : entry.color
  const color = downgradeColorForDocument(baseColor, managed)
  if (!validColor(color, managed)) return null
  return { color, alpha }
}

function colorKey(color: string): string {
  const parsed = parseCssColorEntry(color, '', 8)
  return (parsed?.color ?? color).trim().toLowerCase()
}

function solidPaint(parsed: { color: string; alpha: number }, opacity = 1): Paint {
  const value = paint(parsed.color, 'solid')
  value.opacity = clampNumber(parsed.alpha * opacity, 0, 1)
  return value
}

function imagePaint(image: string): Paint | null {
  if (!/^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i.test(image) || image.length > 4 * 1024 * 1024) return null
  const value = paint('#ffffff', 'image')
  value.image = image
  value.fit = 'cover'
  return value
}

function parseShadowList(raw: string | undefined, managed = false): Effect[] {
  if (!raw || raw === 'none') return []
  const parts: string[] = []
  let start = 0
  let depth = 0
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ',' && depth === 0) {
      parts.push(raw.slice(start, index))
      start = index + 1
    }
  }
  parts.push(raw.slice(start))
  const effects: Effect[] = []
  for (const part of parts.slice(0, 16)) {
    const inset = /\binset\b/i.test(part)
    let colorText: string | undefined = extractBalancedColorFunction(part) ?? /#[0-9a-f]{3,8}\b/i.exec(part)?.[0]
    if (!colorText) {
      for (const token of part.split(/\s+/)) {
        if (!/^[a-zA-Z]+$/.test(token) || /^(?:inset|px|pt|rem|em)$/i.test(token)) continue
        if (parseColor(token, managed)) {
          colorText = token
          break
        }
      }
    }
    const parsedColor = parseColor(colorText, managed) ?? { color: '#000000', alpha: 0.25 }
    const withoutColor = colorText ? part.replace(colorText, ' ') : part
    const lengths = withoutColor
      .replace(/\binset\b/gi, ' ')
      .trim()
      .split(/\s+/)
      .map((token) => parsePx(token))
      .filter((value): value is number => value !== null)
    if (lengths.length < 2) continue
    const fx = effect(inset ? 'inner-shadow' : 'shadow')
    fx.x = clampNumber(lengths[0], -10000, 10000)
    fx.y = clampNumber(lengths[1], -10000, 10000)
    fx.radius = clampNumber(lengths[2] ?? 0, 0, 1000)
    fx.spread = clampNumber(lengths[3] ?? 0, -1000, 1000)
    fx.color = parsedColor.color
    fx.opacity = parsedColor.alpha
    effects.push(fx)
  }
  return effects
}

function parseGapShorthand(raw: string | undefined): { row: number; column: number } {
  if (!raw) return { row: 0, column: 0 }
  const tokens = raw.trim().split(/\s+/).map((token) => parsePx(token))
  const row = tokens[0] ?? 0
  const column = tokens[1] ?? row
  return { row: row ?? 0, column: column ?? 0 }
}

function parsePadding(style: PreviewSnapshotStyle): [number, number, number, number] {
  const top = parsePx(style['padding-top']) ?? 0
  const right = parsePx(style['padding-right']) ?? 0
  const bottom = parsePx(style['padding-bottom']) ?? 0
  const left = parsePx(style['padding-left']) ?? 0
  return [clampNumber(top, 0, 1e5), clampNumber(right, 0, 1e5), clampNumber(bottom, 0, 1e5), clampNumber(left, 0, 1e5)]
}

function mapLayoutAlign(value: string | undefined, fallback: AutoLayout['align']): AutoLayout['align'] {
  switch ((value ?? '').trim().toLowerCase()) {
    case 'flex-start':
    case 'start':
    case 'left':
    case 'normal':
      return 'start'
    case 'center':
      return 'center'
    case 'flex-end':
    case 'end':
    case 'right':
      return 'end'
    case 'stretch':
      return 'stretch'
    case 'baseline':
      return 'baseline'
    case 'space-between':
      return 'space-between'
    case 'space-around':
      return 'space-around'
    case 'space-evenly':
      return 'space-evenly'
    case 'unsafe-center':
      return 'unsafe-center'
    case 'unsafe-end':
      return 'unsafe-end'
    default:
      return fallback
  }
}

function parseGridColumns(style: PreviewSnapshotStyle): number {
  const raw = style['grid-template-columns']?.trim()
  if (!raw || raw === 'none') return 1
  const tokens: string[] = []
  let depth = 0
  let current = ''
  for (const char of raw) {
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    if (/\s/.test(char) && depth === 0) {
      if (current) tokens.push(current)
      current = ''
    } else current += char
  }
  if (current) tokens.push(current)
  const repeat = /^repeat\(\s*(\d+)\s*,/.exec(raw)
  if (repeat) {
    const count = Number(repeat[1])
    if (Number.isInteger(count) && count >= 1 && count <= 64) return count
  }
  return clampNumber(tokens.length || 1, 1, 64)
}

function layoutFromStyle(style: PreviewSnapshotStyle): AutoLayout | undefined {
  const display = (style.display ?? '').trim().toLowerCase()
  if (display !== 'flex' && display !== 'inline-flex' && display !== 'grid') return undefined
  const grid = display === 'grid'
  const direction = (style['flex-direction'] ?? 'row').trim().toLowerCase()
  const mode: AutoLayout['mode'] = grid ? 'grid' : direction === 'column' || direction === 'column-reverse' ? 'vertical' : 'horizontal'
  const shorthand = parseGapShorthand(style.gap)
  const rowGap = parsePx(style['row-gap']) ?? shorthand.row
  const columnGap = parsePx(style['column-gap']) ?? shorthand.column
  const gap = mode === 'vertical' ? rowGap : columnGap
  const lineGap = mode === 'vertical' ? columnGap : rowGap
  const justifyRaw = mapLayoutAlign(style['justify-content'], 'start')
  const justify = ['start', 'center', 'end', 'stretch', 'space-between', 'space-around', 'space-evenly'].includes(justifyRaw)
    ? justifyRaw as AutoLayout['justify']
    : 'start'
  const alignRaw = mapLayoutAlign(style['align-items'], 'start')
  const align: AutoLayout['align'] = alignRaw === 'baseline' && mode !== 'horizontal' ? 'start' : alignRaw
  const wrapRaw = (style['flex-wrap'] ?? style.wrap ?? '').trim().toLowerCase()
  return {
    ...defaultLayout(),
    mode,
    gap: clampNumber(Number.isFinite(gap) ? gap : 0, -1e5, 1e5),
    lineGap: clampNumber(Number.isFinite(lineGap) ? lineGap : 0, -1e5, 1e5),
    padding: parsePadding(style),
    wrap: grid ? true : wrapRaw === 'wrap' || wrapRaw === 'wrap-reverse',
    reverseFlow: direction === 'row-reverse' || direction === 'column-reverse',
    justify,
    align,
    columns: grid ? parseGridColumns(style) : 1,
    fillRows: false,
  }
}

function parseRadii(style: PreviewSnapshotStyle, width: number, height: number): { radii: [number, number, number, number]; ellipse: boolean } {
  const raw = style['border-radius']?.trim()
  if (!raw) return { radii: [0, 0, 0, 0], ellipse: false }
  const groups = raw.split('/')
  if (groups.length > 2) return { radii: [0, 0, 0, 0], ellipse: false }
  const tokens = groups[0].trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return { radii: [0, 0, 0, 0], ellipse: false }
  const verticalTokens = groups.length === 2 ? groups[1].trim().split(/\s+/).filter(Boolean) : null
  const limit = Math.max(0, Math.min(width, height) / 2)
  const fullPercent = tokens.every((token) => /^50%$|^100%$/.test(token)) &&
    (!verticalTokens || (verticalTokens.length > 0 && verticalTokens.every((token) => /^50%$|^100%$/.test(token))))
  const resolve = (token: string): number => {
    if (token.endsWith('%')) {
      const percent = Number(token.slice(0, -1))
      if (!Number.isFinite(percent)) return 0
      return clampNumber((percent / 100) * Math.min(width, height), 0, 1e6)
    }
    const value = parsePx(token)
    if (value === null) return 0
    const nonnegative = Math.max(0, value)
    if (limit > 0) return Math.min(nonnegative, limit)
    return nonnegative >= 1e7 ? 0 : nonnegative
  }
  const values = tokens.length >= 4
    ? tokens.slice(0, 4).map(resolve)
    : tokens.length === 3
      ? [resolve(tokens[0]), resolve(tokens[1]), resolve(tokens[2]), resolve(tokens[1])]
      : tokens.length === 2
        ? [resolve(tokens[0]), resolve(tokens[1]), resolve(tokens[0]), resolve(tokens[1])]
        : [resolve(tokens[0]), resolve(tokens[0]), resolve(tokens[0]), resolve(tokens[0])]
  const [tl, tr, br, bl] = values
  return { radii: [tl, tr, br, bl], ellipse: fullPercent }
}

function borderStrokeFromStyle(style: PreviewSnapshotStyle, managed = false, allowSideWeights = true): Stroke | null {
  const sideKeys = ['top', 'right', 'bottom', 'left'] as const
  const fallbackWidth = parsePx(style['border-width']) ?? 0
  const sideWidths: [number, number, number, number] = sideKeys.map((side) => {
    const sideStyle = (style[`border-${side}-style`] ?? style['border-style'] ?? '').trim().toLowerCase()
    if (sideStyle === 'none' || sideStyle === 'hidden') return 0
    const parsed = parsePx(style[`border-${side}-width`])
    const width = parsed !== null ? parsed : fallbackWidth
    return clampNumber(width > 0 ? width : 0, 0, 1000)
  }) as [number, number, number, number]
  const width = Math.max(...sideWidths)
  if (!(width > 0)) return null
  let color: { color: string; alpha: number } | null = null
  for (let index = 0; index < sideKeys.length; index += 1) {
    if (!(sideWidths[index] > 0)) continue
    color = parseColor(style[`border-${sideKeys[index]}-color`], managed)
    if (color) break
  }
  if (!color) color = parseColor(style['border-color'] ?? style.border, managed)
  if (!color) return null
  const value = stroke(color.color, clampNumber(width, 0, 1000))
  value.paint.opacity = color.alpha
  value.align = 'inside'
  const nonUniform = sideWidths.some((sideWidth) => Math.abs(sideWidth - sideWidths[0]) > 1e-6)
  if (nonUniform && allowSideWeights) {
    value.sideWeights = sideWidths
  }
  return value
}

function pickBackground(style: PreviewSnapshotStyle, managed = false): { fills: Paint[]; parsed?: { color: string; alpha: number } } {
  const parsed = parseColor(style['background-color'], managed)
  const fills: Paint[] = []
  if (parsed) fills.push(solidPaint(parsed))
  return { fills, ...(parsed ? { parsed } : {}) }
}

function transformFor(rect: { x: number; y: number; width: number; height: number }, parentRect: { x: number; y: number }): [number, number, number, number, number, number] {
  const x = clampNumber(rect.x - parentRect.x, -1e7, 1e7)
  const y = clampNumber(rect.y - parentRect.y, -1e7, 1e7)
  return [1, 0, 0, 1, Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0]
}

function cleanName(raw: string | undefined, fallback: string): string {
  const value = (raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  if (!value) return fallback
  return value.slice(0, 200)
}

function resolveFontIdFromDocument(doc: DesignDocument, family: string): string | undefined {
  const normalized = family.replace(/^["']|["']$/g, '').trim().toLowerCase()
  if (!normalized) return undefined
  for (const [id, font] of Object.entries(doc.fonts ?? {})) {
    const candidate = font.family.trim().toLowerCase()
    if (candidate === normalized || candidate.includes(normalized) || normalized.includes(candidate)) return id
  }
  return undefined
}

function defaultPreviewOrigin(doc: DesignDocument, pageId: string): Point {
  const page = doc.pages.find((entry) => entry.id === pageId)
  if (!page?.children.length) return { x: 0, y: 0 }
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxRight = Number.NEGATIVE_INFINITY
  for (const id of page.children) {
    const entry = doc.nodes[id]
    if (!entry) continue
    const x = entry.transform[4]
    const y = entry.transform[5]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxRight = Math.max(maxRight, x + Math.max(0, entry.width))
  }
  if (!Number.isFinite(maxRight)) return { x: 0, y: 0 }
  return { x: maxRight + 80, y: Number.isFinite(minY) ? minY : 0 }
}

type CodeConnectCandidate = {
  mapping: CodeConnectMapping
  componentId: string
  componentName: string
  componentSetId?: string
  variantIds?: readonly string[]
}

function componentSetVariantIds(doc: DesignDocument, set: DesignNode): string[] {
  return variantMembers(doc, set).filter((memberId) => {
    const member = doc.nodes[memberId]
    return Boolean(member?.component && !member.instanceOrigin)
  })
}

function resolveCodeConnectCandidates(
  doc: DesignDocument,
  options: PreviewLayerBuildOptions,
): CodeConnectCandidate[] {
  const raw = options.mappings ?? listCodeConnectMappings(doc.id)
  const resolved: CodeConnectCandidate[] = []
  const parents = allParents(doc)
  const sorted = [...raw].sort((a, b) => `${a.componentName}\u0000${a.nodeId}\u0000${a.label}`.localeCompare(`${b.componentName}\u0000${b.nodeId}\u0000${b.label}`))
  for (const mapping of sorted) {
    if (!codeConnectMappingReferenceStatus(doc, mapping).valid) continue
    const target = doc.nodes[mapping.nodeId]
    const componentNode = target?.component
      ? target
      : doc.nodes[mapping.componentId]?.component
        ? doc.nodes[mapping.componentId]
        : undefined
    if (componentNode) {
      const owner = variantOwner(doc, componentNode.id, parents)
      const componentSetId = owner?.componentSet ? owner.id : undefined
      const componentName = (mapping.componentName || componentNode.name || '').trim()
      resolved.push({ mapping, componentId: componentNode.id, componentName, ...(componentSetId ? { componentSetId } : {}) })
      continue
    }
    const setNode = target?.componentSet === true
      ? target
      : doc.nodes[mapping.componentId]?.componentSet === true
        ? doc.nodes[mapping.componentId]
        : undefined
    if (!setNode) continue
    const variantIds = componentSetVariantIds(doc, setNode)
    if (!variantIds.length) continue
    const componentName = (mapping.componentName || setNode.name || '').trim()
    resolved.push({
      mapping,
      componentId: variantIds[0],
      componentName,
      componentSetId: setNode.id,
      variantIds,
    })
  }
  return resolved
}

function pickCandidateComponentId(
  snapshotNode: PreviewSnapshotNode,
  candidate: CodeConnectCandidate,
  doc: DesignDocument,
): string {
  const variants = candidate.variantIds
  if (!variants?.length) return candidate.componentId
  const snapshotNodeId = snapshotNode.nodeId?.trim()
  if (snapshotNodeId) {
    if (variants.includes(snapshotNodeId)) return snapshotNodeId
    const instComponentId = doc.nodes[snapshotNodeId]?.instance?.componentId
    if (instComponentId && variants.includes(instComponentId)) return instComponentId
  }
  const snapshotName = snapshotNode.name?.trim().toLowerCase()
  if (snapshotName) {
    const byName = variants.find((id) => (doc.nodes[id]?.name || '').trim().toLowerCase() === snapshotName)
    if (byName) return byName
  }
  return candidate.componentId
}

function matchCodeConnect(
  snapshotNode: PreviewSnapshotNode,
  candidates: readonly CodeConnectCandidate[],
  doc: DesignDocument,
): ResolvedComponent | undefined {
  if (!candidates.length) return undefined
  const nodeId = snapshotNode.nodeId?.trim()
  if (nodeId) {
    const direct = candidates.find((candidate) => candidate.mapping.nodeId === nodeId)
    if (direct) {
      return {
        componentId: pickCandidateComponentId(snapshotNode, direct, doc),
        componentName: direct.componentName,
        mappingKey: `${direct.mapping.nodeId}\u0000${direct.mapping.label}`,
      }
    }
    const target = doc.nodes[nodeId]
    const targetComponentId = target?.instance?.componentId ?? (target?.component ? target.id : undefined)
    if (targetComponentId) {
      const inherited = candidates.find(
        (candidate) => candidate.variantIds?.includes(targetComponentId) && candidate.mapping.nodeId === candidate.componentSetId,
      )
      if (inherited) {
        return {
          componentId: targetComponentId,
          componentName: inherited.componentName,
          mappingKey: `${inherited.mapping.nodeId}\u0000${inherited.mapping.label}`,
        }
      }
    }
  }
  const componentName = snapshotNode.component?.trim()
  if (!componentName) return undefined
  const lower = componentName.toLowerCase()
  const matchesName = (candidate: CodeConnectCandidate) => {
    const target = doc.nodes[candidate.mapping.nodeId]
    const component = doc.nodes[candidate.componentId]
    const set = candidate.componentSetId ? doc.nodes[candidate.componentSetId] : undefined
    return candidate.componentName.toLowerCase() === lower ||
      (candidate.mapping.label || '').trim().toLowerCase() === lower ||
      (target?.name || '').trim().toLowerCase() === lower ||
      (component?.name || '').trim().toLowerCase() === lower ||
      (set?.name || '').trim().toLowerCase() === lower
  }
  const byMapping = candidates.find((candidate) => !candidate.variantIds && matchesName(candidate))
    ?? candidates.find(matchesName)
  if (!byMapping) return undefined
  return {
    componentId: pickCandidateComponentId(snapshotNode, byMapping, doc),
    componentName: byMapping.componentName,
    mappingKey: `${byMapping.mapping.nodeId}\u0000${byMapping.mapping.label}`,
  }
}

type InsertContext = {
  doc: DesignDocument
  managed: boolean
  pageId: string
  report: BuildReport
  maxNodes: number
  locale: 'zh-CN' | 'en'
  resolveFontId: (family: string) => string | undefined
  codeConnect: readonly CodeConnectCandidate[]
  rootSnapshot: PreviewSnapshotNode
  restoreComponents: boolean
}

function addWarning(ctx: InsertContext, message: string) {
  if (ctx.report.warnings.length < 16 && !ctx.report.warnings.includes(message)) ctx.report.warnings.push(message)
}

function createVectorNode(
  ctx: InsertContext,
  path: PreviewSnapshotVectorPath,
  rect: { x: number; y: number; width: number; height: number },
  parentRect: { x: number; y: number },
  parent: DesignNode,
  name: string,
  outerStyle: PreviewSnapshotStyle,
): DesignNode {
  const width = clampNumber(rect.width > 0 ? rect.width : 1, 0.01, 1e7)
  const height = clampNumber(rect.height > 0 ? rect.height : 1, 0.01, 1e7)
  const n = node('vector', 0, 0, width, height)
  n.name = name
  n.transform = transformFor(rect, parentRect)
  n.fills = []
  n.strokes = []
  const rawFill = path.fill?.trim()
  const fillLower = rawFill?.toLowerCase()
  const fill = !rawFill
    ? parseColor(outerStyle['color'], ctx.managed)
    : fillLower === 'none' || fillLower === 'transparent'
      ? null
      : fillLower === 'currentcolor'
        ? parseColor(outerStyle['color'], ctx.managed)
        : parseColor(rawFill, ctx.managed)
  if (fill) n.fills = [solidPaint(fill)]
  const rawStroke = path.stroke?.trim()
  const strokeLower = rawStroke?.toLowerCase()
  const strokeColor = !rawStroke || strokeLower === 'none' || strokeLower === 'transparent'
    ? null
    : strokeLower === 'currentcolor'
      ? parseColor(outerStyle['color'], ctx.managed)
      : parseColor(rawStroke, ctx.managed)
  if (strokeColor) {
    const parsedWidth = parsePx(path.strokeWidth)
    if (parsedWidth === null || parsedWidth > 0) {
      const widthValue = parsedWidth !== null ? parsedWidth : path.strokeWidth === 'thick' ? 2 : 1
      const value = stroke(strokeColor.color, clampNumber(widthValue, 0.01, 1000))
      value.paint.opacity = strokeColor.alpha
      n.strokes = [value]
    }
  }
  try {
    const network = pathNetwork(path.d)
    if (path.fillRule === 'evenodd') network.fillRule = 'evenodd'
    n.network = network
  } catch (error) {
    addWarning(ctx, error instanceof Error ? error.message : PREVIEW_LAYER_TEXT[ctx.locale].vectorFallback)
  }
  const opacityRaw = parseOpacity(outerStyle.opacity)
  if (opacityRaw !== null) n.opacity = opacityRaw
  return n
}

function insertNodeInParent(ctx: InsertContext, parent: DesignNode, n: DesignNode) {
  if (n.strokes.some((item) => item.sideWeights !== undefined) && ctx.doc.schemaVersion < INDIVIDUAL_STROKE_SCHEMA) {
    ctx.doc.schemaVersion = INDIVIDUAL_STROKE_SCHEMA
  }
  ctx.doc.nodes[n.id] = n
  parent.children.push(n.id)
  ctx.report.nodeIds.push(n.id)
  ctx.report.layerCount += 1
}

function textOnlyStyle(style: PreviewSnapshotStyle): PreviewSnapshotStyle {
  const next: Record<string, string> = { ...style }
  for (const key of [
    'background-color', 'background', 'box-shadow', 'border-color', 'border-width',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-style', 'border-radius', 'overflow', 'opacity',
  ]) delete next[key]
  return next
}

function buildTextNode(
  ctx: InsertContext,
  snapshotNode: PreviewSnapshotNode,
  rect: { x: number; y: number; width: number; height: number },
  parentRect: { x: number; y: number },
  parent: DesignNode,
  text: string,
  name: string,
): DesignNode {
  const style = snapshotNode.style
  const n = node('text', 0, 0, clampNumber(rect.width > 0 ? rect.width : 1, 0.01, 1e7), clampNumber(rect.height > 0 ? rect.height : 1, 0.01, 1e7))
  n.name = name
  n.transform = transformFor(rect, parentRect)
  n.text = text.slice(0, CODE_PREVIEW_LIMITS.maxTextChars)
  const fontSizeRaw = parsePx(style['font-size'])
  const fontSize = clampNumber(fontSizeRaw !== null && fontSizeRaw > 0 ? fontSizeRaw : 16, 1, 4096)
  n.fontSize = fontSize
  const weightRaw = style['font-weight']?.trim().toLowerCase()
  let weight = 400
  if (weightRaw === 'bold' || weightRaw === 'bolder') weight = 700
  else if (weightRaw === 'normal' || weightRaw === 'lighter') weight = 400
  else {
    const parsed = Number(weightRaw)
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) weight = Math.round(parsed)
  }
  const lineHeight = parseLineHeight(style['line-height'], fontSize) ?? 1.35
  const letterSpacingRaw = parsePx(style['letter-spacing'])
  const letterSpacing = clampNumber(letterSpacingRaw ?? 0, -1000, 1000)
  const alignRaw = (style['text-align'] ?? 'start').trim().toLowerCase()
  const align: 'start' | 'center' | 'end' | 'justify' = alignRaw === 'center' ? 'center' : alignRaw === 'right' || alignRaw === 'end' ? 'end' : alignRaw === 'justify' ? 'justify' : 'start'
  let fontId: string | undefined
  const familyRaw = style['font-family']?.split(',')[0]?.trim().replace(/^["']|["']$/g, '')
  if (familyRaw) {
    fontId = ctx.resolveFontId(familyRaw)
    if (!fontId) ctx.report.missingFonts.add(familyRaw)
  }
  n.textStyle = {
    ...defaultTextStyle(),
    ...(fontId ? { fontId } : {}),
    weight,
    lineHeight,
    letterSpacing,
    wrap: true,
    align,
  }
  const color = parseColor(style.color, ctx.managed)
  n.fills = color ? [solidPaint(color)] : [paint('#111827')]
  const strokes = borderStrokeFromStyle(style, ctx.managed, false)
  if (strokes) n.strokes = [strokes]
  const effects = parseShadowList(style['box-shadow'], ctx.managed)
  if (effects.length) {
    n.effects = effects
    ctx.report.shadowCount += effects.length
  }
  const opacity = parseOpacity(style.opacity)
  if (opacity !== null) n.opacity = opacity
  ctx.report.textCount += 1
  return n
}

function buildShapeNode(
  ctx: InsertContext,
  snapshotNode: PreviewSnapshotNode,
  rect: { x: number; y: number; width: number; height: number },
  parentRect: { x: number; y: number },
  parent: DesignNode,
  name: string,
): DesignNode {
  const style = snapshotNode.style
  const width = clampNumber(rect.width > 0 ? rect.width : 1, 0.01, 1e7)
  const height = clampNumber(rect.height > 0 ? rect.height : 1, 0.01, 1e7)
  const radiiInfo = parseRadii(style, width, height)
  const kind: DesignNode['kind'] = radiiInfo.ellipse || snapshotNode.tag === 'circle' || snapshotNode.tag === 'ellipse' ? 'ellipse' : 'rectangle'
  const n = node(kind, 0, 0, width, height)
  n.name = name
  n.transform = transformFor(rect, parentRect)
  const background = pickBackground(style, ctx.managed)
  n.fills = background.fills
  if (snapshotNode.image) {
    const image = imagePaint(snapshotNode.image)
    if (image) n.fills = [image]
  }
  const border = borderStrokeFromStyle(style, ctx.managed, supportsIndividualStrokes(n))
  n.strokes = border ? [border] : []
  n.radii = kind === 'ellipse' ? [0, 0, 0, 0] : radiiInfo.radii
  const effects = parseShadowList(style['box-shadow'], ctx.managed)
  if (effects.length) {
    n.effects = effects
    ctx.report.shadowCount += effects.length
  }
  const opacity = parseOpacity(style.opacity)
  if (opacity !== null) n.opacity = opacity
  return n
}

function buildFrameNode(
  ctx: InsertContext,
  snapshotNode: PreviewSnapshotNode,
  rect: { x: number; y: number; width: number; height: number },
  parentRect: { x: number; y: number },
  parent: DesignNode,
  name: string,
  options: { root?: boolean; parentLayout?: AutoLayout['mode'] } = {},
): DesignNode {
  const style = snapshotNode.style
  const width = clampNumber(rect.width > 0 ? rect.width : 1, 0.01, 1e7)
  const height = clampNumber(rect.height > 0 ? rect.height : 1, 0.01, 1e7)
  const n = node('frame', 0, 0, width, height)
  n.name = name
  n.transform = transformFor(rect, parentRect)
  const background = pickBackground(style, ctx.managed)
  n.fills = background.fills
  if (snapshotNode.image) {
    const image = imagePaint(snapshotNode.image)
    if (image) n.fills = [image]
  }
  const border = borderStrokeFromStyle(style, ctx.managed, true)
  n.strokes = border ? [border] : []
  const radiiInfo = parseRadii(style, width, height)
  n.radii = radiiInfo.radii
  n.clip = (style.overflow ?? '').trim().toLowerCase() === 'hidden' || (style.overflow ?? '').trim().toLowerCase() === 'clip' || options.root === true
  const effects = parseShadowList(style['box-shadow'], ctx.managed)
  if (effects.length) {
    n.effects = effects
    ctx.report.shadowCount += effects.length
  }
  const opacity = parseOpacity(style.opacity)
  if (opacity !== null) n.opacity = opacity
  const layout = layoutFromStyle(style)
  if (layout) {
    n.layout = layout
    ctx.report.autoLayoutCount += 1
  }
  if (options.parentLayout && options.parentLayout !== 'none' && (style.position ?? '').trim().toLowerCase() === 'absolute') {
    n.sizing = { ...defaultSizing(), absolute: true }
  }
  return n
}

function convertSnapshotNode(
  ctx: InsertContext,
  snapshotNode: PreviewSnapshotNode,
  parentRect: { x: number; y: number; width: number; height: number },
  parent: DesignNode,
  depth: number,
  parentLayout?: AutoLayout['mode'],
): DesignNode | undefined {
  if (depth > CODE_PREVIEW_LIMITS.maxDepth || ctx.report.layerCount >= ctx.maxNodes) {
    if (!ctx.report.truncated) {
      ctx.report.truncated = true
      addWarning(ctx, PREVIEW_LAYER_TEXT[ctx.locale].truncated)
    }
    return undefined
  }
  const style = snapshotNode.style
  const widthRaw = snapshotNode.rect.width
  const heightRaw = snapshotNode.rect.height
  const rect = {
    x: Number.isFinite(snapshotNode.rect.x) ? snapshotNode.rect.x : parentRect.x,
    y: Number.isFinite(snapshotNode.rect.y) ? snapshotNode.rect.y : parentRect.y,
    width: clampNumber(Number.isFinite(widthRaw) && widthRaw >= 0 ? widthRaw : 1, 0, 1e7),
    height: clampNumber(Number.isFinite(heightRaw) && heightRaw >= 0 ? heightRaw : 1, 0, 1e7),
  }
  const rawText = (snapshotNode.ownText ?? '').trim()
  const textName = rawText ? cleanName(rawText.split(/\s+/).slice(0, 6).join(' '), snapshotNode.tag) : snapshotNode.tag
  const name = cleanName(snapshotNode.name, textName)

  // Code Connect restores mapped components as live local component instances.
  if (ctx.restoreComponents && ctx.codeConnect.length > 0 && snapshotNode !== ctx.rootSnapshot) {
    const match = matchCodeConnect(snapshotNode, ctx.codeConnect, ctx.doc)
    if (match) {
      const parentExists = Boolean(ctx.doc.nodes[parent.id]) || parent.id === ctx.doc.pages.find((page) => page.id === ctx.pageId)?.id
      if (parentExists) {
        const targetParent = ctx.doc.nodes[parent.id] ? parent.id : undefined
        const created = Components.insertInstance(ctx.doc, match.componentId, ctx.pageId, { x: 0, y: 0 }, targetParent)
        const instance = ctx.doc.nodes[created]
        if (instance) {
          instance.name = cleanName(snapshotNode.name || match.componentName, match.componentName || 'Component')
          instance.transform = transformFor(rect, parentRect)
          if (rect.width >= 0.01 && rect.height >= 0.01) {
            instance.width = clampNumber(rect.width, 0.01, 1e7)
            instance.height = clampNumber(rect.height, 0.01, 1e7)
          }
          const opacity = parseOpacity(style.opacity)
          if (opacity !== null) instance.opacity = opacity
          ctx.report.nodeIds.push(created)
          ctx.report.codeConnectInstances.push(instance.name)
          ctx.report.layerCount += 1
          return instance
        }
      }
    }
  }

  const svgNode = snapshotNode.tag === 'svg'
    ? snapshotNode
    : snapshotNode.children.length === 1 && snapshotNode.children[0].tag === 'svg' && !rawText
      ? snapshotNode.children[0]
      : undefined
  const paths = svgNode?.paths?.length ? svgNode.paths : snapshotNode.paths?.length ? snapshotNode.paths : []
  if (paths.length) {
    if (snapshotNode === svgNode) {
      const created: DesignNode[] = []
      for (let index = 0; index < paths.length && ctx.report.layerCount < ctx.maxNodes; index += 1) {
        const vector = createVectorNode(ctx, paths[index], rect, parentRect, parent, paths.length > 1 ? `${name} ${index + 1}` : name, style)
        insertNodeInParent(ctx, parent, vector)
        ctx.report.vectorCount += 1
        created.push(vector)
      }
      return created[0]
    }
    const outerBackground = pickBackground(style, ctx.managed)
    const outerBorder = borderStrokeFromStyle(style, ctx.managed)
    const outerEffects = parseShadowList(style['box-shadow'], ctx.managed)
    const hasOuterSurface = outerBackground.fills.length > 0 || Boolean(outerBorder) || outerEffects.length > 0 || snapshotNode.image !== undefined
    if (!hasOuterSurface) {
      const created: DesignNode[] = []
      for (let index = 0; index < paths.length && ctx.report.layerCount < ctx.maxNodes; index += 1) {
        const vector = createVectorNode(ctx, paths[index], rect, parentRect, parent, paths.length > 1 ? `${name} ${index + 1}` : name, style)
        insertNodeInParent(ctx, parent, vector)
        ctx.report.vectorCount += 1
        created.push(vector)
      }
      return created[0]
    }
    const frame = buildFrameNode(ctx, { ...snapshotNode, children: [] }, rect, parentRect, parent, name, { parentLayout })
    insertNodeInParent(ctx, parent, frame)
    for (let index = 0; index < paths.length && ctx.report.layerCount < ctx.maxNodes; index += 1) {
      const vector = createVectorNode(ctx, paths[index], rect, parentRect, frame, paths.length > 1 ? `${name} ${index + 1}` : name, style)
      insertNodeInParent(ctx, frame, vector)
      ctx.report.vectorCount += 1
    }
    return frame
  }

  const childNodes = snapshotNode.children.filter((child) => child.tag !== 'svg' || !svgNode)
  const background = pickBackground(style, ctx.managed)
  const border = borderStrokeFromStyle(style, ctx.managed)
  const effects = parseShadowList(style['box-shadow'], ctx.managed)
  const radiiInfo = parseRadii(style, rect.width, rect.height)
  const hasSurface = background.fills.length > 0 || Boolean(border) || effects.length > 0 || radiiInfo.radii.some((value) => value > 0) || snapshotNode.image !== undefined || (style.overflow ?? '').trim().toLowerCase() === 'hidden'

  if (rawText && !childNodes.length && !hasSurface) {
    const textNode = buildTextNode(ctx, snapshotNode, rect, parentRect, parent, rawText, cleanName(snapshotNode.name, name))
    insertNodeInParent(ctx, parent, textNode)
    return textNode
  }
  if (rawText && !childNodes.length) {
    const frame = buildFrameNode(ctx, snapshotNode, rect, parentRect, parent, name, { parentLayout })
    insertNodeInParent(ctx, parent, frame)
    const textStyle = { ...textOnlyStyle(style), display: 'block', 'flex-direction': 'row', 'align-items': 'start', 'justify-content': 'start' }
    const textNode = buildTextNode(ctx, { ...snapshotNode, style: textStyle }, rect, rect, frame, rawText, cleanName(snapshotNode.name, name))
    insertNodeInParent(ctx, frame, textNode)
    return frame
  }
  if (!childNodes.length && !rawText) {
    const shape = buildShapeNode(ctx, snapshotNode, rect, parentRect, parent, name)
    insertNodeInParent(ctx, parent, shape)
    return shape
  }

  const frame = buildFrameNode(ctx, snapshotNode, rect, parentRect, parent, name, { parentLayout })
  insertNodeInParent(ctx, parent, frame)
  if (rawText) {
    const textStyle = { ...textOnlyStyle(style), display: 'block', 'flex-direction': 'row', 'align-items': 'start', 'justify-content': 'start' }
    const textNode = buildTextNode(ctx, { ...snapshotNode, style: textStyle }, rect, rect, frame, rawText, cleanName(snapshotNode.name, name))
    insertNodeInParent(ctx, frame, textNode)
  }
  for (const child of childNodes) {
    if (ctx.report.layerCount >= ctx.maxNodes) {
      ctx.report.truncated = true
      addWarning(ctx, PREVIEW_LAYER_TEXT[ctx.locale].truncated)
      break
    }
    convertSnapshotNode(ctx, child, rect, frame, depth + 1, frame.layout?.mode)
  }
  return frame
}

function applyVariableBindings(ctx: InsertContext, pageParents: ReturnType<typeof allParents>) {
  const system = ctx.doc.designSystem
  if (!system || !Object.keys(system.variables).length) return
  const variables = Object.entries(system.variables).sort(([aId, a], [bId, b]) => a.name.localeCompare(b.name) || aId.localeCompare(bId))
  const findVariable = (
    path: string,
    nodeKind: DesignNode['kind'],
    value: string | number,
    modes: Record<string, string>,
    kindFilter?: 'color' | 'number',
  ) => {
    let kinds: ReturnType<typeof bindingKindsForProperty>
    try {
      kinds = bindingKindsForProperty(path)
    } catch (error) {
      return undefined
    }
    for (const [id, variable] of variables) {
      if (variable.kind !== 'color' && variable.kind !== 'number') continue
      if (kindFilter && variable.kind !== kindFilter) continue
      if (!kinds.includes(variable.kind)) continue
      if (!variableVisibleForBinding(variable, path, nodeKind)) continue
      let resolved: string | number | boolean
      try {
        resolved = variableValue(system, id, modes, new Set<string>(), variable.collection)
      } catch (error) {
        continue
      }
      if (variable.kind === 'color' && typeof value === 'string') {
        if (typeof resolved === 'string' && colorKey(resolved) === colorKey(value)) return id
      } else if (variable.kind === 'number' && typeof value === 'number' && typeof resolved === 'number') {
        if (Math.abs(value - resolved) <= 1e-6) return id
      }
    }
    return undefined
  }
  for (const nodeId of ctx.report.nodeIds) {
    const node = ctx.doc.nodes[nodeId]
    if (!node || node.instance) continue
    const modes = effectiveVariableModesForNode(ctx.doc, node.id, pageParents)
    const bindings: Record<string, string> = { ...(node.bindings ?? {}) }
    const bind = (path: string, value: string | number, kind?: 'color' | 'number') => {
      if (Object.hasOwn(bindings, path)) return
      const variableId = findVariable(path, node.kind, value, modes, kind)
      if (!variableId) return
      bindings[path] = variableId
      ctx.report.boundVariables += 1
    }
    node.fills.forEach((entry, index) => {
      if (entry.kind !== 'solid' || !entry.visible) return
      bind(`fills.${index}.color`, entry.color, 'color')
      if (entry.opacity < 1) bind(`fills.${index}.opacity`, entry.opacity, 'number')
    })
    node.strokes.forEach((entry, index) => {
      if (!entry.visible || !entry.paint.visible) return
      bind(`strokes.${index}.paint.color`, entry.paint.color, 'color')
      bind(`strokes.${index}.width`, entry.width, 'number')
    })
    node.effects.forEach((entry, index) => {
      if (!entry.visible) return
      bind(`effects.${index}.color`, entry.color, 'color')
      bind(`effects.${index}.radius`, entry.radius, 'number')
    })
    bind('width', node.width, 'number')
    bind('height', node.height, 'number')
    if (node.opacity < 1) bind('opacity', node.opacity, 'number')
    node.radii.forEach((radius, index) => {
      if (radius > 0) bind(`radii.${index}`, radius, 'number')
    })
    if (node.kind === 'text') {
      bind('fontSize', node.fontSize, 'number')
      if (node.textStyle) {
        bind('textStyle.weight', node.textStyle.weight, 'number')
        bind('textStyle.lineHeight', node.textStyle.lineHeight, 'number')
        if (node.textStyle.letterSpacing !== 0) bind('textStyle.letterSpacing', node.textStyle.letterSpacing, 'number')
      }
    }
    if (node.layout && node.layout.mode !== 'none') {
      bind('layout.gap', node.layout.gap, 'number')
      bind('layout.lineGap', node.layout.lineGap, 'number')
      node.layout.padding.forEach((value, index) => {
        if (value > 0) bind(`layout.padding.${index}`, value, 'number')
      })
    }
    if (Object.keys(bindings).length) node.bindings = bindings
  }
}

function buildPreviewLayers(
  doc: DesignDocument,
  pageId: string,
  snapshot: PreviewLayerSnapshot,
  options: PreviewLayerBuildOptions,
): { roots: string[]; report: BuildReport } {
  const locale = options.locale ?? 'zh-CN'
  if (isProtectedPage(doc, pageId)) throw new Error(PREVIEW_LAYER_TEXT[locale].protectedPage)
  const page = doc.pages.find((entry) => entry.id === pageId)
  if (!page) throw new Error('Target page is missing')
  const rawMaxNodes = options.maxNodes
  const maxNodes = typeof rawMaxNodes === 'number' && Number.isFinite(rawMaxNodes)
    ? clampNumber(Math.floor(rawMaxNodes), 1, CODE_PREVIEW_LIMITS.maxNodes)
    : CODE_PREVIEW_LIMITS.maxNodes
  const report: BuildReport = {
    layerCount: 0,
    autoLayoutCount: 0,
    textCount: 0,
    vectorCount: 0,
    shadowCount: 0,
    boundVariables: 0,
    codeConnectInstances: [],
    warnings: [],
    nodeIds: [],
    layers: [],
    missingFonts: new Set(),
    truncated: false,
  }
  const mappings = options.restoreComponents === false ? [] : resolveCodeConnectCandidates(doc, options)
  const origin = options.origin ?? defaultPreviewOrigin(doc, pageId)
  const rootRect = snapshot.root.rect
  const width = clampNumber(Number.isFinite(snapshot.width) && snapshot.width > 0 ? snapshot.width : rootRect.width > 0 ? rootRect.width : 1, 0.01, 1e7)
  const height = clampNumber(Number.isFinite(snapshot.height) && snapshot.height > 0 ? snapshot.height : rootRect.height > 0 ? rootRect.height : 1, 0.01, 1e7)
  if (options.restoreComponents !== false && mappings.length > 0) {
    const rootMatch = matchCodeConnect(snapshot.root, mappings, doc)
    if (rootMatch) {
      const created = Components.insertInstance(doc, rootMatch.componentId, pageId, origin)
      const instance = doc.nodes[created]
      if (instance) {
        instance.name = cleanName(options.name || snapshot.root.name || rootMatch.componentName, rootMatch.componentName || 'Component')
        instance.transform = [1, 0, 0, 1, origin.x, origin.y]
        if (width >= 0.01 && height >= 0.01) {
          instance.width = width
          instance.height = height
        }
        const opacity = parseOpacity(snapshot.root.style.opacity)
        if (opacity !== null) instance.opacity = opacity
        report.nodeIds.push(created)
        report.layers.push(created)
        report.codeConnectInstances.push(instance.name)
        report.layerCount += 1
        return { roots: [created], report }
      }
    }
  }
  const managed = Boolean(doc.colorManagement)
  const root = node('frame', origin.x, origin.y, width, height)
  const defaultName = PREVIEW_LAYER_TEXT[locale].defaultName
  root.name = cleanName(options.name, defaultName)
  const rootStyle = snapshot.root.style
  const rootBackground = pickBackground(rootStyle, managed)
  if (rootBackground.fills.length) root.fills = rootBackground.fills
  else if (snapshot.background) {
    const parsed = parseColor(snapshot.background, managed)
    root.fills = parsed ? [solidPaint(parsed)] : []
  } else root.fills = []
  const rootBorder = borderStrokeFromStyle(rootStyle, managed, true)
  root.strokes = rootBorder ? [rootBorder] : []
  if (rootBorder?.sideWeights !== undefined && doc.schemaVersion < INDIVIDUAL_STROKE_SCHEMA) {
    doc.schemaVersion = INDIVIDUAL_STROKE_SCHEMA
  }
  root.radii = parseRadii(rootStyle, width, height).radii
  const rootEffects = parseShadowList(rootStyle['box-shadow'], managed)
  if (rootEffects.length) {
    root.effects = rootEffects
    report.shadowCount += rootEffects.length
  }
  const rootOpacity = parseOpacity(rootStyle.opacity)
  if (rootOpacity !== null) root.opacity = rootOpacity
  const rootLayout = layoutFromStyle(rootStyle)
  if (rootLayout) {
    root.layout = rootLayout
    report.autoLayoutCount += 1
  }
  root.clip = true
  doc.nodes[root.id] = root
  page.children.push(root.id)
  report.nodeIds.push(root.id)
  report.layerCount += 1
  report.layers.push(root.id)
  const ctx: InsertContext = {
    doc,
    managed,
    pageId,
    report,
    maxNodes,
    locale,
    resolveFontId: options.resolveFontId ?? ((family) => resolveFontIdFromDocument(doc, family)),
    codeConnect: mappings,
    rootSnapshot: snapshot.root,
    restoreComponents: options.restoreComponents !== false,
  }
  for (const child of snapshot.root.children) {
    if (report.layerCount >= maxNodes) {
      report.truncated = true
      addWarning(ctx, PREVIEW_LAYER_TEXT[locale].truncated)
      break
    }
    convertSnapshotNode(ctx, child, { x: 0, y: 0, width, height }, root, 1, root.layout?.mode)
  }
  if (root.children.length === 0 && snapshot.root.ownText?.trim()) {
    // A root body with direct text and no child elements still yields an editable text layer.
    const textStyle: PreviewSnapshotStyle = { ...textOnlyStyle(rootStyle), display: 'block', 'flex-direction': 'row', 'align-items': 'start', 'justify-content': 'start' }
    const textNode = buildTextNode(ctx, { ...snapshot.root, style: textStyle }, { x: 0, y: 0, width, height }, { x: 0, y: 0 }, root, snapshot.root.ownText.trim(), cleanName(snapshot.root.name, defaultName))
    insertNodeInParent(ctx, root, textNode)
  }
  if (options.matchVariables !== false) applyVariableBindings(ctx, allParents(doc))
  for (const family of ctx.report.missingFonts) addWarning(ctx, PREVIEW_LAYER_TEXT[locale].missingFont(family))
  return { roots: [root.id], report }
}

/** Convert a preview snapshot into a standalone validated DesignDocument. */
export function previewSnapshotToDocument(
  snapshot: PreviewLayerSnapshot,
  options: PreviewLayerBuildOptions = {},
): PreviewLayerConversion {
  const doc = blank(cleanName(options.name, PREVIEW_LAYER_TEXT[options.locale ?? 'zh-CN'].defaultName))
  doc.schemaVersion = 22
  const pageId = doc.pages[0].id
  const { roots, report } = buildPreviewLayers(doc, pageId, snapshot, {
    ...options,
    origin: options.origin ?? { x: 0, y: 0 },
    matchVariables: false,
    restoreComponents: false,
  })
  validateDocument(doc)
  return {
    document: doc,
    roots,
    nodeIds: report.nodeIds,
    layerCount: report.layerCount,
    autoLayoutCount: report.autoLayoutCount,
    textCount: report.textCount,
    vectorCount: report.vectorCount,
    shadowCount: report.shadowCount,
    boundVariables: 0,
    codeConnectInstances: [],
    warnings: report.warnings,
  }
}

export function previewSourceToDesignDocument(
  source: CodePreviewSource,
  options: PreviewLayerBuildOptions = {},
): PreviewLayerConversion {
  return previewSnapshotToDocument(snapshotFromPreviewSource(source), options)
}

export type PastePreviewDesignLayersReport = Omit<PreviewLayerConversion, 'document'> & {
  readonly rootId: string
}

/** Atomically paste the current preview snapshot into the editor's active page
 * through one Editor.change transaction with one undo entry. */
export function pastePreviewDesignLayers(
  editor: Editor,
  input: PreviewLayerSnapshot | CodePreviewSource,
  options: PastePreviewDesignLayersOptions = {},
): PastePreviewDesignLayersReport {
  const locale = options.locale ?? 'zh-CN'
  const pageId = editor.state.page
  if (isProtectedPage(editor.state.doc, pageId)) {
    throw new Error(PREVIEW_LAYER_TEXT[locale].protectedPage)
  }
  const snapshot = 'root' in input ? input : snapshotFromPreviewSource(input)
  let report: BuildReport | undefined
  let rootId = ''
  const result = editor.change('粘贴预览设计图层', (draft) => {
    const built = buildPreviewLayers(draft, pageId, snapshot, {
      ...options,
      resolveFontId: options.resolveFontId ?? ((family) => resolveFontIdFromDocument(draft, family)),
      mappings: options.mappings ?? listCodeConnectMappings(draft.id),
    })
    report = built.report
    rootId = built.roots[0] ?? ''
  })
  if (result.status === 'rejected') throw new Error(result.message || 'Preview layers could not be pasted')
  if (!report || !rootId) throw new Error('Preview did not produce any editable layers')
  const selection = report.layers.length ? report.layers : [rootId]
  editor.select(selection)
  return {
    rootId,
    roots: [rootId],
    nodeIds: report.nodeIds,
    layerCount: report.layerCount,
    autoLayoutCount: report.autoLayoutCount,
    textCount: report.textCount,
    vectorCount: report.vectorCount,
    shadowCount: report.shadowCount,
    boundVariables: report.boundVariables,
    codeConnectInstances: report.codeConnectInstances,
    warnings: report.warnings,
  }
}

export const copyPreviewAsDesignLayers = pastePreviewDesignLayers
