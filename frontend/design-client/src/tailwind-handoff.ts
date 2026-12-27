import { zipOffThread } from './zip-offload'
import { strToU8, zipSync } from 'fflate'
import { desktopBridge } from './desktop'
import { saveSingleExport } from './export-delivery'
import { writeClipboardPlainText } from './clipboard-plain-text'
import { resolveCodeExportRegionScope, type CodeExportRegion } from './automation/export'
import { escapeHtml } from './shared/format-helpers'
import { cssLinearGradient, cssRadialGradient } from './automation/css-gradient'
import { ancestorScaleFactorsForNode, applyAncestorScaleForDevCss } from './dev-handoff'
import { allParents, shapeD } from './geometry'
import { stackOrder } from './layer-order'
import { resourceLimits } from './resource-budget'
import { sharedStyleBindingsForField } from './shared-style-apply'
import { defaultTextStyle, paint as createPaint, stroke as createStroke, type AutoLayout, type DesignDocument, type DesignNode, type Effect, type Paint, type TextRun } from './model'
import {
  TAILWIND_BLEND_MODES,
  twBoundDarkDimension,
  twBoundVariable,
  twColorUtility,
  twCornerClass,
  twFontFamilyToken,
  twFontSizeClass,
  twFontWeightClass,
  twFormatCssColor,
  twLineHeightClass,
  twParseColor,
  twRadiusClass,
  twRound,
  twSafeImageSource,
  twSpacingClass,
  twTextDecoration,
} from './tailwind-code-utils'

export type TailwindExportOptions = Readonly<{
  pageId?: string
  nodeIds?: readonly string[]
  maxNodes?: number
  remBase?: number
  /** Explicit canvas region or selected slice scope so Tailwind captures only the layers the region owns. */
  region?: CodeExportRegion
}>

export type TailwindExportResult = Readonly<{
  html: string
  snippet: string
  nodeCount: number
  truncated: boolean
  classesByNode: Readonly<Record<string, string>>
}>

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/\n/g, ' ')
}
function round(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const r = Math.round(n * 100) / 100
  return Object.is(r, -0) ? '0' : String(r)
}

const SPACING_SCALE = new Map<number, string>([
  [0, '0'],
  [2, '0.5'],
  [4, '1'],
  [6, '1.5'],
  [8, '2'],
  [10, '2.5'],
  [12, '3'],
  [14, '3.5'],
  [16, '4'],
  [20, '5'],
  [24, '6'],
  [28, '7'],
  [32, '8'],
  [36, '9'],
  [40, '10'],
  [44, '11'],
  [48, '12'],
  [56, '14'],
  [64, '16'],
  [80, '20'],
  [96, '24'],
])

function normalizeRemBase(remBase: number | undefined): number | undefined {
  return typeof remBase === 'number' && Number.isFinite(remBase) && remBase > 0 ? remBase : undefined
}

function formatLength(px: number, remBase: number | undefined): string {
  if (!Number.isFinite(px)) return remBase !== undefined ? '0rem' : '0px'
  if (remBase !== undefined) {
    const value = twRound(px / Math.max(1, remBase), 4)
    return `${Object.is(value, -0) ? 0 : value}rem`
  }
  return `${round(px)}px`
}

function twSpacing(prefix: string, px: number, remBase?: number): string {
  if (!Number.isFinite(px)) return `${prefix}-[${remBase !== undefined ? '0rem' : '0px'}]`
  if (remBase !== undefined) {
    if (px === 0) return `${prefix}-0`
    return `${prefix}-[${formatLength(px, remBase)}]`
  }
  const abs = Math.abs(px)
  const scale = SPACING_SCALE.get(abs)
  if (px < 0) {
    // Tailwind's negative arbitrary bracket form is valid CSS and avoids the
    // ambiguous `-gap-*` style selector that has no CSS equivalent.
    if (scale !== undefined) return `-${prefix}-${scale}`
    return `${prefix}-[-${round(abs)}px]`
  }
  if (scale !== undefined) return `${prefix}-${scale}`
  return `${prefix}-[${round(abs)}px]`
}

function twRadius(radii: readonly number[], width: number, height: number, remBase?: number): string | null {
  const raw = [radii[0] ?? 0, radii[1] ?? radii[0] ?? 0, radii[2] ?? radii[0] ?? 0, radii[3] ?? radii[0] ?? 0]
  if (raw.every(value => !(value > 0))) return null
  // 1e7 is the document's "fully rounded" sentinel. Clamp every corner to the
  // real pill limit so nonuniform corners and scaled units never emit a huge
  // arbitrary radius.
  const limit = Math.min(Math.abs(width), Math.abs(height)) / 2
  const clamp = (value: number) => {
    if (!Number.isFinite(value)) return 0
    const nonnegative = Math.max(0, value)
    if (limit > 0) return Math.min(nonnegative, limit)
    return nonnegative >= 1e7 ? 0 : nonnegative
  }
  const [tl, tr, br, bl] = raw.map(clamp) as [number, number, number, number]
  if (tl <= 0 && tr <= 0 && br <= 0 && bl <= 0) return null
  const uniform = tl === tr && tr === br && br === bl
  if (uniform) {
    if (limit > 0 && tl >= limit - 1e-6) return 'rounded-full'
    if (remBase !== undefined) return `rounded-[${formatLength(tl, remBase)}]`
    return twRadiusClass(tl, width, height) ?? null
  }
  if (limit > 0 && [tl, tr, br, bl].every(value => value >= limit - 1e-6)) return 'rounded-full'
  const parts: string[] = []
  if (remBase !== undefined) {
    if (tl > 0) parts.push(`rounded-tl-[${formatLength(tl, remBase)}]`)
    if (tr > 0) parts.push(`rounded-tr-[${formatLength(tr, remBase)}]`)
    if (br > 0) parts.push(`rounded-br-[${formatLength(br, remBase)}]`)
    if (bl > 0) parts.push(`rounded-bl-[${formatLength(bl, remBase)}]`)
    return parts.join(' ')
  }
  if (tl > 0) parts.push(twCornerClass('tl', tl))
  if (tr > 0) parts.push(twCornerClass('tr', tr))
  if (br > 0) parts.push(twCornerClass('br', br))
  if (bl > 0) parts.push(twCornerClass('bl', bl))
  return parts.join(' ')
}

function twTransformClasses(transform: readonly number[]): string[] {
  const a = transform[0] ?? 1
  const b = transform[1] ?? 0
  const c = transform[2] ?? 0
  const d = transform[3] ?? 1
  const eps = 1e-4
  const near = (value: number, target: number) => Math.abs(value - target) <= eps
  if (Math.abs(b) <= eps && Math.abs(c) <= eps) {
    if (near(a, -1) && near(d, -1)) return ['rotate-180']
    const classes: string[] = []
    if (near(a, -1)) classes.push('-scale-x-100')
    else if (!near(a, 1)) classes.push(`scale-x-[${round(a)}]`)
    if (near(d, -1)) classes.push('-scale-y-100')
    else if (!near(d, 1)) classes.push(`scale-y-[${round(d)}]`)
    return classes
  }
  const sx = Math.hypot(a, b)
  const syMag = Math.hypot(c, d)
  const det = a * d - b * c
  const dot = a * c + b * d
  if (Math.abs(det) <= eps || (sx > eps && syMag > eps && Math.abs(dot) > eps * sx * syMag)) {
    if (near(a, 1) && near(b, 0) && near(d, 1) && !near(c, 0)) {
      const deg = (Math.atan(c) * 180) / Math.PI
      return [`skew-x-[${round(deg)}deg]`]
    }
    if (near(a, 1) && near(c, 0) && near(d, 1) && !near(b, 0)) {
      const deg = (Math.atan(b) * 180) / Math.PI
      return [`skew-y-[${round(deg)}deg]`]
    }
    return [`[transform:matrix(${round(a)},${round(b)},${round(c)},${round(d)},0,0)]`]
  }
  const classes: string[] = []
  const deg = (Math.atan2(b, a) * 180) / Math.PI
  if (Math.abs(Math.abs(deg) - 180) < 0.05) classes.push('rotate-180')
  else if (Math.abs(deg) > 0.05) classes.push(`rotate-[${round(deg)}deg]`)
  const sy = (det < -eps ? -1 : 1) * syMag
  if (near(sx, sy) && !near(sx, 1) && !near(sx, -1)) {
    classes.push(`scale-[${round(sx)}]`)
  } else {
    if (near(sx, -1)) classes.push('-scale-x-100')
    else if (!near(sx, 1)) classes.push(`scale-x-[${round(sx)}]`)
    if (near(sy, -1)) classes.push('-scale-y-100')
    else if (!near(sy, 1)) classes.push(`scale-y-[${round(sy)}]`)
  }
  return classes
}

