import { inverse, multiply, networkD, polygonD, primitivePoints, worldMatrix } from './geometry'
import type { UiMode } from './interface-preference'
import type { CurveCommand, DesignDocument, DesignNode, Matrix, Paint } from './model'

export function componentChromeNode(node: DesignNode | undefined): boolean {
  return !!node && !!(node.component || node.instance || node.componentSet)
}

/** Figma draws main components, component sets, and instances with the same
 * purple canvas chrome. Sketch keeps its own selection accent. */
export function componentChromeSelection(mode: UiMode, nodes: readonly (DesignNode | undefined)[]): boolean {
  return mode === 'figma' && nodes.length > 0 && nodes.every(componentChromeNode)
}

export type AssetPreviewGradient = {
  kind: 'linear' | 'radial'
  stops: readonly { offset: number; color: string }[]
  angle: number
  spreadMethod?: Paint['spreadMethod']
  transform?: Matrix
}

export type AssetPreviewImage = {
  href?: string
  fit: Paint['fit']
}

export type AssetPreviewShape = {
  kind: 'rect' | 'ellipse' | 'path' | 'text'
  matrix: Matrix
  width: number
  height: number
  fill: string
  opacity: number
  radius: number
  stroke?: string
  strokeWidth?: number
  path?: string
  fillRule?: 'nonzero' | 'evenodd'
  text?: string
  fontSize?: number
  fontWeight?: number
  textAnchor?: 'start' | 'middle' | 'end'
  gradient?: AssetPreviewGradient
  image?: AssetPreviewImage
}

type PreviewFill = {
  fill: string
  opacity: number
  gradient?: AssetPreviewGradient
  image?: AssetPreviewImage
}

const PREVIEW_SHAPES = 32
const PREVIEW_DEPTH = 8
const PREVIEW_TEXT_LENGTH = 64

function curveCommandsPath(commands: readonly CurveCommand[]): string {
  const parts: string[] = []
  for (const command of commands) {
    if (command === 'close') {
      parts.push('Z')
      continue
    }
    if ('move' in command) parts.push(`M${command.move[0]} ${command.move[1]}`)
    else if ('line' in command) parts.push(`L${command.line[0]} ${command.line[1]}`)
    else if ('quad' in command) parts.push(`Q${command.quad[0]} ${command.quad[1]} ${command.quad[2]} ${command.quad[3]}`)
    else parts.push(`C${command.cubic.join(' ')}`)
  }
  return parts.join(' ')
}

function previewFill(node: DesignNode): PreviewFill | undefined {
  const fill = [...node.fills].reverse().find(paint => paint.visible && paint.opacity > 0)
  if (!fill) return
  const opacity = Math.max(0, Math.min(1, fill.opacity * node.opacity))
  if (fill.kind === 'solid' && fill.color) return { fill: fill.color, opacity }
  if ((fill.kind === 'linear' || fill.kind === 'radial') && fill.stops?.length) {
    const stops = [...fill.stops]
      .map(stop => ({ offset: Math.max(0, Math.min(1, stop.offset)), color: stop.color || '#888888' }))
      .sort((a, b) => a.offset - b.offset)
    return {
      fill: stops[0].color,
      opacity,
      gradient: {
        kind: fill.kind,
        stops,
        angle: fill.angle,
        ...(fill.spreadMethod ? { spreadMethod: fill.spreadMethod } : {}),
        ...(fill.transform ? { transform: [...fill.transform] as Matrix } : {}),
      },
    }
  }
  if ((fill.kind === 'angular' || fill.kind === 'diamond') && fill.stops?.length) {
    const stops = [...fill.stops]
      .map(stop => ({ offset: Math.max(0, Math.min(1, stop.offset)), color: stop.color || '#888888' }))
      .sort((a, b) => a.offset - b.offset)
    return {
      fill: stops[0].color,
      opacity,
      gradient: { kind: 'linear', stops, angle: fill.angle },
    }
  }
  if (fill.kind === 'mesh' && fill.mesh?.points.length) {
    const first = fill.mesh.points[0]
    const last = fill.mesh.points[fill.mesh.points.length - 1]
    return {
      fill: first.color || '#888888',
      opacity,
      gradient: {
        kind: 'linear',
        stops: [
          { offset: 0, color: first.color || '#888888' },
          { offset: 1, color: last.color || first.color || '#888888' },
        ],
        angle: fill.angle,
      },
    }
  }
  if (fill.kind === 'image' || fill.kind === 'pattern') {
    return {
      fill: fill.kind === 'image' ? '#9ca3af' : '#cbd5e1',
      opacity,
      image: { fit: fill.fit, ...(fill.image ? { href: fill.image } : {}) },
    }
  }
  if (fill.stops?.length) return { fill: fill.stops[0].color || '#888888', opacity }
  return
}

