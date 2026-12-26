import { useId, useMemo, type ReactNode } from 'react'
import { curveCommandsPath } from './component-chrome'
import { documentFromTemplate } from './figma-templates'
import { apply, bounds, boxPoints, intersectBounds, matrixString, multiply, networkD, primitivePoints, shapeD, unionBounds } from './geometry'
import { identity, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Paint } from './model'

type PreviewBox = { matrix: Matrix; width: number; height: number; rx: number }

export type TemplatePreviewRect = PreviewBox & {
  key: string
  kind: 'rect' | 'text' | 'ellipse' | 'line' | 'polygon' | 'path'
  x: number
  y: number
  fill?: string
  fillOpacity?: number
  fillRule?: 'evenodd' | 'nonzero'
  stroke?: string
  strokeWidth?: number
  strokeOpacity?: number
  text?: string
  fontSize?: number
  lineHeight?: number
  points?: string
  path?: string
  strokePath?: string
}

// Preserve group compositing and nested clip scopes. All geometry, including
// clip paths, is expressed in the same transformed thumbnail coordinates.
type PreviewLayer = {
  key: string
  opacity: number
  shape?: TemplatePreviewRect
  clip?: PreviewBox
  children: PreviewLayer[]
}

export type TemplatePreviewGeometry = {
  width: number
  height: number
  shapes: TemplatePreviewRect[]
  layers: PreviewLayer[]
  roots: number
}

const MAX_PREVIEW_SHAPES = 180
const MAX_PREVIEW_DEPTH = 12
const emptyPreview = (roots = 0): TemplatePreviewGeometry => ({ width: 160, height: 120, shapes: [], layers: [], roots })

function paintValue(paint: Paint | undefined): string | undefined {
  if (!paint?.visible) return undefined
  return paint.kind === 'solid' ? paint.color : paint.stops.find(item => item.color)?.color
}

function previewShape(node: DesignNode, box: PreviewBox, root: boolean): TemplatePreviewRect | undefined {
  if (node.kind === 'group' || node.kind === 'slice') return
  const paint = node.fills.find(item => item.visible)
  const stroke = node.strokes.find(item => item.visible && item.paint.visible)
  const frame = root && (node.kind === 'frame' || node.kind === 'section')
  const shape: TemplatePreviewRect = {
    ...box, key: node.id, kind: 'rect', x: box.matrix[4], y: box.matrix[5],
    fill: paintValue(paint) ?? (node.kind === 'text' ? '#334155' : frame ? '#ffffff' : undefined),
    fillOpacity: paint?.opacity,
    stroke: paintValue(stroke?.paint) ?? (frame ? '#cbd5e1' : undefined),
    strokeOpacity: stroke?.paint.opacity,
    strokeWidth: stroke?.width ?? (frame ? 1.5 : undefined),
  }
  if (!shape.fill && !shape.stroke) return
  if (node.kind === 'text') {
    if (!node.text.trim()) return
    shape.kind = 'text'
    shape.text = node.text.slice(0, 1024).split(/\r\n?|\n/, 16).map(line => line.slice(0, 80)).join('\n')
    shape.fontSize = node.fontSize
    shape.lineHeight = node.textStyle?.lineHeightPixels ?? node.fontSize * (node.textStyle?.lineHeight || 1.35)
  } else if (node.vectorGeometry || node.network) {
    const geometry = node.vectorGeometry
    shape.kind = 'path'
    shape.fillRule = geometry?.fillRule ?? node.network?.fillRule
    if (geometry) {
      shape.path = curveCommandsPath(geometry.fill)
      if (geometry.stroke) shape.strokePath = curveCommandsPath(geometry.stroke)
    } else if (node.network) {
      if (shape.fill) shape.path = networkD(node.network, true)
      if (shape.stroke) shape.strokePath = networkD(node.network)
    }
  } else if (node.kind === 'ellipse' && node.arc) {
    shape.kind = 'path'
    shape.path = shapeD(node)
    shape.fillRule = 'evenodd'
  } else if (node.kind === 'star' || node.kind === 'polygon') {
    shape.kind = 'polygon'
    shape.points = primitivePoints(node).map(p => p.x + ',' + p.y).join(' ')
  } else if (node.kind === 'ellipse' || node.kind === 'line') {
    shape.kind = node.kind
  } else if (node.kind === 'vector') {
    return
  }
  return shape
}

