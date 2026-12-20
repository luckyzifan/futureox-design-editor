import React from 'react'
import type { CanvasCamera } from './canvas-camera'
import type { canvasOverlayCommands } from './canvas-overlay-commands'
import type { Drag, FrameTitleEditState } from './canvas-types'
import type { Editor, EditorState } from './engine'
import type { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { apply, authoredContours, matrixString, type scene, worldMatrix } from './geometry'
import { layoutGridRectangles } from './grid-overlay'
import { crispOutlinePath, crispScreenOutlinePath } from './kernel/gpu/canvas-overlay'
import type { StrokeHandle } from './kernel/picking'
import type { DesignDocument, DesignNode, Point } from './model'
import { COMPONENT_SET_PURPLE, MASK_OUTLINE_GREEN } from './page-frame-chrome'
import { COMPONENT_PURPLE } from './selection-blue'
import { componentChromeNode } from './component-chrome'
import { PEN_BLUE } from './pen-geometry'
import { HOVER_BLUE, HOVER_STROKE_PX } from './selection-blue'
import { selectionMemberCorners } from './selection-outline'
import { SketchCanvasGuides } from './SketchCanvasGuides'
import { sketchGridFor, sketchGridMap } from './sketch-canvas-grids'
import { SketchVariantPills } from './SketchVariantPills'
import { variantOwner } from './sketch-variants'
import { ERASER_SCREEN_PX } from './vector-eraser'

type SceneSnapshot = NonNullable<CanvasSceneSnapshots['current']>
type SceneEntry = ReturnType<typeof scene>[number]
type OverlayLabel = ReturnType<typeof canvasOverlayCommands>['commands']['labels'][number]

export function CanvasSceneAnnotationsSvg({
  uiMode,
  hidePanChrome,
  hasSourceSurface,
  state,
  panMarker,
  displayView,
  zoom,
  editor,
  size,
  paper,
  pixelGridPath,
  gpuOverlay,
  presentedGpuPixelGrid,
  presentationScopeMatches,
  sliceEntries,
  selection,
  hover,
  chromeScene,
  currentScene,
  exactOverlayMatches,
  chromeDocument,
  componentSetEntries,
  componentSetSelection,
  chromeSelected,
  maskEntries,
  maskSelection,
  frameTitles,
  frameTitleEdit,
  frameTitleLabels,
  locale,
  selectionColor,
  spaceHeld,
  ownedDrag,
  utilityOverlay,
  utilityPins,
  cursor,
  widthNode,
  widthHandles,
  onStartWidth,
  solvedGridRectangles,
  layerPickerOnly,
  measurementTarget,
  dragRef,
}: {
  uiMode: 'figma' | 'sketch'
  hidePanChrome: boolean
  hasSourceSurface: boolean
  state: Omit<EditorState, 'view'>
  panMarker: string | undefined
  displayView: CanvasCamera
  zoom: number
  editor: Editor
  size: { width: number; height: number }
  paper: string | undefined
  pixelGridPath: string | null | undefined
  gpuOverlay: boolean
  presentedGpuPixelGrid: boolean | undefined
  presentationScopeMatches: boolean
  sliceEntries: readonly SceneEntry[]
  selection: ReadonlySet<string>
  hover: string | null
  chromeScene: SceneSnapshot
  currentScene: SceneSnapshot
  exactOverlayMatches: boolean
  chromeDocument: DesignDocument
  componentSetEntries: readonly SceneEntry[]
  componentSetSelection: boolean
  chromeSelected: readonly SceneEntry[]
  maskEntries: readonly SceneEntry[]
  maskSelection: boolean
  frameTitles: readonly SceneEntry[]
  frameTitleEdit: FrameTitleEditState | null
  frameTitleLabels: ReadonlyMap<string | undefined, OverlayLabel>
  locale: 'zh-CN' | 'en'
  selectionColor: string
  spaceHeld: boolean
  ownedDrag: Drag | null
  utilityOverlay: React.ReactNode
  utilityPins: React.ReactNode
  cursor: Point | null
  widthNode: DesignNode | null
  widthHandles: readonly StrokeHandle[]
  onStartWidth: (e: React.PointerEvent, h: StrokeHandle, side: 'left' | 'right') => void
  solvedGridRectangles: readonly { points: readonly Point[] }[]
  layerPickerOnly: boolean | undefined
  measurementTarget: string | null | undefined
  dragRef: React.MutableRefObject<Drag | null>
}) {
  return (
    <>
      {uiMode === 'sketch' &&
        !hidePanChrome &&
        !hasSourceSurface &&
        (state.grid || (state.showAuthoredLayout !== false && (state.showAuthoredLayout === true || !!sketchGridMap(state.doc)))) && (
          <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}>
            <SketchCanvasGuides
              doc={state.doc}
              pageId={state.page}
              parents={editor.parentMap(state.doc)}
              viewport={{
                x: -displayView.x / zoom,
                y: -displayView.y / zoom,
                width: size.width / zoom,
                height: size.height / zoom,
              }}
              zoom={zoom}
              dark={paper === '#121212'}
              squareVisible={state.grid}
              layoutVisible={state.showAuthoredLayout !== false}
              useDefaultLayout={state.showAuthoredLayout === true}
            />
          </g>
        )}
      {pixelGridPath && (!gpuOverlay || presentedGpuPixelGrid === false) && (
        <g data-canvas-camera-pan={panMarker} transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}>
          <path
            d={pixelGridPath}
            fill="none"
            stroke="#5b5872"
            strokeOpacity={0.16}
            strokeWidth={1 / zoom}
            shapeRendering="crispEdges"
            pointerEvents="none"
            data-testid="pixel-grid"
          />
        </g>
      )}
      <g
        data-canvas-camera-pan={panMarker}
        transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}
        visibility={presentationScopeMatches ? 'visible' : 'hidden'}
      >
        {(size.width > 0 && size.height > 0 && sliceEntries.length > 64
          ? sliceEntries.filter((e) => {
              if (selection.has(e.id) || hover === e.id) return true
              const minX = (-256 - displayView.x) / zoom,
                maxX = (size.width + 256 - displayView.x) / zoom
              const minY = (-256 - displayView.y) / zoom,
                maxY = (size.height + 256 - displayView.y) / zoom
              return e.bounds.x + e.bounds.width >= minX && e.bounds.x <= maxX && e.bounds.y + e.bounds.height >= minY && e.bounds.y <= maxY
            })
          : sliceEntries
        ).map((e) => {
          const sliceEntry = chromeScene === currentScene ? e : chromeScene.entry(e.id)
          if (!sliceEntry && !exactOverlayMatches) return null
          const slicePose = sliceEntry ?? e
          const sliceNode = chromeDocument.nodes[e.id] ?? state.doc.nodes[e.id]
          return (
            <g key={e.id} pointerEvents="none" transform={matrixString(slicePose.matrix)}>
              <rect
                x={0}
                y={0}
                width={sliceNode.width}
                height={sliceNode.height}
                fill="none"
                stroke="#f09625"
                strokeWidth={1 / zoom}
                strokeDasharray={`${4 / zoom} ${4 / zoom}`}
              />
              <text x={0} y={-5 / zoom} fontSize={11 / zoom} fill="#c56e00">
                {sliceNode.name}
              </text>
            </g>
          )
        })}
        {componentSetEntries.map((entry) => {
          if (componentSetSelection && entry.id === chromeSelected[0].id) return null
          const pose = chromeScene === currentScene ? entry : (chromeScene.entry(entry.id) ?? entry)
          const node = state.doc.nodes[entry.id]
          if (!node) return null
          return (
            <g key={entry.id} pointerEvents="none" transform={matrixString(pose.matrix)}>
              <rect
                data-testid="component-set-outline"
                data-node-id={entry.id}
                width={node.width}
                height={node.height}
                fill="none"
                stroke={COMPONENT_SET_PURPLE}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        })}
        {maskEntries.map((entry) => {
          if (maskSelection && entry.id === chromeSelected[0].id) return null
          const pose = chromeScene === currentScene ? entry : (chromeScene.entry(entry.id) ?? entry)
          const node = state.doc.nodes[entry.id]
          if (!node) return null
          return (
            <g key={entry.id} pointerEvents="none" transform={matrixString(pose.matrix)}>
              <rect
                data-testid="mask-outline"
                data-node-id={entry.id}
                width={node.width}
                height={node.height}
                fill="none"
                stroke={MASK_OUTLINE_GREEN}
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        })}
        {(size.width > 0 && size.height > 0 && frameTitles.length > 64
          ? frameTitles.filter((entry) => {
              if (selection.has(entry.id) || hover === entry.id || frameTitleEdit?.id === entry.id) return true
              const minX = (-256 - displayView.x) / zoom,
                maxX = (size.width + 256 - displayView.x) / zoom
              const minY = (-256 - displayView.y) / zoom,
                maxY = (size.height + 256 - displayView.y) / zoom
              return entry.bounds.x + entry.bounds.width >= minX && entry.bounds.x <= maxX && entry.bounds.y + entry.bounds.height >= minY && entry.bounds.y <= maxY
            })
          : frameTitles
        ).map((entry) => {
          const label = frameTitleLabels.get(entry.id)
          const matchedEntry = chromeScene === currentScene ? entry : chromeScene.entry(entry.id)
          if (!matchedEntry && !exactOverlayMatches) return null
          const chromeEntry = matchedEntry ?? entry
          if (!label) {
            const node = state.doc.nodes[entry.id],
              owner = variantOwner(state.doc, node.id, editor.parentMap())
            if (uiMode !== 'sketch' || !node.component || !owner) return null
            return (
              <g key={entry.id} transform={matrixString(chromeEntry.matrix) + ' scale(' + 1 / zoom + ')'}>
                <foreignObject x={0} y={-21} width={Math.min(Math.max(80, node.width * zoom), Math.max(80, size.width + 256))} height={17} overflow="visible">
                  <SketchVariantPills
                    editor={editor}
                    node={node}
                    owner={owner}
                    english={locale === 'en'}
                    selected={selection.has(node.id) && state.selection.length === 1}
                    editable={state.tool === 'select' && !entry.locked && !state.busy && !editor.interactionActive}
                  />
                </foreignObject>
              </g>
            )
          }
          const section = uiMode === 'sketch' && label.kind === 'section-title' ? state.doc.nodes[entry.id] : undefined
          const shown = gpuOverlay ? 0 : 1
          return (
            <g key={entry.id} data-frame-title-owner={entry.id}>
              <g transform={matrixString(chromeEntry.matrix)}>
                {section && !section.fills.length && !section.strokes.length && !section.effects.length && (
                  <rect
                    data-section-outline={section.id}
                    width={section.width}
                    height={section.height}
                    fill="none"
                    stroke="#8e8e93"
                    strokeWidth="1"
                    strokeDasharray="4 4"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                )}
                {label.chip && (
                  <rect
                    data-section-chip={entry.id}
                    opacity={shown}
                    pointerEvents="all"
                    onPointerDown={event => {
                      event.preventDefault()
                      event.stopPropagation()
                      if (!state.doc.nodes[entry.id]?.locked) editor.select([entry.id])
                    }}
                    style={{ cursor: state.doc.nodes[entry.id]?.locked ? 'default' : 'pointer' }}
                    x={(label.offset.x - 6) / zoom}
                    y={(label.offset.y - 14) / zoom}
                    width={(Math.max(label.text.length, 1) * 11 + 12) / zoom}
                    height={18 / zoom}
                    rx={4 / zoom}
                    fill={label.chip}
                  />
                )}
                <text
                  data-frame-title={entry.id}
                  opacity={shown}
                  x={label.offset.x / zoom}
                  y={label.offset.y / zoom}
                  fontWeight={label.bold ? 'bold' : undefined}
                  fontSize={label.size / zoom}
                  fill={
                    uiMode === 'figma' && (state.doc.nodes[entry.id]?.componentSet || componentChromeNode(state.doc.nodes[entry.id]))
                      ? (state.doc.nodes[entry.id]?.componentSet ? COMPONENT_SET_PURPLE : COMPONENT_PURPLE)
                      : !hidePanChrome && (selection.has(entry.id) || hover === entry.id)
                        ? selectionColor
                        : label.color
                  }
                  pointerEvents="all"
                  style={{ cursor: entry.locked ? 'default' : state.tool === 'hand' || spaceHeld ? 'grab' : 'default' }}
                >
                  {label.text}
                </text>
              </g>
            </g>
          )
        })}
      </g>
      <g
        data-canvas-camera-pan={panMarker}
        transform={`translate(${displayView.x} ${displayView.y}) scale(${zoom})`}
        visibility={exactOverlayMatches || ownedDrag?.kind === 'width' ? 'visible' : 'hidden'}
      >
        {utilityOverlay}
        {state.tool === 'eraser' && cursor && !utilityOverlay && (
          <circle
            data-testid="eraser-brush"
            cx={cursor.x}
            cy={cursor.y}
            r={ERASER_SCREEN_PX / zoom}
            fill="#0d99ff18"
            stroke={PEN_BLUE}
            strokeWidth={1 / zoom}
            pointerEvents="none"
          />
        )}
        {utilityPins}
        {!hidePanChrome &&
          widthNode && (() => {
            const m = worldMatrix(state.doc, widthNode.id, editor.parentMap(state.doc))
            return widthHandles.map((h) => {
            const st = widthNode.strokes[state.widthStroke],
              p = st.widthProfile![h.index]
            const factor = (st.width / 2) * (st.align === 'center' ? 1 : 2)
            const center = apply(m, h.point)
            const ends = (['left', 'right'] as const).map((side) => {
              const sign = side === 'left' ? 1 : -1
              const normal = {
                x: m[0] * h.normal.x + m[2] * h.normal.y,
                y: m[1] * h.normal.x + m[3] * h.normal.y,
              }
              const width = Math.max(p[side] * factor, 8 / zoom / Math.max(1e-9, Math.hypot(normal.x, normal.y))) * sign
              return {
                side,
                ...apply(m, {
                  x: h.point.x + h.normal.x * width,
                  y: h.point.y + h.normal.y * width,
                }),
              }
            })
            return (
              <g key={`${h.contour}-${h.index}`}>
                <line x1={ends[0].x} y1={ends[0].y} x2={ends[1].x} y2={ends[1].y} stroke="#c64186" strokeWidth={1.5 / zoom} pointerEvents="none" />
                <circle cx={center.x} cy={center.y} r={2 / zoom} fill="#c64186" pointerEvents="none" />
                {ends.map((end) => (
                  <circle
                    key={end.side}
                    data-testid={`width-${h.contour}-${h.index}-${end.side}`}
                    cx={end.x}
                    cy={end.y}
                    r={5 / zoom}
                    fill="white"
                    stroke="#c64186"
                    strokeWidth={1.5 / zoom}
                    style={{ cursor: 'crosshair' }}
                    onPointerDown={(e) => onStartWidth(e, h, end.side)}
                  />
                ))}
              </g>
            )
          })
          })()}
        {(() => {
          if (hidePanChrome || selection.size !== 1) return null
          const frame = state.doc.nodes[[...selection][0]]
          if (!frame || frame.kind !== 'frame' || frame.layout?.mode !== 'grid') return null
          return solvedGridRectangles.map((r, i) => (
            <polygon
              key={`grid-cell-${i}`}
              points={r.points.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="#0d99ff14"
              stroke="#0d99ff55"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
              data-testid="layout-grid-cell"
            />
          ))
        })()}
        {(() => {
          if (hidePanChrome || state.showAuthoredLayout === false) return null
          const sketchGrids = uiMode === 'sketch' ? sketchGridMap(state.doc) : undefined
          const frames = currentScene.entries.filter((entry) => {
            const frame = state.doc.nodes[entry.id]
            if (!frame || frame.kind !== 'frame') return false
            if (uiMode === 'sketch' && sketchGridFor(sketchGrids, frame.id).layout) return false
            return !!(frame.layoutGrids?.length || frame.layoutGrid)
          })
          return frames.flatMap((entry) => {
            const frame = state.doc.nodes[entry.id]
            if (!frame) return []
            const grids = frame.layoutGrids ?? (frame.layoutGrid ? [frame.layoutGrid] : [])
            return grids.flatMap((grid, index) => {
              if (!grid.visible) return []
              return layoutGridRectangles(grid, frame.id, state.doc).map((r, i) => {
                const key = `layout-grid-${entry.id}-${index}-${i}`
                const [start, topRight, end, bottomLeft] = r.points
                const collapsed = (Math.abs(start.x - topRight.x) < 1e-9 && Math.abs(start.y - topRight.y) < 1e-9) ||
                  (Math.abs(start.x - bottomLeft.x) < 1e-9 && Math.abs(start.y - bottomLeft.y) < 1e-9)
                if (collapsed) {
                  return (
                    <line
                      key={key}
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      stroke={grid.color}
                      strokeOpacity={grid.opacity}
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="none"
                      data-testid="authored-layout-grid-band"
                    />
                  )
                }
                return (
                  <polygon
                    key={key}
                    points={r.points.map((p) => `${p.x},${p.y}`).join(' ')}
                    fill={grid.color}
                    fillOpacity={grid.opacity}
                    pointerEvents="none"
                    data-testid="authored-layout-grid-band"
                  />
                )
              })
            })
          })
        })()}
        {zoom <= 16 &&
          !hidePanChrome &&
          hover &&
          (!selection.has(hover) || layerPickerOnly) &&
          hover !== measurementTarget &&
          !dragRef.current &&
          (() => {
            const e = currentScene.entry(hover)
            const node = state.doc.nodes[hover]
            if (!e || !node) return null
            const color = node.mask ? MASK_OUTLINE_GREEN : uiMode === 'sketch' ? selectionColor : componentChromeNode(node) ? COMPONENT_PURPLE : HOVER_BLUE
            const points = selectionMemberCorners(state.doc, hover, e.matrix)
            if (!points) return null
            // Text hover is Figma's bottom underline; masks keep their green
            // role outline. Shapes use the authored contour instead of a box.
            if (node.kind === 'text') {
              const a = apply(e.matrix, { x: 0, y: node.height }), b = apply(e.matrix, { x: node.width, y: node.height })
              return <path data-testid="canvas-hover-outline" data-chrome="hover" data-node-id={hover}
                d={`M${a.x} ${a.y} L${b.x} ${b.y}`} stroke={color} strokeWidth={2 / zoom}
                fill="none" pointerEvents="none" />
            }
            const authored = !node.mask && (
              ['ellipse', 'polygon', 'star', 'vector'].includes(node.kind) ||
              node.kind === 'rectangle' && (
                node.radii.some(radius => radius > 0) || node.smoothing > 0 ||
                !!node.cornerStyle || !!node.cornerStyles
              ) ||
              !!node.booleanOperation || !!node.network
            )
              ? authoredContours(node).filter(ring => ring.length > 2)
              : []
            if (authored.length) {
              const d = authored.map(ring => ring.map((point, index) => {
                const world = apply(e.matrix, point)
                return `${index ? 'L' : 'M'}${world.x} ${world.y}`
              }).join(' ') + ' Z').join(' ')
              return <path data-testid="canvas-hover-outline" data-chrome="hover" data-node-id={hover}
                d={d} fill="none" stroke={color} strokeWidth={2 / zoom} strokeLinejoin="round"
                fillRule="evenodd" pointerEvents="none" />
            }
            // Group and Auto-Layout containers render a dashed hover outline to
            // distinguish containers from regular leaf shapes.
            const hoverContainerKind = !node.mask
              ? node.kind === 'group'
                ? 'group'
                : node.layout?.mode && node.layout.mode !== 'none'
                  ? 'auto-layout'
                  : null
              : null
            if (hoverContainerKind) {
              return (
                <polygon
                  data-testid="canvas-hover-outline"
                  data-chrome="hover"
                  data-hover-container={hoverContainerKind}
                  data-node-id={hover}
                  points={points.map(point => `${point.x},${point.y}`).join(' ')}
                  fill="none"
                  stroke={color}
                  strokeWidth={HOVER_STROKE_PX}
                  strokeDasharray={hoverContainerKind === 'group' ? '4 3' : '6 3'}
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              )
            }
            const d = crispOutlinePath(points, displayView, HOVER_STROKE_PX)
            if (!d) return null
            return (
              <path
                data-testid="canvas-hover-outline"
                data-chrome="hover"
                data-node-id={hover}
                d={d}
                fill={color}
                stroke="none"
                shapeRendering="crispEdges"
                pointerEvents="none"
              />
            )
          })()}
      </g>
      {zoom > 16 &&
        !hidePanChrome &&
        hover &&
        (!selection.has(hover) || layerPickerOnly) &&
        hover !== measurementTarget &&
        !dragRef.current &&
        (exactOverlayMatches || ownedDrag?.kind === 'width') &&
        (() => {
          const e = currentScene.entry(hover)
          const node = state.doc.nodes[hover]
          if (!e || !node) return null
          const points = selectionMemberCorners(state.doc, hover, e.matrix)
          if (!points) return null
          const color = node.mask ? MASK_OUTLINE_GREEN : uiMode === 'sketch' ? selectionColor
            : componentChromeNode(node) ? COMPONENT_PURPLE : HOVER_BLUE
          const hoverContainerKind = !node.mask
            ? node.kind === 'group'
              ? 'group'
              : node.layout?.mode && node.layout.mode !== 'none'
                ? 'auto-layout'
                : null
            : null
          if (hoverContainerKind) {
            return (
              <polygon
                data-testid="canvas-hover-outline"
                data-chrome="hover"
                data-hover-container={hoverContainerKind}
                data-node-id={hover}
                points={points.map(point => `${point.x * zoom + displayView.x},${point.y * zoom + displayView.y}`).join(' ')}
                fill="none"
                stroke={color}
                strokeWidth={HOVER_STROKE_PX}
                strokeDasharray={hoverContainerKind === 'group' ? '4 3' : '6 3'}
                pointerEvents="none"
              />
            )
          }
          const d = crispScreenOutlinePath(points, displayView, size.width, size.height, HOVER_STROKE_PX)
          if (!d) return null
          return (
            <path
              data-testid="canvas-hover-outline"
              data-chrome="hover"
              data-node-id={hover}
              d={d}
              fill={color}
              stroke="none"
              shapeRendering="crispEdges"
              pointerEvents="none"
            />
          )
        })()}
    </>
  )
}
