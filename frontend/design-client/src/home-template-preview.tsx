import { useMemo } from 'react'
import { documentFromTemplate } from './figma-templates'
import type { DesignDocument, DesignNode, Paint } from './model'

/** A bounded vector thumbnail derived from the real template document tree.
 * Local starter frames keep their true aspect ratio; UI-kit, wireframe and
 * custom templates expose their authored fills, strokes and text as SVG. */
export type TemplatePreviewRect = {
  key: string
  kind: 'rect' | 'text'
  x: number
  y: number
  width: number
  height: number
  rx: number
  fill?: string
  stroke?: string
  strokeWidth?: number
  text?: string
  fontSize?: number
}

export type TemplatePreviewGeometry = {
  width: number
  height: number
  shapes: TemplatePreviewRect[]
  roots: number
}

const MAX_PREVIEW_SHAPES = 180
const MAX_PREVIEW_DEPTH = 12
const FALLBACK_WIDTH = 160
const FALLBACK_HEIGHT = 120

function paintValue(paint: Paint | undefined): string | undefined {
  if (!paint || !paint.visible) return undefined
  if (paint.kind === 'solid') return paint.color
  const stop = paint.stops.find(item => item.color) ?? paint.stops[0]
  return stop?.color
}

function fillOf(node: DesignNode): string | undefined {
  return paintValue(node.fills.find(paint => paint.visible))
}

function strokeOf(node: DesignNode): { color: string; width: number } | undefined {
  const stroke = node.strokes.find(item => item.visible)
  if (!stroke) return undefined
  const color = paintValue(stroke.paint)
  if (!color) return undefined
  return { color, width: Number.isFinite(stroke.width) ? stroke.width : 1 }
}

function safeNumber(value: number, fallback: number) {
  return Number.isFinite(value) ? value : fallback
}

/** Build a deterministic thumbnail model from the resolved template document.
 * Corrupt custom templates fail closed to an empty, non-throwing preview. */
export function buildTemplatePreview(id: string, locale: 'zh-CN' | 'en' = 'zh-CN'): TemplatePreviewGeometry {
  let document: DesignDocument | undefined
  try {
    document = documentFromTemplate(id, locale)
  } catch {
    return { width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT, shapes: [], roots: 0 }
  }
  const page = document.pages[0]
  const rootIds = page?.children ?? []
  const shapes: TemplatePreviewRect[] = []
  const active = new Set<string>()
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let roots = 0

  const include = (x: number, y: number, width: number, height: number) => {
    if (![x, y, width, height].every(Number.isFinite)) return
    if (width <= 0 || height <= 0) return
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x + width)
    maxY = Math.max(maxY, y + height)
  }

  const walk = (nodeId: string, parentX: number, parentY: number, depth: number, isRoot: boolean) => {
    if (shapes.length >= MAX_PREVIEW_SHAPES || depth > MAX_PREVIEW_DEPTH || active.has(nodeId)) return
    const node = document?.nodes[nodeId]
    if (!node || !node.visible) return
    active.add(nodeId)
    const x = parentX + safeNumber(node.transform[4], 0)
    const y = parentY + safeNumber(node.transform[5], 0)
    const width = safeNumber(node.width, 0)
    const height = safeNumber(node.height, 0)
    const stroke = strokeOf(node)
    const fill = fillOf(node)
    if (node.kind === 'text') {
      const text = node.text.trim().split('\n')[0]?.slice(0, 80) ?? ''
      if (text && width > 0 && height > 0) {
        include(x, y, width, height)
        shapes.push({
          key: `${nodeId}:text`, kind: 'text', x, y, width, height, rx: 0,
          fill: fill ?? '#334155',
          text,
          fontSize: Math.max(4, Math.min(safeNumber(node.fontSize, 14), Math.max(height, 4))),
        })
      }
    } else if (width > 0 && height > 0) {
      const visibleShape = node.kind !== 'group' && node.kind !== 'slice'
      const resolvedFill = visibleShape ? fill ?? (isRoot ? '#ffffff' : undefined) : undefined
      const resolvedStroke = visibleShape && (stroke || isRoot)
        ? { color: stroke?.color ?? '#cbd5e1', width: stroke?.width ?? (isRoot ? 1.5 : 1) }
        : undefined
      if (visibleShape && (resolvedFill || resolvedStroke)) {
        include(x, y, width, height)
        const radius = Math.max(0, safeNumber(node.radii?.[0] ?? 0, 0))
        shapes.push({
          key: nodeId, kind: 'rect', x, y, width, height,
          rx: Math.min(radius, width / 2, height / 2),
          fill: resolvedFill,
          stroke: resolvedStroke?.color,
          strokeWidth: resolvedStroke?.width,
        })
      }
    }
    if (depth < MAX_PREVIEW_DEPTH) {
      for (const childId of node.children) walk(childId, x, y, depth + 1, false)
    }
    active.delete(nodeId)
  }

  for (const rootId of rootIds) {
    roots += 1
    walk(rootId, 0, 0, 0, true)
  }
  if (!shapes.length || !Number.isFinite(minX) || !Number.isFinite(minY) || maxX <= minX || maxY <= minY) {
    return { width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT, shapes: [], roots }
  }
  const padX = Math.max(4, (maxX - minX) * 0.02)
  const padY = Math.max(4, (maxY - minY) * 0.02)
  const dx = minX - padX
  const dy = minY - padY
  const shifted = shapes.map(shape => ({ ...shape, x: shape.x - dx, y: shape.y - dy }))
  return { width: maxX - minX + padX * 2, height: maxY - minY + padY * 2, shapes: shifted, roots }
}

export function TemplatePreview({ id, locale }: { id: string; locale: 'zh-CN' | 'en' }) {
  const preview = useMemo(() => buildTemplatePreview(id, locale), [id, locale])
  return <svg
    className="local-home-template-preview"
    viewBox={`0 0 ${preview.width} ${preview.height}`}
    preserveAspectRatio="xMidYMid meet"
    aria-hidden="true"
    focusable="false"
    data-template-preview={id}
    data-preview-roots={preview.roots}
    data-preview-shapes={preview.shapes.length}
    data-preview-aspect={(preview.width / preview.height).toFixed(3)}
  >
    {preview.shapes.map(shape => shape.kind === 'text'
      ? <text key={shape.key} x={shape.x} y={shape.y} fill={shape.fill} fontSize={shape.fontSize} fontFamily="sans-serif" dominantBaseline="hanging">{shape.text}</text>
      : <rect key={shape.key} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.rx} fill={shape.fill ?? 'none'} stroke={shape.stroke ?? 'none'} strokeWidth={shape.strokeWidth ?? 0} />)}
  </svg>
}
