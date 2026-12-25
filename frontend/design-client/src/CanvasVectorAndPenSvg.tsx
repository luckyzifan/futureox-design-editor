import React, { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react'
import { screenToWorld, type CanvasCamera } from './canvas-camera'
import { SPACING_RED } from './canvas-measurements'
import { hitPrototypeHead, jumpToNode, prototypeArrowPoints, type prototypeLinks } from './canvas-navigation'
import { sketchNavigationIndex, sketchPrimaryInteraction } from './sketch-prototype-actions'
import { isSketchAutoLink, nextSketchFrame } from './sketch-auto-link'
import type { SmartGuideSegment, SmartSnapResult, SnapDistanceLine } from './canvas-smart-guides'
import type { Drag, Pen } from './canvas-types'
import type { ResizeDimensionMatch } from './canvas-view'
import {
  MoveDistanceGuides,
  MoveGapGuides,
  ResizeDimensionGuides,
  SelectionChromeChip,
  SelectionResizeHandle,
} from './CanvasChromePrimitives'
import { safeInverseMatrix } from './canvas-sketch-pen-resume'
import { editablePointNetwork } from './editable-network'
import { embeddedRasterUri } from './raster-assets'
import { useInterfacePreferences } from './interface-preference'
import type { Editor, EditorState } from './engine'
import { apply, boxPoints, cubicAt, edgeD, matrixString, networkD, type vertexIndex, worldMatrix } from './geometry'
import { commitImageCropEdit, finishImageCropEdit, previewImageCrop } from './image-editing'
import { ALIGNMENT_GUIDE, crispOutlinePath, crispSegmentPath } from './kernel/gpu/canvas-overlay'
import { identity, type Bounds, type CurveMode, type DesignNode, type Matrix, type Network, type Paint, type Point } from './model'
import {
  anchorModeLabels,
  constrainToAngles,
  explicitCurveMode,
  PEN_BLUE,
  penCurvePath,
  toggleAnchorSmoothing,
} from './pen-geometry'
import { commitPendingEdits } from './pending-edits'
import {
  MARQUEE_FILL,
  SELECTION_BLUE,
  SELECTION_MEMBER_STROKE_PX,
  SELECTION_UNION_STROKE_PX,
  SIZE_PILL_TEXT,
} from './selection-blue'
import type { selectionHandles } from './selection-handles'
import { insertSketchSegmentMidpoint } from './sketch-path-commands'
import { TextPathHandlesSvg } from './TextPathOverlay'
import { splitEdge } from './vector'
import type { VectorOverlayEntry } from './vector-multi-edit'
import { pointNetworkPatch } from './vector-point-corners'
import { selectedVectorVertexEntries, vectorVertexKey, vertexIdsForNode } from './vector-vertex-key'

const InteractiveCropSvg = lazy(() =>
  import('./ImageCropAndPlaceOverlay').then(({ InteractiveCropSvg }) => ({ default: InteractiveCropSvg })),
)

export type CanvasMoveGuides = {
  x?: SmartGuideSegment
  y?: SmartGuideSegment
  surface?: boolean
  gaps?: SmartSnapResult['gaps']
  distances?: readonly SnapDistanceLine[]
  dimensions?: readonly (ResizeDimensionMatch & { box: Bounds })[]
}

export type CanvasMarqueeChrome = {
  chosen: readonly { id: string }[]
  memberPoints: readonly (Point[] | null)[]
  box: Bounds
  corners: Point[]
  handles: ReturnType<typeof selectionHandles>
  size: string
}

export const CanvasVectorAndPenSvg = memo(function CanvasVectorAndPenSvg({
  panMarker,
  displayView,
  zoom,
  exactOverlayMatches,
  ownedDrag,
  hidePanChrome,
  vectorNode,
  vectorVertices,
  vectorDegrees,
  vectorNodes,
  displayedSnapshotPresent,
  dragRef,
  pencilActive,
  uiMode,
  spaceHeldRef,
  editor,
  state,
  hostRef,
  measureAlt,
  selectionColor,
  locale,
  vectorAnchorHover,
  onSetVectorAnchorHover,
  onVectorContextMenu,
  onEditSketchAnchors,
  onStartHandleOrVertex,
  onStartEdgeBend,
  onStartEdgeInsert,
  activeCropNode,
  cropFill,
  cropImageTransform,
  cropDraggingRef,
  panActive,
  size,
  cropRect,
  marqueeChrome,
  rubber,
  creationGhost,
  guides,
  pen,
  affordance,
  penLocalCursor,
  penShift,
  penMatrix,
  cursor,
  textPathNode,
  onStartTextPathHandleDrag,
  hotspots,
  links,
  spaceHeld,
  figmaPrototype,
  sketchInteraction,
  selectedLinkId,
  hoveredLinkId,
  onSetSelectedLinkId,
  onSetHoveredLinkId,
  world,
}: {
  panMarker: string | undefined
  displayView: CanvasCamera
  zoom: number
  exactOverlayMatches: boolean
  ownedDrag: Drag | null
  hidePanChrome: boolean
  vectorNode: (DesignNode & { network: Network }) | null
  vectorVertices: ReturnType<typeof vertexIndex> | undefined
  vectorDegrees: ReadonlyMap<string, number> | undefined
  vectorNodes?: readonly VectorOverlayEntry[]
  displayedSnapshotPresent: boolean
  dragRef: React.MutableRefObject<Drag | null>
  pencilActive: boolean
  uiMode: 'figma' | 'sketch'
  spaceHeldRef: React.MutableRefObject<boolean>
  editor: Editor
  state: Omit<EditorState, 'view'>
  hostRef: React.RefObject<HTMLDivElement | null>
  measureAlt: boolean
  selectionColor: string
  locale: 'zh-CN' | 'en'
  vectorAnchorHover?: string | null
  onSetVectorAnchorHover: React.Dispatch<React.SetStateAction<string | null>>
  onVectorContextMenu?: (e: React.MouseEvent, target: { nodeId: string; vertexId?: string; edgeId?: string }) => void
  onEditSketchAnchors: (vertices: readonly string[], mode?: CurveMode, expectedLayer?: string) => void
  onStartHandleOrVertex: (
    e: React.PointerEvent,
    kind: 'handle' | 'vertex',
    nodeId: string,
    vertex?: string,
    edge?: string,
    control?: 'c1' | 'c2',
  ) => void
  onStartEdgeBend?: (e: React.PointerEvent, nodeId: string, edgeId: string) => void
  onStartEdgeInsert?: (e: React.PointerEvent, nodeId: string, edgeId: string) => void
  activeCropNode: DesignNode | null | undefined
  cropFill: Paint | null | undefined
  cropImageTransform: Matrix | null | undefined
  cropDraggingRef: React.MutableRefObject<boolean>
  panActive: boolean
  size: { width: number; height: number }
  cropRect: Bounds | null
  marqueeChrome: CanvasMarqueeChrome | null
  rubber: Bounds | null
  creationGhost: DesignNode | null
  guides: CanvasMoveGuides
  pen: Pen | null
  affordance: string | null
  penLocalCursor: Point | null
  penShift: boolean
  penMatrix: Matrix
  cursor: Point | null
  textPathNode: DesignNode | null
  onStartTextPathHandleDrag: (nodeId: string, mode: 'offset' | 'normal', event: React.PointerEvent<SVGElement>) => void
  hotspots: readonly { id: string; matrix: Matrix }[]
  links: ReturnType<typeof prototypeLinks>
  spaceHeld: boolean
  figmaPrototype: boolean
  sketchInteraction: boolean
  selectedLinkId: string | null
  hoveredLinkId: string | null
  onSetSelectedLinkId: React.Dispatch<React.SetStateAction<string | null>>
  onSetHoveredLinkId: React.Dispatch<React.SetStateAction<string | null>>
  world: (event: { clientX: number; clientY: number }) => Point
}) {
  const { sketchMeasureColor, sketchPrototypeColor, sketchHighlights } = useInterfacePreferences()
  const sketchMeasureInk = uiMode === 'sketch' ? sketchMeasureColor : ALIGNMENT_GUIDE
  const prototypeLinkInk = uiMode === 'sketch' ? sketchPrototypeColor : selectionColor
  const sketchHeadLink = (() => {
    if (uiMode !== 'sketch' || state.tool !== 'select' || state.sketchWire) return undefined
    const usable = (id: string | null | undefined) => {
      const node = id ? state.doc.nodes[id] : undefined
      if (!id || !node || node.locked || node.kind === 'section' || node.kind === 'slice') return undefined
      return id
    }
    const activeId = usable(sketchHighlights ? state.hover : undefined) ??
      (state.selection.length === 1 ? usable(state.selection[0]) : undefined)
    if (!activeId) return undefined
    const existing = sketchPrimaryInteraction(state.doc.prototype?.interactions[activeId], activeId)
    const action = existing?.actions[sketchNavigationIndex(existing)]
    const targetId = isSketchAutoLink(action, activeId) ? nextSketchFrame(state.doc, activeId) : action?.target
    const target = targetId ? state.doc.nodes[targetId] : undefined
    if (!targetId || !target || target.visible === false || target.locked) return undefined
    return { sourceId: activeId, targetId }
  })()
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  const [hoveredControl, setHoveredControl] = useState<string | null>(null)
  const selectedVertexEntries = useMemo(
    () => selectedVectorVertexEntries(state.editingVertices, state.editingVertex),
    [state.editingVertices, state.editingVertex],
  )
  const hasSelectedVertices = selectedVertexEntries.length > 0
  useEffect(() => {
    setHoveredEdgeId(null)
    setHoveredControl(null)
  }, [vectorNode?.id, state.tool])
  const rebaseLarge = zoom > 0 && (Math.abs(displayView.x) > 1e5 || Math.abs(displayView.y) > 1e5)
  const ox = rebaseLarge ? Math.floor(-displayView.x / zoom) : 0
  const oy = rebaseLarge ? Math.floor(-displayView.y / zoom) : 0
  const rebasedViewX = displayView.x + ox * zoom
  const rebasedViewY = displayView.y + oy * zoom
  const overlays: readonly VectorOverlayEntry[] = vectorNodes?.length
    ? vectorNodes
    : vectorNode?.network
      ? [{ node: vectorNode, vertices: vectorVertices, degrees: vectorDegrees }]
      : []
  return (
    <g
      data-canvas-camera-pan={panMarker}
      data-canvas-pan-ox={ox || undefined}
      data-canvas-pan-oy={oy || undefined}
      transform={`translate(${rebasedViewX} ${rebasedViewY}) scale(${zoom})`}
      visibility={exactOverlayMatches || !!ownedDrag ? 'visible' : 'hidden'}
    >
      {!hidePanChrome && overlays.map((entry) => {
        const node = entry.node
        const network = node.network
        const matrix = worldMatrix(state.doc, node.id)
        if (!matrix.every(Number.isFinite)) return null
        const displayMatrix: Matrix = ox || oy
          ? [matrix[0], matrix[1], matrix[2], matrix[3], matrix[4] - ox, matrix[5] - oy]
          : matrix
        const vertices = entry.vertices ?? vectorVertices
        const nodeSelectedSet = hasSelectedVertices ? new Set(vertexIdsForNode(selectedVertexEntries, node.id)) : null
        return (
        <g key={node.id} transform={matrixString(displayMatrix)} pointerEvents={state.tool === 'pen' ? 'none' : undefined}>
          {network.edges.map((edge) => {
            const edgeKey = `${node.id}:${edge.id}`
            const edgePath = edgeD(network, edge, false, true, vertices)
            const edgeHovered = hoveredEdgeId === edgeKey && !dragRef.current
            const fromV = edgeHovered
              ? (vertices?.get(edge.from) ?? network.vertices.find((v) => v.id === edge.from))
              : undefined
            const toV = edgeHovered
              ? (vertices?.get(edge.to) ?? network.vertices.find((v) => v.id === edge.to))
              : undefined
            const midpoint = fromV && toV
              ? (edge.c1 || edge.c2
                  ? cubicAt(fromV, edge.c1 ?? fromV, edge.c2 ?? toV, toV, 0.5)
                  : { x: (fromV.x + toV.x) / 2, y: (fromV.y + toV.y) / 2 })
              : null
            return (
            <React.Fragment key={edge.id}>
              {edgeHovered && (
                <path
                  data-testid="vector-hover-edge"
                  data-edge-id={edge.id}
                  d={edgePath}
                  fill="none"
                  stroke={selectionColor}
                  strokeWidth={2.5 / zoom}
                  strokeLinecap="round"
                  pointerEvents="none"
                />
              )}
              {edgeHovered && midpoint && (
                <circle
                  data-testid="vector-midpoint-preview"
                  data-edge-id={edge.id}
                  cx={midpoint.x}
                  cy={midpoint.y}
                  r={3.5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1.5 / zoom}
                  pointerEvents="none"
                />
              )}
              <path
                data-testid="vector-edge-hit"
                data-node-id={node.id}
                data-edge-id={edge.id}
                d={edgePath}
                fill="none"
                stroke="transparent"
                strokeWidth={12 / zoom}
                style={{ cursor: 'pointer' }}
                onPointerEnter={() => setHoveredEdgeId(edgeKey)}
                onPointerLeave={() => setHoveredEdgeId((current) => (current === edgeKey ? null : current))}
                onContextMenu={onVectorContextMenu ? (e) => onVectorContextMenu(e, { nodeId: node.id, edgeId: edge.id }) : undefined}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  if (
                    !displayedSnapshotPresent ||
                    e.button !== 0 ||
                    !e.isPrimary ||
                    dragRef.current ||
                    pencilActive ||
                    (e.ctrlKey && /Mac|iPhone|iPad/.test(navigator.platform))
                  )
                    return
                  if (uiMode === 'sketch' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
                    if (
                      exactOverlayMatches &&
                      !spaceHeldRef.current &&
                      insertSketchSegmentMidpoint(editor, state.doc.nodes[node.id], edge.id)
                    ) {
                      e.preventDefault()
                      hostRef.current?.focus({ preventScroll: true })
                    }
                    return
                  }
                  if (e.altKey)
                    editor.update(
                      [node.id],
                      (n) => {
                        const network = n.network ?? editablePointNetwork(n, uiMode === 'sketch')
                        splitEdge(network, edge.id)
                        if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
                      },
                      '分割路径段',
                    )
                  else if ((e.metaKey || e.ctrlKey) && !e.shiftKey)
                    onStartEdgeBend?.(e, node.id, edge.id)
                  else if (!e.shiftKey && !spaceHeldRef.current)
                    onStartEdgeInsert?.(e, node.id, edge.id)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  if (
                    !displayedSnapshotPresent ||
                    e.button !== 0 ||
                    dragRef.current ||
                    pencilActive ||
                    !editor.topSelection().includes(node.id)
                  )
                    return
                  editor.update(
                    [node.id],
                    (n) => {
                      const network = n.network ?? editablePointNetwork(n, uiMode === 'sketch')
                      splitEdge(network, edge.id)
                      if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
                    },
                    '分割路径段',
                  )
                }}
              />
              {(['c1', 'c2'] as const).map((control) => {
                const anchorId = control === 'c1' ? edge.from : edge.to
                if (hasSelectedVertices && !nodeSelectedSet?.has(anchorId) && !(uiMode === 'sketch' && measureAlt))
                  return null
                const p = edge[control]
                if (!p) return null
                const v = vertices?.get(anchorId)
                  ?? network.vertices.find((vertex) => vertex.id === anchorId)
                if (!v) return null
                const controlKey = `${edgeKey}:${control}`
                const controlHovered = hoveredControl === controlKey
                const controlSelected = !!state.editingHandle &&
                  state.editingHandle.nodeId === node.id && state.editingHandle.edgeId === edge.id &&
                  state.editingHandle.control === control
                return (
                    <g key={control}>
                      <line x1={v.x} y1={v.y} x2={p.x} y2={p.y} stroke={controlSelected ? selectionColor : controlHovered ? selectionColor : '#99ceff'} strokeWidth={((controlSelected || controlHovered) ? 1.5 : 1) / zoom} />
                      <circle
                        data-testid="vector-control"
                        data-node-id={node.id}
                        data-edge-id={edge.id}
                        data-control={control}
                        data-selected={controlSelected ? 'true' : undefined}
                        data-hovered={controlHovered ? 'true' : undefined}
                        cx={p.x}
                        cy={p.y}
                        r={((controlSelected || controlHovered) ? 4.75 : 3.5) / zoom}
                        fill={controlSelected ? selectionColor : controlHovered ? '#e6f4ff' : 'white'}
                        stroke={uiMode === 'sketch' ? selectionColor : '#0d99ff'}
                        strokeWidth={((controlSelected || controlHovered) ? 1.5 : 1) / zoom}
                        style={{ cursor: 'move' }}
                        onPointerEnter={() => setHoveredControl(controlKey)}
                        onPointerLeave={() => setHoveredControl((current) => (current === controlKey ? null : current))}
                        onPointerDown={(e) => {
                          e.stopPropagation()
                          onStartHandleOrVertex(e, 'handle', node.id, undefined, edge.id, control)
                        }}
                      />
                    </g>
                )
              })}
            </React.Fragment>
            )
          })}
          {network.vertices.map((v) => {
            const mode = explicitCurveMode(network, v.id)
            const degree = entry.degrees?.get(v.id) ?? vectorDegrees?.get(v.id) ?? 0
            const accent = selectionColor
            const isSelected = !!nodeSelectedSet?.has(v.id)
            const hoverKey = overlays.length > 1 ? vectorVertexKey(node.id, v.id) : v.id
            const isHovered = vectorAnchorHover === hoverKey || (overlays.length === 1 && vectorAnchorHover === v.id)
            const half = (isHovered ? 5 : 4) / zoom
            return (
              <React.Fragment key={v.id}>
                {degree >= 3 && (
                  <circle
                    data-testid="vector-hub-ring"
                    data-vertex-id={v.id}
                    cx={v.x}
                    cy={v.y}
                    r={6.5 / zoom}
                    fill="none"
                    stroke={accent}
                    strokeWidth={1 / zoom}
                    strokeDasharray={`${2 / zoom} ${1.5 / zoom}`}
                    pointerEvents="none"
                  />
                )}
                <rect
                  data-testid="vector-anchor"
                  data-node-id={node.id}
                  data-vertex-id={v.id}
                  data-vertex-degree={degree}
                  data-curve-mode={mode}
                  data-hovered={isHovered ? 'true' : undefined}
                  x={v.x - half}
                  y={v.y - half}
                  width={half * 2}
                  height={half * 2}
                  fill={isSelected ? accent : isHovered ? '#e6f4ff' : 'white'}
                  stroke={accent}
                  strokeWidth={(isHovered ? 1.5 : 1) / zoom}
                  shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined}
                  style={{ cursor: 'move' }}
                  onPointerEnter={() => onSetVectorAnchorHover(hoverKey)}
                  onPointerLeave={() => onSetVectorAnchorHover((current) => (current === hoverKey ? null : current))}
                  onContextMenu={onVectorContextMenu ? (e) => onVectorContextMenu(e, { nodeId: node.id, vertexId: v.id }) : undefined}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    onStartHandleOrVertex(e, 'vertex', node.id, v.id)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    if (
                      !displayedSnapshotPresent ||
                      e.button !== 0 ||
                      dragRef.current ||
                      pencilActive ||
                      !editor.topSelection().includes(node.id)
                    )
                      return
                    if (uiMode === 'sketch') {
                      if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey)
                        onEditSketchAnchors([v.id], undefined, node.id)
                      return
                    }
                    editor.update(
                      [node.id],
                      (n) => {
                        const network = n.network ?? editablePointNetwork(n)
                        toggleAnchorSmoothing(network, v.id)
                        if (!n.network) Object.assign(n, pointNetworkPatch(n, network))
                      },
                      '切换矢量锚点',
                    )
                  }}
                >
                  {mode && <title>{anchorModeLabels[mode][locale === 'en' ? 1 : 0]}</title>}
                </rect>
              </React.Fragment>
            )
          })}
        </g>
        )
      })}
      {activeCropNode && cropFill?.image && cropImageTransform && (
        <Suspense fallback={null}>
          <InteractiveCropSvg
            node={activeCropNode}
            world={worldMatrix(state.doc, activeCropNode.id)}
            zoom={zoom}
            imageHref={embeddedRasterUri(state.doc, cropFill.image) ?? cropFill.image}
            transform={cropImageTransform}
            viewport={{
              x: -displayView.x / zoom,
              y: -displayView.y / zoom,
              width: size.width / zoom,
              height: size.height / zoom,
            }}
            panActive={panActive}
            onTransform={(next) => {
              previewImageCrop(editor, activeCropNode.id, cropFill.id, next)
            }}
            onGestureStart={() => {
              cropDraggingRef.current = true
            }}
            onGestureEnd={() => {
              cropDraggingRef.current = false
              commitImageCropEdit(editor)
            }}
            onApply={() => finishImageCropEdit(editor)}
            screenToWorldPoint={(clientX, clientY) => {
              const r = hostRef.current?.getBoundingClientRect()
              return screenToWorld(displayView, { x: clientX - (r?.left ?? 0), y: clientY - (r?.top ?? 0) })
            }}
          />
        </Suspense>
      )}
      {cropRect && dragRef.current?.kind === 'crop' && dragRef.current.node && state.doc.nodes[dragRef.current.node.id] && (
        <g
          data-testid="crop-overlay"
          transform={matrixString(worldMatrix(state.doc, dragRef.current.node.id))}
          pointerEvents="none"
        >
          <path
            d={`M0 0H${state.doc.nodes[dragRef.current.node.id].width}V${state.doc.nodes[dragRef.current.node.id].height}H0Z M${cropRect.x} ${cropRect.y}h${cropRect.width}v${cropRect.height}h${-cropRect.width}Z`}
            fillRule="evenodd"
            fill="#00000066"
          />
          <rect {...cropRect} fill="none" stroke="#ffffff" strokeWidth={1 / zoom} />
        </g>
      )}
      {marqueeChrome && (
        <g data-testid="canvas-marquee-selection" pointerEvents="none">
          {marqueeChrome.chosen.length > 1 &&
            marqueeChrome.chosen.map((entry, index) => {
              const corners = marqueeChrome.memberPoints[index]
              if (!corners?.length) return null
              const points = corners.map((point) => `${point.x},${point.y}`).join(' ')
              return (
                <polygon
                  key={entry.id}
                  data-testid="canvas-selection-member"
                  data-node-id={entry.id}
                  points={points}
                  fill="none"
                  stroke={selectionColor}
                  strokeWidth={SELECTION_MEMBER_STROKE_PX}
                  vectorEffect="non-scaling-stroke"
                  shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined}
                />
              )
            })}
          <polygon
            data-testid="canvas-selection-outline"
            data-selection-role={marqueeChrome.chosen.length > 1 ? 'union' : 'object'}
            points={marqueeChrome.corners.map((point) => `${point.x},${point.y}`).join(' ')}
            fill="none"
            stroke={selectionColor}
            strokeWidth={SELECTION_UNION_STROKE_PX}
            strokeLinejoin="miter"
            vectorEffect="non-scaling-stroke"
            shapeRendering="crispEdges"
          />
          {marqueeChrome.handles.map((handle) => (
            <SelectionResizeHandle key={handle.index} handle={handle} zoom={zoom} figma={uiMode === 'figma'} />
          ))}
          <SelectionChromeChip
            testId="canvas-selection-size"
            centered
            tone="accent"
            opacity={1}
            x={marqueeChrome.box.x + marqueeChrome.box.width / 2}
            y={marqueeChrome.box.y + marqueeChrome.box.height + 21 / zoom}
            text={marqueeChrome.size}
            size={10}
            zoom={zoom}
            fill={SIZE_PILL_TEXT}
          />
        </g>
      )}
      {rubber && (
        <g>
          {creationGhost ? null : (
            <>
              <rect
                {...rubber}
                data-testid={dragRef.current?.kind === 'marquee' ? 'canvas-marquee' : undefined}
                fill={dragRef.current?.kind === 'marquee' ? MARQUEE_FILL : 'none'}
                stroke={dragRef.current?.kind === 'marquee' ? 'none' : SELECTION_BLUE}
                strokeWidth={dragRef.current?.kind === 'marquee' ? undefined : 1 / zoom}
                strokeDasharray={
                  dragRef.current?.kind === 'marquee' || dragRef.current?.kind === 'create'
                    ? undefined
                    : `${4 / zoom} ${3 / zoom}`
                }
                pointerEvents="none"
              />
              {dragRef.current?.kind === 'marquee' && (
                <path
                  data-testid="canvas-marquee-border"
                  d={crispOutlinePath(boxPoints(rubber), displayView, SELECTION_UNION_STROKE_PX)}
                  fill={SELECTION_BLUE}
                  stroke="none"
                  shapeRendering="crispEdges"
                  pointerEvents="none"
                />
              )}
            </>
          )}
          {dragRef.current?.kind === 'create' &&
            (() => {
              const labelText = `${Number(rubber.width.toFixed(2))} × ${Number(rubber.height.toFixed(2))}`
              const pillW = (labelText.length * 6.8 + 14) / zoom
              const pillH = 20 / zoom
              const viewMinX = (-displayView.x + 8) / zoom
              const viewMaxX = (size.width - displayView.x - 8) / zoom
              const viewMinY = (-displayView.y + 8) / zoom
              const viewMaxY = (size.height - displayView.y - 8) / zoom
              const rawCx = rubber.x + rubber.width / 2
              const cx = viewMaxX - viewMinX > pillW ? Math.max(viewMinX + pillW / 2, Math.min(rawCx, viewMaxX - pillW / 2)) : rawCx
              const belowY = rubber.y + rubber.height + 18 / zoom
              const topY =
                belowY + 5 / zoom > viewMaxY ? Math.max(viewMinY + pillH / 2, rubber.y - 10 / zoom) : belowY
              return (
                <g pointerEvents="none">
                  <rect x={cx - pillW / 2} y={topY - pillH * 0.72} width={pillW} height={pillH} rx={4 / zoom} fill={selectionColor} />
                  <text
                    x={cx}
                    y={topY}
                    textAnchor="middle"
                    fontSize={11 / zoom}
                    fill={SIZE_PILL_TEXT}
                    pointerEvents="none"
                    data-testid="creation-dimensions"
                    data-width={rubber.width}
                    data-height={rubber.height}
                  >
                    {labelText}
                  </text>
                </g>
              )
            })()}
        </g>
      )}
      {!guides.surface &&
        (['x', 'y'] as const).map((axis) => {
          const guide = guides[axis]
          if (!guide) return null
          const d = crispSegmentPath(
            axis === 'x' ? { x: guide.position, y: guide.start } : { x: guide.start, y: guide.position },
            axis === 'x' ? { x: guide.position, y: guide.end } : { x: guide.end, y: guide.position },
            displayView,
            1,
          )
          if (!d) return null
          return (
            <path
              key={axis}
              data-testid="canvas-alignment-guide"
              data-axis={axis}
              data-position={guide.position}
              d={d}
              fill={sketchMeasureInk}
              stroke="none"
              shapeRendering="crispEdges"
              pointerEvents="none"
            />
          )
        })}
      {guides.gaps && (
        <MoveGapGuides
          gaps={guides.gaps}
          zoom={zoom}
          crisp={uiMode === 'figma'}
          color={uiMode === 'sketch' ? sketchMeasureInk : SPACING_RED}
        />
      )}
      {guides.distances && (
        <MoveDistanceGuides distances={guides.distances} zoom={zoom} crisp={uiMode === 'figma'} color={sketchMeasureInk} />
      )}
      {guides.dimensions && (
        <ResizeDimensionGuides
          dimensions={guides.dimensions}
          zoom={zoom}
          crisp={uiMode === 'figma'}
          color={sketchMeasureInk}
        />
      )}
      {pen && (!pen.id || penMatrix.every(Number.isFinite)) && (
        <g
          transform={pen.id ? matrixString(penMatrix) : undefined}
          pointerEvents="none"
          data-testid="pen-overlay"
        >
          <path d={networkD(pen.network)} fill="none" stroke={PEN_BLUE} strokeWidth={1.5 / zoom} />
          {pen.network.vertices.map((v) => (
            <rect
              key={v.id}
              data-testid="pen-anchor"
              data-pen-active={v.id === pen.last ? 'true' : undefined}
              x={v.x - 3.5 / zoom}
              y={v.y - 3.5 / zoom}
              width={7 / zoom}
              height={7 / zoom}
              fill={v.id === pen.last ? PEN_BLUE : 'white'}
              stroke={PEN_BLUE}
              strokeWidth={1 / zoom}
            />
          ))}
          {affordance === 'close' && penLocalCursor && (
            <circle cx={penLocalCursor.x} cy={penLocalCursor.y} r={7 / zoom} fill="none" stroke={PEN_BLUE} strokeWidth={1 / zoom} />
          )}
          {pen.outgoing &&
            pen.last &&
            (() => {
              const from = pen.network.vertices.find((vertex) => vertex.id === pen.last)
              if (!from) return null
              return (
                <g data-testid="pen-handle">
                  <line x1={from.x} y1={from.y} x2={pen.outgoing.x} y2={pen.outgoing.y} stroke={PEN_BLUE} strokeWidth={1 / zoom} />
                  <circle cx={pen.outgoing.x} cy={pen.outgoing.y} r={3.5 / zoom} fill="white" stroke={PEN_BLUE} strokeWidth={1 / zoom} />
                </g>
              )
            })()}
          {pen.last &&
            penLocalCursor &&
            (() => {
              const from = pen.network.vertices.find((v) => v.id === pen.last)
              if (!from) return null
              const inv = penShift && cursor ? (pen.id ? safeInverseMatrix(penMatrix) : identity()) : null
              const aim = penShift && cursor && inv ? apply(inv, constrainToAngles(apply(penMatrix, from), cursor)) : penLocalCursor
              return <path d={penCurvePath(from, pen.outgoing, aim)} fill="none" stroke={PEN_BLUE} strokeWidth={1 / zoom} />
            })()}
        </g>
      )}
      {textPathNode && (
        <TextPathHandlesSvg
          node={textPathNode}
          matrix={worldMatrix(state.doc, textPathNode.id)}
          zoom={zoom}
          locale={locale}
          onDragStartOffset={(e) => onStartTextPathHandleDrag(textPathNode.id, 'offset', e)}
          onDragNormalOffset={(e) => onStartTextPathHandleDrag(textPathNode.id, 'normal', e)}
          onFlipDirection={() => {
            if (editor.interactionActive || !commitPendingEdits(editor)) return
            editor.update(
              [textPathNode.id],
              (target) => {
                if (target.textPath) target.textPath.reverse = !target.textPath.reverse
              },
              '翻转路径文字方向',
            )
          }}
        />
      )}
      {hotspots.map((entry) => (
        <rect
          key={entry.id}
          data-testid="prototype-hotspot"
          transform={matrixString(entry.matrix)}
          width={state.doc.nodes[entry.id].width}
          height={state.doc.nodes[entry.id].height}
          fill="none"
          stroke="#0d99ff"
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
      ))}
      {links.map((link) => {
        const interactiveLink = !spaceHeld && state.tool === 'select' && (figmaPrototype || sketchInteraction)
        const activeLink = selectedLinkId === link.id || hoveredLinkId === link.id
        const pathD = `M${link.from.x} ${link.from.y} C${link.c1.x} ${link.c1.y} ${link.c2.x} ${link.c2.y} ${link.to.x} ${link.to.y}`
        return (
          <g
            key={link.id}
            data-testid="prototype-link"
            data-link-id={link.id}
            data-off-page={link.offPage ? 'true' : 'false'}
            data-selected={selectedLinkId === link.id ? 'true' : undefined}
            data-hovered={hoveredLinkId === link.id ? 'true' : undefined}
          >
            {interactiveLink && (
              <path
                d={pathD}
                fill="none"
                stroke="transparent"
                strokeWidth={12 / zoom}
                pointerEvents="stroke"
                style={{ cursor: 'pointer' }}
                onPointerEnter={() => onSetHoveredLinkId(link.id)}
                onPointerLeave={() => onSetHoveredLinkId((prev) => (prev === link.id ? null : prev))}
                onPointerDown={(event) => {
                  if (event.button !== 0) return
                  event.stopPropagation()
                  const pt = world(event)
                  if (hitPrototypeHead(link, pt, zoom)) {
                    onSetSelectedLinkId(null)
                    jumpToNode(editor, link.targetId, size)
                  } else {
                    editor.select([link.sourceId])
                    onSetSelectedLinkId(link.id)
                  }
                }}
              />
            )}
            <path d={pathD} fill="none" stroke={prototypeLinkInk} strokeWidth={(activeLink ? 3 : 2) / zoom} pointerEvents="none" />
            {!(uiMode === 'sketch' && !link.offPage && sketchHeadLink?.sourceId === link.sourceId &&
                sketchHeadLink.targetId === link.targetId) && (
              <polygon
                data-testid="prototype-link-arrow"
                points={prototypeArrowPoints(link.to, link.c2, zoom).map((point) => `${point.x},${point.y}`).join(' ')}
                fill={prototypeLinkInk}
                pointerEvents="none"
              />
            )}
            {link.label && (
              <text x={link.to.x + 8 / zoom} y={link.to.y - 8 / zoom} fontSize={11 / zoom} fill={prototypeLinkInk} pointerEvents="none">
                {link.label}
              </text>
            )}
          </g>
        )
      })}
    </g>
  )
})
