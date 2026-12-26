import type { DesignNode } from './model'

function isPrimitiveOnlyBinding(field: string): boolean {
  return field === 'cornerRadius' || /^radii\.[0-3]$/.test(field) || field.startsWith('strokeWeights.')
}

/** Baked vector geometry must not be overwritten by its former authored
 * scalar variables. Retain unrelated paint, opacity and metadata bindings. */
export function clearReplacedVectorBindings(node: DesignNode, options: { extent?: boolean; primitive?: boolean }) {
  if (!node.bindings) return
  const next = { ...node.bindings }
  for (const field of Object.keys(next)) {
    if (options.extent && (field === 'width' || field === 'height') ||
        options.primitive && isPrimitiveOnlyBinding(field)) delete next[field]
  }
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

/** Strip box/primitive-only properties and variable bindings when a shape is
 * converted in place into `kind: 'vector'` (#6881, #6901). */
export function clearPrimitiveVectorProperties(node: DesignNode, options: { extent?: boolean } = {}) {
  clearReplacedVectorBindings(node, { primitive: true, extent: options.extent })
  node.kind = 'vector'
  node.radii = [0, 0, 0, 0]
  node.smoothing = 0
  delete node.arc
  delete node.cornerRadius
  delete node.strokeWeights
  delete node.cornerStyle
  delete node.cornerStyles
  delete node.autoCorners
  delete node.pathOffset
  for (const stroke of node.strokes) {
    delete stroke.sideWeights
    delete stroke.strokeSide
  }
}

/** Non-mutating patch that strips primitive-only fields and variable bindings
 * when converting a shape to `kind: 'vector'` via preview or draft assign. */
export function primitiveVectorCleanupPatch(node: DesignNode): Partial<DesignNode> {
  const patch: Partial<DesignNode> = {
    kind: 'vector',
    arc: undefined,
    pathOffset: undefined,
    cornerRadius: undefined,
    strokeWeights: undefined,
    cornerStyle: undefined,
    cornerStyles: undefined,
    autoCorners: undefined,
  }
  if (node.radii.some(radius => radius !== 0)) patch.radii = [0, 0, 0, 0]
  if (node.smoothing !== 0) patch.smoothing = 0
  if (node.strokes.some(stroke => stroke.strokeSide !== undefined || stroke.sideWeights !== undefined)) {
    patch.strokes = node.strokes.map(stroke => {
      if (stroke.strokeSide === undefined && stroke.sideWeights === undefined) return stroke
      const { strokeSide: _strokeSide, sideWeights: _sideWeights, ...rest } = stroke
      return rest
    })
  }
  if (node.bindings && Object.keys(node.bindings).some(isPrimitiveOnlyBinding)) {
    const next: Record<string, string> = {}
    for (const [field, value] of Object.entries(node.bindings)) {
      if (!isPrimitiveOnlyBinding(field)) next[field] = value
    }
    patch.bindings = Object.keys(next).length ? next : undefined
  }
  return patch
}
