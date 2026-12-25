import type { Bounds, ConstraintAnchor, Constraints, DesignNode } from './model'
import { container } from './model'

export function nextConstraint(current: ConstraintAnchor, edge: 'start' | 'end' | 'center', shift: boolean): ConstraintAnchor {
  if (edge === 'center') return 'center'
  if (shift && current === 'stretch') return edge === 'start' ? 'end' : 'start'
  if (shift && current !== edge && (current === 'start' || current === 'end')) return 'stretch'
  return edge
}

function nextSketchPin(current: ConstraintAnchor | undefined, edge: 'start' | 'end', alternate: boolean): ConstraintAnchor {
  const opposite = edge === 'start' ? 'end' : 'start'
  if (current === 'stretch') return alternate ? 'scale' : opposite
  if (current === edge) return 'scale'
  if (current === opposite) return alternate ? edge : 'stretch'
  return alternate ? 'stretch' : edge
}

/** Sync Sketch's proportional-center fixed-size receipt for unpinned axes (#4619). */
export function syncSketchUnpinnedAxes(node: DesignNode) {
  const unpinned: [boolean, boolean] = [
    node.constraints?.horizontal === 'scale',
    node.constraints?.vertical === 'scale',
  ]
  if (unpinned[0] || unpinned[1]) {
    node.bindings = { ...node.bindings, sketchFixedUnpinnedAxes: JSON.stringify(unpinned) }
  } else if (node.bindings && Object.hasOwn(node.bindings, 'sketchFixedUnpinnedAxes')) {
    delete node.bindings.sketchFixedUnpinnedAxes
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
}

function writeSketchPins(node: DesignNode, horizontal: ConstraintAnchor, vertical: ConstraintAnchor) {
  // Official Sketch 2026.4.2 unpinned axes float their center proportionally
  // `(pos + size/2) * (new/old) - size/2` via Scale + sketchFixedUnpinnedAxes (#4619).
  node.constraints = { ...node.constraints, horizontal, vertical }
  syncSketchUnpinnedAxes(node)
}

/** Effective Sketch pin anchor on one axis when `node.constraints` is absent:
 * matches the Rust kernel default and canvas constraint guides (`start`). */
export function effectiveSketchAxisPin(constraints: Constraints | undefined, axis: 'horizontal' | 'vertical'): ConstraintAnchor {
  return constraints?.[axis] ?? 'start'
}

export function isSketchEdgePinned(anchor: ConstraintAnchor | undefined, edge: 'start' | 'end'): boolean {
  const effective = anchor ?? 'start'
  return effective === edge || effective === 'stretch'
}

export function setSketchEdgePin(node: DesignNode, axis: 'horizontal' | 'vertical', edge: 'start' | 'end', pinned: boolean) {
  const opposite = edge === 'start' ? 'end' : 'start'
  const oppositePinned = isSketchEdgePinned(node.constraints?.[axis], opposite)
  const anchor: ConstraintAnchor = pinned
    ? (oppositePinned ? 'stretch' : edge)
    : (oppositePinned ? opposite : 'scale')
  writeSketchPins(
    node,
    axis === 'horizontal' ? anchor : effectiveSketchAxisPin(node.constraints, 'horizontal'),
    axis === 'vertical' ? anchor : effectiveSketchAxisPin(node.constraints, 'vertical'),
  )
}

export function setSketchAxisPin(node: DesignNode, axis: 'horizontal' | 'vertical', anchor: ConstraintAnchor) {
  writeSketchPins(
    node,
    axis === 'horizontal' ? anchor : effectiveSketchAxisPin(node.constraints, 'horizontal'),
    axis === 'vertical' ? anchor : effectiveSketchAxisPin(node.constraints, 'vertical'),
  )
}

export function editSketchPin(node: DesignNode, axis: 'horizontal' | 'vertical', edge: 'start' | 'end', alternate: boolean) {
  const anchor = nextSketchPin(effectiveSketchAxisPin(node.constraints, axis), edge, alternate)
  writeSketchPins(
    node,
    axis === 'horizontal' ? anchor : effectiveSketchAxisPin(node.constraints, 'horizontal'),
    axis === 'vertical' ? anchor : effectiveSketchAxisPin(node.constraints, 'vertical'),
  )
}

export function setSketchPinPreset(node: DesignNode, preset: 'all' | 'none' | 'default') {
  const anchor = preset === 'all' ? 'stretch' : preset === 'default' ? 'start' : 'scale'
  writeSketchPins(node, anchor, anchor)
}

export function canAutoPinChild(parent: DesignNode, child: DesignNode): boolean {
  return container(parent) && parent.kind !== 'section' && !parent.graphic && !parent.locked && !parent.instance && !parent.instanceOrigin &&
    !child.locked && !child.instanceOrigin && (!parent.layout || parent.layout.mode === 'none' || !!child.sizing?.absolute)
}

/** In Figma, a plain group has no independent constraint box: constraints
 * apply to its non-group member descendants relative to the enclosing frame (#3169). */
export function figmaEnclosingConstraintFrame(
  doc: Readonly<{ nodes: Record<string, DesignNode> }>,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): DesignNode | undefined {
  let cursor = parents.get(nodeId)
  while (cursor) {
    const parent = doc.nodes[cursor]
    if (!parent) return undefined
    if (parent.kind === 'frame') {
      if (parent.graphic) return undefined
      const flow = !!parent.layout && parent.layout.mode !== 'none'
      const directChildId = (() => {
        let id = nodeId
        let p = parents.get(id)
        while (p && p !== parent.id) { id = p; p = parents.get(id) }
        return id
      })()
      const directChild = doc.nodes[directChildId]
      if (flow && !directChild?.sizing?.absolute) return undefined
      return parent
    }
    if (parent.kind === 'group' && !parent.graphic && !parent.instance && !parent.booleanOperation) {
      cursor = parents.get(cursor)
      continue
    }
    return undefined
  }
  return undefined
}

export function figmaGroupConstraintMembers(
  doc: Readonly<{ nodes: Record<string, DesignNode> }>,
  group: DesignNode,
): DesignNode[] {
  const members: DesignNode[] = []
  const visit = (node: DesignNode) => {
    for (const cid of node.children) {
      const child = doc.nodes[cid]
      if (!child || child.locked || child.instanceOrigin) continue
      if (child.kind === 'group' && !child.graphic && !child.instance && !child.booleanOperation) {
        visit(child)
      } else {
        members.push(child)
      }
    }
  }
  visit(group)
  return members
}

/** Choose edges in the container's coordinate space at the current size. */
export function inferPins(parent: DesignNode, parentBox: Bounds, child: Bounds): Constraints {
  const axis = (start: number, end: number): ConstraintAnchor => {
    // Tolerate floating point error in transformed or imported rectangles.
    const epsilon = 1e-6
    if (start <= epsilon && end <= epsilon) return 'stretch'
    // A fixed-size centered child floats its center proportionally. Sketch has
    // no fixed-center pin; represent it as the unpinned fixed axis (Scale +
    // sketchFixedUnpinnedAxes) so .sketch export keeps the fixed size instead
    // of mapping Center to proportional axis scaling.
    if (Math.abs(start - end) <= epsilon) return 'scale'
    return start < end ? 'start' : 'end'
  }
  const x = child.x - parentBox.x, y = child.y - parentBox.y
  return {
    horizontal: axis(x, parentBox.width - x - child.width),
    vertical: axis(y, parentBox.height - y - child.height),
    referenceWidth: parent.width, referenceHeight: parent.height,
  }
}
