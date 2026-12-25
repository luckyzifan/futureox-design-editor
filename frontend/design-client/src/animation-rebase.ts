import type { DesignDocument, Matrix } from './model'
import { apply, inverse, multiply } from './commands/affine'
import type { AnimationTrack, Keyframe, MotionPath } from './animation'

function isIdentityMatrix(m: Matrix): boolean {
  return (
    Math.abs(m[0] - 1) <= 1e-12 &&
    Math.abs(m[1]) <= 1e-12 &&
    Math.abs(m[2]) <= 1e-12 &&
    Math.abs(m[3] - 1) <= 1e-12 &&
    Math.abs(m[4]) <= 1e-12 &&
    Math.abs(m[5]) <= 1e-12
  )
}

function validMatrix(m: Matrix): boolean {
  return (
    m.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) &&
    Math.abs(m[0] * m[3] - m[1] * m[2]) >= 1e-12
  )
}

function rebaseKeyframes(keyframes: Keyframe[] | undefined, rebase: Matrix): void {
  if (!keyframes?.length) return
  for (const kf of keyframes) {
    const next = multiply(rebase, kf.value.transform)
    if (validMatrix(next)) kf.value.transform = next
  }
}

function rebaseMotionPath(path: MotionPath, rebase: Matrix): MotionPath {
  const mapPt = (x: number, y: number) => apply(rebase, { x, y })
  return {
    ...path,
    points: path.points.map(pt => {
      const p = mapPt(pt.x, pt.y)
      const inPt = pt.inX !== undefined && pt.inY !== undefined ? mapPt(pt.inX, pt.inY) : undefined
      const outPt = pt.outX !== undefined && pt.outY !== undefined ? mapPt(pt.outX, pt.outY) : undefined
      return {
        x: Number.isFinite(p.x) ? p.x : pt.x,
        y: Number.isFinite(p.y) ? p.y : pt.y,
        ...(inPt && Number.isFinite(inPt.x) && Number.isFinite(inPt.y) ? { inX: inPt.x, inY: inPt.y } : {}),
        ...(outPt && Number.isFinite(outPt.x) && Number.isFinite(outPt.y) ? { outX: outPt.x, outY: outPt.y } : {}),
      }
    }),
  }
}

function rebaseTrack(track: AnimationTrack, rebase: Matrix): void {
  if (isIdentityMatrix(rebase)) return
  rebaseKeyframes(track.keyframes, rebase)
  rebaseKeyframes(track.authoredKeyframes, rebase)
  if (track.properties?.position?.length) {
    for (const kf of track.properties.position) {
      const p = apply(rebase, kf.value)
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7) {
        kf.value = { x: p.x, y: p.y }
      }
    }
  }
  if (track.properties?.rotation?.length) {
    const rotDeltaDeg = (Math.atan2(rebase[1], rebase[0]) * 180) / Math.PI
    if (Number.isFinite(rotDeltaDeg) && Math.abs(rotDeltaDeg) > 1e-9) {
      for (const kf of track.properties.rotation) {
        if (Number.isFinite(kf.value)) kf.value += rotDeltaDeg
      }
    }
  }
  if (track.motionPath) {
    track.motionPath = rebaseMotionPath(track.motionPath, rebase)
  }
}

/** Rebase animation tracks for nodes whose direct parent coordinate basis
 * changed. `rebaseByNodeId` maps each moved `nodeId` to
 * `inverse(newParentWorld) × oldParentWorld`. */
export function rebaseAnimationTracksForReparent(
  doc: DesignDocument,
  rebaseByNodeId: ReadonlyMap<string, Matrix>,
): void {
  if (!doc.animations?.length || !rebaseByNodeId.size) return
  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      const rebase = rebaseByNodeId.get(track.nodeId)
      if (rebase) rebaseTrack(track, rebase)
    }
  }
}

/** Apply a single parent-space rebase matrix to every track owned by `nodeIds`. */
export function rebaseNodeAnimations(
  doc: DesignDocument,
  nodeIds: readonly string[],
  rebase: Matrix,
): void {
  if (!doc.animations?.length || !nodeIds.length || isIdentityMatrix(rebase)) return
  const targets = new Set(nodeIds)
  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      if (targets.has(track.nodeId)) rebaseTrack(track, rebase)
    }
  }
}

/** Compute `inverse(newParentWorld) × oldParentWorld`, returning null if singular. */
export function parentRebaseMatrix(oldParentWorld: Matrix, newParentWorld: Matrix): Matrix | null {
  try {
    return multiply(inverse(newParentWorld), oldParentWorld)
  } catch (error) {
    void error
    return null
  }
}
