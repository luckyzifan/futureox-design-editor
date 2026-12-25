import type { Drag } from './canvas-types'
import { pointInContours } from './geometry'
import { kernelHitWorld } from './kernel/picking'
import type { DesignDocument, Matrix, Point } from './model'
import { lineSelectionBody, selectionHandles } from './selection-handles'
import { selectionMemberCorners } from './selection-outline'

/** Resolve the exterior rotation hotspot from pointer geometry when the event
 * target is the canvas surface instead of the SVG hotspot (for example a
 * synthetic pointer or a frame where the polygon missed hit-testing). */
export function selectionRotateHandleAtPoint(
  handles: ReturnType<typeof selectionHandles>,
  point: Point,
  canRotate: boolean,
  tool: string,
): number | null {
  if (!canRotate || tool === 'scale') return null
  for (const handle of handles) {
    if (pointInContours(point, [handle.rotatePoints], 'nonzero')) return handle.index
  }
  return null
}

/** A selected Sketch stroked line/vector keeps its painted body movable even
 * when that body lies under an edge resize strip. Corner handles still resize
 * or rotate, and filled shapes keep their ordinary edge resize behavior. */
export function sketchStrokeBodyMove(
  document: DesignDocument,
  id: string,
  matrix: Matrix,
  point: Point,
  zoom: number,
  kind: Drag['kind'] | undefined,
  handle: number | undefined,
): boolean {
  const node = document.nodes[id]
  if (!node || !['line', 'arrow', 'vector'].includes(node.kind) ||
      !node.strokes.some(stroke => stroke.visible && stroke.paint.visible && stroke.width > 0)) return false
  const corners = selectionMemberCorners(document, id, matrix)
  if (!corners) return false
  const edgeHandle = kind === 'resize' && handle !== undefined && handle >= 4
  const hollow = !node.fills.some(fill => fill.visible !== false && (fill.opacity ?? 1) > 0)
  if (!lineSelectionBody(corners, zoom, point) && !(edgeHandle && hollow)) return false
  return kernelHitWorld(node, point, matrix, zoom, 0)
}
