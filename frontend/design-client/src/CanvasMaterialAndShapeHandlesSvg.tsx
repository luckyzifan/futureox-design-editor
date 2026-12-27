import React, { memo } from 'react'
import { rebaseMatrix } from './canvas-rebase'
import { presentChrome } from './english-chrome'
import { blurStopOffset, insertBlurStop } from './blur-settings'
import type { canvasText } from './canvas-interface-messages'
import { toggleSketchCornerMaxRadius } from './canvas-handle-double-click'
import {
  canvasGradientEdit,
  cornerDisplayRadii,
  cornerHandlePoint,
  firstGlass,
  glassHandleWorld,
  gradientAngleHandle,
  gradientCenterPoint,
  gradientCrossHandle,
  gradientEndpoints,
  gradientOffsetAtLocal,
  gradientStopPoint,
  gradientSupportsCrossAxis,
  insertGradientStop,
  readGradientCrossRadius,
  rectangleCornerTarget,
  type CornerIndex,
} from './canvas-material-handles'
import { shapeParameters, type Drag, type GradientStopKeyboardTarget } from './canvas-types'
import { concentricParentRadius } from './concentric-parent'
import type { Editor, EditorState } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { apply, inverse, matrixString, regularShapeCountHandlePoint, type ParentMap } from './geometry'
import { gradientCanvasEditing, selectGradientCanvasMeshPoint, selectGradientCanvasStop, type gradientCanvasEdit } from './gradient-canvas-edit'
import { reconcilePaintRowBindings } from './paint-row-clipboard'
import { meshPointToLocal } from './mesh-gradient'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import {
  ellipseArcClosed,
  ellipseHandlePoints,
  polygonCornerRadiusHandlePoint,
  rectangleCornerIndices,
  showEllipseHandles,
  showPolygonStarHandles,
} from './shape-control-handles'
import { LINE_ENDPOINT_CURSOR, lineEndpointVertices } from './line-endpoint-handles'
import { rotatedResizeCursor } from './rotated-cursor'
import { SketchFadeHandles } from './SketchFadeHandles'
import { canUseSketchFade } from './SketchFadeSection'

