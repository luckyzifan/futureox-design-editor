import { memo, useId, useMemo } from 'react'
import { rebaseMatrix } from './canvas-rebase'
import { apply, boxPoints, bounds, matrixString, worldMatrix, type ParentMap } from './geometry'
import type { Bounds, DesignDocument, Point } from './model'
import {
  layoutColumns, sketchGridFor, sketchGridMap, useSketchGridDefaults, type SketchLayoutGrid, type SquareGrid,
} from './sketch-canvas-grids'

type Rect = { x: number; y: number; width: number; height: number }
type ScopeBox = { id: string; box: Rect; matrix?: string; square?: SquareGrid; layout?: SketchLayoutGrid }
type FrameScopeBox = ScopeBox & { world: Bounds }

const RegularGrid = memo(function RegularGrid({ scope, zoom, dark, phaseX = 0, phaseY = 0 }: { scope: ScopeBox; zoom: number; dark: boolean; phaseX?: number; phaseY?: number }) {
  const id = useId(), settings = scope.square
  if (!settings) return null
  const cell = settings.blockSize, major = cell * settings.thickEvery
  const strokeWidth = 1 / zoom, ink = dark ? settings.dark : settings.light
  const px = scope.matrix ? 0 : phaseX
  const py = scope.matrix ? 0 : phaseY
  return <g transform={scope.matrix} data-sketch-regular-grid={scope.id} data-block-size={cell} data-thick-every={settings.thickEvery}>
    <defs>
      <pattern id={`${id}-minor`} x={px ? -(px % cell) : undefined} y={py ? -(py % cell) : undefined} width={cell} height={cell} patternUnits="userSpaceOnUse">
        <path d={`M0 ${cell}V0H${cell}`} fill="none" stroke={ink} strokeWidth={strokeWidth} strokeOpacity={0.26} />
      </pattern>
      <pattern id={`${id}-major`} x={px ? -(px % major) : undefined} y={py ? -(py % major) : undefined} width={major} height={major} patternUnits="userSpaceOnUse">
        <path d={`M0 ${major}V0H${major}`} fill="none" stroke={ink} strokeWidth={strokeWidth * 2} strokeOpacity={0.64} />
      </pattern>
    </defs>
    {cell * zoom >= 2 && settings.thickEvery > 1 && <rect {...scope.box} fill={`url(#${id}-minor)`} />}
    {major * zoom >= 2 && <rect {...scope.box} fill={`url(#${id}-major)`} />}
  </g>
})

const LayoutGuides = memo(function LayoutGuides({ scope, zoom, dark, phaseX = 0, phaseY = 0 }: { scope: ScopeBox; zoom: number; dark: boolean; phaseX?: number; phaseY?: number }) {
  const id = useId(), layout = scope.layout
  if (!layout) return null
  const box = scope.box
  const ink = dark ? layout.dark : layout.light
  const fill = layout.style === 'fill' ? ink : 'none'
  const border = layout.style === 'outline' ? ink : 'none'
  const rowPeriod = layout.rowHeight + layout.gutterHeight
  const stroke = 1 / zoom
  const px = scope.matrix ? 0 : phaseX
  const py = scope.matrix ? 0 : phaseY
  return <g transform={scope.matrix} data-sketch-layout-grid={scope.id} data-grid-style={layout.style}
    data-layout-offset={layout.offset} data-layout-total-width={layout.totalWidth} data-outside-gutter={layout.outsideGutter}>
    <defs>
      <clipPath id={`${id}-clip`}><rect {...box} /></clipPath>
      {layout.rowsEnabled && <pattern id={`${id}-rows`} width={Math.max(1, box.width)} height={rowPeriod} x={box.x}
        y={py ? -(py % rowPeriod) : undefined} patternUnits="userSpaceOnUse">
        <rect width={Math.max(1, box.width)} height={layout.rowHeight}
          fill={fill} fillOpacity={0.14} stroke={border} strokeOpacity={0.52} strokeWidth={stroke} />
        {layout.horizontalLines && <path d={`M0 0H${box.width}M0 ${layout.rowHeight}H${box.width}`}
          stroke={ink} strokeWidth={stroke} strokeOpacity={0.62} />}
      </pattern>}
    </defs>
    <g clipPath={`url(#${id}-clip)`}>
      {layout.columnsEnabled && layoutColumns(layout).map(({ x, width }, i) =>
        <rect key={i} data-sketch-layout-column={i + 1} x={x - px} y={box.y} width={width} height={box.height}
          fill={fill} fillOpacity={0.14} stroke={border} strokeOpacity={0.52} strokeWidth={stroke} />)}
      {layout.rowsEnabled && rowPeriod * zoom >= 2 && <rect {...box} data-sketch-layout-rows fill={`url(#${id}-rows)`} />}
    </g>
  </g>
})

