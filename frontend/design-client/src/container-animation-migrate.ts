import type { Keyframe, MotionPath } from './animation'
import { multiply, translate } from './commands/affine'
import type { DesignDocument, DesignNode, Matrix } from './model'

export type ContainerAnimationMigration = {
  boxShift?: { x: number; y: number }
  beforeTransform?: Matrix
  nextWidth?: number
  nextHeight?: number
  clearFills?: boolean
  clearStrokes?: boolean
}

function validMatrix(m: Matrix): boolean {
  return (
    m.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) &&
    Math.abs(m[0] * m[3] - m[1] * m[2]) >= 1e-12
  )
}

function shiftMotionPath(path: MotionPath, dx: number, dy: number): MotionPath {
  const shiftCoord = (value: number, delta: number) => {
    const next = value + delta
    return Number.isFinite(next) && Math.abs(next) <= 1e7 ? next : value
  }
  return {
    ...path,
    points: path.points.map(pt => ({
      x: shiftCoord(pt.x, dx),
      y: shiftCoord(pt.y, dy),
      ...(pt.inX !== undefined && pt.inY !== undefined
        ? { inX: shiftCoord(pt.inX, dx), inY: shiftCoord(pt.inY, dy) }
        : {}),
      ...(pt.outX !== undefined && pt.outY !== undefined
        ? { outX: shiftCoord(pt.outX, dx), outY: shiftCoord(pt.outY, dy) }
        : {}),
    })),
  }
}

/** Migrate a container's own animation tracks when converting between Group,
 * Frame, and Section so `pruneAnimations` retains the track and materialized
 * group content bounds stay aligned across every keyframe (#7278). */
export function migrateContainerAnimationTrack(
  doc: DesignDocument,
  nodeId: string,
  node: DesignNode,
  options: ContainerAnimationMigration = {},
): void {
  if (!doc.animations?.length) return
  const { boxShift, beforeTransform, nextWidth, nextHeight, clearFills, clearStrokes } = options
  const hasShift = !!boxShift && (boxShift.x !== 0 || boxShift.y !== 0)
  const localShift = hasShift ? translate(boxShift.x, boxShift.y) : undefined
  const parentShift = hasShift && beforeTransform
    ? {
        dx: beforeTransform[0] * boxShift.x + beforeTransform[2] * boxShift.y,
        dy: beforeTransform[1] * boxShift.x + beforeTransform[3] * boxShift.y,
      }
    : undefined
  const activeLayout = !!node.layout && node.layout.mode !== 'none'
  const migrateKeyframes = (keyframes: Keyframe[] | undefined) => {
    if (!keyframes?.length) return
    for (const kf of keyframes) {
      kf.value.kind = node.kind
      if (localShift) {
        const next = multiply(kf.value.transform, localShift)
        if (validMatrix(next)) kf.value.transform = next
      }
      if (nextWidth !== undefined && Number.isFinite(nextWidth) && nextWidth >= 0.01 && nextWidth <= 1e7) {
        kf.value.width = nextWidth
      }
      if (nextHeight !== undefined && Number.isFinite(nextHeight) && nextHeight >= 0.01 && nextHeight <= 1e7) {
        kf.value.height = nextHeight
      }
      if (kf.value.layoutGap !== undefined && !activeLayout) delete kf.value.layoutGap
      if (node.kind === 'section' || node.kind === 'group') {
        delete kf.value.spatial
        for (const stroke of kf.value.strokes) {
          delete stroke.sideWeights
          delete stroke.strokeSide
        }
      }
      if (node.kind === 'group') {
        kf.value.radii = [0, 0, 0, 0]
        kf.value.smoothing = 0
        delete kf.value.cornerRadius
        if (clearFills) kf.value.fills = []
        if (clearStrokes) kf.value.strokes = []
      }
    }
  }
  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      if (track.nodeId !== nodeId) continue
      migrateKeyframes(track.keyframes)
      migrateKeyframes(track.authoredKeyframes)
      if (parentShift && Number.isFinite(parentShift.dx) && Number.isFinite(parentShift.dy)) {
        if (track.properties?.position?.length) {
          for (const kf of track.properties.position) {
            const x = kf.value.x + parentShift.dx
            const y = kf.value.y + parentShift.dy
            if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7) {
              kf.value = { x, y }
            }
          }
        }
        if (track.motionPath) {
          track.motionPath = shiftMotionPath(track.motionPath, parentShift.dx, parentShift.dy)
        }
      }
      if ((nextWidth !== undefined || nextHeight !== undefined) && track.properties?.size?.length) {
        for (const kf of track.properties.size) {
          kf.value = {
            width: nextWidth !== undefined ? nextWidth : kf.value.width,
            height: nextHeight !== undefined ? nextHeight : kf.value.height,
          }
        }
      }
      if (node.kind === 'section' || node.kind === 'group') {
        if (track.properties?.strokes?.length) {
          for (const kf of track.properties.strokes) {
            if (clearStrokes) kf.value = []
            else for (const stroke of kf.value) {
              delete stroke.sideWeights
              delete stroke.strokeSide
            }
          }
        }
      }
      if (node.kind === 'group') {
        if (clearFills && track.properties?.fills?.length) {
          for (const kf of track.properties.fills) kf.value = []
        }
        if (track.properties?.radii?.length) {
          for (const kf of track.properties.radii) kf.value = [0, 0, 0, 0]
        }
      }
    }
  }
}
