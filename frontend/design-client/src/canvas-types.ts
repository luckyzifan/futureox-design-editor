import type React from 'react'
import type { CanvasCamera } from './canvas-camera'
import type { Editor, EditorState, Tool } from './engine'
import type { lastFigmaFrameSize } from './figma-frame-size'
import type { ParentMap, scene, SpatialIndex } from './geometry'
import type { cpuLeafTranslationPlan } from './gesture-follow'
import type { GroupDragPreviewPlan } from './group-drag-preview'
import type { SpatialPivotPlane, StrokeHandle } from './kernel/picking'
import type { PresentedFrame } from './kernel/Surface'
import type { Bounds, DesignDocument, DesignNode, Matrix, Network, Point } from './model'
import type { PenDraft } from './pen-geometry'
import type { retainedBoardPlan } from './retained-board-preview'
import type { RotationCompositePlan, RotationGesturePlan } from './rotation-source-preview'
import type { ArcDragState } from './shape-control-handles'
import type { ShapeCreationSeed } from './shape-creation'
import type { FadeHandle } from './sketch-fade-geometry'
import type { SpatialHandle, SpatialZRotationDrag } from './spatial-canvas-controls'
import type { TextPathPolyline } from './typography-advanced'
import type { AutoLayoutDropPreview } from './auto-layout-drop'

export type TextEditEntry = { id: string; session: number; page: string; token: number; caret?: number }
export type GradientStopKeyboardTarget = { nodeId: string; paintId: string; index: number; channel?: 'fill' | 'stroke'; session: number; page: string; revision: number }
export type CanvasHandleTapKind = 'resize' | 'vertex' | 'pivot' | 'rectangleCorner'
export type CanvasHandleTap = {
  kind: CanvasHandleTapKind
  id: string
  session: number
  page: string
  revision: number
  tool: Tool
  handle: number | string
  screen: Point
  alt: boolean
  mod?: boolean
  paired: boolean
}
export type CanvasTitleTap = {
  id: string
  session: number
  page: string
  revision: number
  screen: Point
  paired: boolean
}
export type FrameTitleEditState = {
  id: string
  session: number
  page: string
  draft: string
  initial: string
}
export type CanvasPointerInput = React.PointerEvent | PointerEvent
export const shapeParameters = new Set(['arcStart', 'arcSweep', 'arcInner', 'cornerRadius', 'points', 'innerRadius'])