function belongsToPage(doc: DesignDocument, parents: ParentMap, id: string, pageId: string) {
  let at = parents.get(id)
  while (at && doc.nodes[at]) {
    const ancestor = doc.nodes[at]
    // A section keeps its member frames as Sketch top-level display scopes.
    if (ancestor.kind !== 'section' || !ancestor.visible) return false
    at = parents.get(at)
  }
  return at === pageId
}

export function SketchCanvasGuides({ doc, pageId, parents, viewport, zoom, dark, squareVisible, layoutVisible, useDefaultLayout, origin }: {
  doc: DesignDocument; pageId: string; parents: ParentMap; viewport: Bounds; zoom: number; dark: boolean;
  squareVisible: boolean; layoutVisible: boolean; useDefaultLayout: boolean; origin?: Point;
}) {
  const id = useId(), defaults = useSketchGridDefaults()
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const map = sketchGridMap(doc)
  const configured = useMemo(() => {
    const frames: FrameScopeBox[] = []
    if (map) for (const frameId of Object.keys(map)) {
      const node = doc.nodes[frameId]
      if (node?.kind !== 'frame' || !node.visible || !belongsToPage(doc, parents, frameId, pageId)) continue
      const config = sketchGridFor(map, frameId)
      const square = squareVisible ? config.square : undefined
      const layout = layoutVisible ? config.layout : undefined
      if (!square && !layout) continue
      const matrix = worldMatrix(doc, frameId, parents)
      const box = { x: 0, y: 0, width: node.width, height: node.height }
      const world = bounds(boxPoints(box).map(point => apply(matrix, point)))
      frames.push({ id: frameId, matrix: matrixString(rebaseMatrix(matrix, ox, oy)), box, square, layout, world })
    }
    return frames
  }, [doc, map, pageId, parents, squareVisible, layoutVisible, ox, oy])
  if (zoom <= 0 || viewport.width <= 0 || viewport.height <= 0 || (!squareVisible && !layoutVisible)) return null
  const stored = sketchGridFor(map, pageId)
  const frames = configured.filter(({ world }) =>
    world.x <= viewport.x + viewport.width && world.y <= viewport.y + viewport.height &&
    world.x + world.width >= viewport.x && world.y + world.height >= viewport.y)
  const rebasedViewport = ox || oy ? { x: viewport.x - ox, y: viewport.y - oy, width: viewport.width, height: viewport.height } : viewport
  const page: ScopeBox = {
    id: pageId, box: rebasedViewport,
    square: squareVisible ? stored.square ?? defaults.square : undefined,
    layout: layoutVisible ? stored.layout ?? (useDefaultLayout && !configured.some(scope => scope.layout) ? defaults.layout : undefined) : undefined,
  }
  if (!page.square && !page.layout && !frames.length) return null
  const squareFrames = frames.filter(scope => scope.square)
  const layoutFrames = frames.filter(scope => scope.layout)
  const mask = (name: string, frames: ScopeBox[]) => <mask id={`${id}-${name}`} maskUnits="userSpaceOnUse"
    maskContentUnits="userSpaceOnUse" {...rebasedViewport}>
    <rect {...rebasedViewport} fill="white" />
    {frames.map(scope => <rect key={scope.id} {...scope.box} transform={scope.matrix} fill="black" />)}
  </mask>
  return <g aria-hidden="true" pointerEvents="none" data-testid="sketch-canvas-guides">
    {(squareFrames.length > 0 || layoutFrames.length > 0) && <defs>
      {squareFrames.length > 0 && mask('square', squareFrames)}
      {layoutFrames.length > 0 && mask('layout', layoutFrames)}
    </defs>}
    {page.square && <g mask={squareFrames.length ? `url(#${id}-square)` : undefined}><RegularGrid scope={page} zoom={zoom} dark={dark} phaseX={ox} phaseY={oy} /></g>}
    {page.layout && <g mask={layoutFrames.length ? `url(#${id}-layout)` : undefined}><LayoutGuides scope={page} zoom={zoom} dark={dark} phaseX={ox} phaseY={oy} /></g>}
    {frames.map(scope => <g key={scope.id}>
      {scope.square && <RegularGrid scope={scope} zoom={zoom} dark={dark} />}
      {scope.layout && <LayoutGuides scope={scope} zoom={zoom} dark={dark} />}
    </g>)}
  </g>
}
