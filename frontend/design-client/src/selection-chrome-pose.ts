import type { Bounds, Matrix, Point } from './model'
import { apply, bounds, boxPoints } from './geometry'
import { sharedRotationFrame } from './selection-outline'

/** Own-paint rotation snapshots the presented pixels of the selection's source
 * document. A lagging CPU frame from before the previous gesture would put the
 * lifted paint behind the live pose and chrome. */
export function rotationPresentationMatchesSource(
  frame: { document: object; interactionDocument?: object; epoch: number; pageId: string; preview?: boolean } | null | undefined,
  source: object,
  session: number,
  page: string,
): boolean {
  if (!frame || frame.preview || frame.epoch !== session || frame.pageId !== page) return false
  return (frame.interactionDocument ?? frame.document) === source
}

/** Own-paint rotation draws the moving outline. The document outline is still
 * the pre-gesture quad while preview is deferred, so it must not also paint. */
export function rotationDocumentChromeSuppressed(input: {
  kind: string | undefined
  sourcePaint: boolean
  holding: boolean
}): boolean {
  return input.kind === 'rotate' && input.sourcePaint && !input.holding
}

/** Live interactive rotation tracks the pointer immediately at display refresh
 * rate instead of freezing the selection box and handles on a stale pre-rotation
 * texture while waiting for full kernel rasterization. Exact committed pose sync
 * resumes on drop/undo. */
export function rotationChromeHeldToTexture(_input: {
  kind: string | undefined
  liveDocument: object
  presentedDocument: object | null | undefined
  gestureFollow: boolean
}): boolean {
  return false
}

/** Oriented corners of the pose the current texture was built from.
 * One object keeps its quad. Several objects use the same union as the
 * resting selection, including a shared rotation. */
export function rotationStartMemberCorners(
  nodes: readonly { id: string; bounds: Bounds }[],
  matrices: Readonly<Record<string, Matrix>>,
): Point[][] | null {
  if (!nodes.length) return null
  const members: Point[][] = []
  for (const node of nodes) {
    const matrix = matrices[node.id]
    const box = node.bounds
    if (!matrix || !box || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || !matrix.every(Number.isFinite)) return null
    members.push(boxPoints(box).map(point => apply(matrix, point)))
  }
  return members
}

export function rotationStartOutline(members: readonly (readonly Point[])[], matrices?: readonly (Matrix | undefined)[]): Point[] {
  if (members.length <= 1) return [...(members[0] ?? [])]
  if (matrices && matrices.length === members.length && matrices.every((matrix): matrix is Matrix => !!matrix && matrix.every(Number.isFinite))) {
    const shared = sharedRotationFrame(members.map((corners, index) => ({ matrix: matrices[index], corners })))
    if (shared) return shared.corners
  }
  return boxPoints(bounds(members.flat()))
}
