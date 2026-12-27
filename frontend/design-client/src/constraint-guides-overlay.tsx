import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import { figmaConstraintGuideSegments } from './figma-constraint-guides'
import { multiply, worldMatrix, type ParentMap, type SceneEntry } from './geometry'
import type { UiMode } from './interface-preference'
import { canAutoPinChild, figmaEnclosingConstraintFrame, figmaGroupConstraintMembers } from './layout-constraints'
import type { Bounds, DesignDocument, DesignNode, Matrix } from './model'
import { sketchFrameDistance, sketchNestedFramePins } from './sketch-frame-distance'

function relativeTransformToAncestor(
  document: DesignDocument,
  nodeId: string,
  ancestorId: string,
  parents: ParentMap,
): Matrix | null {
  const node = document.nodes[nodeId]
  if (!node) return null
  let matrix: Matrix = node.transform
  let cursor = parents.get(nodeId)
  while (cursor && cursor !== ancestorId) {
    const ancestor = document.nodes[cursor]
    if (!ancestor) return null
    matrix = multiply(ancestor.transform, matrix)
    cursor = parents.get(cursor)
  }
  return cursor === ancestorId ? matrix : null
}

function enclosingSliceFrame(
  document: DesignDocument,
  nodeId: string,
  parents: ParentMap,
): DesignNode | undefined {
  let cursor = parents.get(nodeId)
  while (cursor) {
    const parent = document.nodes[cursor]
    if (!parent) return undefined
    if (parent.kind === 'frame') return parent.graphic ? undefined : parent
    if (parent.kind === 'group' && !parent.graphic && !parent.instance && !parent.booleanOperation) {
      cursor = parents.get(cursor)
      continue
    }
    return undefined
  }
  return undefined
}

function resolveConstraintGuideHost(
  uiMode: 'figma' | 'sketch',
  document: DesignDocument,
  nodeId: string,
  parents: ParentMap,
): { parent: { x?: number; y?: number; width: number; height: number; matrix: Matrix }; child: Bounds } | null {
  const node = document.nodes[nodeId]
  if (!node) return null
  const directParentId = parents.get(nodeId)
  const directParent = directParentId ? document.nodes[directParentId] : undefined
  if (!directParent) return null

  if (uiMode === 'figma') {
    if (
      node.kind === 'group' &&
      !node.graphic &&
      !node.instance &&
      !node.booleanOperation &&
      !figmaGroupConstraintMembers(document, node).length
    ) {
      return null
    }
    let host = figmaEnclosingConstraintFrame(document, nodeId, parents)
    if (!host && node.kind === 'slice') host = enclosingSliceFrame(document, nodeId, parents)
    if (!host) return null
    const rel = relativeTransformToAncestor(document, nodeId, host.id, parents)
    if (!rel) return null
    return {
      parent: { width: host.width, height: host.height, matrix: worldMatrix(document, host.id, parents) },
      child: selectionParentBounds(document, nodeId, rel),
    }
  }

  if (directParent.kind === 'frame') {
    if (directParent.graphic) return null
    if (directParent.layout && directParent.layout.mode !== 'none' && !node.sizing?.absolute && node.kind !== 'slice') {
      return null
    }
    return {
      parent: { width: directParent.width, height: directParent.height, matrix: worldMatrix(document, directParent.id, parents) },
      child: selectionParentBounds(document, nodeId),
    }
  }

  if (directParent.kind === 'group' && canAutoPinChild(directParent, node)) {
    const groupBox = selectionLocalBounds(document, directParent.id)
    return {
      parent: {
        x: groupBox.x,
        y: groupBox.y,
        width: groupBox.width,
        height: groupBox.height,
        matrix: worldMatrix(document, directParent.id, parents),
      },
      child: selectionParentBounds(document, nodeId),
    }
  }

  if (sketchNestedFramePins(document, nodeId, parents)) {
    const distance = sketchFrameDistance(document, nodeId, parents)
    const host = distance ? document.nodes[distance.frameId] : undefined
    if (!host || host.kind !== 'frame' || host.graphic) return null
    const rel = relativeTransformToAncestor(document, nodeId, host.id, parents)
    if (!rel) return null
    return {
      parent: { width: host.width, height: host.height, matrix: worldMatrix(document, host.id, parents) },
      child: selectionParentBounds(document, nodeId, rel),
    }
  }

  return null
}

/** Dashed constraint feedback for the single selected constrained child. Sketch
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
  const resolved = resolveConstraintGuideHost(uiMode, document, entry.id, parents)
  if (!resolved) return null
  const constraints = document.nodes[entry.id]?.constraints ??
    (uiMode === 'sketch' ? { horizontal: 'start' as const, vertical: 'start' as const } : undefined)
  const segments = figmaConstraintGuideSegments(
    resolved.parent,
    resolved.child,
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
