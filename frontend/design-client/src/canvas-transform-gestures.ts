import type { Drag } from './canvas-types'
import type { Editor } from './engine'
import { worldMatrix } from './geometry'
import type { DesignNode, Matrix } from './model'
import { formatFigmaAngle, panelRotationDragSample } from './rotation-field'

// Derive the canvas hint and inspector text from the same pointer sample.
// Do not keep a cache across gestures, parent changes or modifier changes.
export function rotationReadout(d: Drag, transform: Matrix, uiMode: 'figma' | 'sketch', editor?: Editor) {
  const textById: Record<string, string> = {}
  let clockwise: number | undefined, panel: number | undefined
  let commonClockwise = true, commonPanel = true
  for (const id of d.ids) {
    let parent = d.parentMatrices?.[id]
    if (!parent && editor) {
      const parents = editor.parentMap(), parentId = parents.get(id)
      if (parentId) parent = worldMatrix(editor.state.doc, parentId, parents)
    }
    if (!parent && !editor) return { textById: undefined, clockwise: undefined, panel: undefined }
    const sample = parent && panelRotationDragSample(id, parent, d.matrices[id], transform, uiMode)
    if (!sample) {
      commonClockwise = commonPanel = false
      continue
    }
    clockwise ??= sample.clockwise
    panel ??= sample.panel
    if (Math.abs(sample.clockwise - clockwise) >= 1e-4) commonClockwise = false
    if (Math.abs(sample.panel - panel) >= 1e-4) commonPanel = false
    textById[id] = formatFigmaAngle(sample.panel)
  }
  return { textById, clockwise: commonClockwise ? clockwise : undefined, panel: commonPanel ? panel : undefined }
}

export function publishLiveRotation(
  editor: Editor, d: Drag, transform: Matrix, uiMode: 'figma' | 'sketch',
  textById = rotationReadout(d, transform, uiMode, editor).textById ?? {},
) {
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