const SHARED_TEXT_STYLE_KEYS: ReadonlySet<string> = new Set([
  'verticalAlign', 'textCase', 'paragraphSpacing', 'paragraphIndent', 'list', 'listLevel',
  'listStartOffset', 'isFirstLineOfList', 'checklistChecked', 'listSpacing', 'listStart',
  'listPrefix', 'listSuffix', 'listBullet', 'listNumberStyle', 'fontId', 'fallbacks',
  'weight', 'italic', 'lineHeight', 'lineHeightPixels', 'lineBoxBaseline', 'lineHeightAuto',
  'letterSpacing', 'wrapStyle', 'truncation', 'maxLines', 'align', 'direction', 'features',
  'variations', 'writingMode', 'leadingTrim', 'hangingPunctuation', 'hangingList',
])

function resolveNodeWithStyleRefs(node: DesignNode, document: DesignDocument | undefined): DesignNode {
  const styles = document?.designSystem?.styles
  const refs = node.styleRefs
  if (!styles || !refs) return node
  const refEntries = Object.entries(refs)
  if (!refEntries.length) return node
  const resolved: DesignNode = { ...node }
  let mergedBindings: Record<string, string> | undefined
  const mergeStyleBindings = (extra: Record<string, string>) => {
    const entries = Object.entries(extra)
    if (!entries.length) return
    if (!mergedBindings) mergedBindings = { ...(resolved.bindings ?? {}) }
    for (const [path, varId] of entries) {
      if (!Object.hasOwn(mergedBindings, path)) mergedBindings[path] = varId
    }
  }
  if (refs.fills && node.sketchLayerStyleOverridden !== true) {
    const shared = styles[refs.fills]
    if (shared?.kind === 'paint') {
      if (Array.isArray(shared.value)) resolved.fills = shared.value as Paint[]
      if (shared.strokes?.length && !refs.strokes) resolved.strokes = shared.strokes
      if (shared.effects?.length && !refs.effects) resolved.effects = shared.effects
      if (shared.sketchCorners?.enabled) {
        resolved.radii = [...shared.sketchCorners.radii] as DesignNode['radii']
      }
      mergeStyleBindings(sharedStyleBindingsForField('fills', shared))
    }
  }
  if (refs.strokes) {
    const shared = styles[refs.strokes]
    if (shared?.kind === 'paint') {
      if (shared.strokes?.length) {
        resolved.strokes = shared.strokes
      } else if (Array.isArray(shared.value)) {
        const paints = shared.value as Paint[]
        resolved.strokes = paints.map((item, idx) => {
          const existing = resolved.strokes[idx]
          return existing ? { ...existing, paint: item } : { ...createStroke('#000000', 1), paint: item }
        })
      }
      mergeStyleBindings(sharedStyleBindingsForField('strokes', shared))
    }
  }
  if (refs.effects) {
    const shared = styles[refs.effects]
    if (shared?.kind === 'effect' && Array.isArray(shared.value)) {
      resolved.effects = shared.value as Effect[]
      mergeStyleBindings(sharedStyleBindingsForField('effects', shared))
    }
  }
  if (refs.textStyle && node.kind === 'text' && node.sketchTextStyleOverridden !== true) {
    const shared = styles[refs.textStyle]
    if (shared?.kind === 'text' && shared.value && typeof shared.value === 'object' && !Array.isArray(shared.value)) {
      const raw = shared.value as Record<string, unknown>
      const includeAlignment = raw.includeAlignment !== false
      const includeColor = raw.includeColor !== false
      const nextTextStyle: Record<string, unknown> = { ...(resolved.textStyle ?? defaultTextStyle()) }
      for (const [key, val] of Object.entries(raw)) {
        if (val === undefined || !SHARED_TEXT_STYLE_KEYS.has(key)) continue
        if (!includeAlignment && (key === 'align' || key === 'verticalAlign')) continue
        if ((key === 'wrapStyle' || key === 'truncation' || key === 'lineBoxBaseline') && val === '') continue
        nextTextStyle[key] = val
      }
      if (raw.lineHeightPixels === undefined && raw.lineHeight !== undefined) {
        delete nextTextStyle.lineHeightPixels
      }
      resolved.textStyle = nextTextStyle as DesignNode['textStyle']
      if (typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize) && raw.fontSize > 0) {
        resolved.fontSize = raw.fontSize
      }
      if (includeColor && typeof raw.color === 'string' && raw.color && !refs.fills) {
        resolved.fills = [createPaint(raw.color)]
      }
      mergeStyleBindings(sharedStyleBindingsForField('textStyle', shared))
    }
  }
  if (mergedBindings) resolved.bindings = mergedBindings
  return resolved
}

function visibleFills(node: DesignNode): Paint[] {
  return (node.fills ?? []).filter(paint => paint.visible && paint.opacity > 0)
}

function twAlignItems(align?: string): string | null {
  switch (align) {
    case 'start': return 'items-start'
    case 'center':
    case 'unsafe-center': return 'items-center'
    case 'end':
    case 'unsafe-end': return 'items-end'
    case 'stretch': return 'items-stretch'
    case 'baseline': return 'items-baseline'
    default: return null
  }
}

function twJustify(justify?: string): string | null {
  switch (justify) {
    case 'start': return 'justify-start'
    case 'center':
    case 'unsafe-center': return 'justify-center'
    case 'end':
    case 'unsafe-end': return 'justify-end'
    case 'space-between': return 'justify-between'
    case 'space-around': return 'justify-around'
    case 'space-evenly': return 'justify-evenly'
    default: return null
  }
}

function twAlignContent(layout: AutoLayout): string | null {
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
    default: return null
  }
}

function twAlignSelf(value: string | null | undefined): string | null {
  switch (value) {
    case 'start': return 'self-start'
    case 'center':
    case 'unsafe-center': return 'self-center'
    case 'end':
    case 'unsafe-end': return 'self-end'
    case 'stretch': return 'self-stretch'
    default: return null
  }
}

function semanticTag(node: DesignNode, isRoot: boolean): string {
  if (node.kind === 'text') {
    if (node.fontSize >= 28) return 'h1'
    if (node.fontSize >= 22) return 'h2'
    if (node.fontSize >= 18) return 'h3'
    return 'p'
  }
  if (isRoot) return 'section'
  if (node.kind === 'frame' || node.kind === 'section') return 'div'
  return 'div'
}

type TailwindParentMode = 'none' | 'horizontal' | 'vertical' | 'grid' | null

function gradientCss(paint: Paint, node: DesignNode): string | undefined {
  if (!paint.stops || paint.stops.length < 2) return undefined
  const stopObjects = [...paint.stops]
    .sort((left, right) => left.offset - right.offset)
    .map(stop => ({ offset: stop.offset, color: twFormatCssColor(stop.color, paint.opacity) }))
  const stops = stopObjects
    .map(stop => `${stop.color}_${twRound(stop.offset * 100, 1)}%`)
    .join(',')
  if (paint.kind === 'linear') {
    if (paint.transform) {
      const transformed = cssLinearGradient(node.width, node.height, paint.angle, paint.transform, stopObjects, paint.colorInterpolation)
      if (transformed) return transformed.replace(/\s+/g, '_')
    }
    // Kernel angles use 0deg = +X; CSS linear-gradient uses 0deg = up, so a
    // clockwise +90deg rotation lands the default vertical kernel paint on
    // CSS 180deg (top-to-bottom).
    const cssAngle = twRound(((((paint.angle ?? 180) + 90) % 360) + 360) % 360, 1)
    const interpolation = paint.colorInterpolation && paint.colorInterpolation !== 'rgb' ? `_in_${paint.colorInterpolation}` : ''
    return `linear-gradient(${cssAngle}deg${interpolation},${stops})`
  }
  const interpolation = paint.colorInterpolation && paint.colorInterpolation !== 'rgb' ? `_in_${paint.colorInterpolation}` : ''
  if (paint.kind === 'radial') {
    if (paint.transform) {
      const transformed = cssRadialGradient(stopObjects, paint.transform, paint.colorInterpolation)
      return transformed?.replace(/\s+/g, '_')
    }
    return `radial-gradient(circle${interpolation},${stops})`
  }
  if (paint.kind === 'angular' || paint.kind === 'diamond') {
    const cssAngle = twRound(((((paint.angle ?? 0) + 90) % 360) + 360) % 360, 1)
    return paint.kind === 'angular'
      ? `conic-gradient(from_${cssAngle}deg${interpolation},${stops})`
      : `radial-gradient(circle${interpolation},${stops})`
  }
  if (paint.kind === 'mesh' && paint.mesh?.points?.length) {
    const layers = paint.mesh.points.slice(0, 64).map(point => {
      const x = twRound(Math.max(0, Math.min(1, point.x)) * 100, 1)
      const y = twRound(Math.max(0, Math.min(1, point.y)) * 100, 1)
      const color = twFormatCssColor(point.color, paint.opacity * (point.opacity ?? 1))
      return `radial-gradient(circle_at_${x}%_${y}%,${color.replace(/\s+/g, '_')}_0%,transparent_68%)`
    })
    return layers.join(',')
  }
  return undefined
}

