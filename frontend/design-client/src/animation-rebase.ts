import type { CurveCommand, DesignDocument, DesignNode, Matrix, Network, VectorGeometry } from './model'
import { apply, multiply, tryInverse } from './commands/affine'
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
  if (!validMatrix(rebase) || isIdentityMatrix(rebase)) return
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

function scaledLocalVectorGeometry(
  source: VectorGeometry,
  fromWidth: number,
  fromHeight: number,
  toWidth: number,
  toHeight: number,
): VectorGeometry {
  const cloned = cloneValue(source)
  const sx = fromWidth > 1e-6 ? toWidth / fromWidth : 1
  const sy = fromHeight > 1e-6 ? toHeight / fromHeight : 1
  if (Math.abs(sx - 1) <= 1e-9 && Math.abs(sy - 1) <= 1e-9) return cloned
  const clampCoord = (value: number, factor: number) => {
    const scaled = value * factor
    if (Number.isFinite(scaled) && Math.abs(scaled) <= 1e7) return scaled
    return Math.max(-1e7, Math.min(1e7, Number.isFinite(scaled) ? scaled : 0))
  }
  const scaleCmd = (cmd: CurveCommand): CurveCommand => {
    if (cmd === 'close') return 'close'
    if ('move' in cmd) return { move: [clampCoord(cmd.move[0], sx), clampCoord(cmd.move[1], sy)] }
    if ('line' in cmd) return { line: [clampCoord(cmd.line[0], sx), clampCoord(cmd.line[1], sy)] }
    if ('quad' in cmd) {
      const [x1, y1, x2, y2] = cmd.quad
      return { quad: [clampCoord(x1, sx), clampCoord(y1, sy), clampCoord(x2, sx), clampCoord(y2, sy)] }
    }
    const [x1, y1, x2, y2, x3, y3] = cmd.cubic
    return {
      cubic: [
        clampCoord(x1, sx), clampCoord(y1, sy),
        clampCoord(x2, sx), clampCoord(y2, sy),
        clampCoord(x3, sx), clampCoord(y3, sy),
      ],
    }
  }
  const scaleFactor = (value: number, factor: number) => {
    const scaled = value * factor
    if (Number.isFinite(scaled) && scaled > 0) return scaled
    return scaled === 0 || Number.isNaN(scaled) ? Number.MIN_VALUE : Number.MAX_VALUE
  }
  return {
    ...cloned,
    fill: cloned.fill.map(scaleCmd),
    ...(cloned.stroke ? { stroke: cloned.stroke.map(scaleCmd) } : {}),
    ...(cloned.cornerSource
      ? {
          cornerSource: {
            ...cloned.cornerSource,
            scale: [
              scaleFactor(cloned.cornerSource.scale[0], sx),
              scaleFactor(cloned.cornerSource.scale[1], sy),
            ],
          },
        }
      : {}),
  }
}

