import { apply, bounds, boxPoints, around, rotate, unionBounds, worldMatrix } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { prepareDuplication, type DuplicationPlan } from './commands/duplication-command'
import { SelectionCommandError } from './commands/selection-command'
import { duplicateGraph } from './duplicate-graph'
import { sketchTargetIsCurrent } from './editor-preview-channel'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { DesignDocument, Point } from './model'
import { resourceLimits } from './resource-budget'
import { isSketchHotspot } from './sketch-hotspot'

/** Native Sketch 2025.1.3 Layer > Path > Rotate Copies asks for a copy count
 * and rotates copies around a center point. The sheet default is 6 copies,
 * producing 7 layers including the original, so the step is 360 / 7. The
 * built-in tool exposes a draggable center; this command uses the selection's
 * world-bounds center and keeps the original unrotated. */
export const MAX_ROTATE_COPIES = resourceLimits().maxBooleanOperands
export const DEFAULT_ROTATE_COPIES = 6

export type SketchRotateCopiesTarget = {
  document: DesignDocument
  revision: number
  session: number
  page: string
  selection: readonly string[]
  roots: readonly string[]
  center: Point
  content: DuplicationPlan['content']
}

export function validRotateCopies(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_ROTATE_COPIES
}

function activeLayout(doc: DesignDocument, id: string) {
  const layout = doc.nodes[id]?.layout
  return !!layout && layout.mode !== 'none'
}

function selectionCenter(doc: DesignDocument, roots: readonly string[]): Point | null {
  const boxes = roots.map(id => {
    const node = doc.nodes[id]
    if (!node) return null
    // Group bounds track their children; the authored width/height may be a
    // stale placeholder after edits. Rotate around what is actually visible.
    const local = selectionLocalBounds(doc, id)
    if (![local.width, local.height].every(Number.isFinite)) return null
    const matrix = worldMatrix(doc, id)
    if (!matrix.every(Number.isFinite)) return null
    return bounds(boxPoints(local).map(point => apply(matrix, point)))
  })
  if (boxes.some(box => !box)) return null
  const all = unionBounds(boxes as Exclude<typeof boxes[number], null>[])
  return { x: all.x + all.width / 2, y: all.y + all.height / 2 }
}

/** Snapshot the admitted selection before the dialog can be answered. */
export function rotateCopiesTarget(editor: Editor): SketchRotateCopiesTarget | null {
  const { doc, page, selection, busy } = editor.state
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'sketch' || busy || editor.interactionActive ||
      !selection.length || selection.length > MAX_ROTATE_COPIES) return null
  if (selection.some(id => {
    const n = doc.nodes[id]
    return !n || n.kind === 'section' || n.kind === 'slice' || isSketchHotspot(doc, n)
  })) return null
  try {
    const plan = prepareDuplication(doc, selection, { kind: 'world-offset', x: 0, y: 0 },
      { fresh: true, singleStep: true, mutable: false })
    const roots = plan.content.roots, parents = editor.parentMap()
    // Sections, slices and hotspots are not rotate-copy operands.
    if (!roots.length || roots.some(id => !doc.nodes[id] || doc.nodes[id].kind === 'section' || doc.nodes[id].kind === 'slice' || isSketchHotspot(doc, doc.nodes[id]))) return null
    // Native layout owns the placement of flow children, so a rotated copy
    // would not keep its authored transform. Absolute children keep their
    // transform inside a layout container and containers themselves stay valid.
    if (roots.some(id => !doc.nodes[id]?.sizing?.absolute && activeLayout(doc, parents.get(id) ?? ''))) return null
    // Rotating inside a non-uniformly scaled parent would author a shear the
    // Sketch exporter cannot represent. Fail closed instead of generating an
    // unexportable copy.
    const similarity = (matrix: readonly number[]) => {
      const sx = Math.hypot(matrix[0], matrix[1]), sy = Math.hypot(matrix[2], matrix[3])
      const dot = matrix[0] * matrix[2] + matrix[1] * matrix[3]
      return Number.isFinite(sx) && Number.isFinite(sy) && sx > 1e-9 && sy > 1e-9 &&
        Math.abs(sx - sy) <= 1e-6 * Math.max(sx, sy) && Math.abs(dot) <= 1e-6 * sx * sy
    }
    if (roots.some(id => !similarity(worldMatrix(doc, id)))) return null
    const center = selectionCenter(doc, roots)
    if (!center) return null
    return { document: doc, revision: editor.state.version, session: editor.sessionGeneration, page,
      selection: [...selection], roots: [...roots], center, content: plan.content }
  } catch (error) {
    if (error instanceof SelectionCommandError) return null
    throw error
  }
}

export function canRotateCopies(editor: Editor) {
  return rotateCopiesTarget(editor) !== null
}

export function rotateCopiesTargetIsCurrent(editor: Editor, target: SketchRotateCopiesTarget) {
  return sketchTargetIsCurrent(editor, target)
}

/** One undoable edit. Each step copies the same admitted roots and applies a
 * world rotation around the pivot (the captured selection center unless the
 * live preview moved it). Duplicated copies become the selection. */
export function applySketchRotateCopies(editor: Editor, target: SketchRotateCopiesTarget, copies: number, center: Point = target.center) {
  if (editor.readOnly || !rotateCopiesTargetIsCurrent(editor, target) || !validRotateCopies(copies)) return
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) return
  const step = 360 / (copies + 1)
  // Sketch keeps the original in the resulting selection with its copies.
  const selection: string[] = [...target.roots]
  return editor.change('旋转副本', draft => {
    for (let index = 1; index <= copies; index++) {
      const transforms = new Map(target.roots.map(id => [id, around(center, rotate(step * index))]))
      const created = duplicateGraph(draft, target.content, { transforms, wrapAnimated: true })
      selection.push(...created.roots)
    }
  }, selection)
}

const dialogs = new WeakMap<Editor, (target: SketchRotateCopiesTarget) => void>()

export function bindRotateCopiesDialog(editor: Editor, open: (target: SketchRotateCopiesTarget) => void) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function requestRotateCopies(editor: Editor) {
  const open = dialogs.get(editor), target = rotateCopiesTarget(editor)
  if (open && target) open(target)
}