import type { Drag } from './canvas-types'
import type { Editor } from './engine'
import { inverse, multiply, worldMatrix } from './geometry'
import type { DesignNode, Matrix } from './model'
import { formatFigmaAngle, panelRotationDegrees, syncRememberedFlipAxis } from './rotation-field'

export function publishLiveRotation(editor: Editor, d: Drag, transform: Matrix, uiMode: 'figma' | 'sketch') {
  const parents = editor.parentMap()
  const textById: Record<string, string> = {}
  for (const id of d.ids) {
    const parentId = parents.get(id)
    const parent = d.parentMatrices?.[id] || (parentId ? worldMatrix(editor.state.doc, parentId, parents) : undefined)
    if (!parent) continue
    try {
      const inverseParent = inverse(parent)
      const startLocal = multiply(inverseParent, d.matrices[id])
      const local = multiply(inverseParent, multiply(transform, d.matrices[id]))
      syncRememberedFlipAxis(id, startLocal, startLocal)
      syncRememberedFlipAxis(id, startLocal, local)
      textById[id] = formatFigmaAngle(panelRotationDegrees(local, uiMode, id))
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
