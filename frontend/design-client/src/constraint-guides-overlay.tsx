import { selectionParentBounds } from './canvas-view'
import { figmaConstraintGuideSegments } from './figma-constraint-guides'
import { worldMatrix, type ParentMap, type SceneEntry } from './geometry'
import type { UiMode } from './interface-preference'
import type { DesignDocument } from './model'

/** Dashed constraint feedback for the single selected frame child. Sketch
 * pins/fixed edges share the same guide geometry as Figma constraints. */
export function ConstraintGuidesOverlay({
  uiMode, visible, selected, parents, document, selectionColor, origin,
}: {
  uiMode: UiMode
  visible: boolean
  selected: readonly SceneEntry[]
  parents: ParentMap
  document: DesignDocument
  selectionColor: string
  origin?: { x: number; y: number }
}) {
  if (!visible || selected.length !== 1 || (uiMode !== 'figma' && uiMode !== 'sketch')) return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const entry = selected[0]
  const parentId = parents.get(entry.id)
  const parent = parentId ? document.nodes[parentId] : undefined
  if (!parent || parent.kind !== 'frame') return null
  const constraints = document.nodes[entry.id]?.constraints ??
    (uiMode === 'sketch' ? { horizontal: 'start' as const, vertical: 'start' as const } : undefined)
  const segments = figmaConstraintGuideSegments(
    { width: parent.width, height: parent.height, matrix: worldMatrix(document, parent.id, parents) },
    selectionParentBounds(document, entry.id),
    constraints,
  ).filter(segment => uiMode !== 'sketch' || segment.axis !== 'scale')
  if (!segments.length) return null
  const lines = segments.map(segment => (
    <line key={segment.key} data-testid="figma-constraint-guide" data-constraint-edge={segment.key} data-constraint-mode={segment.axis}
      x1={segment.x1 - ox} y1={segment.y1 - oy} x2={segment.x2 - ox} y2={segment.y2 - oy}
      stroke={uiMode === 'sketch' ? selectionColor : '#0d99ff'} strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
  ))
  return <g data-testid="figma-constraint-guides" data-ui-mode={uiMode}
    data-sketch-constraint-guides={uiMode === 'sketch' ? 'true' : undefined} pointerEvents="none" fill="none">
    {uiMode === 'sketch' ? <g data-testid="sketch-constraint-guides">{lines}</g> : lines}
  </g>
}
