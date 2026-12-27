import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bounds, DesignDocument, DesignNode, Point } from './model'
import type { View } from './engine'
import { scene, SpatialIndex, type SceneEntry } from './geometry'
import { kernelSpatialDocument, kernelStrokePaths, kernelSvgPaths } from './kernel/picking'
import { useSketchAppearance } from './sketch-appearance'

export type OutlinePalette = {
  background: string
  layer: string
  hidden: string
  selected: string
  component: string
}

/** Screen-only outline chrome. Light keeps the historical paper palette;
 * dark follows the dark canvas surface while keeping selection and component
 * accents luminous enough to read over it. */
export function outlinePalette(dark: boolean): OutlinePalette {
  return dark ? {
    background: '#1e1e1f',
    layer: '#e8e8ea',
    hidden: '#8b8b93',
    selected: '#5bb8ff',
    component: '#c69cff',
  } : {
    background: '#ffffff',
    layer: '#252525',
    hidden: '#b7b7b7',
    selected: '#0d99ff',
    component: '#9747ff',
  }
}

export type OutlineScene = {
  document: DesignDocument
  index: SpatialIndex
  objectBounds: boolean
}

export function createOutlineScene(document: DesignDocument, page: string, hidden: boolean, objectBounds: boolean): OutlineScene {
  // Use the same 3D/spatial projection as canvas picking and selection chrome
  // so projected layer outlines and selection boxes share one pose.
  const view = kernelSpatialDocument(document)
  return { document: view, index: new SpatialIndex(scene(view, page, undefined, hidden)), objectBounds }
}

type OutlinePaths = { paths: Path2D; bounds: Path2D; fonts: DesignDocument['fonts'] }
const pathsByNode = new WeakMap<DesignNode, OutlinePaths>()

function pathsFor(document: DesignDocument, node: DesignNode): OutlinePaths {
  const cached = pathsByNode.get(node)
  if (cached && cached.fonts === document.fonts) return cached
  const paths = new Path2D(), bounds = new Path2D()
  bounds.rect(0, 0, node.width, node.height)
  if (node.kind !== 'group') {
    // Image and effect payloads do not define the local shape. Keep those bytes
    // out of the geometry call, especially on source bitmap layers.
    const geometry = { ...node, effects: [], fills: [] }
    const svg = kernelSvgPaths(geometry)
    if (svg?.fill || svg?.stroke) paths.addPath(new Path2D(svg.fill || svg.stroke))
    else if (node.kind === 'frame' || node.kind === 'section' || node.kind === 'slice') paths.addPath(bounds)
    if (node.kind !== 'text' && node.strokes.some(stroke => stroke.visible && stroke.width > 0)) {
      // The kernel computes aligned strokes, dashes and caps with the same
      // geometry as the outline-stroke operation.
      for (const contour of kernelStrokePaths(geometry)) if (contour) paths.addPath(new Path2D(contour))
    }
  }
  const result = { paths, bounds, fonts: document.fonts }
  pathsByNode.set(node, result)
  return result
}

function screenPath(source: OutlineScene, entry: SceneEntry, view: View): Path2D {
  const node = source.document.nodes[entry.id]
  if (!node) return new Path2D()
  const geometry = pathsFor(source.document, node)
  const [a, b, c, d, x, y] = entry.matrix, z = view.zoom
  const matrix = new DOMMatrix([a * z, b * z, c * z, d * z, x * z + view.x, y * z + view.y])
  const path = new Path2D()
  path.addPath(geometry.paths, matrix)
  if (source.objectBounds) path.addPath(geometry.bounds, matrix)
  return path
}

let hitContext: CanvasRenderingContext2D | null | undefined
export function outlineHits(source: OutlineScene, point: Point, zoom: number): SceneEntry[] {
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return []
  hitContext ??= document.createElement('canvas').getContext('2d')
  const context = hitContext
  if (!context) return []
  context.lineWidth = 8
  const r = 4 / zoom
  if (!Number.isFinite(r)) return []
  const view = { x: -point.x * zoom, y: -point.y * zoom, zoom }
  return source.index.query({ x: point.x - r, y: point.y - r, width: r * 2, height: r * 2 })
    .reverse().filter(entry => !!source.document.nodes[entry.id] && context.isPointInStroke(screenPath(source, entry, view), 0, 0))
}

function currentDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1
  return Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1
}

export const CanvasOutlines = memo(function CanvasOutlines({ source, view, size, selected }: {
  source: OutlineScene
  view: View
  size: Pick<Bounds, 'width' | 'height'>
  selected: ReadonlySet<string>
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { dark } = useSketchAppearance()
  const [dpr, setDpr] = useState(currentDevicePixelRatio)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    let media: MediaQueryList | null = null
    const onChange = () => {
      const next = currentDevicePixelRatio()
      setDpr(prev => (prev === next ? prev : next))
    }
    try {
      media = window.matchMedia(`(resolution: ${dpr}dppx)`)
      media.addEventListener?.('change', onChange)
    } catch (error) {
      void error
    }
    return () => { media?.removeEventListener?.('change', onChange) }
  }, [dpr])
  useLayoutEffect(() => {
    const canvas = ref.current, context = canvas?.getContext('2d', { alpha: false })
    if (!canvas || !context || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) return
    const ratio = currentDevicePixelRatio()
    const width = Math.ceil(size.width * ratio), height = Math.ceil(size.height * ratio)
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    // Screen-space paths keep lines one CSS pixel wide, across zoom and skew.
    const palette = outlinePalette(dark)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.fillStyle = palette.background
    context.fillRect(0, 0, size.width, size.height)
    context.lineWidth = 1
    const { x, y, zoom } = view
    if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
      canvas.dataset.outlineCount = '0'
      return
    }
    const entries = source.index.query({ x: -x / zoom, y: -y / zoom, width: size.width / zoom, height: size.height / zoom })
    let count = 0
    for (const entry of entries) {
      const node = source.document.nodes[entry.id]
      if (!node) continue
      count++
      const highlighted = selected.has(entry.id) || entry.ancestors.some(id => selected.has(id))
      context.strokeStyle = entry.hidden ? palette.hidden :
        node.instance || node.component || node.componentSet || node.instanceOrigin ? palette.component : highlighted ? palette.selected : palette.layer
      context.stroke(screenPath(source, entry, view))
    }
    canvas.dataset.outlineCount = String(count)
  }, [source, view.x, view.y, view.zoom, size.width, size.height, selected, dark, dpr])

  return <canvas ref={ref} className="canvas-outlines" data-testid="canvas-outlines" aria-hidden="true" />
})
