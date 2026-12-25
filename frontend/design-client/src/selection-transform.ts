import type { Drag } from './canvas-types'
import { inverse, multiply } from './commands/affine'
import { worldMatrix, type ParentMap } from './geometry'
import { identity, type DesignDocument, type DesignNode, type Matrix } from './model'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { resizedNode, resizeGestureAxes } from './selection-properties'

type Capture = Pick<Drag, 'kind' | 'ids' | 'matrices' | 'parentMatrices' | 'sourceDocument' |
  'sourceParents' | 'handle' | 'basis' | 'transformBatch'>
type Patches = Record<string, Partial<DesignNode>>

/** Six contiguous binary64 lanes per source. Gesture-owned, never shared
 * with another drag or an authored node. The caller still owns each output. */
class AffineColumns {
  readonly a: Float64Array
  readonly b: Float64Array
  readonly c: Float64Array
  readonly d: Float64Array
  readonly tx: Float64Array
  readonly ty: Float64Array

  constructor(n: number) {
    const storage = new Float64Array(6 * n)
    this.a = storage.subarray(0, n)
    this.b = storage.subarray(n, 2 * n)
    this.c = storage.subarray(2 * n, 3 * n)
    this.d = storage.subarray(3 * n, 4 * n)
    this.tx = storage.subarray(4 * n, 5 * n)
    this.ty = storage.subarray(5 * n)
  }

  set(i: number, m: Matrix) {
    this.a[i] = m[0]
    this.b[i] = m[1]
    this.c[i] = m[2]
    this.d[i] = m[3]
    this.tx[i] = m[4]
    this.ty[i] = m[5]
  }
}

export class SelectionTransformBatch {
  private readonly world: AffineColumns
  private readonly local: AffineColumns

  constructor(readonly ids: string[], readonly matrices: Record<string, Matrix>,
    readonly parents: Record<string, Matrix>) {
    this.world = new AffineColumns(ids.length)
    this.local = new AffineColumns(ids.length)
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      this.world.set(i, matrices[id])
      this.local.set(i, inverse(parents[id]))
    }
  }

  /** Preserve inverse(parent) × (gesture × world), including translation
   * terms and signed zeros. Do not regroup products or accumulate samples. */
  at(i: number, m: Matrix): Matrix {
    const s = this.world, p = this.local
    const a = m[0] * s.a[i] + m[2] * s.b[i], b = m[1] * s.a[i] + m[3] * s.b[i]
    const c = m[0] * s.c[i] + m[2] * s.d[i], d = m[1] * s.c[i] + m[3] * s.d[i]
    const tx = m[0] * s.tx[i] + m[2] * s.ty[i] + m[4], ty = m[1] * s.tx[i] + m[3] * s.ty[i] + m[5]
    return [
      p.a[i] * a + p.c[i] * b,
      p.b[i] * a + p.d[i] * b,
      p.a[i] * c + p.c[i] * d,
      p.b[i] * c + p.d[i] * d,
      p.a[i] * tx + p.c[i] * ty + p.tx[i],
      p.b[i] * tx + p.d[i] * ty + p.ty[i],
    ]
  }
}

function capturedBatch(drag: Capture, document: DesignDocument, parents: ParentMap) {
  const { ids, matrices, parentMatrices, transformBatch } = drag
  if (ids.length < 8 || !parentMatrices) return
  // Only moves intentionally pin the parent matrix throughout reparenting.
  // Other gestures must resolve current parents when layout changes.
  if (drag.kind !== 'move' && (drag.sourceDocument !== document || drag.sourceParents !== parents)) return
  if (transformBatch && transformBatch.ids === ids && transformBatch.matrices === matrices &&
      transformBatch.parents === parentMatrices) return transformBatch
  // The capture is replaced as a unit on option-drag duplication. Install
  // the new batch only after every parent inverse succeeded.
  if (!ids.every(id => parentMatrices[id] && matrices[id])) return
  return drag.transformBatch = new SelectionTransformBatch(ids, matrices, parentMatrices)
}

function gestureFlipAxis(transform: Matrix, basis?: Matrix): 'x' | 'y' | undefined {
  if (![transform[0], transform[1], transform[2], transform[3]].every(Number.isFinite)) return undefined
  const axisScale = (x: number, y: number) => {
    const length = x * x + y * y
    if (!(length > 1e-12)) return 1
    return ((transform[0] * x + transform[2] * y) * x + (transform[1] * x + transform[3] * y) * y) / length
  }
  const bx = basis ? [basis[0], basis[1]] : [1, 0]
  const by = basis ? [basis[2], basis[3]] : [0, 1]
  const sx = axisScale(bx[0], bx[1]), sy = axisScale(by[0], by[1])
  if (sx < 0 && sy >= 0) return 'x'
  if (sy < 0 && sx >= 0) return 'y'
  return undefined
}
export function selectionGesturePatches(drag: Capture, transform: Matrix, document: DesignDocument,
  parents: ParentMap, modifiers: { ctrlKey: boolean; shiftKey: boolean }): Patches {
  const batch = capturedBatch(drag, document, parents)
  const patches: Patches = {}
  const flipAxis = drag.kind === 'resize' ? gestureFlipAxis(transform, drag.basis) : undefined
  for (let i = 0; i < drag.ids.length; i++) {
    const id = drag.ids[i]
    let local: Matrix
    if (batch) {
      local = batch.at(i, transform)
    } else {
      const parentId = parents.get(id)
      const captured = drag.parentMatrices?.[id]
      const reuseCaptured = drag.kind === 'move' ||
        ((drag.kind === 'rotate' || drag.kind === 'resize' || drag.kind === 'scale') &&
          drag.sourceDocument === document && drag.sourceParents === parents)
      const parent = reuseCaptured && captured ||
        (parentId === undefined ? identity() : worldMatrix(document, parentId, parents))
      local = multiply(inverse(parent), multiply(transform, drag.matrices[id]))
    }
    const original = drag.kind === 'resize' && drag.sourceDocument?.nodes[id]
    if (original) {
      const proportional = !modifiers.ctrlKey &&
        (modifiers.shiftKey || (drag.ids.length === 1 && !!drag.basis && !!original.constrainProportions))
      const axes = resizeGestureAxes(drag.handle ?? 0, proportional, drag.basis ? undefined : drag.matrices[id])
      patches[id] = resizedNode(original, local, axes, false, flipAxis)
    } else {
      const sourceNode = drag.sourceDocument?.nodes[id] ?? document.nodes[id]
      patches[id] = sourceNode?.repeat && drag.kind === 'move'
        ? { transform: local, repeat: repeatAfterLocalTransform(sourceNode.transform, local, sourceNode.repeat) }
        : { transform: local }
    }
  }
  return patches
}
