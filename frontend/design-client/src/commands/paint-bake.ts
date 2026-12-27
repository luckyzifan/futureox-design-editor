import { cloneValue } from '../draft'
import { apply, inverse, multiply, worldMatrix, type ParentMap } from '../geometry'
import { dataUrlImageSize, imageUvTransform } from '../image-crop'
import type { DesignDocument, DesignNode, Matrix, Paint } from '../model'

type Size = { width: number; height: number }
type PaintTarget = Size & { transform: Matrix }

function validTransform(m: Matrix): boolean {
  return m.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) && Math.abs(m[0] * m[3] - m[1] * m[2]) >= 1e-12
}

function isIdentityMatrix(m: Matrix): boolean {
  return (
    Math.abs(m[0] - 1) <= 1e-9 &&
    Math.abs(m[1]) <= 1e-9 &&
    Math.abs(m[2]) <= 1e-9 &&
    Math.abs(m[3] - 1) <= 1e-9 &&
    Math.abs(m[4]) <= 1e-9 &&
    Math.abs(m[5]) <= 1e-9
  )
}

function normalizedAngle(degrees: number): number {
  const value = ((degrees % 360) + 360) % 360
  const rounded = Math.round(value)
  if (Math.abs(value - rounded) <= 1e-9) return rounded % 360
  return value
}

/** Re-express a gradient/mesh/image paint authored in source normalized node space
 * (`targetToSource` maps target local pixels to source local pixels) so baking
 * source geometry into a new target local space keeps the rendered material. */
export function rebasePaintGeometry(paint: Paint, source: Size, target: Size, targetToSource: Matrix): Paint {
  if (!['linear', 'radial', 'angular', 'diamond', 'mesh', 'image'].includes(paint.kind)) return paint
  const sw = source.width > 0 && Number.isFinite(source.width) ? source.width : 1
  const sh = source.height > 0 && Number.isFinite(source.height) ? source.height : 1
  const tw = target.width > 0 && Number.isFinite(target.width) ? target.width : 1
  const th = target.height > 0 && Number.isFinite(target.height) ? target.height : 1
  const uvToSource = multiply(
    multiply([1 / sw, 0, 0, 1 / sh, 0, 0], targetToSource),
    [tw, 0, 0, th, 0, 0],
  )
  if (!validTransform(uvToSource)) return paint
  let inverseUv: Matrix
  try {
    inverseUv = inverse(uvToSource)
  } catch {
    return paint
  }
  if (!validTransform(inverseUv)) return paint

  if (paint.transform) {
    const transform = multiply(inverseUv, paint.transform)
    if (!validTransform(transform)) return paint
    return { ...paint, transform }
  }

  if (paint.kind === 'image') {
    if (isIdentityMatrix(uvToSource)) return paint
    let sourceUv: Matrix = [1, 0, 0, 1, 0, 0]
    if (paint.fit !== 'stretch' && paint.image) {
      const natural = dataUrlImageSize(paint.image)
      if (natural) {
        try {
          sourceUv = imageUvTransform(paint, sw, sh, natural)
        } catch {
          sourceUv = [1, 0, 0, 1, 0, 0]
        }
      }
    }
    const transform = multiply(inverseUv, sourceUv)
    if (!validTransform(transform)) return paint
    return { ...paint, transform }
  }

  if (paint.kind === 'linear') {
    const radians = (paint.angle * Math.PI) / 180
    const cos = Math.cos(radians)
    const sin = Math.sin(radians)
    const norm = Math.max(Math.abs(cos) + Math.abs(sin), 1e-12)
    const vx = cos / norm
    const vy = sin / norm
    const a = vx * uvToSource[0] + vy * uvToSource[1]
    const b = vx * uvToSource[2] + vy * uvToSource[3]
    const c = vx * (uvToSource[4] - 0.5) + vy * (uvToSource[5] - 0.5) + 0.5
    const tolerance = 1e-9
    const expectedC = 0.5 - 0.5 * (a + b)
    if (Math.abs(Math.abs(a) + Math.abs(b) - 1) <= tolerance && Math.abs(c - expectedC) <= tolerance) {
      const next: Paint = { ...paint, angle: normalizedAngle(Math.atan2(b, a) * 180 / Math.PI) }
      delete next.transform
      return next
    }
    const planeInverse: Matrix = [a, -b, b, a, c, 0]
    if (!validTransform(planeInverse)) return paint
    let transform: Matrix
    try {
      transform = inverse(planeInverse)
    } catch {
      return paint
    }
    if (!validTransform(transform)) return paint
    return {
      ...paint,
      angle: normalizedAngle(Math.atan2(b, a) * 180 / Math.PI),
      transform,
    }
  }

  if (paint.kind === 'mesh') {
    if (!paint.mesh) return paint
    const points = paint.mesh.points.map(point => {
      const mapped = apply(inverseUv, { x: point.x, y: point.y })
      return { ...point, x: mapped.x, y: mapped.y }
    })
    if (points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y) &&
        point.x >= -2 && point.x <= 3 && point.y >= -2 && point.y <= 3)) {
      return { ...paint, mesh: { ...paint.mesh, points } }
    }
    if (!validTransform(inverseUv)) return paint
    return { ...paint, transform: inverseUv }
  }

  return { ...paint, transform: inverseUv }
}

export function bakedTargetToSource(
  doc: DesignDocument,
  parent: string,
  parents: ParentMap,
  sourceId: string,
  targetTransform: Matrix,
): Matrix | null {
  try {
    const parentWorld = worldMatrix(doc, parent, parents)
    const sourceWorld = worldMatrix(doc, sourceId, parents)
    const sourceToParent = multiply(inverse(parentWorld), sourceWorld)
    const targetToSource = multiply(inverse(sourceToParent), targetTransform)
    return validTransform(targetToSource) ? targetToSource : null
  } catch {
    return null
  }
}

export function bakePaintsForTarget(
  doc: DesignDocument,
  parent: string,
  parents: ParentMap,
  source: Pick<DesignNode, 'id' | 'width' | 'height'>,
  paints: readonly Paint[],
  target: PaintTarget,
): Paint[] {
  const targetToSource = bakedTargetToSource(doc, parent, parents, source.id, target.transform)
  if (!targetToSource) return cloneValue(paints) as Paint[]
  return paints.map(item => rebasePaintGeometry(cloneValue(item), source, target, targetToSource))
}

export function bakeStrokesForTarget(
  doc: DesignDocument,
  parent: string,
  parents: ParentMap,
  source: Pick<DesignNode, 'id' | 'width' | 'height'>,
  strokes: DesignNode['strokes'],
  target: PaintTarget & { strokeWeights?: DesignNode['strokeWeights'] },
): DesignNode['strokes'] {
  const sanitize = (stroke: DesignNode['strokes'][number]) => {
    // A derived vector or boolean target has no node-level `strokeWeights`;
    // preserving an orphaned `strokeSide` without `sideWeights` fails both TS
    // and Rust individual-stroke validation (#5008).
    if (target.strokeWeights === undefined && stroke.sideWeights === undefined && stroke.strokeSide !== undefined) {
      delete stroke.strokeSide
    }
    return stroke
  }
  const targetToSource = bakedTargetToSource(doc, parent, parents, source.id, target.transform)
  if (!targetToSource) return (cloneValue(strokes) as DesignNode['strokes']).map(sanitize)
  return strokes.map(stroke => {
    const cloned = sanitize(cloneValue(stroke))
    return { ...cloned, paint: rebasePaintGeometry(cloned.paint, source, target, targetToSource) }
  })
}