function gradientClass(paint: Paint, node: DesignNode): string | undefined {
  const css = gradientCss(paint, node)
  return css ? `bg-[${css.replace(/\s+/g, '_')}]` : undefined
}

function imageClasses(paint: Paint, document?: DesignDocument): string[] {
  if (paint.kind !== 'image' || !paint.image) return []
  const source = twSafeImageSource(paint.image, document)
  if (!source) return []
  const fit = paint.fit === 'contain' ? 'bg-contain' : paint.fit === 'stretch' ? 'bg-[length:100%_100%]' : 'bg-cover'
  return [`bg-[url('${source.replace(/'/g, '%27')}')]`, fit, 'bg-center', 'bg-no-repeat']
}

function paintBackgroundClasses(paint: Paint, node: DesignNode, document?: DesignDocument): string[] {
  if (paint.kind === 'solid' && paint.color) return [twColorUtility('bg', paint.color, paint.opacity)]
  if (paint.kind === 'image') return imageClasses(paint, document)
  const grad = gradientClass(paint, node)
  if (grad) return [grad]
  return []
}

function tokenSolidCssColor(syntax: string, opacity: number): string {
  const cleaned = syntax.replace(/\s+/g, '_')
  const alpha = Math.max(0, Math.min(1, opacity))
  if (alpha >= 0.999) return cleaned
  const mixSpace = /color\(\s*display-p3\b/i.test(syntax) ? 'display-p3' : 'srgb'
  return `color-mix(in_${mixSpace},${cleaned}_${round(alpha * 100)}%,transparent)`
}

function tailwindFillClasses(node: DesignNode, document?: DesignDocument, parents?: ReadonlyMap<string, string>): string[] {
  const classes: string[] = []
  const indexedFills = (node.fills ?? [])
    .map((paint, index) => ({ paint, index }))
    .filter(({ paint }) => paint.visible && paint.opacity > 0)
  const prefix = node.kind === 'text' ? 'text' : 'bg'
  if (!indexedFills.length) return classes

  if (node.kind === 'text') {
    const topEntry = indexedFills[indexedFills.length - 1]
    const bound = twBoundVariable(document, node, `fills.${topEntry.index}.color`, parents)
    if (bound.syntax) {
      classes.push(twColorUtility('text', bound.syntax, topEntry.paint.opacity))
      if (bound.dark) classes.push(`dark:${twColorUtility('text', bound.dark, topEntry.paint.opacity)}`)
      return classes
    }
    const top = topEntry.paint
    if (top.kind === 'solid' && top.color) {
      classes.push(twColorUtility('text', top.color, top.opacity))
    } else if (['linear', 'radial', 'angular', 'diamond', 'mesh'].includes(top.kind)) {
      const grad = gradientClass(top, node)
      if (grad) classes.push(grad, 'bg-clip-text', 'text-transparent')
    }
    if (bound.dark) classes.push(`dark:${twColorUtility('text', bound.dark, top.opacity)}`)
    return classes
  }

  if (indexedFills.length === 1) {
    const only = indexedFills[0]
    const bound = twBoundVariable(document, node, `fills.${only.index}.color`, parents)
    if (bound.syntax && only.paint.kind === 'solid') {
      classes.push(twColorUtility(prefix, bound.syntax, only.paint.opacity))
      if (bound.dark) classes.push(`dark:${twColorUtility(prefix, bound.dark, only.paint.opacity)}`)
      return classes
    }
    classes.push(...paintBackgroundClasses(only.paint, node, document))
    if (bound.dark) classes.push(`dark:${twColorUtility(prefix, bound.dark, only.paint.opacity)}`)
    return classes
  }

  // Multi-fill stack: keep a bound solid bottom layer as `bg-[color:...]` (plus
  // `dark:*`) so CSS background-color renders underneath the stacked overlay
  // `bg-[image:...]` layers without dropping upper fills or dark mode overrides.
  const bottom = indexedFills[0]
  const bottomBound = bottom.paint.kind === 'solid' ? twBoundVariable(document, node, `fills.${bottom.index}.color`, parents) : {}
  const useBaseBackgroundColor = bottom.paint.kind === 'solid' && Boolean(bottomBound.syntax || bottomBound.dark)
  if (useBaseBackgroundColor) {
    if (bottomBound.syntax) classes.push(twColorUtility(prefix, bottomBound.syntax, bottom.paint.opacity))
    else if (bottom.paint.color) classes.push(twColorUtility(prefix, bottom.paint.color, bottom.paint.opacity))
    if (bottomBound.dark) classes.push(`dark:${twColorUtility(prefix, bottomBound.dark, bottom.paint.opacity)}`)
  }
  const imageEntries = useBaseBackgroundColor ? indexedFills.slice(1) : indexedFills
  const layers = [...imageEntries].reverse().flatMap(({ paint, index }) => {
    if (paint.kind === 'solid' && paint.color) {
      const layerBound = twBoundVariable(document, node, `fills.${index}.color`, parents)
      const color = layerBound.syntax
        ? tokenSolidCssColor(layerBound.syntax, paint.opacity)
        : twFormatCssColor(paint.color, paint.opacity)
      return [`linear-gradient(${color},${color})`]
    }
    if (paint.kind === 'image') {
      const source = twSafeImageSource(paint.image, document)
      return source ? [`url('${source.replace(/'/g, '%27')}')`] : []
    }
    const css = gradientCss(paint, node)
    return css ? [css] : []
  })
  if (layers.length) classes.push(`bg-[image:${layers.join(',').replace(/\s+/g, '_')}]`)
  return classes
}

function tailwindTextClasses(node: DesignNode, document: DesignDocument | undefined, remBase?: number): string[] {
  const classes: string[] = []
  const ts = node.textStyle
  const fontId = ts?.fontId ?? 'default'
  const family = document?.fonts?.[fontId]?.family
  const familyToken = family ? twFontFamilyToken(family) : undefined
  if (familyToken) classes.push(`font-[family-name:${familyToken}]`)
  classes.push(remBase !== undefined ? `text-[${formatLength(node.fontSize, remBase)}]` : twFontSizeClass(node.fontSize, 'px'))
  if (ts?.weight !== undefined) classes.push(twFontWeightClass(ts.weight))
  if (ts?.italic) classes.push('italic')
  const leading = remBase !== undefined
    ? (ts?.lineHeightPixels !== undefined && ts.lineHeightPixels > 0
        ? `leading-[${formatLength(ts.lineHeightPixels, remBase)}]`
        : twLineHeightClass(ts?.lineHeight ?? 0, undefined, 'px'))
    : twLineHeightClass(ts?.lineHeight ?? 0, ts?.lineHeightPixels, 'px')
  if (leading) classes.push(leading)
  if (ts?.letterSpacing) classes.push(`tracking-[${formatLength(ts.letterSpacing, remBase)}]`)
  if (ts?.align === 'center') classes.push('text-center')
  else if (ts?.align === 'end') classes.push('text-right')
  else if (ts?.align === 'justify') classes.push('text-justify')
  if (ts?.textCase === 'upper') classes.push('uppercase')
  else if (ts?.textCase === 'lower') classes.push('lowercase')
  else if (ts?.textCase === 'title') classes.push('capitalize')
  else if (ts?.textCase === 'smallCaps') classes.push('[font-variant-caps:small-caps]')
  else if (ts?.textCase === 'smallCapsForced') classes.push('[font-variant-caps:all-small-caps]')
  if (ts?.truncation === 'ending') classes.push(ts.maxLines && ts.maxLines > 1 ? `line-clamp-${ts.maxLines}` : 'truncate')
  if (node.text.includes('\n') && !ts?.list) {
    classes.push(ts?.wrap === false ? 'whitespace-pre' : 'whitespace-pre-wrap')
  }
  const decoration = twTextDecoration(node)
  if (decoration.underline && decoration.lineThrough) classes.push('[text-decoration-line:underline_line-through]')
  else if (decoration.underline) classes.push('underline')
  else if (decoration.lineThrough) classes.push('line-through')
  return classes
}

function formatTailwindGridTrack(track: NonNullable<AutoLayout['gridColumns']>[number], remBase?: number): string {
  if (track.min !== undefined || track.max !== undefined) {
    if (track.mode === 'flex') {
      const min = track.min === undefined ? formatLength(0, remBase) : formatLength(track.min, remBase)
      const max = track.max === undefined ? `${round(track.value)}fr` : formatLength(track.max, remBase)
      return `minmax(${min},${max})`
    }
    if (track.mode === 'hug') {
      const min = track.min === undefined ? 'auto' : formatLength(track.min, remBase)
      const max = track.max === undefined ? 'auto' : formatLength(track.max, remBase)
      return `minmax(${min},${max})`
    }
    return `minmax(${formatLength(track.min ?? track.value, remBase)},${formatLength(track.max ?? track.value, remBase)})`
  }
  return track.mode === 'hug' ? 'auto' : track.mode === 'flex' ? `${round(track.value)}fr` : formatLength(track.value, remBase)
}

function tailwindGapClasses(layout: AutoLayout, _node: DesignNode, remBase?: number): string[] {
  const classes: string[] = []
  const gap = layout.gap ?? 0
  const lineGap = layout.lineGap ?? 0
  if (layout.mode === 'grid') {
    const cols = layout.gridColumns?.length
      ? `grid-cols-[${layout.gridColumns.map(track => formatTailwindGridTrack(track, remBase)).join('_')}]`
      : `grid-cols-${Math.max(1, Math.round(layout.columns || 1))}`
    classes.push(cols)
    if (layout.gridRows?.length) {
      classes.push(`grid-rows-[${layout.gridRows.map(track => formatTailwindGridTrack(track, remBase)).join('_')}]`)
    }
    // Grid tracks have independent column (x = gap) and row (y = lineGap)
    // gaps. A negative authored gap is invalid CSS, so clamp only that axis.
    const colGap = Number.isFinite(gap) ? Math.max(0, gap) : 0
    const rowGap = Number.isFinite(lineGap) ? Math.max(0, lineGap) : 0
    if (colGap === 0 && rowGap === 0) return classes
    if (colGap > 0 && rowGap > 0 && colGap === rowGap) {
      classes.push(twSpacing('gap', colGap, remBase))
    } else {
      classes.push(twSpacing('gap-x', colGap, remBase), twSpacing('gap-y', rowGap, remBase))
    }
    return classes
  }
  const horizontal = layout.mode === 'horizontal'
  const reversed = stackOrder(layout) === 'first-on-top'
  const mainGap = Number.isFinite(gap) ? Math.max(0, gap) : 0
  const crossGap = Number.isFinite(lineGap) ? Math.max(0, lineGap) : 0
  if (!layout.wrap) {
    // Single-line Flex only exposes its main-axis gap; keep the shorthand so
    // existing non-wrapping output stays stable.
    if (gap < 0) {
      classes.push(horizontal ? `-space-x-[${formatLength(Math.abs(gap), remBase)}]` : `-space-y-[${formatLength(Math.abs(gap), remBase)}]`)
      if (reversed) classes.push(horizontal ? 'space-x-reverse' : 'space-y-reverse')
    } else if (mainGap > 0) {
      classes.push(twSpacing('gap', mainGap, remBase))
    }
    return classes
  }
  if (gap < 0) {
    classes.push(horizontal ? `-space-x-[${formatLength(Math.abs(gap), remBase)}]` : `-space-y-[${formatLength(Math.abs(gap), remBase)}]`)
    if (reversed) classes.push(horizontal ? 'space-x-reverse' : 'space-y-reverse')
  }
  if (mainGap === 0 && crossGap === 0 && !(lineGap < 0)) return classes
  if (mainGap > 0 && crossGap > 0 && mainGap === crossGap) {
    classes.push(twSpacing('gap', mainGap, remBase))
    return classes
  }
  if (!(gap < 0)) classes.push(twSpacing(horizontal ? 'gap-x' : 'gap-y', mainGap, remBase))
  if (lineGap < 0) {
    classes.push(horizontal ? `-space-y-[${formatLength(Math.abs(lineGap), remBase)}]` : `-space-x-[${formatLength(Math.abs(lineGap), remBase)}]`)
  } else {
    classes.push(twSpacing(horizontal ? 'gap-y' : 'gap-x', crossGap, remBase))
  }
  return classes
}

function tailwindShadowClasses(effects: readonly Effect[], text = false, remBase?: number): string[] {
  const shadowParts: string[] = []
  for (const fx of effects) {
    if (fx.kind !== 'shadow' && fx.kind !== 'inner-shadow') continue
    if (!(fx.opacity > 0)) continue
    const parsedColor = twParseColor(fx.color || '#000000')
    if (parsedColor && !(parsedColor.a * fx.opacity > 0)) continue
    const color = twFormatCssColor(fx.color || '#000000', fx.opacity).replace(/\s+/g, '_')
    if (text) {
      if (fx.kind === 'inner-shadow') continue
      shadowParts.push(`${formatLength(fx.x, remBase)}_${formatLength(fx.y, remBase)}_${formatLength(fx.radius, remBase)}_${color}`)
    } else {
      const inset = fx.kind === 'inner-shadow' ? 'inset_' : ''
      shadowParts.push(`${inset}${formatLength(fx.x, remBase)}_${formatLength(fx.y, remBase)}_${formatLength(fx.radius, remBase)}_${formatLength(fx.spread, remBase)}_${color}`)
    }
  }
  if (!shadowParts.length) return []
  return [text ? `[text-shadow:${shadowParts.join(',')}]` : `shadow-[${shadowParts.join(',')}]`]
}

function sketchFadeMaskClass(fade: NonNullable<DesignNode['sketchFade']>, width: number, height: number): string {
  const orderedStops = [...fade.stops].sort((a, b) => a.position - b.position)
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const h = Number.isFinite(height) && height > 0 ? height : 1
  const x0 = fade.from[0] * w
  const y0 = fade.from[1] * h
  const dxPx = (fade.to[0] - fade.from[0]) * w
  const dyPx = (fade.to[1] - fade.from[1]) * h
  if (fade.radial) {
    const stops = orderedStops
      .map(stop => `rgba(0,0,0,${round(Math.max(0, Math.min(1, stop.alpha)))})_${round(stop.position * 100)}%`)
      .join(',')
    const cxPct = round(fade.from[0] * 100)
    const cyPct = round(fade.from[1] * 100)
    const ratio = Number.isFinite(fade.ellipse) && fade.ellipse > 0 ? fade.ellipse : 1
    const rxPx = Math.hypot(dxPx, -dyPx * ratio)
    const ryPx = Math.hypot(dyPx, dxPx * ratio)
    if (rxPx > 1e-6 && ryPx > 1e-6) {
      const rxPct = round((rxPx / w) * 100)
      const ryPct = round((ryPx / h) * 100)
      return `[mask-image:radial-gradient(ellipse_${rxPct}%_${ryPct}%_at_${cxPct}%_${cyPct}%,${stops})]`
    }
    return `[mask-image:radial-gradient(circle_at_${cxPct}%_${cyPct}%,${stops})]`
  }
  const len = Math.hypot(dxPx, dyPx)
  const rawAngle = len > 1e-9 ? (Math.atan2(dxPx, dyPx === 0 ? 0 : -dyPx) * 180) / Math.PI : 180
  const angle = twRound(((rawAngle % 360) + 360) % 360, 2)
  let startT = 0
  let spanT = 1
  if (len > 1e-9) {
    const ux = dxPx / len
    const uy = dyPx / len
    const cssLength = Math.abs(w * ux) + Math.abs(h * uy)
    if (cssLength > 1e-9) {
      startT = ((x0 - w / 2) * ux + (y0 - h / 2) * uy) / cssLength + 0.5
      spanT = len / cssLength
    }
  }
  const stops = orderedStops
    .map(stop => `rgba(0,0,0,${round(Math.max(0, Math.min(1, stop.alpha)))})_${round((startT + stop.position * spanT) * 100)}%`)
    .join(',')
  return `[mask-image:linear-gradient(${angle}deg,${stops})]`
}

function twTextSliceHtml(
  text: string,
  runs: readonly TextRun[] | undefined,
  sliceStart: number,
  sliceEnd: number,
  document?: DesignDocument,
  remBase?: number,
  baseItalic = false,
): string {
  const segment = text.slice(sliceStart, sliceEnd)
  if (!runs?.length) return escapeHtml(segment)
  const valid = runs
    .filter(run => run.end > sliceStart && run.start < sliceEnd)
    .map(run => ({
      ...run,
      start: Math.max(0, run.start - sliceStart),
      end: Math.min(segment.length, run.end - sliceStart),
    }))
    .filter(run => run.end > run.start)
    .sort((left, right) => left.start - right.start)
  if (!valid.length) return escapeHtml(segment)
  const cuts = [...new Set([0, segment.length, ...valid.flatMap(run => [run.start, run.end])])].sort((a, b) => a - b)
  return cuts.slice(0, -1).map((start, index) => {
    const end = cuts[index + 1]
    const run = Object.assign({}, ...valid.filter(item => item.start <= start && item.end >= end)) as Partial<TextRun>
    const classes: string[] = []
    if (run.color) classes.push(twColorUtility('text', run.color, 1))
    if (run.fontSize !== undefined) {
      classes.push(remBase !== undefined ? `text-[${formatLength(run.fontSize, remBase)}]` : twFontSizeClass(run.fontSize, 'px'))
    }
    if (run.weight !== undefined) classes.push(twFontWeightClass(run.weight))
    if (run.italic === true) classes.push('italic')
    else if (run.italic === false && baseItalic) classes.push('not-italic')
    if (run.underline) classes.push('underline')
    if (run.strikethrough) classes.push('line-through')
    if (run.letterSpacing !== undefined && run.letterSpacing !== 0) classes.push(`tracking-[${formatLength(run.letterSpacing, remBase)}]`)
    if (run.lineHeight !== undefined) classes.push(`leading-[${twRound(run.lineHeight, 3)}]`)
    if (run.baselineOffset !== undefined && run.baselineOffset !== 0) classes.push(`align-[${formatLength(run.baselineOffset, remBase)}]`)
    if (run.fontId) {
      const family = document?.fonts?.[run.fontId]?.family
      const familyToken = family ? twFontFamilyToken(family) : undefined
      if (familyToken) classes.push(`font-[family-name:${familyToken}]`)
    }
    if (run.textCase === 'upper') classes.push('uppercase')
    else if (run.textCase === 'lower') classes.push('lowercase')
    else if (run.textCase === 'title') classes.push('capitalize')
    else if (run.textCase === 'smallCaps') classes.push('[font-variant-caps:small-caps]')
    else if (run.textCase === 'smallCapsForced') classes.push('[font-variant-caps:all-small-caps]')
    const content = escapeHtml(segment.slice(start, end))
    const link = run.link && /^(?:https?:|mailto:)/i.test(run.link) ? run.link : undefined
    const classAttr = classes.length ? ` class="${escapeAttr(classes.join(' '))}"` : ''
    return link
      ? `<a${classAttr} href="${escapeAttr(link)}" rel="noopener noreferrer">${content}</a>`
      : `<span${classAttr}>${content}</span>`
  }).join('')
}

function twTextRunHtml(node: DesignNode, document?: DesignDocument, remBase?: number): string {
  return twTextSliceHtml(node.text, node.textRuns, 0, node.text.length, document, remBase, Boolean(node.textStyle?.italic))
}

function twTextListItemsHtml(node: DesignNode, document?: DesignDocument, remBase?: number): string {
  const text = node.text
  const baseItalic = Boolean(node.textStyle?.italic)
  const items: string[] = []
  let start = 0
  while (start <= text.length) {
    const nextBreak = text.indexOf('\n', start)
    const end = nextBreak < 0 ? text.length : nextBreak
    items.push(`<li>${twTextSliceHtml(text, node.textRuns, start, end, document, remBase, baseItalic)}</li>`)
    if (nextBreak < 0) break
    start = nextBreak + 1
  }
  return items.join('')
}

export function tailwindClassesForNode(
  rawNode: DesignNode,
  positioned: boolean,
  parentMode: TailwindParentMode = null,
  document?: DesignDocument,
  options?: { renderedAsVector?: boolean; remBase?: number; parents?: ReadonlyMap<string, string> },
): string {
  const node = resolveNodeWithStyleRefs(rawNode, document)
  const classes: string[] = []
  const layout = node.layout
  const remBase = normalizeRemBase(options?.remBase)
  const parents = options?.parents
  const ancestorScale = ancestorScaleFactorsForNode(node)
  const renderedAsVector = options?.renderedAsVector
    ?? (isVectorLikeNode(node) && (Boolean(node.booleanOperation) || node.children.length === 0))
  const viewport = renderedAsVector ? vectorViewport(node) : undefined
  const hasAbsoluteChild = Boolean(document && !node.booleanOperation && node.children.some(id => {
    const child = document.nodes[id]
    return Boolean(child && child.visible && !child.mask && child.sizing?.absolute)
  }))
  const needsFlowContainingBlock = renderedAsVector || hasAbsoluteChild ||
    (node.children.length > 0 && (!layout || layout.mode === 'none'))

  if (positioned) {
    classes.push('absolute')
    const tx = (node.transform[4] ?? 0) + (viewport?.viewX ?? 0)
    const ty = (node.transform[5] ?? 0) + (viewport?.viewY ?? 0)
    if (tx !== 0) classes.push(`left-[${formatLength(tx, remBase)}]`)
    if (ty !== 0) classes.push(`top-[${formatLength(ty, remBase)}]`)
  } else if (needsFlowContainingBlock) {
    classes.push('relative')
  }

  // Sizing: flex-1 follows the parent's main axis only, so a width Fill child
  // in a vertical flex-col stays w-full instead of fighting height layout.
  const sizing = node.sizing
  const widthToken = twBoundVariable(document, node, 'width', parents)
  const heightToken = twBoundVariable(document, node, 'height', parents)
  const nodeWidth = viewport ? viewport.viewW : node.width
  const nodeHeight = viewport ? viewport.viewH : node.height
  const darkWidth = twBoundDarkDimension(document, node, 'width', nodeWidth, parents, ancestorScale.sx)
  const darkHeight = twBoundDarkDimension(document, node, 'height', nodeHeight, parents, ancestorScale.sy)
  if (sizing?.width === 'fill') {
    classes.push('w-full')
    if (!positioned && parentMode === 'horizontal') classes.push('flex-1')
  } else if (sizing?.width === 'hug') classes.push('w-fit')
  else if (sizing?.width === 'relative' && sizing.widthRatio) classes.push(`w-[${round(sizing.widthRatio * 100)}%]`)
  else if (widthToken.syntax) {
    classes.push(twColorUtility('w', widthToken.syntax, 1).replace(/^w-\[color:/, 'w-[length:'))
    if (widthToken.dark) classes.push(`dark:${twColorUtility('w', widthToken.dark, 1).replace(/^w-\[color:/, 'w-[length:')}`)
    else if (darkWidth !== undefined) classes.push(`dark:w-[${formatLength(darkWidth, remBase)}]`)
  } else {
    if (nodeWidth > 0) classes.push(`w-[${formatLength(nodeWidth, remBase)}]`)
    if (darkWidth !== undefined) classes.push(`dark:w-[${formatLength(darkWidth, remBase)}]`)
  }

  if (sizing?.height === 'fill') {
    classes.push('h-full')
    if (!positioned && parentMode === 'vertical') classes.push('flex-1')
  } else if (sizing?.height === 'hug') classes.push('h-fit')
  else if (sizing?.height === 'relative' && sizing.heightRatio) classes.push(`h-[${round(sizing.heightRatio * 100)}%]`)
  else if (heightToken.syntax) {
    classes.push(twColorUtility('h', heightToken.syntax, 1).replace(/^h-\[color:/, 'h-[length:'))
    if (heightToken.dark) classes.push(`dark:${twColorUtility('h', heightToken.dark, 1).replace(/^h-\[color:/, 'h-[length:')}`)
    else if (darkHeight !== undefined) classes.push(`dark:h-[${formatLength(darkHeight, remBase)}]`)
  } else if (node.kind !== 'text') {
    if (nodeHeight > 0) classes.push(`h-[${formatLength(nodeHeight, remBase)}]`)
    if (darkHeight !== undefined) classes.push(`dark:h-[${formatLength(darkHeight, remBase)}]`)
  }

  if (sizing) {
    if (sizing.minWidth > 0.01) classes.push(twSpacing('min-w', sizing.minWidth, remBase))
    if (sizing.maxWidth > 0 && sizing.maxWidth < 1e6) classes.push(twSpacing('max-w', sizing.maxWidth, remBase))
    if (sizing.minHeight > 0.01) classes.push(twSpacing('min-h', sizing.minHeight, remBase))
    if (sizing.maxHeight > 0 && sizing.maxHeight < 1e6) classes.push(twSpacing('max-h', sizing.maxHeight, remBase))
    const alignSelf = twAlignSelf(sizing.alignSelf)
    if (alignSelf) classes.push(alignSelf)
    const justifySelf = twAlignSelf(sizing.justifySelf)
    if (justifySelf) classes.push(justifySelf.replace('self-', 'justify-self-'))
    if (parentMode === 'grid') {
      if (Number.isFinite(sizing.columnSpan) && Math.round(sizing.columnSpan) > 1) classes.push(`col-span-${Math.round(sizing.columnSpan)}`)
      if (Number.isFinite(sizing.rowSpan) && Math.round(sizing.rowSpan) > 1) classes.push(`row-span-${Math.round(sizing.rowSpan)}`)
      if (sizing.columnStart && sizing.columnStart > 0) classes.push(`col-start-${Math.round(sizing.columnStart)}`)
      if (sizing.rowStart && sizing.rowStart > 0) classes.push(`row-start-${Math.round(sizing.rowStart)}`)
    }
  }

  // Auto-layout Flex / Grid
  if (layout && layout.mode !== 'none') {
    if (layout.mode === 'grid') {
      classes.push('grid')
      classes.push(...tailwindGapClasses(layout, node, remBase))
    } else {
      const reversed = stackOrder(layout) === 'first-on-top'
      classes.push('flex')
      if (layout.mode === 'vertical') classes.push(reversed ? 'flex-col-reverse' : 'flex-col')
      else classes.push(reversed ? 'flex-row-reverse' : 'flex-row')
      classes.push(...tailwindGapClasses(layout, node, remBase))
      if (layout.wrap) classes.push('flex-wrap')
      const alignContent = twAlignContent(layout)
      if (alignContent) classes.push(alignContent)
    }
    const [pt = 0, pr = 0, pb = 0, pl = 0] = layout.padding ?? [0, 0, 0, 0]
    if (pt === pr && pr === pb && pb === pl) {
      if (pt > 0) classes.push(twSpacing('p', pt, remBase))
    } else if (pt === pb && pl === pr) {
      if (pt > 0) classes.push(twSpacing('py', pt, remBase))
      if (pl > 0) classes.push(twSpacing('px', pl, remBase))
    } else {
      if (pt > 0) classes.push(twSpacing('pt', pt, remBase))
      if (pr > 0) classes.push(twSpacing('pr', pr, remBase))
      if (pb > 0) classes.push(twSpacing('pb', pb, remBase))
      if (pl > 0) classes.push(twSpacing('pl', pl, remBase))
    }
    const items = twAlignItems(layout.align)
    if (items) classes.push(items)
    const justify = twJustify(layout.justify)
    if (justify) classes.push(justify)
  }

  if (node.clip) classes.push('overflow-hidden')

  // Paints. Inline-SVG vector nodes carry their own fill/stroke paints, so
  // adding box background/border utilities would paint a duplicate rectangle
  // behind the vector shape.
  if (!renderedAsVector) {
    if (node.kind === 'text') {
      classes.push(...tailwindFillClasses(node, document, parents))
      classes.push(...tailwindTextClasses(node, document, remBase))
    } else {
      classes.push(...tailwindFillClasses(node, document, parents))
    }
  }

  // Borders / Strokes (topmost visible stroke matches canvas paint order)
  if (!renderedAsVector) {
    const strokeWidth = (stroke: DesignNode['strokes'][number]) => {
      const weights = node.strokeWeights ?? stroke.sideWeights
      if (weights && weights.some(value => value > 0)) return Math.max(...weights)
      return stroke.width
    }
    const visibleStrokes = node.strokes.filter(stroke =>
      stroke.visible && stroke.paint.visible && stroke.paint.opacity > 0 && strokeWidth(stroke) > 0)
    const visibleStroke = visibleStrokes[visibleStrokes.length - 1]
    if (visibleStroke) {
      const weights = node.strokeWeights ?? visibleStroke.sideWeights
      const sideWeights = weights && weights.some(value => value > 0) ? weights : undefined
      const strokeIndex = node.strokes.indexOf(visibleStroke)
      const isSolidStroke = visibleStroke.paint.kind === 'solid'
      const strokeToken = isSolidStroke && strokeIndex >= 0
        ? twBoundVariable(document, node, `strokes.${strokeIndex}.paint.color`, parents)
        : {}
      const strokeGradient = !isSolidStroke ? gradientCss(visibleStroke.paint, node) : undefined
      const strokeColorClass = () => {
        if (!isSolidStroke) {
          return strokeGradient ? [`[border-image:${strokeGradient.replace(/\s+/g, '_')}_1]`] : []
        }
        const base = strokeToken.syntax
          ? twColorUtility('border', strokeToken.syntax, visibleStroke.paint.opacity)
          : twColorUtility('border', visibleStroke.paint.color, visibleStroke.paint.opacity)
        return strokeToken.dark
          ? [base, `dark:${twColorUtility('border', strokeToken.dark, visibleStroke.paint.opacity)}`]
          : [base]
      }
      if (node.kind === 'text') {
        if (isSolidStroke) {
          const width = sideWeights ? Math.max(...sideWeights) : visibleStroke.width
          const strokeAlpha = Math.max(0, Math.min(1, visibleStroke.paint.opacity))
          const tokenColor = (token: string) => {
            const cleaned = token.replace(/\s+/g, '_')
            if (strokeAlpha >= 0.999) return cleaned
            const mixSpace = /color\(\s*display-p3\b/i.test(token) ? 'display-p3' : 'srgb'
            return `color-mix(in_${mixSpace},${cleaned}_${round(strokeAlpha * 100)}%,transparent)`
          }
          const colorCss = strokeToken.syntax
            ? tokenColor(strokeToken.syntax)
            : twFormatCssColor(visibleStroke.paint.color, visibleStroke.paint.opacity).replace(/\s+/g, '_')
          classes.push(`[-webkit-text-stroke:${formatLength(width, remBase)}_${colorCss}]`)
          if (strokeToken.dark) {
            const darkCss = /^var\(/i.test(strokeToken.dark.trim())
              ? tokenColor(strokeToken.dark)
              : twFormatCssColor(strokeToken.dark, visibleStroke.paint.opacity).replace(/\s+/g, '_')
            classes.push(`dark:[-webkit-text-stroke:${formatLength(width, remBase)}_${darkCss}]`)
          }
        }
      } else if (isSolidStroke || strokeGradient) {
        if (sideWeights) {
          const sides = ['t', 'r', 'b', 'l'] as const
          sideWeights.forEach((width, index) => {
            if (width > 0) classes.push(`border-${sides[index]}-[${formatLength(width, remBase)}]`)
          })
        } else if (remBase !== undefined) {
          classes.push(`border-[${formatLength(visibleStroke.width, remBase)}]`)
        } else {
          classes.push(visibleStroke.width === 1 ? 'border' : `border-[${round(visibleStroke.width)}px]`)
        }
        classes.push(...strokeColorClass())
        if (visibleStroke.dash.trim()) classes.push('border-dashed')
        if (visibleStroke.align === 'outside') classes.push('box-content')
      }
    }
  }

  // Corner radii
  if (node.kind === 'ellipse') {
    classes.push('rounded-full')
  } else {
    const rClass = twRadius(node.radii, node.width, node.height, remBase)
    if (rClass) classes.push(rClass)
  }

  // Opacity, Blend Mode & Effects (shadow, blur, glass / frosted backdrop blur)
  if (node.opacity < 1) {
    classes.push(`opacity-${Math.round(Math.max(0, Math.min(1, node.opacity)) * 100)}`)
  }
  if (node.blend && TAILWIND_BLEND_MODES.has(node.blend)) {
    classes.push(`mix-blend-${node.blend}`)
  }
  const visibleEffects = node.effects.filter(fx => fx.visible)
  classes.push(...tailwindShadowClasses(visibleEffects, node.kind === 'text', remBase))
  for (const fx of visibleEffects) {
    if ((fx.kind === 'blur' || fx.kind === 'gaussian-blur') && fx.radius > 0) {
      classes.push(`blur-[${formatLength(fx.radius, remBase)}]`)
    } else if ((fx.kind === 'background-blur' || fx.kind === 'glass') && fx.radius > 0) {
      classes.push(`backdrop-blur-[${formatLength(fx.radius, remBase)}]`)
    }
  }
  if (node.sketchFade?.enabled) {
    classes.push(sketchFadeMaskClass(node.sketchFade, node.width, node.height))
  }

  // Rotation / flip from the 2D affine matrix (including 180deg and mirrors).
  const transformClasses = twTransformClasses(node.transform)
  if (transformClasses.length) classes.push('origin-top-left', ...transformClasses)

  return classes.filter(Boolean).join(' ')
}

function safePathD(node: DesignNode, fill: boolean): string | undefined {
  try {
    const d = shapeD(node, fill)
    if (d && d.trim()) return d
  } catch (error) {
    // Kernel geometry may be unavailable in lightweight previews; fall back to
    // the authored network or parametric outline below.
    void error
  }
  if (node.network || node.vectorGeometry || node.cornerStyle || node.cornerStyles) {
    try {
      const fallback = { ...node, vectorGeometry: undefined, cornerStyle: undefined, cornerStyles: undefined }
      const d = shapeD(fallback, fill)
      if (d && d.trim()) return d
    } catch (error) {
      // Fall through to the generic silhouette.
      void error
    }
  }
  return undefined
}

function isVectorLikeNode(node: DesignNode): boolean {
  return node.kind === 'vector' || node.kind === 'polygon' || node.kind === 'star' || node.kind === 'line' ||
    !!node.network || !!node.vectorGeometry || !!node.booleanOperation || !!node.arc
}

type VectorViewport = {
  zeroExtent: boolean
  pad: number
  viewX: number
  viewY: number
  viewW: number
  viewH: number
}

/** A horizontal or vertical Line has a zero-width or zero-height box. Its SVG
 * needs a positive viewport and host size or browsers drop the whole element. */
function vectorViewport(node: DesignNode): VectorViewport {
  const w = Math.max(0, twRound(node.width))
  const h = Math.max(0, twRound(node.height))
  const zeroExtent = !(w > 0) || !(h > 0)
  const strokeWidths = (node.strokes ?? [])
    .filter(stroke => stroke.visible && stroke.paint.visible)
    .map(stroke => Math.abs(stroke.width))
    .filter(Number.isFinite)
  const pad = zeroExtent ? Math.max(1, ...strokeWidths) : 0
  return {
    zeroExtent,
    pad,
    viewX: -pad,
    viewY: -pad,
    viewW: twRound(w + pad * 2),
    viewH: twRound(h + pad * 2),
  }
}

function svgGradientStops(stops: readonly { offset: number; color: string }[], opacity: number): string {
  return [...stops]
    .sort((left, right) => left.offset - right.offset)
    .map(stop => {
      const css = twFormatCssColor(stop.color, opacity)
      return `<stop offset="${round(Math.max(0, Math.min(1, stop.offset)) * 100)}%" stop-color="${escapeAttr(css)}" />`
    })
    .join('')
}

function svgPaintRef(paint: Paint | undefined, gradId: string, defs: string[]): string {
  if (!paint || !paint.visible || !(paint.opacity > 0)) return 'none'
  if (paint.kind === 'solid') {
    return paint.color && twParseColor(paint.color)
      ? twFormatCssColor(paint.color, paint.opacity ?? 1)
      : 'none'
  }
  if (paint.kind === 'linear' && paint.stops && paint.stops.length >= 2) {
    const stopsHtml = svgGradientStops(paint.stops, paint.opacity)
    if (paint.transform) {
      const [a, b, c, d, e, f] = paint.transform
      defs.push(`<linearGradient id="${escapeAttr(gradId)}" x1="0" y1="0.5" x2="1" y2="0.5" gradientTransform="matrix(${round(a)} ${round(b)} ${round(c)} ${round(d)} ${round(e)} ${round(f)})">${stopsHtml}</linearGradient>`)
    } else {
      const rad = ((paint.angle ?? 180) * Math.PI) / 180
      const cos = Math.cos(rad), sin = Math.sin(rad)
      const x1 = round((0.5 - 0.5 * cos) * 100), y1 = round((0.5 - 0.5 * sin) * 100)
      const x2 = round((0.5 + 0.5 * cos) * 100), y2 = round((0.5 + 0.5 * sin) * 100)
      defs.push(`<linearGradient id="${escapeAttr(gradId)}" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">${stopsHtml}</linearGradient>`)
    }
    return `url(#${gradId})`
  }
  if ((paint.kind === 'radial' || paint.kind === 'angular' || paint.kind === 'diamond') && paint.stops && paint.stops.length >= 2) {
    const stopsHtml = svgGradientStops(paint.stops, paint.opacity)
    const transformAttr = paint.transform
      ? ` gradientTransform="matrix(${paint.transform.map(v => round(v)).join(' ')})"`
      : ''
    defs.push(`<radialGradient id="${escapeAttr(gradId)}" cx="50%" cy="50%" r="50%"${transformAttr}>${stopsHtml}</radialGradient>`)
    return `url(#${gradId})`
  }
  if (paint.kind === 'mesh' && paint.mesh?.points?.length) {
    const pts = paint.mesh.points.slice(0, 64)
    const stopsHtml = pts.map((pt, idx) => {
      const offset = pts.length > 1 ? (idx / (pts.length - 1)) * 100 : 0
      const css = twFormatCssColor(pt.color, paint.opacity * (pt.opacity ?? 1))
      return `<stop offset="${round(offset)}%" stop-color="${escapeAttr(css)}" />`
    }).join('')
    defs.push(`<linearGradient id="${escapeAttr(gradId)}" x1="0%" y1="0%" x2="100%" y2="100%">${stopsHtml}</linearGradient>`)
    return `url(#${gradId})`
  }
  return 'none'
}

function vectorSvgHtml(rawNode: DesignNode, document?: DesignDocument, svgIndex = 0): string | undefined {
  const node = resolveNodeWithStyleRefs(rawNode, document)
  if (!isVectorLikeNode(node)) return undefined
  const viewport = vectorViewport(node)
  const defs: string[] = []
  const gradPrefix = `twg-${svgIndex}`
  const fills = visibleFills(node)
  const strokePaint = [...node.strokes].reverse().find(stroke => stroke.visible && stroke.paint.visible && stroke.paint.opacity > 0 && stroke.width > 0)
  const stroke = strokePaint ? svgPaintRef(strokePaint.paint, `${gradPrefix}-stroke`, defs) : 'none'
  const strokeWidth = strokePaint ? round(strokePaint.width) : undefined
  const d = safePathD(node, false) ?? safePathD(node, true)
  const shapeTag = (extraAttrs = '') => d
    ? `<path d="${escapeAttr(d)}"${extraAttrs} />`
    : `<rect x="${viewport.viewX}" y="${viewport.viewY}" width="${viewport.viewW}" height="${viewport.viewH}" rx="0"${extraAttrs} />`
  let fill = 'none'
  const paths: string[] = []
  if (fills.length <= 1) {
    fill = svgPaintRef(fills[0], `${gradPrefix}-fill`, defs)
    paths.push(shapeTag())
  } else {
    fills.forEach((paint, idx) => {
      const layerFill = svgPaintRef(paint, `${gradPrefix}-fill-${idx}`, defs)
      if (layerFill !== 'none') paths.push(shapeTag(` fill="${escapeAttr(layerFill)}" stroke="none"`))
    })
    if (stroke !== 'none' || !paths.length) paths.push(shapeTag(' fill="none"'))
  }
  const fillRule = node.vectorGeometry?.fillRule ?? node.network?.fillRule
  const attrs = [
    `fill="${escapeAttr(fill)}"`,
    fillRule === 'evenodd' || fillRule === 'nonzero' ? `fill-rule="${fillRule}"` : '',
    `stroke="${escapeAttr(stroke)}"`,
    strokeWidth !== undefined ? `stroke-width="${strokeWidth}"` : '',
    strokePaint?.cap && strokePaint.cap !== 'butt' ? `stroke-linecap="${escapeAttr(strokePaint.cap)}"` : '',
    strokePaint?.join && strokePaint.join !== 'miter' ? `stroke-linejoin="${escapeAttr(strokePaint.join)}"` : '',
    strokePaint?.dash?.trim() ? `stroke-dasharray="${escapeAttr(strokePaint.dash)}"` : '',
  ].filter(Boolean).join(' ')
  const defsHtml = defs.length ? `<defs>${defs.join('')}</defs>` : ''
  return `<svg class="absolute inset-0 h-full w-full overflow-visible vector-shape" viewBox="${viewport.viewX} ${viewport.viewY} ${viewport.viewW} ${viewport.viewH}" preserveAspectRatio="none" aria-hidden="true" focusable="false" ${attrs}>${defsHtml}${paths.join('')}</svg>`
}

/**
 * Convert a page or selection into clean, semantic Tailwind CSS v4 HTML.
 * Preserves Flex/Grid auto-layout hierarchy, typography, colors, glass/blur
 * effects, and bounded node limits.
 */
export function exportDesignTailwindHtml(
  doc: DesignDocument,
  options: TailwindExportOptions = {},
): TailwindExportResult {
  const hostMaxNodes = Math.max(500, resourceLimits().maxHtmlExportNodes)
  if (options.maxNodes !== undefined && (!Number.isInteger(options.maxNodes) || options.maxNodes < 1)) {
    throw new Error('maxNodes must be a positive integer')
  }
  const maxNodes = options.maxNodes === undefined ? 500 : Math.min(options.maxNodes, hostMaxNodes)
  const remBase = normalizeRemBase(options.remBase)
  const parents = allParents(doc)
  const normalizedNodeIds = options.nodeIds?.length
    ? (() => {
        const unique: string[] = []
        const selected = new Set<string>()
        for (const id of options.nodeIds) {
          if (!doc.nodes[id] || selected.has(id)) continue
          selected.add(id)
          unique.push(id)
        }
        return unique.filter(id => {
          let cur = parents.get(id)
          const visited = new Set<string>([id])
          while (cur && !visited.has(cur)) {
            if (selected.has(cur)) return false
            visited.add(cur)
            cur = parents.get(cur)
          }
          return true
        })
      })()
    : undefined
  const needsScope = Boolean(options.region) || Boolean(normalizedNodeIds?.some(id => doc.nodes[id]?.kind === 'slice'))
  const regionScope = needsScope
    ? resolveCodeExportRegionScope(doc, {
      pageId: options.pageId,
      nodeIds: normalizedNodeIds ? [...normalizedNodeIds] : undefined,
      region: options.region,
    })
    : undefined
  const page = doc.pages.find(p => p.id === (regionScope?.pageId ?? options.pageId)) ?? doc.pages[0]
  const roots = regionScope
    ? regionScope.roots
    : normalizedNodeIds
      ? normalizedNodeIds
      : (page?.children ?? [])
  const included = regionScope?.includedIds

  const renderDoc = !regionScope && normalizedNodeIds?.length
    ? applyAncestorScaleForDevCss(doc, roots, parents)
    : doc
  const classesByNode: Record<string, string> = {}
  let count = 0
  let truncated = false

  const renderNode = (id: string, depth: number, parentHasFlow: boolean, isRoot: boolean, parentMode: TailwindParentMode): string => {
    const rawNode = renderDoc.nodes[id]
    if (!rawNode || !rawNode.visible || rawNode.mask || rawNode.kind === 'slice' || (included && !included.has(id))) return ''
    const node = resolveNodeWithStyleRefs(rawNode, renderDoc)
    if (count >= maxNodes) {
      truncated = true
      return ''
    }
    count += 1
    const rootTranslated = (node.transform[4] ?? 0) !== 0 || (node.transform[5] ?? 0) !== 0
    const zeroExtentVector = isRoot && isVectorLikeNode(node) && vectorViewport(node).zeroExtent
    const rootPositioned = isRoot && (Boolean(regionScope) || roots.length > 1 || rootTranslated || zeroExtentVector)
    const positioned = rootPositioned || (!isRoot && (!parentHasFlow || Boolean(node.sizing?.absolute)))
    const renderableChildIds = node.booleanOperation ? [] : node.children.filter(childId => {
      const child = renderDoc.nodes[childId]
      return Boolean(child && child.visible && !child.mask && child.kind !== 'slice' && (!included || included.has(childId)))
    })
    const renderedAsVector = isVectorLikeNode(node) && renderableChildIds.length === 0
    const cls = tailwindClassesForNode(node, positioned, positioned ? null : parentMode, renderDoc, { renderedAsVector, remBase, parents })
    classesByNode[node.id] = cls
    const tag = semanticTag(node, isRoot)
    const indent = '  '.repeat(depth)
    const labelAttr = node.name ? ` data-name="${escapeHtml(node.name)}"` : ''
    const classAttr = cls ? ` class="${escapeHtml(cls)}"` : ''

    if (node.kind === 'text') {
      const listKind = node.textStyle?.list
      if (listKind === 'bullet' || listKind === 'ordered') {
        const listTag = listKind === 'ordered' ? 'ol' : 'ul'
        const listCls = [cls, listKind === 'ordered' ? 'list-decimal' : 'list-disc', 'list-inside'].filter(Boolean).join(' ')
        classesByNode[node.id] = listCls
        const items = twTextListItemsHtml(node, renderDoc, remBase)
        return `${indent}<${listTag}${labelAttr} class="${escapeHtml(listCls)}">${items}</${listTag}>`
      }
      const content = twTextRunHtml(node, renderDoc, remBase)
      return `${indent}<${tag}${labelAttr}${classAttr}>${content}</${tag}>`
    }

    const layoutMode = node.layout && node.layout.mode !== 'none' ? node.layout.mode : null
    const hasFlow = layoutMode !== null
    const orderedChildIds = layoutMode === 'grid' && node.layout && stackOrder(node.layout) === 'first-on-top'
      ? [...renderableChildIds].reverse()
      : renderableChildIds
    const renderedChildren = orderedChildIds
      .map(childId => renderNode(childId, depth + 1, hasFlow, false, layoutMode))
      .filter(Boolean)

    const vectorHtml = renderedAsVector ? vectorSvgHtml(node, renderDoc, count) : undefined
    if (vectorHtml) return `${indent}<${tag}${labelAttr}${classAttr}>${vectorHtml}</${tag}>`
    if (renderedChildren.length === 0) {
      return `${indent}<${tag}${labelAttr}${classAttr}></${tag}>`
    }
    return `${indent}<${tag}${labelAttr}${classAttr}>\n${renderedChildren.join('\n')}\n${indent}</${tag}>`
  }

  const bodyLines = roots.map(id => renderNode(id, 1, false, true, null)).filter(Boolean)
  const backgroundColor = regionScope
    ? regionScope.backgroundColor ?? (regionScope.includesPageBackground ? regionScope.pageBackground : undefined)
    : page?.background
  const bgClass = backgroundColor ? ` ${twColorUtility('bg', backgroundColor, 1)}` : ''
  const mainClass = regionScope
    ? `relative overflow-hidden w-[${formatLength(regionScope.bounds.width, remBase)}] h-[${formatLength(regionScope.bounds.height, remBase)}]${bgClass}`
    : `relative min-h-screen${bgClass}`
  const contentLines = regionScope && (regionScope.bounds.x !== 0 || regionScope.bounds.y !== 0)
    ? [`<div class="absolute left-[${formatLength(-regionScope.bounds.x, remBase)}] top-[${formatLength(-regionScope.bounds.y, remBase)}]">`, ...bodyLines, '</div>']
    : bodyLines
  const snippet = [
    '<!-- Futureox Design approximate handoff Tailwind CSS HTML (Flex/Grid semantic layout) -->',
    `<main class="${escapeAttr(mainClass)}">`,
    ...contentLines,
    '</main>',
  ].join('\n')

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${escapeHtml(doc.name || 'Design')}</title>`,
    '  <!-- Include Tailwind CSS v4 in your build pipeline (e.g. @import "tailwindcss";) -->',
    '</head>',
    '<body class="m-0 antialiased">',
    snippet,
    '</body>',
    '</html>',
  ].join('\n')

  return { html, snippet, nodeCount: count, truncated, classesByNode }
}

export async function copyDesignTailwindHtml(
  doc: DesignDocument,
  options: TailwindExportOptions = {},
): Promise<TailwindExportResult> {
  const result = exportDesignTailwindHtml(doc, options)
  await writeClipboardPlainText(result.snippet)
  return result
}

function tailwindExportFiles(result: TailwindExportResult): Record<string, Uint8Array> {
  return {
    'index.html': strToU8(result.html),
    'tailwind-classes.json': strToU8(
      JSON.stringify(
        {
          nodeCount: result.nodeCount,
          truncated: result.truncated,
          classesByNode: result.classesByNode,
        },
        null,
        2,
      ),
    ),
  }
}

export function tailwindExportZip(result: TailwindExportResult): Uint8Array {
  return zipSync(tailwindExportFiles(result))
}

export function tailwindExportZipAsync(result: TailwindExportResult): Promise<Uint8Array> {
  return zipOffThread(tailwindExportFiles(result))
}

export async function exportDesignTailwindZip(
  doc: DesignDocument,
  filenameBase: string,
  options: TailwindExportOptions = {},
): Promise<{
  status: 'ok' | 'cancelled'
  result: TailwindExportResult
  displayName?: string
  revealToken?: string
}> {
  const result = exportDesignTailwindHtml(doc, options)
  const cleaned = filenameBase
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  const filename = `${cleaned || 'design'}-tailwind.zip`
  const bytes = await tailwindExportZipAsync(result)
  const desktop = desktopBridge()
  if (desktop?.exportProductFile) {
    const saved = await desktop.exportProductFile({ kind: 'tailwind-zip', filename, bytes })
    if (saved.status === 'cancelled') return { status: 'cancelled', result }
    if (saved.status !== 'ok') throw new Error(saved.message)
    return { status: 'ok', result, displayName: filename }
  }
  const saved = await saveSingleExport(filename, new Blob([bytes as BlobPart], { type: 'application/zip' }), {
    title: '导出 Tailwind CSS HTML 组件包',
  })
  if (saved.status === 'cancelled') return { status: 'cancelled', result }
  if (saved.status !== 'ok') throw new Error(saved.message)
  return { status: 'ok', result, displayName: saved.displayName, revealToken: saved.revealToken }
}