export const CanvasMaterialAndShapeHandlesSvg = memo(function CanvasMaterialAndShapeHandlesSvg({
  showTransformHandles,
  showLineEndpoints,
  canTransform,
  state,
  chromeSelected,
  selected,
  chromeDocument,
  dragRef,
  hover,
  armedShapeId,
  zoom,
  selectionColor,
  chromeCopy,
  editor,
  editingFade,
  blurEffectIndex,
  blurStopIndex,
  onSelectBlurStop,
  locale,
  uiMode,
  gradientEdit,
  gradientKeyboardTarget,
  world,
  onStartParameter,
  origin,
}: {
  showTransformHandles: boolean
  /** The selected layer is a two-point line/arrow: show its free endpoints
   * instead of the 2D transform frame. */
  showLineEndpoints: boolean
  canTransform: boolean
  state: Omit<EditorState, 'view'>
  chromeSelected: readonly { id: string; matrix: Matrix }[]
  selected: readonly { id: string; matrix: Matrix }[]
  chromeDocument: DesignDocument
  dragRef: React.MutableRefObject<Drag | null>
  hover: string | null
  /** A polygon or star just drawn while its tool is still armed: hover is not
   * published under a creation tool, so its parameters show without it. */
  armedShapeId: string | undefined
  zoom: number
  selectionColor: string
  chromeCopy: (typeof canvasText)[keyof typeof canvasText]
  editor: Editor
  editingFade: boolean
  blurEffectIndex: number | undefined
  blurStopIndex: number | undefined
  onSelectBlurStop: ((index: number) => void) | undefined
  locale: 'zh-CN' | 'en'
  uiMode: 'figma' | 'sketch'
  gradientEdit: ReturnType<typeof gradientCanvasEdit>
  gradientKeyboardTarget: GradientStopKeyboardTarget | null
  world: (event: { clientX: number; clientY: number }) => Point
  onStartParameter: (e: React.PointerEvent, handle: number | undefined, nodeId: string) => void
  origin?: Point
}) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const displayMatrix = (m: Matrix) => rebaseMatrix(m, ox, oy)
  const readOnly = useEditorReadOnly(editor)
  const editBlocked = () => readOnly || editor.readOnly || state.busy || editor.state.busy || editor.interactionActive
  const canSelectHandle = (event: React.PointerEvent) => event.button === 0 && event.isPrimary !== false && !editBlocked()
  // One parent index per render, however many layers draw the guide; the editor
  // keeps it with the published snapshot.
  let chromeParents: ParentMap | undefined
  // A second pointer pressed on another handle may be rejected by Canvas while
  // the owning parameter drag stays active; only its real owner may write it.
  const ownedParameterDrag = (event: React.PointerEvent): Drag | null => {
    const active = dragRef.current
    return active?.kind === 'parameter' && active.pointerId === event.pointerId ? active : null
  }
  const concentricReference = (entry: { id: string; matrix: Matrix }, node: DesignNode, keyPrefix = '') => {
    const radius = Math.min(concentricParentRadius(chromeDocument, node.id, chromeParents ??= editor.parentMap(chromeDocument)) ?? 0, Math.min(node.width, node.height) / 2)
    return <g key={`${keyPrefix}concentric-parent-reference-${node.id}`} data-testid="concentric-parent-reference" data-node-id={node.id} data-parent-radius={radius}
      transform={matrixString(displayMatrix(entry.matrix))}>
      <rect x={0} y={0} width={Math.max(1, node.width)} height={Math.max(1, node.height)}
        rx={radius} ry={radius} fill="none" stroke={selectionColor} strokeWidth={1 / zoom}
        strokeDasharray={`${4 / zoom} ${3 / zoom}`} opacity={0.72} pointerEvents="none" />
      <title>{presentChrome('同心圆角跟随父级圆角', locale)}</title>
    </g>
  }
  return (
    <>
      {showLineEndpoints && chromeSelected.length === 1 && (() => {
        const n = chromeDocument.nodes[chromeSelected[0].id]
        const endpoints = lineEndpointVertices(n)
        if (!endpoints) return null
        const beginLineEndpoint = (event: React.PointerEvent, parameter: 'lineStart' | 'lineEnd', history: string) => {
          event.stopPropagation()
          onStartParameter(event, undefined, n.id)
          const active = ownedParameterDrag(event)
          if (active) {
            active.parameter = parameter
            active.gestureCursor = LINE_ENDPOINT_CURSOR
            editor.begin(history)
          }
        }
        return ([
          ['start', 'Start', endpoints.start, 'lineStart', chromeCopy.lineEndpointStart, '拖动调整直线起点'],
          ['end', 'End', endpoints.end, 'lineEnd', chromeCopy.lineEndpointEnd, '拖动调整直线终点'],
        ] as const).map(([endpoint, field, vertex, parameter, title, history]) => {
          const p = apply(displayMatrix(chromeSelected[0].matrix), vertex)
          return <g key={endpoint} data-line-endpoint={endpoint} data-node-id={n.id}>
            <circle data-testid={`shape-line${field}-hit`} cx={p.x} cy={p.y} r={11 / zoom}
              fill="transparent" stroke="none" style={{ cursor: LINE_ENDPOINT_CURSOR }}
              onPointerDown={event => beginLineEndpoint(event, parameter, history)} />
            <circle data-testid={`shape-line${field}-handle`} data-node-id={n.id}
              cx={p.x} cy={p.y} r={5 / zoom} fill="white" stroke={selectionColor} strokeWidth={1 / zoom}
              style={{ cursor: LINE_ENDPOINT_CURSOR, pointerEvents: 'none' }}>
              <title>{title}</title>
            </circle>
          </g>
        })
      })()}
      {showTransformHandles &&
        state.tool !== 'scale' &&
        chromeSelected.length === 1 &&
        ['ellipse', 'polygon', 'star'].includes(chromeDocument.nodes[chromeSelected[0].id].kind) &&
        !chromeDocument.nodes[chromeSelected[0].id].network &&
        (() => {
          const n = chromeDocument.nodes[chromeSelected[0].id]
          const angle = Math.PI / n.points - Math.PI / 2
          const liveDrag = dragRef.current
          const draggingShape =
            liveDrag?.kind === 'parameter' &&
            liveDrag.node?.id === n.id &&
            liveDrag.parameter !== undefined &&
            shapeParameters.has(liveDrag.parameter)
          if (liveDrag && !draggingShape) return null
          const hovered = hover === n.id || armedShapeId === n.id
          const handles: { field: NonNullable<Drag['parameter']>; point: Point; history: string; title: string }[] = []
          if (n.kind === 'ellipse') {
            const closed = ellipseArcClosed(n.arc)
            if (!showEllipseHandles(closed, hovered, draggingShape)) return null
            const copy = {
              arcStart: ['拖动调整圆弧起始角', chromeCopy.arcStart],
              arcSweep: ['拖动调整圆弧扫过角', chromeCopy.arcSweep],
              arcInner: ['拖动调整圆环内径', chromeCopy.arcInner],
            } as const
            for (const handle of ellipseHandlePoints(n.width, n.height, n.arc, closed, 14 / zoom))
              handles.push({ field: handle.field, point: handle.point, history: copy[handle.field][0], title: copy[handle.field][1] })
          } else if (showPolygonStarHandles(hovered, draggingShape)) {
            handles.push(
              {
                field: 'cornerRadius',
                point: polygonCornerRadiusHandlePoint(
                  n.width,
                  n.height,
                  n.points,
                  n.kind === 'star' ? 'star' : 'polygon',
                  n.innerRadius,
                  n.cornerRadius ?? 0,
                  n.smoothing,
                ),
                history: '拖动调整顶点圆角',
                title: chromeCopy.cornerRadiusHandle,
              },
              { field: 'points', point: regularShapeCountHandlePoint(n.width, n.height, n.points, n.kind === 'star' ? 'star' : 'polygon', n.innerRadius), history: '拖动调整顶点数量', title: chromeCopy.vertexCount },
              ...(n.kind === 'star'
                ? [
                    {
                      field: 'innerRadius' as const,
                      point: {
                        x: n.width / 2 + Math.cos(angle) * (n.width / 2) * n.innerRadius,
                        y: n.height / 2 + Math.sin(angle) * (n.height / 2) * n.innerRadius,
                      },
                      history: '拖动调整星形内半径',
                      title: chromeCopy.starInner,
                    },
                  ]
                : []),
            )
          }
          if (!handles.length) return null
          return handles.map(({ field, point, history, title }) => {
            const p = apply(displayMatrix(chromeSelected[0].matrix), point)
            const cursor = field === 'points' ? rotatedResizeCursor(0, 1, chromeSelected[0].matrix) : 'crosshair'
            const beginShapeDrag = (e: React.PointerEvent) => {
              e.stopPropagation()
              onStartParameter(e, undefined, n.id)
              const active = ownedParameterDrag(e)
              if (active) {
                active.parameter = field
                editor.begin(history)
              }
            }
            return (
              <g key={field} data-shape-handle={field} data-node-id={n.id}>
                {/* A 22px screen-space hit target keeps the handle reachable
                    while the pointer crosses outside the authored contour. */}
                <circle cx={p.x} cy={p.y} r={11 / zoom} fill="transparent" stroke="none"
                  data-shape-handle-hit={field} style={{ cursor }} onPointerDown={beginShapeDrag} />
                <circle
                  data-testid={`shape-${field}-handle`}
                  data-node-id={n.id}
                  cx={p.x}
                  cy={p.y}
                  r={5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1 / zoom}
                  style={{ cursor, pointerEvents: 'none' }}
                  onPointerDown={beginShapeDrag}
                >
                  <title>{title}</title>
                </circle>
              </g>
            )
          })
        })()}
      {canTransform &&
        state.tool !== 'scale' &&
        chromeSelected.length === 1 &&
        (() => {
          const n = chromeDocument.nodes[chromeSelected[0].id]
          if (!n) return null
          const worldPoint = (local: { x: number; y: number }) => apply(displayMatrix(chromeSelected[0].matrix), local)
          const beginMaterial = (
            event: React.PointerEvent,
            parameter: NonNullable<Drag['parameter']>,
            handle: number | undefined,
            history: string,
            fill?: number,
            stop?: number,
            channel?: 'fill' | 'stroke',
          ) => {
            event.stopPropagation()
            onStartParameter(event, handle, n.id)
            const active = ownedParameterDrag(event)
            if (active) {
              active.parameter = parameter
              active.materialFill = fill
              active.materialChannel = channel
              active.materialStop = stop
              editor.begin(history)
            }
          }
          if (editingFade && state.sketchFadeEdit?.id === n.id && n.sketchFade?.enabled && canUseSketchFade(n))
            return (
              <SketchFadeHandles
                editor={editor}
                matrix={chromeSelected[0].matrix}
                node={n}
                zoom={zoom}
                selected={state.sketchFadeEdit.stop}
                world={world}
                begin={(event, handle, index) => beginMaterial(event, handle, index, '调整渐隐')}
                origin={origin}
              />
            )
          const activeBlur = blurEffectIndex === undefined ? undefined : n.effects[blurEffectIndex]
          if (activeBlur?.visible && (activeBlur.gradientBlur || activeBlur.zoomBlur)) {
            const gradient = activeBlur.gradientBlur
            if (gradient) {
              const a = worldPoint({ x: gradient.start[0], y: gradient.start[1] })
              const b = worldPoint({ x: gradient.end[0], y: gradient.end[1] })
              const overlap = Math.hypot(a.x - b.x, a.y - b.y) * zoom < 13
              const stops = gradient.sketch?.stops
              const radialBlur = gradient.sketch?.shape === 'radial'
              const ellipseRatio = radialBlur
                ? (gradient.sketch?.ellipse && gradient.sketch.ellipse > 0 ? gradient.sketch.ellipse : 1)
                : 1
              const blurCenter = { x: gradient.start[0], y: gradient.start[1] }
              const blurAxis = { x: gradient.end[0] - gradient.start[0], y: gradient.end[1] - gradient.start[1] }
              const blurAcross = { x: -blurAxis.y / ellipseRatio, y: blurAxis.x / ellipseRatio }
              const ellipsePath = radialBlur
                ? Array.from({ length: 65 }, (_, index) => {
                    const turn = (index / 64) * Math.PI * 2
                    const point = {
                      x: blurCenter.x + blurAxis.x * Math.cos(turn) + blurAcross.x * Math.sin(turn),
                      y: blurCenter.y + blurAxis.y * Math.cos(turn) + blurAcross.y * Math.sin(turn),
                    }
                    const p = worldPoint(point)
                    return `${index ? 'L' : 'M'} ${p.x} ${p.y}`
                  }).join(' ') + ' Z'
                : null
              const aspectPoint = radialBlur
                ? worldPoint({ x: blurCenter.x + blurAcross.x, y: blurCenter.y + blurAcross.y })
                : { x: a.x, y: a.y }
              const addStop = (event: React.PointerEvent<SVGLineElement>) => {
                if (event.button !== 0 || event.isPrimary === false || editBlocked() || !selected[0] || blurEffectIndex === undefined) return
                event.stopPropagation()
                let inv: Matrix
                try {
                  inv = inverse(selected[0].matrix)
                } catch {
                  return
                }
                const local = apply(inv, world(event))
                if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return
                let index: number | undefined
                editor.updateProperties(
                  [n.id],
                  (node) => {
                    const current = node.effects[blurEffectIndex]
                    const ramp = current?.gradientBlur
                    if (current?.id === activeBlur.id && ramp?.sketch)
                      index = insertBlurStop(ramp.sketch.stops, blurStopOffset(ramp, local))
                  },
                  '添加模糊停靠点',
                )
                if (index !== undefined) onSelectBlurStop?.(index)
              }
              return (
                <g data-testid="blur-edit-handles">
                  <line className="blur-axis" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={1 / zoom} pointerEvents="none" />
                  {ellipsePath && (
                    <>
                      <path
                        data-testid="blur-ellipse-ring"
                        d={ellipsePath}
                        fill="none"
                        stroke={selectionColor}
                        strokeWidth={1 / zoom}
                        pointerEvents="none"
                      />
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={aspectPoint.x}
                        y2={aspectPoint.y}
                        stroke={selectionColor}
                        strokeWidth={1 / zoom}
                        strokeDasharray={`${3 / zoom} ${3 / zoom}`}
                        pointerEvents="none"
                      />
                      <circle
                        className="blur-anchor"
                        data-testid="blur-aspect-handle"
                        cx={aspectPoint.x}
                        cy={aspectPoint.y}
                        r={5 / zoom}
                        strokeWidth={1 / zoom}
                        style={{ cursor: 'crosshair' }}
                        onPointerDown={(event) => beginMaterial(event, 'blurAspect', blurEffectIndex, '调整模糊椭圆')}
                      >
                        <title>{chromeCopy.blurAspect}</title>
                      </circle>
                    </>
                  )}
                  {stops && (
                    <line
                      data-testid="blur-stop-axis"
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke="transparent"
                      strokeWidth={12 / zoom}
                      pointerEvents="stroke"
                      style={{ cursor: 'crosshair' }}
                      onPointerDown={addStop}
                    />
                  )}
                  {stops?.map((stop, index) => {
                    if (stop.offset === 0 || stop.offset === 1) return null
                    return (
                      <circle
                        key={index}
                        className={`blur-anchor${index === blurStopIndex ? ' blur-stop-selected' : ''}`}
                        data-testid={`blur-stop-${index}`}
                        cx={a.x + (b.x - a.x) * stop.offset}
                        cy={a.y + (b.y - a.y) * stop.offset}
                        r={5 / zoom}
                        strokeWidth={1 / zoom}
                        style={{ cursor: 'move' }}
                        onPointerDown={(event) => {
                          if (canSelectHandle(event)) onSelectBlurStop?.(index)
                          beginMaterial(event, 'blurStop', blurEffectIndex, '调整模糊停靠点')
                          const active = ownedParameterDrag(event)
                          if (active) active.blurStop = index
                        }}
                      />
                    )
                  })}
                  {([
                    ['start', a],
                    ['end', b],
                  ] as const).map(([endpoint, point]) => (
                    <circle
                      key={endpoint}
                      className="blur-anchor"
                      data-testid={`blur-${endpoint}-handle`}
                      cx={point.x}
                      cy={point.y}
                      r={(endpoint === 'start' && overlap ? 11 : 6) / zoom}
                      strokeWidth={1 / zoom}
                      style={{ cursor: 'crosshair' }}
                      onPointerDown={(event) => {
                        if (canSelectHandle(event)) {
                          const edge = stops?.findIndex((stop) => stop.offset === (endpoint === 'start' ? 0 : 1)) ?? -1
                          if (edge >= 0) onSelectBlurStop?.(edge)
                        }
                        beginMaterial(event, 'blurEndpoint', blurEffectIndex, '调整模糊端点')
                        const active = ownedParameterDrag(event)
                        if (active) active.blurEndpoint = endpoint
                      }}
                    >
                      <title>
                        {locale === 'en'
                          ? endpoint === 'start'
                            ? 'Blur start'
                            : 'Blur end'
                          : endpoint === 'start'
                            ? '模糊起点'
                            : '模糊终点'}
                      </title>
                    </circle>
                  ))}
                </g>
              )
            }
            const [x, y] = activeBlur.zoomBlur!.center
            const origin = worldPoint({ x: x * n.width, y: y * n.height })
            return (
              <g data-testid="blur-edit-handles">
                <circle
                  className="blur-anchor zoom-blur-origin"
                  data-testid="zoom-blur-origin-handle"
                  cx={origin.x}
                  cy={origin.y}
                  r={7 / zoom}
                  strokeWidth={1 / zoom}
                  style={{ cursor: 'crosshair' }}
                  onPointerDown={(event) => beginMaterial(event, 'zoomBlurCenter', blurEffectIndex, '调整缩放模糊焦点')}
                >
                  <title>{locale === 'en' ? 'Zoom blur origin' : '缩放模糊焦点'}</title>
                </circle>
                <path
                  className="zoom-blur-crosshair"
                  pointerEvents="none"
                  strokeWidth={1 / zoom}
                  d={`M ${origin.x - 10 / zoom} ${origin.y} h ${20 / zoom}\n                      M ${origin.x} ${origin.y - 10 / zoom} v ${20 / zoom}`}
                />
              </g>
            )
          }
          const marks: React.ReactNode[] = []
          if (uiMode === 'sketch' && n.autoCorners) marks.push(concentricReference(chromeSelected[0], n))
          if (rectangleCornerTarget(n) && !(uiMode === 'sketch' && n.autoCorners)) {
            const cornerDrag =
              dragRef.current?.kind === 'parameter' &&
              dragRef.current.parameter === 'rectangleCorner' &&
              dragRef.current.node?.id === n.id
            const corners = rectangleCornerIndices(uiMode, n.radii, hover === n.id, !!cornerDrag)
            corners.forEach((index) => {
              const p = worldPoint(cornerHandlePoint(n.width, n.height, cornerDisplayRadii(n), index, 14 / zoom))
              marks.push(
                <circle
                  key={`corner-${index}`}
                  className={
                    uiMode === 'sketch' && hover !== n.id && dragRef.current?.parameter !== 'rectangleCorner'
                      ? 'sketch-inactive-corner'
                      : undefined
                  }
                  data-testid={`corner-radius-${index}`}
                  cx={p.x}
                  cy={p.y}
                  r={5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1 / zoom}
                  shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined}
                  style={{ cursor: 'crosshair' }}
                  onDoubleClick={
                    uiMode !== 'sketch'
                      ? undefined
                      : (event) => {
                          event.stopPropagation()
                          if (event.button !== 0 || editBlocked()) return
                          const single = event.metaKey || event.ctrlKey
                          toggleSketchCornerMaxRadius(editor, [n.id], single ? (index as CornerIndex) : undefined)
                        }
                  }
                  onPointerDown={(event) => beginMaterial(event, 'rectangleCorner', index, '调整圆角')}
                >
                  <title>{chromeCopy.rectangleCorner}</title>
                </circle>,
              )
            })
          }
          const glass = uiMode === 'sketch' ? null : firstGlass(n)
          if (glass) {
            const { origin: glassOrigin, handle: p } = glassHandleWorld(displayMatrix(chromeSelected[0].matrix), n.width, n.height, glass.angle, 22 / zoom)
            marks.push(
              <g key="glass-light">
                <line data-testid="glass-light-ray" x1={glassOrigin.x} y1={glassOrigin.y} x2={p.x} y2={p.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />
                <circle
                  data-testid="glass-light-handle"
                  cx={p.x}
                  cy={p.y}
                  r={5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1 / zoom}
                  style={{ cursor: 'crosshair' }}
                  onPointerDown={(event) => beginMaterial(event, 'glassLight', glass.index, '调整玻璃光线')}
                >
                  <title>{chromeCopy.glassLight}</title>
                </circle>
              </g>,
            )
          }
          const gradient =
            gradientEdit && gradientCanvasEditing(gradientEdit, n.id, gradientEdit.paintId, editor.sessionGeneration, state.page)
              ? canvasGradientEdit(n, gradientEdit.paintId)
              : null
          if (gradient?.paint.kind === 'mesh' && gradient.paint.mesh) {
            const mesh = gradient.paint.mesh
            const meshPoint = (index: number) =>
              worldPoint(meshPointToLocal(mesh.points[index], n.width, n.height, gradient.paint.transform))
            const meshLines: React.ReactNode[] = []
            for (let row = 0; row < mesh.rows; row++)
              for (let column = 0; column < mesh.columns; column++) {
                const index = row * mesh.columns + column
                if (column + 1 < mesh.columns) {
                  const a = meshPoint(index),
                    b = meshPoint(index + 1)
                  meshLines.push(<line key={`mh-${row}-${column}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />)
                }
                if (row + 1 < mesh.rows) {
                  const a = meshPoint(index),
                    b = meshPoint(index + mesh.columns)
                  meshLines.push(<line key={`mv-${row}-${column}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />)
                }
              }
            marks.push(
              <g key="mesh" data-testid="mesh-gradient-canvas" data-canvas-gradient-handles="true">
                {meshLines}
                {mesh.points.map((point, index) => {
                  const p = meshPoint(index)
                  return (
                    <circle
                      key={index}
                      data-testid={`mesh-point-${index}`}
                      cx={p.x}
                      cy={p.y}
                      r={5 / zoom}
                      fill={point.color}
                      stroke={selectionColor}
                      strokeWidth={1 / zoom}
                      data-selected={gradientEdit?.selectedMeshPoint === index || undefined}
                      style={{ cursor: 'move' }}
                      onPointerDown={(event) => {
                        if (canSelectHandle(event)) selectGradientCanvasMeshPoint(index)
                        beginMaterial(event, 'meshPoint', index, '调整网格渐变', gradient.index, undefined, gradient.channel)
                      }}
                    >
                      <title>{chromeCopy.meshPoint}</title>
                    </circle>
                  )
                })}
              </g>,
            )
          } else if (gradient) {
            const ends = gradientEndpoints(n.width, n.height, gradient.paint.angle, gradient.paint.kind, gradient.paint.transform)
            const startPoint = worldPoint(ends.start)
            const endPoint = worldPoint(ends.end)
            const anglePoint = worldPoint(gradientAngleHandle(n.width, n.height, gradient.paint.angle, 14 / zoom, gradient.paint.kind, gradient.paint.transform))
            const angularAxis = gradient.paint.kind === 'angular' ? (() => {
              const offsets = new Set<number>([0, 1])
              for (let i = 0; i < 96; i++) offsets.add(i / 96)
              for (const stop of gradient.paint.stops) offsets.add(Math.max(0, Math.min(1, stop.offset)))
              const points = [...offsets].sort((a, b) => a - b).map(offset =>
                worldPoint(gradientStopPoint(n.width, n.height, gradient.paint.angle, offset, 'angular', gradient.paint.transform)))
              return points.length ? `M ${points.map(point => `${point.x} ${point.y}`).join(' L ')} Z` : ''
            })() : null
            const addStop = (event: React.PointerEvent<SVGElement>) => {
              if (event.button !== 0 || event.isPrimary === false || editBlocked() || !chromeSelected[0]) return
              event.stopPropagation()
              let inv: Matrix
              try {
                inv = inverse(chromeSelected[0].matrix)
              } catch {
                return
              }
              const local = apply(inv, world(event))
              if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return
              const offset = gradientOffsetAtLocal(
                n.width, n.height, gradient.paint.angle, gradient.paint.kind, gradient.paint.transform, local,
              )
              const currentPaint =
                gradient.channel === 'stroke'
                  ? editor.state.doc.nodes[n.id]?.strokes[gradient.index]?.paint
                  : editor.state.doc.nodes[n.id]?.fills[gradient.index]
              const next = currentPaint && currentPaint.id === gradient.paint.id
                ? insertGradientStop(currentPaint.stops, offset, currentPaint.colorInterpolation, editor.state.doc.colorManagement?.documentSpace)
                : null
              if (!next) return
              editor.updateProperties(
                [n.id],
                (node, document) => {
                  const field = gradient.channel === 'stroke' ? 'strokes' : 'fills'
                  const targetPaint =
                    gradient.channel === 'stroke'
                      ? node.strokes[gradient.index]?.paint
                      : node.fills[gradient.index]
                  if (targetPaint && targetPaint.id === gradient.paint.id) {
                    const previousStops = targetPaint.stops.map(stop => ({ ...stop }))
                    targetPaint.stops = next
                    reconcilePaintRowBindings(node, field, gradient.index, previousStops, document)
                  }
                },
                '添加渐变色标',
              )
            }
            const cross = gradientSupportsCrossAxis(gradient.paint.kind)
              ? gradientCrossHandle(
                  n.width,
                  n.height,
                  gradient.paint.angle,
                  readGradientCrossRadius(n.width, n.height, gradient.paint.angle, gradient.paint.transform),
                  gradient.paint.transform,
                )
              : null
            const crossPoint = cross ? worldPoint(cross) : null
            const origin = worldPoint(gradientCenterPoint(n.width, n.height, gradient.paint.transform))
            marks.push(
              <g key="gradient" data-canvas-gradient-handles="true" data-gradient-channel={gradient.channel}>
                <line data-testid="gradient-line" x1={startPoint.x} y1={startPoint.y} x2={endPoint.x} y2={endPoint.y} stroke={selectionColor} strokeWidth={1 / zoom} pointerEvents="none" />
                {angularAxis !== null ? (
                  <path
                    data-testid="gradient-stop-axis"
                    d={angularAxis}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12 / zoom}
                    strokeLinejoin="round"
                    pointerEvents="stroke"
                    style={{ cursor: 'copy' }}
                    onPointerDown={addStop}
                  >
                    <title>{chromeCopy.gradientAddStop}</title>
                  </path>
                ) : (
                  <line
                    data-testid="gradient-stop-axis"
                    x1={startPoint.x}
                    y1={startPoint.y}
                    x2={endPoint.x}
                    y2={endPoint.y}
                    stroke="transparent"
                    strokeWidth={12 / zoom}
                    pointerEvents="stroke"
                    style={{ cursor: 'copy' }}
                    onPointerDown={addStop}
                  >
                    <title>{chromeCopy.gradientAddStop}</title>
                  </line>
                )}
                {crossPoint && (
                  <line
                    data-testid="gradient-cross-axis"
                    x1={origin.x}
                    y1={origin.y}
                    x2={crossPoint.x}
                    y2={crossPoint.y}
                    stroke={selectionColor}
                    strokeWidth={1 / zoom}
                    strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                    pointerEvents="none"
                  />
                )}
                {gradient.paint.stops.map((stop, stopIndex) => {
                  const p = worldPoint(gradientStopPoint(n.width, n.height, gradient.paint.angle, stop.offset, gradient.paint.kind, gradient.paint.transform))
                  const active =
                    gradientEdit?.selectedStop === stopIndex ||
                    (gradientKeyboardTarget?.nodeId === n.id &&
                      gradientKeyboardTarget.paintId === gradient.paint.id &&
                      (gradientKeyboardTarget.channel ?? 'fill') === gradient.channel &&
                      gradientKeyboardTarget.index === stopIndex &&
                      gradientKeyboardTarget.session === editor.sessionGeneration &&
                      gradientKeyboardTarget.page === state.page &&
                      gradientKeyboardTarget.revision === state.version)
                  return (
                    <circle
                      key={stopIndex}
                      data-testid={`gradient-stop-${stopIndex}`}
                      data-selected={active || undefined}
                      cx={p.x}
                      cy={p.y}
                      r={(active ? 5 : 3.5) / zoom}
                      fill={stop.color}
                      stroke={selectionColor}
                      strokeWidth={1 / zoom}
                      style={{ cursor: 'pointer' }}
                      onPointerDown={(event) => {
                        if (canSelectHandle(event)) selectGradientCanvasStop(stopIndex)
                        beginMaterial(event, 'gradientStop', undefined, '调整渐变色标', gradient.index, stopIndex, gradient.channel)
                      }}
                    >
                      <title>{chromeCopy.gradientStop}</title>
                    </circle>
                  )
                })}
                {gradient.paint.kind === 'linear' ? (
                  <circle
                    data-testid="gradient-start-handle"
                    cx={startPoint.x}
                    cy={startPoint.y}
                    r={5 / zoom}
                    fill="white"
                    stroke={selectionColor}
                    strokeWidth={1 / zoom}
                    style={{ cursor: 'crosshair' }}
                    onPointerDown={(event) => beginMaterial(event, 'gradientStart', undefined, '调整渐变起点', gradient.index, undefined, gradient.channel)}
                  >
                    <title>{chromeCopy.gradientStart}</title>
                  </circle>
                ) : (
                  <circle
                    data-testid="gradient-center-handle"
                    cx={startPoint.x}
                    cy={startPoint.y}
                    r={5 / zoom}
                    fill="white"
                    stroke={selectionColor}
                    strokeWidth={1 / zoom}
                    style={{ cursor: 'move' }}
                    onPointerDown={(event) => beginMaterial(event, 'gradientCenter', undefined, '调整渐变中心', gradient.index, undefined, gradient.channel)}
                  >
                    <title>{chromeCopy.gradientCenter}</title>
                  </circle>
                )}
                <circle
                  data-testid="gradient-end-handle"
                  cx={endPoint.x}
                  cy={endPoint.y}
                  r={5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1 / zoom}
                  style={{ cursor: 'crosshair' }}
                  onPointerDown={(event) => beginMaterial(event, 'gradientEnd', undefined, '调整渐变终点', gradient.index, undefined, gradient.channel)}
                >
                  <title>{chromeCopy.gradientEnd}</title>
                </circle>
                <circle
                  data-testid="gradient-angle-handle"
                  cx={anglePoint.x}
                  cy={anglePoint.y}
                  r={5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1 / zoom}
                  style={{ cursor: 'crosshair' }}
                  onPointerDown={(event) => beginMaterial(event, 'gradientAngle', undefined, '调整渐变', gradient.index, undefined, gradient.channel)}
                >
                  <title>{chromeCopy.gradientAngle}</title>
                </circle>
                {crossPoint && (
                  <circle
                    data-testid="gradient-cross-handle"
                    cx={crossPoint.x}
                    cy={crossPoint.y}
                    r={5 / zoom}
                    fill="white"
                    stroke={selectionColor}
                    strokeWidth={1 / zoom}
                    style={{ cursor: 'crosshair' }}
                    onPointerDown={(event) => beginMaterial(event, 'gradientCross', undefined, '调整渐变椭圆', gradient.index, undefined, gradient.channel)}
                  >
                    <title>{chromeCopy.gradientCross}</title>
                  </circle>
                )}
              </g>,
            )
          }
          return marks.length ? <g data-testid="material-handles">{marks}</g> : null
        })()}
      {canTransform &&
        state.tool !== 'scale' &&
        chromeSelected.length > 1 &&
        (() => {
          const cornerEntries = chromeSelected.filter(entry => {
            const node = chromeDocument.nodes[entry.id]
            return !!node && !node.locked && rectangleCornerTarget(node) && !(uiMode === 'sketch' && node.autoCorners)
          })
          const concentricEntries = uiMode === 'sketch'
            ? chromeSelected.filter(entry => chromeDocument.nodes[entry.id]?.autoCorners)
            : []
          if (!cornerEntries.length && !concentricEntries.length) return null
          const activeMultiCornerDrag =
            dragRef.current?.kind === 'parameter' &&
            dragRef.current.parameter === 'rectangleCorner' &&
            cornerEntries.some(entry => entry.id === dragRef.current?.node?.id)
          const anyHovered = !!hover && cornerEntries.some(entry => entry.id === hover)
          const marks: React.ReactNode[] = concentricEntries.map(entry =>
            concentricReference(entry, chromeDocument.nodes[entry.id], 'multi-'))
          const cornerIds = cornerEntries.map(entry => entry.id)
          for (const entry of cornerEntries) {
            const node = chromeDocument.nodes[entry.id]
            const corners = rectangleCornerIndices(uiMode, node.radii, anyHovered || hover === node.id, activeMultiCornerDrag)
            for (const index of corners) {
              const p = apply(displayMatrix(entry.matrix), cornerHandlePoint(node.width, node.height, cornerDisplayRadii(node), index, 14 / zoom))
              marks.push(
                <circle
                  key={`multi-corner-${node.id}-${index}`}
                  className={
                    uiMode === 'sketch' && !anyHovered && !activeMultiCornerDrag
                      ? 'sketch-inactive-corner'
                      : undefined
                  }
                  data-testid={`corner-radius-${index}`}
                  data-node-id={node.id}
                  data-multi-corner="true"
                  cx={p.x}
                  cy={p.y}
                  r={5 / zoom}
                  fill="white"
                  stroke={selectionColor}
                  strokeWidth={1 / zoom}
                  shapeRendering={uiMode === 'figma' ? 'crispEdges' : undefined}
                  style={{ cursor: 'crosshair' }}
                  onDoubleClick={
                    uiMode !== 'sketch'
                      ? undefined
                      : (event) => {
                          event.stopPropagation()
                          if (event.button !== 0 || editBlocked()) return
                          const single = event.metaKey || event.ctrlKey
                          toggleSketchCornerMaxRadius(editor, cornerIds, single ? (index as CornerIndex) : undefined)
                        }
                  }
                  onPointerDown={(event) => {
                    event.stopPropagation()
                    onStartParameter(event, index, node.id)
                    const active = ownedParameterDrag(event)
                    if (active) {
                      active.parameter = 'rectangleCorner'
                      editor.begin('调整圆角')
                    }
                  }}
                >
                  <title>{chromeCopy.rectangleCorner}</title>
                </circle>,
              )
            }
          }
          return marks.length ? <g data-testid="multi-corner-handles">{marks}</g> : null
        })()}
    </>
  )
})
