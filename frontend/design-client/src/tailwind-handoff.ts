import { strToU8, zipSync } from 'fflate'
import { desktopBridge } from './desktop'
import { saveSingleExport } from './export-delivery'
import { writeClipboardPlainText } from './clipboard-plain-text'
import { resolveCodeExportRegionScope, type CodeExportRegion } from './automation/export'
import type { DesignDocument, DesignNode, Paint } from './model'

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

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch] ?? ch)
}

function round(n: number): string {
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

function twSpacing(prefix: string, px: number): string {
  const abs = Math.abs(px)
  const neg = px < 0 ? '-' : ''
  const scale = SPACING_SCALE.get(abs)
  if (scale !== undefined) return `${neg}${prefix}-${scale}`
  return `${neg}${prefix}-[${round(abs)}px]`
}

function twRadius(radii: readonly number[], width: number, height: number): string | null {
  const [tl = 0, tr = tl, br = tl, bl = tl] = radii
  if (tl <= 0 && tr <= 0 && br <= 0 && bl <= 0) return null
  const uniform = tl === tr && tr === br && br === bl
  if (uniform) {
    if (tl >= Math.min(width, height) / 2 && Math.min(width, height) > 0) return 'rounded-full'
    const map: Record<number, string> = { 2: 'rounded-xs', 4: 'rounded-sm', 6: 'rounded-md', 8: 'rounded-lg', 12: 'rounded-xl', 16: 'rounded-2xl', 24: 'rounded-3xl' }
    return map[tl] ?? `rounded-[${round(tl)}px]`
  }
  return `rounded-[${round(tl)}px_${round(tr)}px_${round(br)}px_${round(bl)}px]`
}

function twColorUtility(prefix: string, color: string, opacity = 1): string {
  const clean = color.trim().replace(/\s+/g, '_')
  const alpha = Math.max(0, Math.min(1, opacity))
  // Tailwind v4 opacity modifiers live outside the arbitrary value brackets.
  if (alpha < 1 && /^#[0-9a-f]{6}$/i.test(clean)) return `${prefix}-[${clean}]/${Math.round(alpha * 100)}`
  return `${prefix}-[${clean}]`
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
  const classes: string[] = []
  const deg = (Math.atan2(b, a) * 180) / Math.PI
  if (Math.abs(Math.abs(deg) - 180) < 0.05) classes.push('rotate-180')
  else if (Math.abs(deg) > 0.05) classes.push(`rotate-[${round(deg)}deg]`)
  if (a * d - b * c < -eps) classes.push('-scale-y-100')
  return classes
}

function primarySolidPaint(paints: readonly Paint[]): Paint | undefined {
  for (let i = paints.length - 1; i >= 0; i--) {
    const p = paints[i]
    if (p.visible && p.opacity > 0 && p.kind === 'solid') return p
  }
  return undefined
}

function primaryLinearGradient(paints: readonly Paint[]): Paint | undefined {
  for (let i = paints.length - 1; i >= 0; i--) {
    const p = paints[i]
    if (p.visible && p.opacity > 0 && p.kind === 'linear' && p.stops.length >= 2) return p
  }
  return undefined
}

function twFontWeight(weight: number): string {
  if (weight >= 900) return 'font-black'
  if (weight >= 800) return 'font-extrabold'
  if (weight >= 700) return 'font-bold'
  if (weight >= 600) return 'font-semibold'
  if (weight >= 500) return 'font-medium'
  if (weight >= 400) return 'font-normal'
  if (weight >= 300) return 'font-light'
  return 'font-thin'
}

function twAlignItems(align?: string): string | null {
  switch (align) {
    case 'start': return 'items-start'
    case 'center': return 'items-center'
    case 'end': return 'items-end'
    case 'stretch': return 'items-stretch'
    case 'baseline': return 'items-baseline'
    default: return null
  }
}

function twJustify(justify?: string): string | null {
  switch (justify) {
    case 'start': return 'justify-start'
    case 'center': return 'justify-center'
    case 'end': return 'justify-end'
    case 'space-between': return 'justify-between'
    case 'space-around': return 'justify-around'
    case 'space-evenly': return 'justify-evenly'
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

export function tailwindClassesForNode(
  node: DesignNode,
  positioned: boolean,
  parentMode: TailwindParentMode = null,
): string {
  const classes: string[] = []
  const layout = node.layout

  if (positioned) {
    classes.push('absolute')
    const tx = node.transform[4] ?? 0
    const ty = node.transform[5] ?? 0
    if (tx !== 0) classes.push(twSpacing('left', tx))
    if (ty !== 0) classes.push(twSpacing('top', ty))
  } else if (node.children.length > 0 && (!layout || layout.mode === 'none')) {
    classes.push('relative')
  }

  // Sizing: flex-1 follows the parent's main axis only, so a width Fill child
  // in a vertical flex-col stays w-full instead of fighting height layout.
  const sizing = node.sizing
  if (sizing?.width === 'fill') {
    classes.push('w-full')
    if (!positioned && parentMode === 'horizontal') classes.push('flex-1')
  } else if (sizing?.width === 'hug') classes.push('w-fit')
  else if (node.width > 0) classes.push(`w-[${round(node.width)}px]`)

  if (sizing?.height === 'fill') {
    classes.push('h-full')
    if (!positioned && parentMode === 'vertical') classes.push('flex-1')
  } else if (sizing?.height === 'hug') classes.push('h-fit')
  else if (node.height > 0 && node.kind !== 'text') classes.push(`h-[${round(node.height)}px]`)

  // Auto-layout Flex / Grid
  if (layout && layout.mode !== 'none') {
    if (layout.mode === 'grid') {
      classes.push('grid', `grid-cols-${Math.max(1, Math.min(12, layout.columns || 1))}`)
    } else {
      classes.push('flex', layout.mode === 'vertical' ? 'flex-col' : 'flex-row')
      if (layout.wrap) classes.push('flex-wrap')
    }
    if (layout.gap > 0) classes.push(twSpacing('gap', layout.gap))
    const [pt = 0, pr = 0, pb = 0, pl = 0] = layout.padding ?? [0, 0, 0, 0]
    if (pt === pr && pr === pb && pb === pl) {
      if (pt > 0) classes.push(twSpacing('p', pt))
    } else if (pt === pb && pl === pr) {
      if (pt > 0) classes.push(twSpacing('py', pt))
      if (pl > 0) classes.push(twSpacing('px', pl))
    } else {
      if (pt > 0) classes.push(twSpacing('pt', pt))
      if (pr > 0) classes.push(twSpacing('pr', pr))
      if (pb > 0) classes.push(twSpacing('pb', pb))
      if (pl > 0) classes.push(twSpacing('pl', pl))
    }
    const items = twAlignItems(layout.align)
    if (items) classes.push(items)
    const justify = twJustify(layout.justify)
    if (justify) classes.push(justify)
  }

  if (node.clip) classes.push('overflow-hidden')

  // Paints
  if (node.kind === 'text') {
    const solid = primarySolidPaint(node.fills)
    if (solid) classes.push(twColorUtility('text', solid.color, solid.opacity))
    const ts = node.textStyle
    classes.push(`text-[${round(node.fontSize)}px]`, twFontWeight(ts?.weight ?? 400))
    if (ts?.italic) classes.push('italic')
    if (ts && ts.lineHeight > 0) classes.push(`leading-[${round(ts.lineHeight)}]`)
    if (ts && ts.letterSpacing !== 0) classes.push(`tracking-[${round(ts.letterSpacing)}px]`)
    if (ts?.align === 'center') classes.push('text-center')
    else if (ts?.align === 'end') classes.push('text-right')
    else if (ts?.align === 'justify') classes.push('text-justify')
  } else {
    const grad = primaryLinearGradient(node.fills)
    const solid = primarySolidPaint(node.fills)
    if (grad) {
      const stops = grad.stops.map(s => `${s.color.trim().replace(/\s+/g, '_')}_${Math.round(s.offset * 100)}%`).join(',')
      classes.push(`bg-[linear-gradient(${round(grad.angle)}deg,${stops})]`)
    } else if (solid) {
      classes.push(twColorUtility('bg', solid.color, solid.opacity))
    }
  }

  // Borders
  const visibleStroke = node.strokes.find(s => s.visible && s.paint.visible && s.width > 0)
  if (visibleStroke) {
    classes.push(visibleStroke.width === 1 ? 'border' : `border-[${round(visibleStroke.width)}px]`)
    classes.push(twColorUtility('border', visibleStroke.paint.color, visibleStroke.paint.opacity))
    if (visibleStroke.dash.trim()) classes.push('border-dashed')
  }

  // Corner radii
  if (node.kind === 'ellipse') {
    classes.push('rounded-full')
  } else {
    const rClass = twRadius(node.radii, node.width, node.height)
    if (rClass) classes.push(rClass)
  }

  // Opacity & Effects (shadow, blur, glass / frosted backdrop blur)
  if (node.opacity < 1) {
    classes.push(`opacity-${Math.round(Math.max(0, Math.min(1, node.opacity)) * 100)}`)
  }
  for (const fx of node.effects) {
    if (!fx.visible) continue
    if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
      const inset = fx.kind === 'inner-shadow' ? 'inset_' : ''
      const color = fx.color.trim().replace(/\s+/g, '_')
      classes.push(
        `shadow-[${inset}${round(fx.x)}px_${round(fx.y)}px_${round(fx.radius)}px_${round(fx.spread)}px_${color}]`,
      )
    } else if ((fx.kind === 'blur' || fx.kind === 'gaussian-blur') && fx.radius > 0) {
      classes.push(`blur-[${round(fx.radius)}px]`)
    } else if ((fx.kind === 'background-blur' || fx.kind === 'glass') && fx.radius > 0) {
      classes.push(`backdrop-blur-[${round(fx.radius)}px]`)
    }
  }

  // Rotation / flip from the 2D affine matrix (including 180deg and mirrors).
  classes.push(...twTransformClasses(node.transform))

  return classes.join(' ')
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
  const maxNodes = options.maxNodes ?? 500
  const needsScope = Boolean(options.region) || Boolean(options.nodeIds?.some(id => doc.nodes[id]?.kind === 'slice'))
  const regionScope = needsScope
    ? resolveCodeExportRegionScope(doc, {
      pageId: options.pageId,
      nodeIds: options.nodeIds ? [...options.nodeIds] : undefined,
      region: options.region,
    })
    : undefined
  const page = doc.pages.find(p => p.id === (regionScope?.pageId ?? options.pageId)) ?? doc.pages[0]
  const roots = regionScope
    ? regionScope.roots
    : options.nodeIds?.length
      ? options.nodeIds.filter(id => Boolean(doc.nodes[id]))
      : (page?.children ?? [])
  const included = regionScope?.includedIds

  const classesByNode: Record<string, string> = {}
  let count = 0
  let truncated = false

  const renderNode = (id: string, depth: number, parentHasFlow: boolean, isRoot: boolean, parentMode: TailwindParentMode): string => {
    const node = doc.nodes[id]
    if (!node || !node.visible || node.mask || (included && !included.has(id))) return ''
    if (count >= maxNodes) {
      truncated = true
      return ''
    }
    count += 1
    const positioned = !isRoot && (!parentHasFlow || Boolean(node.sizing?.absolute))
    const cls = tailwindClassesForNode(node, positioned, positioned ? null : parentMode)
    classesByNode[node.id] = cls
    const tag = semanticTag(node, isRoot)
    const indent = '  '.repeat(depth)
    const labelAttr = node.name ? ` data-name="${escapeHtml(node.name)}"` : ''
    const classAttr = cls ? ` class="${escapeHtml(cls)}"` : ''

    if (node.kind === 'text') {
      return `${indent}<${tag}${labelAttr}${classAttr}>${escapeHtml(node.text)}</${tag}>`
    }

    const layoutMode = node.layout && node.layout.mode !== 'none' ? node.layout.mode : null
    const hasFlow = layoutMode !== null
    const renderedChildren = node.booleanOperation ? [] : node.children
      .filter(childId => {
        const child = doc.nodes[childId]
        return Boolean(child) && !child.mask && (!included || included.has(childId))
      })
      .map(childId => renderNode(childId, depth + 1, hasFlow, false, layoutMode))
      .filter(Boolean)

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
    ? `relative overflow-hidden w-[${round(regionScope.bounds.width)}px] h-[${round(regionScope.bounds.height)}px]${bgClass}`
    : `relative min-h-screen${bgClass}`
  const contentLines = regionScope && (regionScope.bounds.x !== 0 || regionScope.bounds.y !== 0)
    ? [`<div class="absolute left-[${round(-regionScope.bounds.x)}px] top-[${round(-regionScope.bounds.y)}px]">`, ...bodyLines, '</div>']
    : bodyLines
  const snippet = [
    '<!-- Futureox Design approximate handoff Tailwind CSS HTML (Flex/Grid semantic layout) -->',
    `<main class="${mainClass}">`,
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

export function tailwindExportZip(result: TailwindExportResult): Uint8Array {
  return zipSync({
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
  })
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
  const bytes = tailwindExportZip(result)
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
