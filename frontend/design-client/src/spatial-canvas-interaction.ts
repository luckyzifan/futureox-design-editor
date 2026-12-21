import { apply, inverse, worldMatrix, type ParentMap } from './geometry'
import { kernelSpatialPivotPlane, kernelSpatialSelectionCorners, type SpatialPivotPlane } from './kernel/picking'
import type { DesignDocument, DesignNode, Matrix, Point, SpatialEffects } from './model'
import { perspectiveOriginAfterDrag, perspectiveOriginWorldPoint, spatialPivotPoint } from './spatial-canvas-controls'
import type { Drag } from './canvas-types'

export type SpatialPerspectiveFrame = {
  origin: [number, number]
  width: number
  height: number
  matrix: Matrix
}

type SpatialSelectionInput = {
  shownDocument: DesignDocument | undefined
  authoringDocument: DesignDocument
  spatialId: string | undefined
  selectedTop: boolean
  spatialContext: boolean
  controlsVisible: boolean
  parentsFor: (document: DesignDocument) => ParentMap
}

export function spatialSelectionState({
  shownDocument,
  authoringDocument,
  spatialId,
  selectedTop,
  spatialContext,
  controlsVisible,
  parentsFor,
}: SpatialSelectionInput): {
  spatialOutline?: Point[]
  spatialPlane?: SpatialPivotPlane
  spatialPivot: Point | null
  perspectiveFrame?: SpatialPerspectiveFrame
  vanishingPointScreen?: Point
} {
  const document = spatialId ? shownDocument : undefined
  const shownNode = spatialId && document ? document.nodes[spatialId] : undefined
  const shownPose = shownNode?.spatial?.pose
  const shownPerspective = shownNode?.spatial?.perspective
  const visible = !!spatialId && !!document && !!authoringDocument.nodes[spatialId]?.visible
  // Rust marks every face in an ancestor 3D/shared space with selection corners,
  // including ordinary children inside a tilted 3D or Preserve 3D frame.
  const spatialOutline = spatialContext && spatialId && selectedTop && document && visible
    ? kernelSpatialSelectionCorners(document, spatialId) : undefined
  const spatialPlane = controlsVisible && spatialId && document && shownPose?.visible && visible
    ? kernelSpatialPivotPlane(document, spatialId) : undefined
  const spatialPivot = spatialPlane && shownPose ? spatialPivotPoint(spatialPlane, shownPose.origin) : null
  const perspectiveFrame = controlsVisible && spatialId && document && shownPerspective?.visible &&
    shownNode && visible
    ? {
      origin: (shownPerspective.origin ?? [0.5, 0.5]) as [number, number],
      width: shownNode.width,
      height: shownNode.height,
      matrix: worldMatrix(document, spatialId, parentsFor(document)),
    }
    : undefined
  const vanishingPointScreen = perspectiveFrame
    ? perspectiveOriginWorldPoint(
      perspectiveFrame.matrix, perspectiveFrame.width, perspectiveFrame.height, perspectiveFrame.origin)
    : undefined
  return { spatialOutline, spatialPlane, spatialPivot, perspectiveFrame, vanishingPointScreen }
}

export function perspectiveDragSpatial(
  node: DesignNode,
  gesture: NonNullable<Drag['perspective']>,
  start: Point,
  pointer: Point,
  shiftKey: boolean,
): SpatialEffects | undefined {
  if (!node.spatial?.perspective) return undefined
  if (pointer.x === start.x && pointer.y === start.y) return undefined
  const local = apply(inverse(gesture.matrix), pointer)
  const next = perspectiveOriginAfterDrag(
    gesture.origin, gesture.startLocal, local,
    gesture.width, gesture.height, shiftKey,
  )
  if (!next) return undefined
  const perspective = { ...node.spatial.perspective }
  if (Math.abs(next[0] - 0.5) < 1e-9 && Math.abs(next[1] - 0.5) < 1e-9) delete perspective.origin
  else perspective.origin = next
  return { ...node.spatial, perspective }
}

export function perspectiveGestureState(
  frame: SpatialPerspectiveFrame,
  startWorld: Point,
): NonNullable<Drag['perspective']> {
  return {
    origin: frame.origin,
    startLocal: apply(inverse(frame.matrix), startWorld),
    width: frame.width,
    height: frame.height,
    matrix: frame.matrix,
  }
}
