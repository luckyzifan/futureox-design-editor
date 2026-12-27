import React, { memo, useMemo } from 'react'
import type { CanvasCamera } from './canvas-camera'
import { largeCameraRebase, rebaseMatrix } from './canvas-rebase'
import type { canvasOverlayCommands } from './canvas-overlay-commands'
import type { Drag, FrameTitleEditState } from './canvas-types'
import type { Editor, EditorState } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { isProtectedPage } from './fig-document'
import type { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { apply, authoredContours, matrixString, type scene, worldMatrix } from './geometry'
import { layoutGridRectangles } from './grid-overlay'
import { clipSegmentToViewport, clippedScreenEdgesPath, crispOutlinePath } from './kernel/gpu/canvas-overlay'
import type { StrokeHandle } from './kernel/picking'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import { useInterfacePreferences } from './interface-preference'
import { COMPONENT_SET_PURPLE, MASK_OUTLINE_GREEN, isDarkCanvasBackground } from './page-frame-chrome'
import { COMPONENT_PURPLE } from './selection-blue'
import { componentChromeNode } from './component-chrome'
import { PEN_BLUE } from './pen-geometry'
import { HOVER_BLUE, HOVER_STROKE_PX, SKETCH_SELECTION } from './selection-blue'
import { selectionMemberCorners } from './selection-outline'
import { SketchCanvasGuides } from './SketchCanvasGuides'
import { sketchGridFor, sketchGridMap } from './sketch-canvas-grids'
import { SketchVariantPills } from './SketchVariantPills'
import { variantOwner } from './sketch-variants'
import { sketchScrollViewportSize, sketchViewport } from './sketch-prototype-viewport'
import { ERASER_SCREEN_PX } from './vector-eraser'

type SceneSnapshot = NonNullable<CanvasSceneSnapshots['current']>
type SceneEntry = ReturnType<typeof scene>[number]
type OverlayLabel = ReturnType<typeof canvasOverlayCommands>['commands']['labels'][number]
type ViewportBounds = { minX: number; maxX: number; minY: number; maxY: number }

function viewportWorldBounds(
  displayView: CanvasCamera,
  zoom: number,
  size: { width: number; height: number },
  marginPx = 256,
): ViewportBounds | null {
  if (!(size.width > 0 && size.height > 0 && Number.isFinite(zoom) && zoom > 0)) return null
  return {
    minX: (-marginPx - displayView.x) / zoom,
    maxX: (size.width + marginPx - displayView.x) / zoom,
    minY: (-marginPx - displayView.y) / zoom,
    maxY: (size.height + marginPx - displayView.y) / zoom,
  }
}

function boundsInViewport(bounds: { x: number; y: number; width: number; height: number }, viewport: ViewportBounds | null) {
  return !viewport || (bounds.x + bounds.width >= viewport.minX && bounds.x <= viewport.maxX &&
    bounds.y + bounds.height >= viewport.minY && bounds.y <= viewport.maxY)
}

function clippedScreenContourPath(
  rings: readonly (readonly Point[])[],
  matrix: Matrix,
  view: CanvasCamera,
  width: number,
  height: number,
  pad = 32,
): string {
  if (!(view.zoom > 0) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return ''
  const parts: string[] = []
  const minX = -pad, maxX = width + pad, minY = -pad, maxY = height + pad
  const checkBounds = width > 0 && height > 0
  for (const ring of rings) {
    if (ring.length < 2) continue
    const screen = ring.map(point => {
      const world = apply(matrix, point)
      return { x: world.x * view.zoom + view.x, y: world.y * view.zoom + view.y }
    })
    const allInView = !checkBounds || screen.every(p => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY)
    if (allInView) {
      parts.push(screen.map((p, index) => `${index ? 'L' : 'M'}${p.x} ${p.y}`).join(' ') + ' Z')
      continue
    }
    for (let i = 0; i < screen.length; i++) {
      const clipped = clipSegmentToViewport(screen[i], screen[(i + 1) % screen.length], width, height, pad)
      if (clipped) parts.push(`M${clipped.a.x} ${clipped.a.y} L${clipped.b.x} ${clipped.b.y}`)
    }
  }
  return parts.join(' ')
}

export const CanvasSceneAnnotationsSvg = memo(function CanvasSceneAnnotationsSvg({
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
  utilityRebased = false,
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
  utilityRebased?: boolean
  cursor: Point | null
  widthNode: DesignNode | null
  widthHandles: readonly StrokeHandle[]
  onStartWidth: (e: React.PointerEvent, h: StrokeHandle, side: 'left' | 'right') => void
  solvedGridRectangles: readonly { points: readonly Point[] }[]
  layerPickerOnly: boolean | undefined
  measurementTarget: string | null | undefined
  dragRef: React.MutableRefObject<Drag | null>
}) {
  const stateParentMap = useMemo(() => editor.parentMap(state.doc), [editor, state.doc])
  const readOnly = useEditorReadOnly(editor)
  const viewport = useMemo(
    () => viewportWorldBounds(displayView, zoom, size),
    [displayView.x, displayView.y, zoom, size.width, size.height],
  )
  const visibleSlices = useMemo(() => {
    if (!viewport || sliceEntries.length <= 64) return sliceEntries
    return sliceEntries.filter(entry =>
      selection.has(entry.id) || hover === entry.id || boundsInViewport(entry.bounds, viewport))
  }, [sliceEntries, viewport, selection, hover])
  const visibleComponentSets = useMemo(
    () => componentSetEntries.filter(entry => boundsInViewport(entry.bounds, viewport)),
    [componentSetEntries, viewport],
  )
  const visibleMasks = useMemo(
    () => maskEntries.filter(entry => boundsInViewport(entry.bounds, viewport)),
    [maskEntries, viewport],
  )
  const visibleFrameTitles = useMemo(() => {
    if (!viewport || frameTitles.length <= 64) return frameTitles
    return frameTitles.filter(entry =>
      selection.has(entry.id) || hover === entry.id || frameTitleEdit?.id === entry.id ||
      boundsInViewport(entry.bounds, viewport))
  }, [frameTitles, viewport, selection, hover, frameTitleEdit])
  const hoverEntry = hover ? currentScene.entry(hover) : undefined
  const hoverNode = hover ? state.doc.nodes[hover] : undefined
  const hoverAuthored = useMemo(() => {
    if (!hoverEntry || !hoverNode || !boundsInViewport(hoverEntry.bounds, viewport)) return []
    const node = hoverNode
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
    return authored
  }, [hoverEntry, hoverNode, viewport])
  // Rebase large world coordinates in JS f64 before entering Skia f32 SVG
  // <g transform> matrices so overlays at 500k+ coords @ 25600% stay aligned (#4948, #6749).
  const { ox, oy, viewX: rebasedViewX, viewY: rebasedViewY } = largeCameraRebase({ x: displayView.x, y: displayView.y, zoom })
  const rebasedMatrix = (m: Matrix): Matrix => rebaseMatrix(m, ox, oy)
  const rebaseOrigin = ox || oy ? { x: ox, y: oy } : undefined
  const hoverAuthoredPath = useMemo(() => {
    if (!hoverEntry || !hoverAuthored.length) return undefined
    return hoverAuthored.map(ring => ring.map((point, index) => {
      const world = apply(hoverEntry.matrix, point)
      return `${index ? 'L' : 'M'}${world.x - ox} ${world.y - oy}`
    }).join(' ') + ' Z').join(' ')
  }, [hoverEntry, hoverAuthored, ox, oy])
  const { figmaShowSlices, figmaFrameOutlines } = useInterfacePreferences()
  const authoredLayoutGrids = useMemo(() => {
    if (hidePanChrome || state.showAuthoredLayout === false) return null
    const sketchGrids = uiMode === 'sketch' ? sketchGridMap(state.doc) : undefined
    const frames = currentScene.entries.filter((entry) => {
      if (!boundsInViewport(entry.bounds, viewport)) return false
      const frame = state.doc.nodes[entry.id]
      if (!frame || frame.kind !== 'frame') return false
      if (uiMode === 'sketch' && sketchGridFor(sketchGrids, frame.id).layout) return false
      return !!(frame.layoutGrids?.length || frame.layoutGrid)
    })
    return frames.flatMap((entry) => {
      const frame = state.doc.nodes[entry.id]
      if (!frame) return []
      const grids = frame.layoutGrids ?? (frame.layoutGrid ? [frame.layoutGrid] : [])
      const clipId = `layout-grid-clip-${entry.id}`
      const bands = grids.flatMap((grid, index) => {
        if (!grid.visible) return []
        return layoutGridRectangles(grid, frame.id, state.doc).filter(rect => boundsInViewport(rect, viewport)).map((r, i) => {
          const key = `layout-grid-${entry.id}-${index}-${i}`
          const [start, topRight, end, bottomLeft] = r.points
          const collapsed = (Math.abs(start.x - topRight.x) < 1e-9 && Math.abs(start.y - topRight.y) < 1e-9) ||
            (Math.abs(start.x - bottomLeft.x) < 1e-9 && Math.abs(start.y - bottomLeft.y) < 1e-9)
          if (collapsed) {
            return (
              <line
                key={key}
                x1={start.x - ox}
                y1={start.y - oy}
                x2={end.x - ox}
                y2={end.y - oy}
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
              points={r.points.map((p) => `${p.x - ox},${p.y - oy}`).join(' ')}
              fill={grid.color}
              fillOpacity={grid.opacity}
              pointerEvents="none"
              data-testid="authored-layout-grid-band"
            />
          )
        })
      })
      if (!bands.length) return []
      return [(
        <g key={`layout-grid-frame-${entry.id}`} pointerEvents="none">
          <defs>
            <clipPath id={clipId}>
              <rect transform={matrixString(rebasedMatrix(entry.matrix))} x={0} y={0} width={frame.width} height={frame.height} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>{bands}</g>
        </g>
      )]
    })
  }, [hidePanChrome, state.showAuthoredLayout, uiMode, state.doc, currentScene, viewport, ox, oy])
  const sketchScrollViewports = useMemo(() => {
    if (uiMode !== 'sketch' || hidePanChrome) return []
    return currentScene.entries.flatMap(entry => {
      const frame = state.doc.nodes[entry.id]
      const size = frame ? sketchScrollViewportSize(state.doc, frame) : undefined
      if (!frame || !size || entry.hidden || frame.visible === false || !boundsInViewport(entry.bounds, viewport)) return []
      return [{ entry, frame, size, custom: !!sketchViewport(state.doc, frame) }]
    })
  }, [uiMode, hidePanChrome, state.doc, currentScene, viewport])
  return (
    <>
      {uiMode === 'sketch' &&
        !hidePanChrome &&
        !hasSourceSurface &&
        (state.grid || (state.showAuthoredLayout !== false && (state.showAuthoredLayout === true || !!sketchGridMap(state.doc)))) && (
          <g
            data-canvas-camera-pan={panMarker}
            data-canvas-pan-ox={ox || undefined}
            data-canvas-pan-oy={oy || undefined}
            transform={`translate(${rebasedViewX} ${rebasedViewY}) scale(${zoom})`}
          >
            <SketchCanvasGuides
              doc={state.doc}
              pageId={state.page}
              parents={stateParentMap}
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
              origin={rebaseOrigin}
            />
          </g>
        )}
      {pixelGridPath && (!gpuOverlay || presentedGpuPixelGrid === false) && (
        <g
          data-canvas-camera-pan={panMarker}
          data-canvas-pan-ox={ox || undefined}
          data-canvas-pan-oy={oy || undefined}
          transform={`translate(${rebasedViewX} ${rebasedViewY}) scale(${zoom})`}
        >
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
        data-canvas-pan-ox={ox || undefined}
        data-canvas-pan-oy={oy || undefined}
        transform={`translate(${rebasedViewX} ${rebasedViewY}) scale(${zoom})`}
        visibility={presentationScopeMatches ? 'visible' : 'hidden'}
      >
        {sketchScrollViewports.map(({ entry, frame, size, custom }) => {
          const selected = selection.has(entry.id)
          return (
            <g key={`sketch-scroll-viewport-${entry.id}`} data-testid="sketch-scroll-viewport"
              data-node-id={entry.id} data-scroll-axis={frame.prototypeOverflow}
              data-custom-viewport={custom ? 'true' : undefined} pointerEvents="none"
              transform={matrixString(rebasedMatrix(entry.matrix))}>
              <rect data-testid="sketch-scroll-viewport-outline" x={0} y={0}
                width={size.width} height={size.height} fill="none" stroke={SKETCH_SELECTION}
                strokeOpacity={selected ? 0.95 : 0.55} strokeWidth={1.25 / zoom}
                strokeDasharray={selected ? undefined : `${5 / zoom} ${4 / zoom}`} />
            </g>
          )
        })}
        {figmaShowSlices && visibleSlices.map((e) => {
          const sliceEntry = chromeScene === currentScene ? e : chromeScene.entry(e.id)
          if (!sliceEntry && !exactOverlayMatches) return null
          const slicePose = sliceEntry ?? e
          const sliceNode = chromeDocument.nodes[e.id] ?? state.doc.nodes[e.id]
          return (
            <g key={e.id} pointerEvents="none" transform={matrixString(rebasedMatrix(slicePose.matrix))}>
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
        {uiMode === 'figma' && figmaFrameOutlines && !hidePanChrome && currentScene.entries.map((entry) => {
          if (!boundsInViewport(entry.bounds, viewport)) return null
          const node = state.doc.nodes[entry.id]
          if (!node || (node.kind !== 'frame' && node.kind !== 'section') || selection.has(entry.id)) return null
          const pose = chromeScene === currentScene ? entry : (chromeScene.entry(entry.id) ?? entry)
          return (
            <g key={`frame-outline-${entry.id}`} pointerEvents="none" transform={matrixString(rebasedMatrix(pose.matrix))}>
              <rect
                data-testid="figma-frame-outline"
                data-node-id={entry.id}
                width={node.width}
                height={node.height}
                fill="none"
                stroke="#0d99ff"
                strokeOpacity={0.45}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )
        })}
        {visibleComponentSets.map((entry) => {
          if (componentSetSelection && entry.id === chromeSelected[0].id) return null
          const pose = chromeScene === currentScene ? entry : (chromeScene.entry(entry.id) ?? entry)
          const node = state.doc.nodes[entry.id]
          if (!node) return null
          return (
            <g key={entry.id} pointerEvents="none" transform={matrixString(rebasedMatrix(pose.matrix))}>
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
        {visibleMasks.map((entry) => {
          if (maskSelection && entry.id === chromeSelected[0].id) return null
          const pose = chromeScene === currentScene ? entry : (chromeScene.entry(entry.id) ?? entry)
          const node = state.doc.nodes[entry.id]
          if (!node) return null
          return (
            <g key={entry.id} pointerEvents="none" transform={matrixString(rebasedMatrix(pose.matrix))}>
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
        {uiMode === 'figma' && ownedDrag?.kind === 'move' && ownedDrag.autoLayoutDrop && (() => {
          const drop = ownedDrag.autoLayoutDrop
          return <line data-testid="auto-layout-insert-drop-indicator" data-container-id={drop.containerId}
            data-flow-mode={drop.mode} data-orientation={drop.orientation} data-insertion-index={drop.insertionIndex}
            x1={drop.line.x1 - ox} y1={drop.line.y1 - oy} x2={drop.line.x2 - ox} y2={drop.line.y2 - oy}
            stroke="#0c8ce9" strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
        })()}
        {visibleFrameTitles.map((entry) => {
          const label = frameTitleLabels.get(entry.id)
          const matchedEntry = chromeScene === currentScene ? entry : chromeScene.entry(entry.id)
          if (!matchedEntry && !exactOverlayMatches) return null
          const chromeEntry = matchedEntry ?? entry
          if (!label) {
            const node = state.doc.nodes[entry.id],
              owner = variantOwner(state.doc, node.id, stateParentMap)
            if (uiMode !== 'sketch' || !node.component || !owner) return null
            return (
              <g key={entry.id} transform={matrixString(rebasedMatrix(chromeEntry.matrix)) + ' scale(' + 1 / zoom + ')'}>
                <foreignObject x={0} y={-21} width={Math.min(Math.max(80, node.width * zoom), Math.max(80, size.width + 256))} height={17} overflow="visible">
                  <SketchVariantPills
                    editor={editor}
                    node={node}
                    owner={owner}
                    english={locale === 'en'}
                    selected={selection.has(node.id) && state.selection.length === 1}
                    editable={state.tool === 'select' && !entry.locked && !readOnly && !editor.readOnly && !isProtectedPage(state.doc, state.page) && !state.busy && !editor.interactionActive}
                  />
                </foreignObject>
              </g>
            )
          }
          const section = uiMode === 'sketch' && label.kind === 'section-title' ? state.doc.nodes[entry.id] : undefined
          const darkCanvas = isDarkCanvasBackground(paper)
          const titleNode = state.doc.nodes[entry.id]
          const titleComponent = !!(titleNode?.component || titleNode?.componentSet || titleNode?.instance)
          const titleColor = titleComponent ? (titleNode?.componentSet ? COMPONENT_SET_PURPLE : COMPONENT_PURPLE)
            : label.color === '#73778b' && darkCanvas ? '#a8a8b0' : label.color
          const shown = gpuOverlay ? 0 : 1
          return (
            <g key={entry.id} data-frame-title-owner={entry.id}
              data-frame-title-ancestors={entry.ancestors.length ? entry.ancestors.join(' ') : undefined}>
              <g transform={matrixString(rebasedMatrix(chromeEntry.matrix))}>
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
                    style={{ cursor: entry.locked ? 'default' : state.tool === 'hand' || spaceHeld ? 'grab' : 'default' }}
                    x={(label.offset.x - 6) / zoom}
                    y={(label.offset.y - 14) / zoom}
                    width={Math.min(
                      Math.max(18 / zoom, state.doc.nodes[entry.id]?.width ?? Infinity),
                      (Math.max(label.text.length, 1) * 7.5 + 12) / zoom,
                    )}
                    height={18 / zoom}
                    rx={4 / zoom}
                    fill={label.chip}
                    stroke="rgba(0, 0, 0, 0.14)"
                    strokeWidth={1 / zoom}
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
                    titleComponent
                      ? (titleNode?.componentSet ? COMPONENT_SET_PURPLE : COMPONENT_PURPLE)
                      : !hidePanChrome && (selection.has(entry.id) || hover === entry.id)
                        ? selectionColor
                        : titleColor
                  }
                  pointerEvents="all"
                  style={{ cursor: entry.locked ? 'default' : state.tool === 'hand' || spaceHeld ? 'grab' : 'default' }}
                >
                  {label.text}
                </text>
                {uiMode === 'figma' && state.doc.nodes[entry.id]?.devStatus === 'ready' && (() => {
                  const badgeText = ({ en: 'Ready for dev', 'zh-CN': '待开发' })[locale]
                  const titleEstPx = Math.max(label.text.length, 1) * 7.2 + (label.chip ? 16 : 8)
                  const badgeW = badgeText.length * 7 + 14
                  const bx = (label.offset.x + titleEstPx) / zoom
                  const by = (label.offset.y - 13) / zoom
                  return (
                    <g data-testid="canvas-dev-ready-badge" data-node-id={entry.id} pointerEvents="none">
                      <rect x={bx} y={by} width={badgeW / zoom} height={16 / zoom} rx={4 / zoom} fill="#14ae5c" />
                      <text x={bx + 7 / zoom} y={(label.offset.y - 1.5) / zoom} fontSize={10 / zoom} fontWeight={600} fill="#ffffff">
                        {badgeText}
                      </text>
                    </g>
                  )
                })()}
              </g>
            </g>
          )
        })}
      </g>
      <g
        data-canvas-camera-pan={panMarker}
        data-canvas-pan-ox={ox || undefined}
        data-canvas-pan-oy={oy || undefined}
        transform={`translate(${rebasedViewX} ${rebasedViewY}) scale(${zoom})`}
        visibility={exactOverlayMatches || ownedDrag?.kind === 'width' ? 'visible' : 'hidden'}
      >
        {!utilityRebased && (ox || oy) ? <g transform={`translate(${-ox} ${-oy})`}>{utilityOverlay}</g> : utilityOverlay}
        {state.tool === 'eraser' && cursor && !utilityOverlay && (
          <circle
            data-testid="eraser-brush"
            cx={cursor.x - ox}
            cy={cursor.y - oy}
            r={ERASER_SCREEN_PX / zoom}
            fill="#0d99ff18"
            stroke={PEN_BLUE}
            strokeWidth={1 / zoom}
            pointerEvents="none"
          />
        )}
        {!utilityRebased && (ox || oy) ? <g transform={`translate(${-ox} ${-oy})`}>{utilityPins}</g> : utilityPins}
        {!hidePanChrome &&
          widthNode && (() => {
            const m = rebasedMatrix(worldMatrix(state.doc, widthNode.id, stateParentMap))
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
              points={r.points.map((p) => `${p.x - ox},${p.y - oy}`).join(' ')}
              fill="#0d99ff14"
              stroke="#0d99ff55"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
              data-testid="layout-grid-cell"
            />
          ))
        })()}
        {authoredLayoutGrids}
        {zoom <= 16 &&
          !hidePanChrome &&
          hover &&
          (!selection.has(hover) || layerPickerOnly) &&
          hover !== measurementTarget &&
          !dragRef.current &&
          (() => {
            const e = hoverEntry
            const node = hoverNode
            if (!e || !node) return null
            const color = node.mask ? MASK_OUTLINE_GREEN : componentChromeNode(node) ? COMPONENT_PURPLE
              : uiMode === 'sketch' ? SKETCH_SELECTION : HOVER_BLUE
            const points = selectionMemberCorners(state.doc, hover, e.matrix)
            if (!points) return null
            // Text hover is Figma's bottom underline; masks keep their green
            // role outline. Shapes use the authored contour instead of a box.
            if (node.kind === 'text') {
              const a = apply(e.matrix, { x: 0, y: node.height }), b = apply(e.matrix, { x: node.width, y: node.height })
              return <path data-testid="canvas-hover-outline" data-chrome="hover" data-node-id={hover}
                d={`M${a.x - ox} ${a.y - oy} L${b.x - ox} ${b.y - oy}`} stroke={color} strokeWidth={2 / zoom}
                fill="none" pointerEvents="none" />
            }
            if (hoverAuthoredPath) {
              return <path data-testid="canvas-hover-outline" data-chrome="hover" data-node-id={hover}
                d={hoverAuthoredPath} fill="none" stroke={color} strokeWidth={2 / zoom} strokeLinejoin="round"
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
                  points={points.map(point => `${point.x - ox},${point.y - oy}`).join(' ')}
                  fill="none"
                  stroke={color}
                  strokeWidth={HOVER_STROKE_PX}
                  strokeDasharray={hoverContainerKind === 'group' ? '4 3' : '6 3'}
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              )
            }
            const d = crispOutlinePath(
              ox || oy ? points.map(point => ({ x: point.x - ox, y: point.y - oy })) : points,
              ox || oy ? { x: rebasedViewX, y: rebasedViewY, zoom } : displayView,
              HOVER_STROKE_PX,
            )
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
          const e = hoverEntry
          const node = hoverNode
          if (!e || !node) return null
          const points = selectionMemberCorners(state.doc, hover, e.matrix)
          if (!points) return null
          const color = node.mask ? MASK_OUTLINE_GREEN : componentChromeNode(node) ? COMPONENT_PURPLE
            : uiMode === 'sketch' ? SKETCH_SELECTION : HOVER_BLUE
          let content: React.ReactNode = null
          if (node.kind === 'text') {
            const a = apply(e.matrix, { x: 0, y: node.height }), b = apply(e.matrix, { x: node.width, y: node.height })
            const clipped = clipSegmentToViewport(
              { x: a.x * zoom + displayView.x, y: a.y * zoom + displayView.y },
              { x: b.x * zoom + displayView.x, y: b.y * zoom + displayView.y },
              size.width,
              size.height,
              32,
            )
            if (clipped) {
              content = (
                <path
                  data-testid="canvas-hover-outline"
                  data-chrome="hover"
                  data-node-id={hover}
                  d={`M${clipped.a.x} ${clipped.a.y} L${clipped.b.x} ${clipped.b.y}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  pointerEvents="none"
                />
              )
            }
          } else if (hoverAuthored.length > 0) {
            const d = clippedScreenContourPath(hoverAuthored, e.matrix, displayView, size.width, size.height)
            if (d) {
              content = (
                <path
                  data-testid="canvas-hover-outline"
                  data-chrome="hover"
                  data-node-id={hover}
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  fillRule="evenodd"
                  pointerEvents="none"
                />
              )
            }
          } else {
            const hoverContainerKind = !node.mask
              ? node.kind === 'group'
                ? 'group'
                : node.layout?.mode && node.layout.mode !== 'none'
                  ? 'auto-layout'
                  : null
              : null
            const d = clippedScreenEdgesPath(points, displayView, size.width, size.height)
            if (d) {
              content = (
                <path
                  data-testid="canvas-hover-outline"
                  data-chrome="hover"
                  data-hover-container={hoverContainerKind ?? undefined}
                  data-node-id={hover}
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={HOVER_STROKE_PX}
                  strokeDasharray={hoverContainerKind ? (hoverContainerKind === 'group' ? '4 3' : '6 3') : undefined}
                  shapeRendering={hoverContainerKind ? undefined : 'crispEdges'}
                  pointerEvents="none"
                />
              )
            }
          }
          if (!content) return null
          return (
            <g data-canvas-camera-pan={panMarker ? 'screen' : undefined}>
              {content}
            </g>
          )
        })()}
    </>
  )
})