function previewStroke(node: DesignNode): { color: string; width: number } | undefined {
  const stroke = [...node.strokes].reverse().find(item => item.visible && item.width > 0 && item.paint.visible)
  if (!stroke) return
  const color = stroke.paint.kind === 'solid' ? stroke.paint.color : stroke.paint.stops?.[0]?.color
  if (!color) return
  return { color, width: stroke.width }
}

function previewText(node: DesignNode): string {
  const text = node.text.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > PREVIEW_TEXT_LENGTH ? `${text.slice(0, PREVIEW_TEXT_LENGTH - 1)}…` : text
}

function previewGeometry(node: DesignNode, hasFill: boolean): Pick<AssetPreviewShape, 'kind' | 'path' | 'fillRule' | 'radius'> {
  const uniformCorners = node.radii.every(radius => radius === node.radii[0])
  if (node.network) {
    return {
      kind: 'path',
      path: networkD(node.network, hasFill),
      fillRule: node.network.fillRule,
      radius: 0,
    }
  }
  if (node.vectorGeometry) {
    const commands = hasFill ? node.vectorGeometry.fill : node.vectorGeometry.stroke ?? node.vectorGeometry.fill
    return {
      kind: 'path',
      path: curveCommandsPath(commands),
      fillRule: node.vectorGeometry.fillRule,
      radius: 0,
    }
  }
  if (node.kind === 'polygon' || node.kind === 'star' || node.kind === 'line' || node.cornerStyle || node.cornerStyles || (!uniformCorners && !node.kind.startsWith('text'))) {
    return {
      kind: 'path',
      path: polygonD(primitivePoints(node), node.kind !== 'line'),
      radius: 0,
    }
  }
  if (node.kind === 'ellipse' && !node.arc) {
    return { kind: 'ellipse', radius: 0 }
  }
  if (node.kind === 'ellipse' && node.arc) {
    return { kind: 'path', path: polygonD(primitivePoints(node), true), radius: 0 }
  }
  return {
    kind: 'rect',
    radius: Math.min(node.width / 2, node.height / 2, node.radii?.[0] ?? 0),
  }
}

/** Local-space paints of a component subtree. This is a bounded miniature of
 * the authored paints, never a placeholder rectangle or an invented purple
 * stroke that a designer could mistake for the component's real appearance. */
export function componentPreviewShapes(doc: DesignDocument, rootId: string): AssetPreviewShape[] {
  const root = doc.nodes[rootId]
  if (!root) return []
  let inverseRoot: Matrix
  try { inverseRoot = inverse(worldMatrix(doc, rootId)) } catch { return [] }
  const shapes: AssetPreviewShape[] = []
  const visit = (id: string, depth: number) => {
    if (shapes.length >= PREVIEW_SHAPES || depth > PREVIEW_DEPTH) return
    const node = doc.nodes[id]
    if (!node?.visible) return
    let matrix: Matrix
    try { matrix = multiply(inverseRoot, worldMatrix(doc, id)) } catch { return }
    // Standard horizontal/vertical lines have one zero dimension but still
    // carry a visible stroke; keep them in the preview. Other kinds need both
    // dimensions to have a visible area.
    const hasPreviewExtent = node.kind === 'line'
      ? node.width >= 0 && node.height >= 0 && (node.width > 0 || node.height > 0)
      : node.width > 0 && node.height > 0
    if (!matrix.every(Number.isFinite) || !hasPreviewExtent) return
    const fill = previewFill(node)
    const stroke = previewStroke(node)
    if (node.kind === 'text') {
      const text = previewText(node)
      if (text && (fill || stroke)) {
        const fontSize = Math.max(1, node.fontSize || 12)
        shapes.push({
          kind: 'text',
          matrix,
          width: node.width,
          height: node.height,
          fill: fill?.fill ?? 'none',
          opacity: fill?.opacity ?? node.opacity,
          radius: 0,
          text,
          fontSize,
          fontWeight: node.textStyle?.weight ?? 400,
          textAnchor: node.textStyle?.align === 'center' ? 'middle' : node.textStyle?.align === 'end' ? 'end' : 'start',
          ...(stroke ? { stroke: stroke.color, strokeWidth: stroke.width } : {}),
          ...(fill?.gradient ? { gradient: fill.gradient } : {}),
        })
      }
    } else if ((fill || stroke) && node.kind !== 'group' && node.kind !== 'slice') {
      const geometry = previewGeometry(node, !!fill)
      shapes.push({
        ...geometry,
        matrix,
        width: node.width,
        height: node.height,
        fill: fill?.fill ?? 'none',
        opacity: fill?.opacity ?? node.opacity,
        ...(stroke ? { stroke: stroke.color, strokeWidth: stroke.width } : {}),
        ...(fill?.gradient ? { gradient: fill.gradient } : {}),
        ...(fill?.image ? { image: fill.image } : {}),
      })
    }
    for (const child of node.children) visit(child, depth + 1)
  }
  visit(rootId, 0)
  return shapes
}
