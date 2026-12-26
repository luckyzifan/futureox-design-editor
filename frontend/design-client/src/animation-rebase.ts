import type { DesignDocument, DesignNode, Matrix, Network } from './model'
import { apply, inverse, multiply, translate, tryInverse } from './commands/affine'
import { rebasePaintGeometry } from './commands/paint-bake'
import { cloneValue } from './draft'
import { sampleTrackPose, type AnimationTrack, type Keyframe, type MotionPath } from './animation'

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

/** Transform a continuous local rotation angle (in degrees, possibly multi-turn)
 * through a parent-space rebase matrix, reflecting orientation when `det(rebase) < 0`
 * and transforming the local X basis vector through non-uniform/sheared linear parts. */
export function rebaseRotationDeg(deg: number, rebase: Matrix): number {
  const [a, b, c, d] = rebase
  if (
    Math.abs(a - 1) <= 1e-12 &&
    Math.abs(b) <= 1e-12 &&
    Math.abs(c) <= 1e-12 &&
    Math.abs(d - 1) <= 1e-12
  ) {
    return deg
  }
  const det = a * d - b * c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return deg
  const baseDeg = (Math.atan2(b, a) * 180) / Math.PI
  const sign = det < 0 ? -1 : 1
  let turns = Math.floor(deg / 360)
  let wrapped = deg - turns * 360
  if (wrapped >= 360) {
    turns += 1
    wrapped = 0
  } else if (wrapped < 0) {
    wrapped = 0
  }
  let deltaDeg = 0
  if (wrapped === 180) {
    deltaDeg = 180
  } else if (wrapped > 0) {
    const rad = (wrapped * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const x = (a * a + b * b) * cos + (a * c + b * d) * sin
    const y = Math.abs(det) * sin
    deltaDeg = (Math.atan2(y, x) * 180) / Math.PI
    if (deltaDeg < 0) deltaDeg += 360
  }
  const next = baseDeg + sign * (turns * 360 + deltaDeg)
  if (!Number.isFinite(next) || Math.abs(next) > 1e7) return deg
  return Math.abs(next) <= 1e-12 ? 0 : next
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
  const det = rebase[0] * rebase[3] - rebase[1] * rebase[2]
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
    for (const kf of track.properties.rotation) {
      if (Number.isFinite(kf.value)) kf.value = rebaseRotationDeg(kf.value, rebase)
    }
  }
  if (det < 0 && track.rotationTurns) {
    track.rotationTurns = -track.rotationTurns
  }
  if (track.motionPath) {
    track.motionPath = rebaseMotionPath(track.motionPath, rebase)
  }
}

function scaledLocalNetwork(
  source: Network,
  fromWidth: number,
  fromHeight: number,
  toWidth: number,
  toHeight: number,
): Network {
  const cloned = cloneValue(source)
  const sx = fromWidth > 1e-6 ? toWidth / fromWidth : 1
  const sy = fromHeight > 1e-6 ? toHeight / fromHeight : 1
  if (Math.abs(sx - 1) <= 1e-9 && Math.abs(sy - 1) <= 1e-9) return cloned
  const mapPoint = (pt: { x: number; y: number }) => ({ x: pt.x * sx, y: pt.y * sy })
  return {
    ...cloned,
    vertices: cloned.vertices.map(v => ({ ...v, ...mapPoint(v) })),
    edges: cloned.edges.map(e => ({
      ...e,
      ...(e.c1 ? { c1: mapPoint(e.c1) } : {}),
      ...(e.c2 ? { c2: mapPoint(e.c2) } : {}),
    })),
  }
}

/** Rebase animation tracks when a node keeps its ID but its local geometry
 * origin, bounding box, or primitive-to-vector representation changed in place
 * (e.g. Split Vector piece 0 or Vector Eraser compaction). */
