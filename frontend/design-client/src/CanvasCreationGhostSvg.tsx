import type { DesignNode, Matrix, StrokeMarker } from './model'
import { largeCameraRebase, rebaseMatrix } from './canvas-rebase'
import { selectionStroke } from './selection-blue'
import { matrixString, shapeD } from './geometry'
import { creationVisiblePaint } from './shape-creation'

const CREATION_MARKER_VIEWBOX = '-4 -4 6 8'

function markerGlyph(marker: StrokeMarker, color: string) {
  switch (marker) {
    case 'arrow':
      return <path d="M -3 -3 L 0 0 L -3 3" fill="none" stroke={color} strokeWidth={1} strokeLinecap="butt" strokeLinejoin="miter" />
    case 'triangle':
      return <path d="M 0 0 L -3 1.732 L -3 -1.732 Z" fill={color} />
    case 'reversed-triangle':
      return <path d="M -3 0 L 0 -1.732 L 0 1.732 Z" fill={color} />
    case 'circle':
      return <circle cx={0} cy={0} r={1.5} fill={color} />
    case 'open-circle':
      return <circle cx={0} cy={0} r={1.125} fill="none" stroke={color} strokeWidth={0.75} />
    case 'diamond':
      return <path d="M 0 1.5 L -1.5 0 L 0 -1.5 L 1.5 0 Z" fill={color} />
    case 'square':
      return <rect x={-1.5} y={-1.5} width={3} height={3} fill={color} />
    case 'open-square':
      return <rect x={-1.125} y={-1.125} width={2.25} height={2.25} fill="none" stroke={color} strokeWidth={0.75} />
    case 'bar':
      return <path d="M 0 -1.5 L 0 1.5" fill="none" stroke={color} strokeWidth={1} />
    default:
      return null
  }
}

function visibleStroke(node: DesignNode) {
  return node.strokes.find(s => s.visible && s.paint.visible && s.paint.kind === 'solid' && s.paint.color)
}

function CreationLineGhost({ node, color }: { node: DesignNode; color: string }) {
  const vertices = node.network?.vertices
  if (!vertices || vertices.length !== 2) return null
  const primaryStroke = visibleStroke(node)
  if (!primaryStroke) return null
  const startMarker = primaryStroke?.startMarker && primaryStroke.startMarker !== 'none' ? primaryStroke.startMarker : undefined
  const endMarker = primaryStroke?.endMarker && primaryStroke.endMarker !== 'none' ? primaryStroke.endMarker : undefined
  const startId = startMarker ? `fx-creation-start-${startMarker}` : undefined
  const endId = endMarker ? `fx-creation-end-${endMarker}` : undefined
  return (
    <>
      {(startMarker || endMarker) && (
        <defs>
          {startMarker && startId && (
            <marker
              id={startId}
              data-testid="creation-line-start-marker"
              data-marker={startMarker}
              viewBox={CREATION_MARKER_VIEWBOX}
              markerWidth={6}
              markerHeight={8}
              refX={0}
              refY={0}
              orient="auto-start-reverse"
              markerUnits="strokeWidth"
              overflow="visible"
            >
              <g opacity={primaryStroke.paint.opacity}>{markerGlyph(startMarker, color)}</g>
            </marker>
          )}
          {endMarker && endId && (
            <marker
              id={endId}
              data-testid="creation-line-end-marker"
              data-marker={endMarker}
              viewBox={CREATION_MARKER_VIEWBOX}
              markerWidth={6}
              markerHeight={8}
              refX={0}
              refY={0}
              orient="auto-start-reverse"
              markerUnits="strokeWidth"
              overflow="visible"
            >
              <g opacity={primaryStroke.paint.opacity}>{markerGlyph(endMarker, color)}</g>
            </marker>
          )}
        </defs>
      )}
      <line
        x1={vertices[0].x}
        y1={vertices[0].y}
        x2={vertices[1].x}
        y2={vertices[1].y}
        stroke={color}
        strokeWidth={primaryStroke.width}
        strokeOpacity={primaryStroke.paint.opacity}
        strokeLinecap={primaryStroke.cap}
        strokeDasharray={primaryStroke.dash || undefined}
        strokeDashoffset={primaryStroke.dashOffset}
        markerStart={startId ? `url(#${startId})` : undefined}
        markerEnd={endId ? `url(#${endId})` : undefined}
      />
    </>
  )
}

export function CanvasCreationGhostSvg({
  creationGhost,
  creationGhostTransform,
  creationPolygonPoints,
  displayView,
  zoom,
  panMarker,
  uiMode,
}: {
  creationGhost: DesignNode
  creationGhostTransform: Matrix
  creationPolygonPoints: string | null
  displayView: { x: number; y: number }
  zoom: number
  panMarker: string | undefined
  uiMode: 'figma' | 'sketch'
}) {
  const fill = creationVisiblePaint(creationGhost)
  const paint = creationGhost.fills.find(p => p.visible && p.kind === 'solid' && p.color)
  const stroke = visibleStroke(creationGhost)
  // Figma's polygon and star previews show only authored strokes (#1185).
  const outline = !creationPolygonPoints || uiMode === 'sketch'
  const appearance = {
    fill, fillOpacity: paint?.opacity,
    stroke: stroke?.paint.color ?? (outline ? selectionStroke(uiMode) : undefined),
    strokeWidth: stroke?.width ?? (outline ? 1 / zoom : undefined),
    strokeOpacity: stroke?.paint.opacity,
    strokeDasharray: stroke?.dash || undefined,
    strokeDashoffset: stroke?.dashOffset,
    strokeLinejoin: stroke?.join,
  }
  const { ox, oy, viewX, viewY } = largeCameraRebase({ x: displayView.x, y: displayView.y, zoom })
  return (
    <g
      data-canvas-camera-pan={panMarker}
      data-canvas-pan-ox={ox || undefined}
      data-canvas-pan-oy={oy || undefined}
      transform={`translate(${viewX} ${viewY}) scale(${zoom})`}
      pointerEvents="none"
    >
      <g data-testid="creation-fill" data-fill={fill} opacity={creationGhost.opacity} transform={matrixString(rebaseMatrix(creationGhostTransform, ox, oy))}>
        {creationGhost.kind === 'ellipse' ? (
          <ellipse
            cx={creationGhost.width / 2}
            cy={creationGhost.height / 2}
            rx={Math.max(creationGhost.width, 0.01) / 2}
            ry={Math.max(creationGhost.height, 0.01) / 2}
            {...appearance}
          />
        ) : creationGhost.kind === 'line' && creationGhost.network?.vertices.length === 2 ? (
          <CreationLineGhost node={creationGhost} color={fill} />
        ) : creationPolygonPoints ? (
          <polygon points={creationPolygonPoints} {...appearance} />
        ) : creationGhost.radii.some(radius => radius !== creationGhost.radii[0]) ? (
          <path d={shapeD(creationGhost)} {...appearance} />
        ) : (
          <rect
            width={creationGhost.width}
            height={creationGhost.height}
            rx={creationGhost.radii?.[0] || 0}
            {...appearance}
          />
        )}
      </g>
    </g>
  )
}