function previewDocument(doc: DesignDocument): TemplatePreviewGeometry {
  const rootIds = doc.pages[0]?.children ?? []
  const shapes: TemplatePreviewRect[] = []
  const boxes: Bounds[] = []
  const visited = new Set<string>()
  const walk = (ids: string[], parent: Matrix, depth: number, clip?: Bounds): PreviewLayer[] => {
    const layers: PreviewLayer[] = []
    for (const id of ids) {
      if (shapes.length >= MAX_PREVIEW_SHAPES) break
      const node = doc.nodes[id]
      if (!node?.visible || node.opacity <= 0 || visited.has(id)) continue
      visited.add(id)
      const { width, height } = node
      const matrix = multiply(parent, node.transform)
      const world = bounds(boxPoints({ x: 0, y: 0, width, height }).map(p => apply(matrix, p)))
      const visible = clip ? intersectBounds(world, clip) : world
      if (!visible && node.clip) continue
      const box = { width, height, matrix, rx: Math.min(node.radii[0], width / 2, height / 2) }
      const shape = visible ? previewShape(node, box, depth === 0) : undefined
      if (shape && visible) {
        boxes.push(visible)
        shapes.push(shape)
      }
      const children = depth < MAX_PREVIEW_DEPTH
        ? walk(node.children, matrix, depth + 1, node.clip ? visible ?? undefined : clip) : []
      if (shape || children.length) {
        layers.push({ key: id, opacity: node.opacity, shape, children, clip: node.clip && children.length ? box : undefined })
      }
    }
    return layers
  }
  const layers = walk(rootIds, identity(), 0)
  const area = unionBounds(boxes)
  if (!shapes.length || !Object.values(area).every(Number.isFinite)) return emptyPreview(rootIds.length)
  const padX = Math.max(4, area.width * 0.02)
  const padY = Math.max(4, area.height * 0.02)
  const shift = (box: PreviewBox): Matrix => {
    const [a,b,c,d,x,y] = box.matrix
    return [a,b,c,d,x - area.x + padX,y - area.y + padY]
  }
  const align = (layer: PreviewLayer) => {
    if (layer.clip) layer.clip.matrix = shift(layer.clip)
    if (layer.shape) {
      const shape = layer.shape
      shape.matrix = shift(shape)
      shape.x = shape.matrix[4]
      shape.y = shape.matrix[5]
    }
    layer.children.forEach(align)
  }
  layers.forEach(align)
  return { width: area.width + padX * 2, height: area.height + padY * 2, shapes, layers, roots: rootIds.length }
}

/** Corrupt local templates fail closed to an empty, non-throwing preview. */
export function buildTemplatePreview(id: string, locale: 'zh-CN' | 'en' = 'zh-CN'): TemplatePreviewGeometry {
  try {
    return previewDocument(documentFromTemplate(id, locale))
  } catch {
    return emptyPreview()
  }
}

function previewElement(shape: TemplatePreviewRect, opacity?: number) {
  const { width, height, rx, fillOpacity, strokeWidth, strokeOpacity } = shape
  const attrs = { transform: matrixString(shape.matrix), opacity, fill: shape.fill ?? 'none', fillOpacity,
    stroke: shape.stroke ?? 'none', strokeWidth, strokeOpacity }
  switch (shape.kind) {
    case 'text':
      return <text {...attrs} fontSize={shape.fontSize} fontFamily="sans-serif" dominantBaseline="hanging">
        {shape.text?.split('\n').map((line, i) => <tspan key={i} x={0} y={i * (shape.lineHeight ?? 0)}>{line}</tspan>)}
      </text>
    case 'line': return <line {...attrs} x2={width} y2={height} />
    case 'ellipse': return <ellipse {...attrs} cx={width/2} cy={height/2} rx={width/2} ry={height/2} />
    case 'polygon': return <polygon {...attrs} points={shape.points} />
    case 'path':
      if (shape.strokePath === undefined) return <path {...attrs} fillRule={shape.fillRule} d={shape.path} />
      return <g opacity={opacity}>
        {shape.path && <path {...attrs} opacity={undefined} stroke="none" fillRule={shape.fillRule} d={shape.path} />}
        {shape.stroke && <path {...attrs} opacity={undefined} fill="none" d={shape.strokePath} />}
      </g>
    case 'rect': return <rect {...attrs} width={width} height={height} rx={rx} />
  }
}

export function TemplatePreview({ id, locale }: { id: string; locale: 'zh-CN' | 'en' }) {
  const preview = useMemo(() => buildTemplatePreview(id, locale), [id, locale])
  const prefix = useId()
  let index = 0
  const renderLayer = ({key, shape, clip, children, opacity}: PreviewLayer): ReactNode => {
    const clipId = prefix + '-clip-' + index++
    const nested = children.map(renderLayer)
    return <g key={key} opacity={nested.length ? opacity : undefined}>
      {shape && previewElement(shape, nested.length ? undefined : opacity)}
      {clip ? <>
        <defs><clipPath id={clipId}>
          <rect transform={matrixString(clip.matrix)} width={clip.width} height={clip.height} rx={clip.rx} />
        </clipPath></defs>
        <g clipPath={'url(#' + clipId + ')'}>{nested}</g>
      </> : nested}
    </g>
  }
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
    {preview.layers.map(renderLayer)}
  </svg>
}