function rebaseMotionPathForLocalOriginShift(
  track: AnimationTrack,
  path: MotionPath,
  previous: DesignNode,
  prevW: number,
  prevH: number,
  dx: number,
  dy: number,
): MotionPath {
  const count = path.points.length
  if (!count) return path
  const baseKeys = track.authoredKeyframes?.length ? track.authoredKeyframes : track.keyframes
  const firstMs = baseKeys.length ? baseKeys[0].timeMs : 0
  const lastMs = baseKeys.length ? baseKeys[baseKeys.length - 1].timeMs : 0
  const spanMs = lastMs - firstMs
  const cumLens: number[] = [0]
  for (let i = 1; i < count; i++) {
    const prevPt = path.points[i - 1]
    const currPt = path.points[i]
    cumLens.push(cumLens[i - 1] + Math.hypot(currPt.x - prevPt.x, currPt.y - prevPt.y))
  }
  const totalLen = cumLens[count - 1] ?? 0
  const shiftCoord = (base: number, delta: number) => {
    const nextVal = base + delta
    return Number.isFinite(nextVal) && Math.abs(nextVal) <= 1e7 ? nextVal : base
  }
  return {
    ...path,
    points: path.points.map((pt, index) => {
      const u = count <= 1 ? 0 : totalLen > 1e-9 ? cumLens[index] / totalLen : index / (count - 1)
      let poseTransform = previous.transform
      let poseWidth = previous.width
      let poseHeight = previous.height
      if (baseKeys.length) {
        const sampleTime = index === 0 ? firstMs : index === count - 1 ? lastMs : firstMs + u * spanMs
        const poseAt = sampleTrackPose(track, sampleTime)
        poseTransform = poseAt.transform
        poseWidth = poseAt.width
        poseHeight = poseAt.height
      }
      const pScaleX = prevW > 1e-6 ? poseWidth / prevW : 1
      const pScaleY = prevH > 1e-6 ? poseHeight / prevH : 1
      const shiftX = dx * pScaleX
      const shiftY = dy * pScaleY
      const ox = poseTransform[0] * shiftX + poseTransform[2] * shiftY
      const oy = poseTransform[1] * shiftX + poseTransform[3] * shiftY
      const validDelta = Number.isFinite(ox) && Number.isFinite(oy)
      const dxWorld = validDelta ? ox : 0
      const dyWorld = validDelta ? oy : 0
      return {
        x: shiftCoord(pt.x, dxWorld),
        y: shiftCoord(pt.y, dyWorld),
        ...(pt.inX !== undefined && pt.inY !== undefined
          ? { inX: shiftCoord(pt.inX, dxWorld), inY: shiftCoord(pt.inY, dyWorld) }
          : {}),
        ...(pt.outX !== undefined && pt.outY !== undefined
          ? { outX: shiftCoord(pt.outX, dxWorld), outY: shiftCoord(pt.outY, dyWorld) }
          : {}),
      }
    }),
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
  const rawLocalShift = invPrev ? multiply(invPrev, next.transform) : ([1, 0, 0, 1, 0, 0] as Matrix)
  const localShift: Matrix = validMatrix(rawLocalShift) ? rawLocalShift : [1, 0, 0, 1, 0, 0]
  const localLinearChanged =
    Math.abs(localShift[0] - 1) > 1e-9 ||
    Math.abs(localShift[1]) > 1e-9 ||
    Math.abs(localShift[2]) > 1e-9 ||
    Math.abs(localShift[3] - 1) > 1e-9
  const dx = localShift[4]
  const dy = localShift[5]
  const originMoved = Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9
  const transformChanged = originMoved || localLinearChanged
  const localRotDeg = localLinearChanged ? (Math.atan2(localShift[1], localShift[0]) * 180) / Math.PI : 0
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
      const localStep: Matrix = [localShift[0], localShift[1], localShift[2], localShift[3], shiftX, shiftY]
      if (transformChanged) {
        const shifted = multiply(kf.value.transform, localStep)
        if (validMatrix(shifted)) kf.value.transform = shifted
      }
      const nextW = Math.abs(oldW - previous.width) <= 1e-6 ? next.width : Math.max(0.01, oldW * sx)
      const nextH = Math.abs(oldH - previous.height) <= 1e-6 ? next.height : Math.max(0.01, oldH * sy)
      if (transformChanged || Math.abs(nextW - oldW) > 1e-9 || Math.abs(nextH - oldH) > 1e-9) {
        const srcSize = { width: oldW, height: oldH }
        const dstSize = { width: nextW, height: nextH }
        kf.value.fills = kf.value.fills.map(fill => {
          const mapped = rebasePaintGeometry(cloneValue(fill), srcSize, dstSize, localStep)
          if (mapped.transform != null) needsSchema4 = true
          return mapped
        })
        kf.value.strokes = kf.value.strokes.map(stroke => {
          const cloned = cloneValue(stroke)
          cloned.paint = rebasePaintGeometry(cloned.paint, srcSize, dstSize, localStep)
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
        delete kf.value.layoutGap
        delete kf.value.arc
        delete kf.value.cornerRadius
        if (syncNetwork) {
          if (next.network) {
            kf.value.network = scaledLocalNetwork(next.network, next.width, next.height, nextW, nextH)
            if (next.network.filledFaces !== undefined) needsSchema10 = true
            delete kf.value.vectorGeometry
          } else if (next.vectorGeometry) {
            kf.value.vectorGeometry = scaledLocalVectorGeometry(next.vectorGeometry, next.width, next.height, nextW, nextH)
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
              const shiftX = dx * pScaleX
              const shiftY = dy * pScaleY
              const nextX = pkf.value.x + poseAt.transform[0] * shiftX + poseAt.transform[2] * shiftY
              const nextY = pkf.value.y + poseAt.transform[1] * shiftX + poseAt.transform[3] * shiftY
              return Number.isFinite(nextX) && Number.isFinite(nextY) &&
                Math.abs(nextX) <= 1e7 && Math.abs(nextY) <= 1e7
                ? { x: nextX, y: nextY }
                : pkf.value
            })
          : undefined
      const nextMotionPath =
        originMoved && track.motionPath
          ? rebaseMotionPathForLocalOriginShift(track, track.motionPath, previous, prevW, prevH, dx, dy)
          : undefined
      rebasePoseKeyframes(track.keyframes)
      rebasePoseKeyframes(track.authoredKeyframes)
      if (nextPositions && track.properties?.position) {
        track.properties.position.forEach((pkf, index) => {
          pkf.value = nextPositions[index]
        })
      }
      if (localLinearChanged && Number.isFinite(localRotDeg) && Math.abs(localRotDeg) > 1e-9 && track.properties?.rotation?.length) {
        for (const rkf of track.properties.rotation) {
          if (!Number.isFinite(rkf.value)) continue
          const updated = rkf.value + localRotDeg
          if (Number.isFinite(updated) && Math.abs(updated) <= 1e7) {
            rkf.value = Math.abs(updated) <= 1e-12 ? 0 : updated
          }
        }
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
      if (next.kind === 'vector' && kindChanged && track.properties) {
        if (track.properties.radii) delete track.properties.radii
        if (track.properties.strokes?.length) {
          for (const skf of track.properties.strokes) {
            for (const stroke of skf.value) {
              delete stroke.sideWeights
              delete stroke.strokeSide
            }
          }
        }
        if (!Object.keys(track.properties).length) delete track.properties
      }
      if (nextMotionPath) {
        track.motionPath = nextMotionPath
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
  if (!doc.animations?.length || !nodeIds.length || !validMatrix(rebase) || isIdentityMatrix(rebase)) return
  const targets = new Set(nodeIds)
  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      if (targets.has(track.nodeId)) rebaseTrack(track, rebase)
    }
  }
}

/** Compute `inverse(newParentWorld) × oldParentWorld`, returning null if singular. */
export function parentRebaseMatrix(oldParentWorld: Matrix, newParentWorld: Matrix): Matrix | null {
  if (!validMatrix(oldParentWorld) || !validMatrix(newParentWorld)) return null
  const invNew = tryInverse(newParentWorld)
  if (!invNew) return null
  const rebase = multiply(invNew, oldParentWorld)
  return validMatrix(rebase) ? rebase : null
}