export type Drag = {
  renderFallbackCount?: number
  actionSamples?: number
  actionToken?: number
  actionRevision?: number
  actionBefore?: number[]
  actionProposal?: number[]
  actionResolved?: number[]
  actionSelection?: number

  pointerId: number
  /** Mouse button that owns the gesture: 0 left, 1 middle, 2 right. */
  pointerButton?: 0 | 1 | 2
  /** Initiating button was released while another button stayed down. The
   * gesture freezes and finishes on the chord's final pointerup. */
  ownerButtonReleased?: boolean
  /** A secondary right button participated in the gesture; suppress its menu. */
  secondaryRight?: boolean
  rightClickPan?: boolean
  session: number
  page: string
  cropFrame?: string
  moveFromAnywhere?: boolean
  movePlacementPoint?: Point
  /** null means a frame whose contents cannot be preserved independently. */
  commandCropFrame?: string | null
  /** Multi-selected editable frames/sections eligible for Cmd/Ctrl ignore-constraints resize. */
  commandCropFrames?: string[]
  /** Sketch Scrubby Zoom (`Z` + horizontal drag) active state and live camera. */
  scrubbyZoomActive?: boolean
  scrubbyZoomView?: CanvasCamera
  /** Vector edit mode `K` scale dragging selected vertices/subpaths instead of full layers. */
  vectorScaleVertices?: boolean
  kind: 'pan' | 'zoom' | 'move' | 'scale' | 'resize' | 'rotate' | 'pivot' | 'marquee' | 'create' | 'vertex' | 'handle' | 'insert' | 'bend' | 'width' | 'parameter' | 'crop'
  restoreToolAfterZoom?: Tool
  start: Point
  screen: Point
  view: CanvasCamera
  ids: string[]
  matrices: Record<string, Matrix>
  box: { x: number; y: number; width: number; height: number }
  basis?: Matrix
  localBox?: Bounds
  handle?: number
  /** Sketch rotation hotspot: a release below the drag threshold selects the
   * layer under the pointer instead of committing a rotation. */
  rotateHotspotClickThrough?: boolean
  node?: DesignNode
  sizes?: Record<
    string,
    {
      width: number
      height: number
      transform: Matrix
      sizing: DesignNode['sizing']
      network?: Network
    }
  >
  vertex?: string
  vertices?: string[]
  /** The latest vector gesture sample resolved back to its authored pose. */
  vertexZeroOffset?: boolean
  /** A pen handle drag has used Alt to break its mirrored pair; releasing Alt
   * before the next pointer move must keep the broken handle. */
  penAltBreak?: boolean
  edge?: string
  control?: 'c1' | 'c2'
  /** Fixed curve parameter of a quick-bend gesture. */
  bendParameter?: number
  /** Edge-insertion gesture baseline split and latest dragged-curve network. */
  insertSplit?: Network
  insertNetwork?: Network
  insertVertex?: string
  /** Vector-edit marquee selects anchors instead of layers. */
  vectorMarquee?: boolean
  vertexOrigin?: string[]
  widthHandle?: StrokeHandle
  widthSide?: 'left' | 'right'
  widthIndex?: number
  additive?: boolean
  sketchMarquee?: boolean
  shiftMarquee?: boolean
  forcedMarquee?: boolean
  marqueeIgnoreId?: string | null
  /** Non-deep Figma marquee started on an unselected top-level frame fill. */
  marqueeFrameScope?: string
  originSelection: string[]
  clickSelection?: string[] | null
  alignmentReferenceClick?: string
  frameTitleHitId?: string
  moved?: boolean
  duplicating?: boolean
  originalIds?: string[]
  sourceParents?: ParentMap
  sourceDocument?: DesignDocument
  sourceEntries?: Readonly<ReturnType<typeof scene>>
  parentMatrices?: Record<string, Matrix>
  transformBatch?: import('./selection-transform').SelectionTransformBatch
  pickIndex?: SpatialIndex
  layoutPointerOrigin?: Point
  autoLayoutDrop?: AutoLayoutDropPreview | null
  creationSeed?: ShapeCreationSeed
  creationClick?: boolean
  figmaFrameClick?: { parent?: string; size?: ReturnType<typeof lastFigmaFrameSize> }
  creationTool?: Tool
  hotspotBounds?: Bounds
  parameter?: FadeHandle | 'points' | 'innerRadius' | 'arcStart' | 'arcSweep' | 'arcInner' | 'cornerRadius' | 'rectangleCorner' | 'glassLight' | 'gradientAngle' | 'gradientStart' | 'gradientCenter' | 'gradientEnd' | 'gradientStop' | 'gradientCross' | 'meshPoint' | 'blurEndpoint' | 'blurStop' | 'blurAspect' | 'zoomBlurCenter' | 'lineStart' | 'lineEnd'
  spatial?: { handle: SpatialHandle; plane: SpatialPivotPlane; pivot: Point; zRotation?: SpatialZRotationDrag }
  perspective?: { origin: [number, number]; startLocal: Point; width: number; height: number; matrix: Matrix }
  textPath?: { mode: 'offset' | 'normal'; polyline: TextPathPolyline; inverse: Matrix; normal: Point }
  materialFill?: number
  materialChannel?: 'fill' | 'stroke'
  materialStop?: number
  materialStopCurrent?: number
  blurEndpoint?: 'start' | 'end'
  blurStop?: number
  pointer?: Point
  sourceTap?: boolean
  screenDistance?: number
  /** Anchor and pointer captured when Space went down during shape creation. */
  spaceAnchor?: Point
  spacePointer?: Point
  modifiers?: { shift: boolean; alt: boolean }
  lastInput?: CanvasPointerInput
  lastScreen?: Point
  lastModifiers?: { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean }
  /** Space preserve-parent state at the last sampled pointer move. */
  lastSpace?: boolean
  sampledMovement?: boolean
  followPlan?: ReturnType<typeof retainedBoardPlan>
  /** Nested leaf bitmap. Null means this drag already proved it cannot use one. */
  leafFollow?: Exclude<ReturnType<typeof cpuLeafTranslationPlan>, null> | null
  rotationDegrees?: number
  /** Group or multi-layer bitmap. Null means this drag cannot use one. */
  groupFollow?: GroupDragPreviewPlan | null
  /** This gesture's own-paint image failed to load or static preconditions rejected it. */
  rotationSourceRejected?: boolean
  /** Captured-layer composite rotation plan. Null means this drag cannot use one. */
  rotationCompositePlan?: RotationCompositePlan | null
  /** Gesture-private single-layer source plan; static inputs are captured once. */
  rotationGesturePlan?: RotationGesturePlan | null
  rotationSourceOthers?: Float64Array
  rotationSourceAncestors?: { node: DesignNode; matrix: Matrix }[]
  rotationSourceSafeBounds?: Bounds
  rotationSourceCulled?: boolean
  renderRotationRaster?: boolean
  rotationCenter?: Point
  originalPivot?: Point
  /** Live pointer cursor for a transform gesture. The captured host keeps it
   * while the pointer is over the canvas, and it follows the pointer angle. */
  gestureCursor?: string
  /** Shared orientation of a multi-selection rotation. Shift aligns the
   * resulting world angle to 15° steps instead of the relative delta. */
  initialRotation?: number
  /** K scale gesture: uniform factor about the sampled world anchor. Committed
   * by baking geometry (width/height/styles), never by a scale matrix. */
  scaleFactor?: number
  scaleAnchorWorld?: Point
  /** Unwrapped ellipse angle state while an arc start/sweep handle is dragged. */
  arcDrag?: ArcDragState
}