export function rebaseNodeLocalGeometryAnimations(
  doc: DesignDocument,
  previous: DesignNode,
  next: DesignNode,
  options: { syncNetwork?: boolean } = {},
): void {
  if (!doc.animations?.length) return
  const invPrev = tryInverse(previous.transform)
  const localShift = invPrev ? multiply(invPrev, next.transform) : ([1, 0, 0, 1, 0, 0] as Matrix)
  const dx = Number.isFinite(localShift[4]) ? localShift[4] : 0
  const dy = Number.isFinite(localShift[5]) ? localShift[5] : 0
  const originMoved = Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9
  const prevW = previous.width > 1e-6 ? previous.width : 1
  const prevH = previous.height > 1e-6 ? previous.height : 1
  const sx = next.width / prevW
  const sy = next.height / prevH
  const sizeChanged = Math.abs(next.width - previous.width) > 1e-9 || Math.abs(next.height - previous.height) > 1e-9
  const kindChanged = previous.kind !== next.kind
  const syncNetwork = options.syncNetwork !== false
  let needsSchema4 = false
  let needsSchema10 = false
  let needsSchema16 = false

  const rebasePoseKeyframes = (keyframes: Keyframe[] | undefined) => {
    if (!keyframes?.length) return
    for (const kf of keyframes) {
      const oldW = kf.value.width
      const oldH = kf.value.height
      const kfScaleX = prevW > 1e-6 ? oldW / prevW : 1
      const kfScaleY = prevH > 1e-6 ? oldH / prevH : 1
      const shiftX = dx * kfScaleX
      const shiftY = dy * kfScaleY
      if (originMoved) {
        const shifted = multiply(kf.value.transform, translate(shiftX, shiftY))
        if (validMatrix(shifted)) kf.value.transform = shifted
      }
      const nextW = Math.abs(oldW - previous.width) <= 1e-6 ? next.width : Math.max(0.01, oldW * sx)
      const nextH = Math.abs(oldH - previous.height) <= 1e-6 ? next.height : Math.max(0.01, oldH * sy)
      if (originMoved || Math.abs(nextW - oldW) > 1e-9 || Math.abs(nextH - oldH) > 1e-9) {
        const targetToSource = translate(shiftX, shiftY)
        const srcSize = { width: oldW, height: oldH }
        const dstSize = { width: nextW, height: nextH }
        kf.value.fills = kf.value.fills.map(fill => {
          const mapped = rebasePaintGeometry(cloneValue(fill), srcSize, dstSize, targetToSource)
          if (mapped.transform != null) needsSchema4 = true
          return mapped
        })
        kf.value.strokes = kf.value.strokes.map(stroke => {
          const cloned = cloneValue(stroke)
          cloned.paint = rebasePaintGeometry(cloned.paint, srcSize, dstSize, targetToSource)
          if (cloned.paint.transform != null) needsSchema4 = true
          return cloned
        })
      }
      kf.value.width = nextW
      kf.value.height = nextH
      if (next.kind === 'vector') {
        kf.value.kind = 'vector'
        if (kindChanged) {
          kf.value.radii = [0, 0, 0, 0]
          kf.value.smoothing = 0
          for (const stroke of kf.value.strokes) {
            delete stroke.sideWeights
            delete stroke.strokeSide
          }
        }
        delete kf.value.arc
        delete kf.value.cornerRadius
        if (syncNetwork) {
          if (next.network) {
            kf.value.network = scaledLocalNetwork(next.network, next.width, next.height, nextW, nextH)
            if (next.network.filledFaces !== undefined) needsSchema10 = true
            delete kf.value.vectorGeometry
          } else if (next.vectorGeometry) {
            kf.value.vectorGeometry = cloneValue(next.vectorGeometry)
            needsSchema16 = true
            delete kf.value.network
          }
        }
      }
    }
  }

  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      if (track.nodeId !== next.id) continue
      const nextPositions =
        originMoved && track.properties?.position?.length
          ? track.properties.position.map(pkf => {
              const poseAt = sampleTrackPose(track, pkf.timeMs)
              const pScaleX = prevW > 1e-6 ? poseAt.width / prevW : 1
              const pScaleY = prevH > 1e-6 ? poseAt.height / prevH : 1
              const shifted = multiply(poseAt.transform, translate(dx * pScaleX, dy * pScaleY))
              return Number.isFinite(shifted[4]) && Number.isFinite(shifted[5]) &&
                Math.abs(shifted[4]) <= 1e7 && Math.abs(shifted[5]) <= 1e7
                ? { x: shifted[4], y: shifted[5] }
                : pkf.value
            })
          : undefined
      rebasePoseKeyframes(track.keyframes)
      rebasePoseKeyframes(track.authoredKeyframes)
      if (nextPositions && track.properties?.position) {
        track.properties.position.forEach((pkf, index) => {
          pkf.value = nextPositions[index]
        })
      }
      if (sizeChanged && track.properties?.size?.length) {
        for (const skf of track.properties.size) {
          skf.value = {
            width: Math.abs(skf.value.width - previous.width) <= 1e-6
              ? next.width
              : Math.max(0.01, skf.value.width * sx),
            height: Math.abs(skf.value.height - previous.height) <= 1e-6
              ? next.height
              : Math.max(0.01, skf.value.height * sy),
          }
        }
      }
      if (originMoved && track.motionPath) {
        const ox = previous.transform[0] * dx + previous.transform[2] * dy
        const oy = previous.transform[1] * dx + previous.transform[3] * dy
        if (Number.isFinite(ox) && Number.isFinite(oy)) {
          track.motionPath = rebaseMotionPath(track.motionPath, translate(ox, oy))
        }
      }
    }
  }
  if (needsSchema4 && doc.schemaVersion < 4) doc.schemaVersion = 4
  if (needsSchema10 && doc.schemaVersion < 10) doc.schemaVersion = 10
  if (needsSchema16 && doc.schemaVersion < 16) doc.schemaVersion = 16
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
