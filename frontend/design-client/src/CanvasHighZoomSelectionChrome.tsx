import React from 'react'
import type { CanvasCamera } from './canvas-camera'
import type { canvasText } from './canvas-interface-messages'
import type { canvasLayerFeedback } from './canvas-layer-feedback'
import type { Drag } from './canvas-types'
import { LockedSelectionChrome, SelectionScaleHandles } from './CanvasChromePrimitives'
import { dispatchEditorCommand } from './editor-commands'
import type { Editor, EditorState } from './engine'
import { clipSegmentToViewport, clippedScreenEdgesPath, crispScreenOutlinePath } from './kernel/gpu/canvas-overlay'
import type { Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { COMPONENT_PURPLE, SELECTION_BLUE, SELECTION_MEMBER_STROKE_PX, SELECTION_UNION_STROKE_PX } from './selection-blue'
import type { selectionHandles } from './selection-handles'

export function CanvasHighZoomSelectionChrome({
  zoom,
  selectionChromeOn,
  displayView,
  spatialOutline,
  drawnCorners,
  selectionDash,
  cropFrame,
  cameraFreeFlag,
  selectionFeedback,
  chromeSelected,
  showSelectionChrome,
  heldRotationMembers,
  chromeSelectionMembers,
  uiMode,
  state,
  size,
  documentChromeOpacity,
  selectionColor,
  selectionChromeKind,
  selectionAccent,
  locale,
  editor,
  showTransformHandles,
  drawnHandles,
  canRotateSelection,
  showRotationOrigin,
  originVisible,
  dragRef,
  originWorld,
  setOrigin,
  chromeCopy,
  onStart,
  lineWorldEndpoints,
  onStartLineEndpoint,
}: {
  zoom: number
  selectionChromeOn: boolean
  displayView: CanvasCamera
  spatialOutline: Point[] | null | undefined
  drawnCorners: Point[]
  selectionDash: string | undefined
  cropFrame: boolean
  cameraFreeFlag: boolean
  selectionFeedback: ReturnType<typeof canvasLayerFeedback>
  chromeSelected: readonly { id: string }[]
  showSelectionChrome: boolean
  heldRotationMembers: readonly (Point[] | null | undefined)[] | null | undefined
  chromeSelectionMembers: readonly { corners: Point[] | null }[]
  uiMode: 'figma' | 'sketch'
  state: Omit<EditorState, 'view'>
  size: { width: number; height: number }
  documentChromeOpacity: number
  selectionColor: string
  selectionChromeKind: string | undefined
  selectionAccent: string
  locale: 'zh-CN' | 'en'
  editor: Editor
  showTransformHandles: boolean
  drawnHandles: ReturnType<typeof selectionHandles>
  canRotateSelection: boolean
  showRotationOrigin: boolean
  originVisible: boolean
  dragRef: React.MutableRefObject<Drag | null>
  originWorld: () => Point
  setOrigin: (next: { x: number; y: number }, visible?: boolean) => void
  chromeCopy: (typeof canvasText)[keyof typeof canvasText]
  onStart: (e: React.PointerEvent, kind: Drag['kind'], handle?: number) => void
  lineWorldEndpoints?: readonly [Point, Point] | null
  onStartLineEndpoint?: (e: React.PointerEvent, index: 0 | 1) => void
}) {
  if (!(zoom > 16 && selectionChromeOn)) return null
  const toScreen = (p: Point): Point => ({ x: p.x * zoom + displayView.x, y: p.y * zoom + displayView.y })
  const outlineCorners = spatialOutline ?? drawnCorners
  const dashedOutline = selectionDash ?? (cropFrame ? '5 3' : undefined)
  const lineScreenEnds = lineWorldEndpoints ? [toScreen(lineWorldEndpoints[0]), toScreen(lineWorldEndpoints[1])] as const : null
  return (
    <g
      data-canvas-camera-pan={cameraFreeFlag ? 'screen' : undefined}
      className="selection selection-screen-chrome"
      data-screen-zoom={zoom}
      data-screen-vx={displayView.x}
      data-screen-vy={displayView.y}
      data-selection-readonly={selectionFeedback.readOnly}
      data-selection-locked={selectionFeedback.locked || undefined}
      data-selection-count={chromeSelected.length}
      data-selection-accent={selectionAccent === COMPONENT_PURPLE ? 'component' : undefined}
    >
      {showSelectionChrome &&
        chromeSelected.length > 1 &&
        chromeSelected.map((entry, index) => {
          const geometric = heldRotationMembers?.[index] ?? chromeSelectionMembers[index].corners
          if (!geometric?.length) return null
          const reference = uiMode === 'sketch' && state.alignmentReference === entry.id
          const strokePx = reference ? 2 * SELECTION_MEMBER_STROKE_PX : SELECTION_MEMBER_STROKE_PX
          const d = crispScreenOutlinePath(geometric, displayView, size.width, size.height, strokePx)
          return (
            <path
              key={entry.id}
              data-testid="canvas-selection-member"
              data-node-id={entry.id}
              d={d}
              opacity={documentChromeOpacity}
              data-alignment-reference={reference || undefined}
              fill={selectionColor}
              stroke="none"
              shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined}
              pointerEvents="none"
            />
          )
        })}
      {showSelectionChrome &&
        (lineScreenEnds ? (
          <line
            data-testid="canvas-selection-outline"
            data-selection-role="object"
            data-selection-chrome={selectionChromeKind}
            opacity={documentChromeOpacity}
            x1={lineScreenEnds[0].x}
            y1={lineScreenEnds[0].y}
            x2={lineScreenEnds[1].x}
            y2={lineScreenEnds[1].y}
            stroke={selectionAccent}
            strokeWidth={SELECTION_UNION_STROKE_PX}
            strokeDasharray={dashedOutline}
            pointerEvents="none"
          />
        ) : dashedOutline ? (
          <path
            data-testid="canvas-selection-outline"
            data-selection-role={chromeSelected.length > 1 ? 'union' : 'object'}
            data-selection-chrome={selectionChromeKind}
            data-selection-held={heldRotationMembers ? 'texture' : undefined}
            opacity={cropFrame ? 1 : documentChromeOpacity}
            d={clippedScreenEdgesPath(outlineCorners, displayView, size.width, size.height)}
            fill="none"
            stroke={selectionAccent}
            strokeWidth={SELECTION_UNION_STROKE_PX}
            strokeDasharray={dashedOutline}
            strokeLinejoin="miter"
            shapeRendering="crispEdges"
            pointerEvents="none"
          />
        ) : (
          <path
            data-testid="canvas-selection-outline"
            data-selection-role={chromeSelected.length > 1 ? 'union' : 'object'}
            data-selection-chrome={selectionChromeKind}
            data-selection-held={heldRotationMembers ? 'texture' : undefined}
            opacity={cropFrame ? 1 : documentChromeOpacity}
            d={crispScreenOutlinePath(outlineCorners, displayView, size.width, size.height, SELECTION_UNION_STROKE_PX)}
            fill={selectionAccent}
            stroke="none"
            shapeRendering="crispEdges"
            pointerEvents="none"
          />
        ))}
      {showSelectionChrome && selectionFeedback.locked && (
        <LockedSelectionChrome
          mode={uiMode}
          corners={outlineCorners}
          zoom={zoom}
          project={toScreen}
          label={locale === 'en' ? 'Unlock' : '解锁图层'}
          onUnlock={() => {
            if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
            void dispatchEditorCommand(editor, 'unlock-selection')
          }}
        />
      )}
      {showTransformHandles && lineScreenEnds && onStartLineEndpoint && lineScreenEnds.map((pt, index) => (
        <g key={`line-endpoint-${index}`} opacity={documentChromeOpacity}>
          <circle
            cx={pt.x}
            cy={pt.y}
            r={10}
            fill="transparent"
            pointerEvents="all"
            style={{ cursor: 'move' }}
            onPointerDown={(e) => {
              e.stopPropagation()
              onStartLineEndpoint(e, index as 0 | 1)
            }}
          />
          <circle
            data-testid={`line-endpoint-${index}`}
            cx={pt.x}
            cy={pt.y}
            r={4.5}
            fill="white"
            stroke={selectionAccent}
            strokeWidth={1.25}
            pointerEvents="none"
          />
        </g>
      ))}
      {showTransformHandles && !lineScreenEnds &&
        drawnHandles.map((h) => {
          const a = toScreen(h.point),
            b = toScreen(h.next)
          const clipped = clipSegmentToViewport(a, b, size.width, size.height, 24)
          if (!clipped) return null
          return (
            <line
              key={`edge-${h.index}`}
              data-testid={`resize-edge-${h.index}`}
              x1={clipped.a.x}
              y1={clipped.a.y}
              x2={clipped.b.x}
              y2={clipped.b.y}
              stroke="transparent"
              strokeWidth={8}
              pointerEvents="stroke"
              style={{ cursor: h.edgeCursor }}
              onPointerDown={(e) => {
                e.stopPropagation()
                onStart(e, 'resize', h.index + 4)
              }}
            />
          )
        })}
      {showTransformHandles && !lineScreenEnds &&
        canRotateSelection &&
        state.tool !== 'scale' &&
        drawnHandles.map((h) => (
          <g key={`rotate-${h.index}`} className="selection-rotate">
            <polygon
              data-testid={`rotate-corner-${h.index}`}
              data-anchor-x={h.rotateAnchor.x}
              data-anchor-y={h.rotateAnchor.y}
              points={h.rotatePoints
                .map((p) => {
                  const s = toScreen(p)
                  return `${s.x},${s.y}`
                })
                .join(' ')}
              fill="transparent"
              pointerEvents="all"
              style={{ cursor: h.rotateCursor }}
              onPointerDown={(e) => {
                e.stopPropagation()
                onStart(e, 'rotate', h.index)
              }}
            />
          </g>
        ))}
      {showTransformHandles && !lineScreenEnds && (
        <SelectionScaleHandles
          handles={drawnHandles}
          figma={uiMode === 'figma'}
          zoom={zoom}
          opacity={documentChromeOpacity}
          project={toScreen}
          accent={selectionDash || selectionAccent === COMPONENT_PURPLE ? selectionAccent : undefined}
          onResize={(event, index) => {
            event.stopPropagation()
            onStart(event, 'resize', index)
          }}
        />
      )}
      {showRotationOrigin &&
        originVisible &&
        (() => {
          const p = toScreen(dragRef.current?.kind === 'rotate' ? dragRef.current.rotationCenter! : originWorld())
          return (
            <g
              data-testid="rotation-origin"
              style={{ cursor: 'move' }}
              onPointerDown={(e) => {
                e.stopPropagation()
                onStart(e, 'pivot')
              }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                setOrigin({ x: 0.5, y: 0.5 }, true)
              }}
            >
              <g transform={`translate(${p.x} ${p.y})`}>
                <circle r={10} fill="transparent" pointerEvents="all" />
                <circle r={5} fill="white" stroke={SELECTION_BLUE} strokeWidth={1} />
                <path d="M-9 0H9 M0 -9V9" fill="none" stroke={SELECTION_BLUE} strokeWidth={1} />
                <title>{chromeCopy.rotateOrigin}</title>
              </g>
            </g>
          )
        })()}
    </g>
  )
}