export type Pen = PenDraft & {
  session: number
  page: string
  id?: string
  /** Existing Sketch path was temporarily reversed for drawing from its first endpoint. */
  resumeReversed?: boolean
  resumeExisting?: boolean
}

export function pointerButtonFromEvent(button: number): 0 | 1 | 2 {
  return button === 1 ? 1 : button === 2 ? 2 : 0
}
export function dragButtonOwner(drag: Pick<Drag, 'pointerButton'>): 0 | 1 | 2 {
  return drag.pointerButton ?? 0
}
export function dragPointerButtonMask(drag: Pick<Drag, 'pointerButton'>): number {
  const owner = dragButtonOwner(drag)
  return owner === 1 ? 4 : owner === 2 ? 2 : 1
}
export function dragOwnerButtonReleased(drag: Pick<Drag, 'pointerButton'>, buttons: number): boolean {
  return buttons !== 0 && (buttons & dragPointerButtonMask(drag)) === 0
}
export function noteDragPointerButtons(drag: Drag, buttons: number): boolean {
  if ((buttons & 2) !== 0 && dragButtonOwner(drag) !== 2) drag.secondaryRight = true
  if (!dragOwnerButtonReleased(drag, buttons)) return false
  drag.ownerButtonReleased = true
  return true
}

export const emptyBox = { x: 0, y: 0, width: 0, height: 0 }
export const DEFAULT_SELECTION_PIVOT: { point: Point; visible: boolean } = { visible: false, point: { x: 0.5, y: 0.5 } }

/** Presentation signal: progressive tile commits that keep the camera,
 * document, page and epoch stable (idle refinement) must not re-render the
 * whole canvas tree — only meaningful display changes notify subscribers,
 * while the snapshot stays current for the next render from any other cause. */
export class PresentedSignal {
  private listeners = new Set<() => void>()
  private cached: { frame: PresentedFrame | null } = { frame: null }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  getSnapshot = () => this.cached
  set = (frame: PresentedFrame | null) => {
    const previous = this.cached.frame
    this.cached = { frame }
    if (frame === previous) return
    const stable =
      !!previous &&
      !!frame &&
      previous.view.x === frame.view.x &&
      previous.view.y === frame.view.y &&
      previous.view.zoom === frame.view.zoom &&
      previous.document === frame.document &&
      previous.interactionDocument === frame.interactionDocument &&
      previous.pageId === frame.pageId &&
      previous.epoch === frame.epoch &&
      previous.gpuOverlay === frame.gpuOverlay &&
      previous.gpuSelectionIdentity === frame.gpuSelectionIdentity &&
      previous.gpuOverlayIdentity === frame.gpuOverlayIdentity &&
      previous.gpuOverlayCapture === frame.gpuOverlayCapture &&
      !!previous.preview === !!frame.preview
    if (stable) return
    this.listeners.forEach((listener) => listener())
  }
}

/** Tools the camera-free shell serves: plain navigation and selection. Every
 * other tool keeps the per-frame render, and so does any chrome that positions
 * itself from the camera (see cameraFreeActive), so nothing goes stale between
 * two renders. A tool missing from this list fails closed to the legacy path. */
export const CAMERA_FREE_TOOLS: readonly Tool[] = ['select', 'multiselect', 'scale', 'hand', 'zoom']

export type ShellSnapshot = { state: EditorState | Omit<EditorState, 'view'>; zoom: number }

function onlyHoverChanged(previous: object | undefined, next: object | undefined): boolean {
  if (!previous || !next) return false
  let nextKeys = 0
  for (const key in next) {
    if (key === 'hover' || key === 'hoverSource') continue
    nextKeys++
    if ((previous as Record<string, unknown>)[key] !== (next as Record<string, unknown>)[key]) return false
  }
  let previousKeys = 0
  for (const key in previous) {
    if (key !== 'hover' && key !== 'hoverSource') previousKeys++
  }
  return nextKeys === previousKeys
}

/** Canvas shell subscription. It is inert unless the camera-free shell is
 * active: the published pair then changes only when the view-free snapshot or
 * the committed zoom changes, never for a same-zoom pan. Hover paint is
 * subscribed by the overlay leaves instead of republishing the shell. */
export function createShellSnapshotStore(editor: Editor, projectedZoom?: (from: number, view: CanvasCamera) => boolean) {
  const active = { current: false }
  let published: ShellSnapshot | undefined
  let source: ShellSnapshot['state'] | undefined
  const getSnapshot = (): ShellSnapshot => {
    const state = active.current ? editor.canvasSnapshot() : editor.snapshot()
    const zoom = editor.state.view.zoom
    if (published && state === source) {
      if (published.zoom === zoom) return published
      // A native projection already owns the SVG delta. Content, command
      // cameras and large jumps must still reach React synchronously.
      if (active.current && projectedZoom && !editor.isCommandView(editor.state.view) &&
          projectedZoom(published.zoom, editor.state.view)) return published
      return (published = { state: published.state, zoom })
    }
    if (published && onlyHoverChanged(source, state) && published.zoom === zoom) return published
    source = state
    published = { state, zoom }
    return published
  }
  return { active, getSnapshot }
}
