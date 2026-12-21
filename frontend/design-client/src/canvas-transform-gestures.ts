import type { Drag } from './canvas-types'
import { resizeInBasis } from './canvas-view'
import type { Editor } from './engine'
import { apply, bounds, boxPoints, inverse, multiply, worldMatrix } from './geometry'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import { formatFigmaAngle, panelRotationDegrees } from './rotation-field'
import { transformCursor } from './selection-handles'

export function resizeArgsFor(
  d: Drag,
  e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean },
  p: Point,
  document: DesignDocument,
  snapPixels: boolean,
): Parameters<typeof resizeInBasis> | null {
  if (d.kind !== 'resize' && d.kind !== 'scale') return null
  const snap = d.kind !== 'scale' && snapPixels
  const constrained = d.ids.length > 0 && d.ids.every(id => !!document.nodes[id]?.constrainProportions)
  if (d.basis && d.localBox) {
    if (d.ids.length === 1 && !document.nodes[d.ids[0]]) return null
    return [d.basis, d.localBox, d.start, p, d.handle || 0,
      d.kind === 'scale' || (!e.ctrlKey && (constrained || e.shiftKey)),
      e.altKey,
      // Control suspends object snap and the aspect lock. Layer and frame
      // pixel snapping still follows the preference.
      snap, undefined, d.view.zoom]
  }
  return [[1, 0, 0, 1, d.box.x, d.box.y], { x: 0, y: 0, width: d.box.width, height: d.box.height },
    d.start, p, d.handle || 0,
    d.kind === 'scale' || (!e.ctrlKey && (constrained || e.shiftKey)), e.altKey,
    snap, undefined, d.view.zoom]
}

/** Screen-space direction of the handle a resize gesture grabbed. Local
 * corner diagonals and edge normals turn with the live gesture matrix, so a
 * drag across the opposite edge mirrors the double arrow like Figma. */
export function transformCursorFor(d: Drag, transform: Matrix, p: Point): string {
  if (d.kind === 'rotate') {
    const center = d.rotationCenter
    const angle = center ? Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI : 0
    return transformCursor('rotate', angle + 90)
  }
  const handle = d.handle ?? 0
  const basis = d.basis && d.localBox ? d.basis : ([1, 0, 0, 1, d.box.x, d.box.y] as Matrix)
  const [dx, dy] = handle >= 4
    ? ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[handle - 4] ?? [1, 0]
    : ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const)[handle] ?? [1, 1]
  // Baseline world direction of this local axis, then the gesture's turn.
  const worldX = basis[0] * dx + basis[2] * dy, worldY = basis[1] * dx + basis[3] * dy
  const liveX = transform[0] * worldX + transform[2] * worldY,
    liveY = transform[1] * worldX + transform[3] * worldY
  const angle = Math.atan2(liveY, liveX) * 180 / Math.PI
  return transformCursor('resize', handle >= 4 ? angle + 90 : angle)
}

export function publishLiveRotation(editor: Editor, d: Drag, transform: Matrix, uiMode: 'figma' | 'sketch') {
  const parents = editor.parentMap()
  const textById: Record<string, string> = {}
  for (const id of d.ids) {
    const parentId = parents.get(id)
    const parent = d.parentMatrices?.[id] || (parentId ? worldMatrix(editor.state.doc, parentId, parents) : undefined)
    if (!parent) continue
    try {
      textById[id] = formatFigmaAngle(panelRotationDegrees(multiply(inverse(parent), multiply(transform, d.matrices[id])), uiMode))
    } catch { /* A singular parent keeps the previous readout. */ }
  }
  const values = Object.values(textById)
  const shared = values.length > 0 && values.every(value => value === values[0]) ? Number(values[0]) : undefined
  d.rotationDegrees = shared ?? d.rotationDegrees
  editor.setLiveRotation({ session: d.session, page: d.page, documentId: editor.state.doc.id, textById })
}

export function publishLiveGeometry(
  editor: Editor,
  d: Drag,
  patches: Record<string, Partial<DesignNode>>,
  factor?: number,
) {
  const values: Record<string, import('./canvas-view').LiveGeometryPatch> = {}
  for (const id of d.ids) {
    const patch = patches[id]
    if (!patch) continue
    const value: import('./canvas-view').LiveGeometryPatch = {}
    if (patch.transform) value.transform = patch.transform
    if (typeof patch.width === 'number') value.width = patch.width
    if (typeof patch.height === 'number') value.height = patch.height
    values[id] = value
  }
  editor.setLiveGeometry({ session: d.session, page: d.page, documentId: editor.state.doc.id, patches: values,
    ...(factor !== undefined ? { factor } : {}) })
}
