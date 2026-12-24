import { selectionParentBounds } from './canvas-view'
import { figmaConstraintGuideSegments, sketchConstraintGuideSegments } from './figma-constraint-guides'
import type { UiMode } from './interface-preference'
import type { DesignDocument, Matrix } from './model'

/** Dashed selection rails for pinned/fixed frame-child edges in both UI modes. */
export function CanvasConstraintGuides({
  doc,
  entryId,
  parentId,
  parentMatrix,
  uiMode,
  stroke,
}: {
  doc: DesignDocument
  entryId: string
  parentId: string
  parentMatrix: Matrix
  uiMode: UiMode
  stroke: string
}) {
  const parent = doc.nodes[parentId]
  if (!parent || parent.kind !== 'frame') return null
  const bounds = selectionParentBounds(doc, entryId)
  const parentBox = { width: parent.width, height: parent.height, matrix: parentMatrix }
  const constraints = doc.nodes[entryId]?.constraints
  const segments = uiMode === 'sketch'
    ? sketchConstraintGuideSegments(parentBox, bounds, constraints)
    : figmaConstraintGuideSegments(parentBox, bounds, constraints)
  if (!segments.length) return null
  const lines = segments.map(seg => (
    <line key={seg.key} data-testid="figma-constraint-guide" data-constraint-edge={seg.key} data-constraint-mode={seg.axis}
      x1={seg.x1} y1={seg.y1} x2={seg.x2} y2={seg.y2}
      stroke={stroke} strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
  ))
  return uiMode === 'sketch'
    ? <g data-testid="sketch-constraint-guides" pointerEvents="none" fill="none">
      <g data-testid="figma-constraint-guides">{lines}</g>
    </g>
    : <g data-testid="figma-constraint-guides" pointerEvents="none" fill="none">{lines}</g>
}
