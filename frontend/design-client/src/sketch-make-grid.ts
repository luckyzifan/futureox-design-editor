import { rebaseNodeAnimations } from './animation-rebase'
import { selectionParentBounds } from './canvas-view'
import { prepareDuplication } from './commands/duplication-command'
import { assertStructuralParent, indexSelection, SelectionCommandError } from './commands/selection-command'
import { duplicateGraph } from './duplicate-graph'
import { createEditorPreviewChannel, sketchTargetIsCurrent } from './editor-preview-channel'
import { allParents, apply, boxPoints, clampConnectorPoint, multiply, translate, unionBounds, worldMatrix } from './geometry'
import type { Editor } from './engine'
import type { DesignDocument, Matrix } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { interactivePath } from './selection-hierarchy'
import { frameCropPatches } from './selection-properties'
import { isSketchHotspot } from './sketch-hotspot'
import { combineMaskCopies } from './sketch-rotate-copies'
import { growSketchSection, SKETCH_SECTION_PADDING } from './sketch-sections'

import { resourceLimits } from './resource-budget'
export const MAX_GRID_CELLS = resourceLimits().maxGridCells
const GRID_TOLERANCE = 0.01
const DEFAULT_GRID_GAP = 16

export type MakeGridOptions = { rows: number; columns: number; gapX: number; gapY: number }
type ExistingCell = { id: string; column: number; row: number; x: number; y: number }
type GridSource = {
  parentId: string
  originX: number; originY: number; cellWidth: number; cellHeight: number
  template: ExistingCell; cells: ExistingCell[]; existing: MakeGridOptions
}
export type MakeGridTarget = {
  document: DesignDocument; revision: number; session: number; page: string
  selection: readonly string[]; source: GridSource
}

function gridAxis(points: number[], size: number) {
  const coordinates: number[] = []
  for (const point of points.sort((a, b) => a - b)) {
    if (!coordinates.length || point - coordinates.at(-1)! > GRID_TOLERANCE) coordinates.push(point)
  }
  const pitch = coordinates.length < 2 ? size + DEFAULT_GRID_GAP :
    (coordinates.at(-1)! - coordinates[0]) / (coordinates.length - 1)
  if (coordinates.some((point, index) => Math.abs(point - coordinates[0] - index * pitch) > GRID_TOLERANCE)) return null
  // Unequal-width selections can have a pitch smaller than the widest layer;
  // the signed gap represents overlap rather than rejecting the lattice.
  const rounded = Math.round((pitch - size) * 1e6) / 1e6
  return { coordinates, gap: rounded === 0 ? 0 : rounded }
}

/** Infer an existing lattice in the common parent's coordinates. Selection
 * order supplies the template, while position determines occupied cells. */
function gridSource(editor: Editor): GridSource | null {
  const { doc, page, selection, busy } = editor.state
  if (editor.readOnly || busy || editor.interactionActive || isProtectedPage(doc, page) ||
      !selection.length || selection.length > MAX_GRID_CELLS) return null
  try {
    const { ids, parents, pageId } = indexSelection(doc, selection, false, editor.parentMap(doc))
    const protectedScope = createProtectedNodeScope(doc, parents)
    if (isProtectedPage(doc, pageId) || ids.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return null
    const parent = parents.get(ids[0])
    if (!parent) return null
    const owner = doc.nodes[parent]
    if (pageId !== page || owner?.booleanOperation || ids.some(id => parents.get(id) !== parent ||
        !interactivePath(doc, page, id, false, parents).length ||
        (owner?.layout && owner.layout.mode !== 'none' && !doc.nodes[id].sizing?.absolute))) return null
    assertStructuralParent(doc, parent, parents)
    if (ids.some(id => doc.nodes[id].instanceOrigin || doc.nodes[id].kind === 'slice' || isSketchHotspot(doc, doc.nodes[id]))) return null
    const boxes = ids.map(id => selectionParentBounds(doc, id))
    if (boxes.some(box => ![box.x, box.y, box.width, box.height].every(Number.isFinite))) return null
    const cellWidth = Math.max(...boxes.map(box => box.width))
    const cellHeight = Math.max(...boxes.map(box => box.height))
    const x = gridAxis(boxes.map(box => box.x), cellWidth)
    const y = gridAxis(boxes.map(box => box.y), cellHeight)
    if (!x || !y || x.coordinates.length * y.coordinates.length > MAX_GRID_CELLS) return null
    const cells = boxes.map((box, index) => ({
      id: ids[index], x: box.x, y: box.y,
      column: x.coordinates.findIndex(value => Math.abs(box.x - value) <= GRID_TOLERANCE),
      row: y.coordinates.findIndex(value => Math.abs(box.y - value) <= GRID_TOLERANCE),
    }))
    if (new Set(cells.map(cell => `${cell.row}:${cell.column}`)).size !== cells.length) return null
    return { parentId: parent, originX: x.coordinates[0], originY: y.coordinates[0], cellWidth, cellHeight, cells,
      template: cells.at(-1)!, existing: { rows: y.coordinates.length, columns: x.coordinates.length, gapX: x.gap, gapY: y.gap } }
  } catch (error) {
    if (error instanceof SelectionCommandError) return null
    throw error
  }
}

export function canMakeSketchGrid(editor: Editor) {
  return gridSource(editor) !== null
}

export function makeGridTargetIsCurrent(editor: Editor, target: MakeGridTarget) {
  return sketchTargetIsCurrent(editor, target)
}

export function validMakeGridOptions(target: MakeGridTarget, options: MakeGridOptions) {
  const { rows, columns, gapX, gapY } = options, { existing, cellWidth, cellHeight, originX, originY } = target.source
  return Number.isInteger(rows) && Number.isInteger(columns) && rows >= existing.rows && columns >= existing.columns &&
    rows * columns <= MAX_GRID_CELLS && [gapX, gapY, originX + (columns - 1) * (cellWidth + gapX),
      originY + (rows - 1) * (cellHeight + gapY)].every(value => Number.isFinite(value) && Math.abs(value) <= 1e7)
}

/** Canvas handles adjust the live preview only; the document is untouched
 * until the panel's Finish action commits the single undo step. */
export function adjustMakeGridPreview(editor: Editor, next: MakeGridOptions): boolean {
  const current = getMakeGridPreview(editor)
  if (!current || !makeGridTargetIsCurrent(editor, current.target) || !validMakeGridOptions(current.target, next)) return false
  if (current.options.rows === next.rows && current.options.columns === next.columns &&
      current.options.gapX === next.gapX && current.options.gapY === next.gapY) return true
  setMakeGridPreview(editor, { target: current.target, options: { ...next } })
  return true
}

/** Make Grid can grow the freeform Section that owns its cells (and nested
 * freeform Sections around it). Sections with Stack layout own their bounds
 * and are not resized. Trailing section padding is preserved from the
 * pre-grid content bounds, matching Section tiling elsewhere. */
function expandGridSections(draft: DesignDocument, before: DesignDocument, parentId: string) {
  const parents = allParents(before)
  let outer = draft.nodes[parentId]
  if (outer?.kind !== 'section' || (outer.layout && outer.layout.mode !== 'none')) return
  while (outer?.kind === 'section' && (!outer.layout || outer.layout.mode === 'none')) {
    const oldSection = before.nodes[outer.id]
    const oldChildren = oldSection?.children.map(id => before.nodes[id]).filter((child): child is NonNullable<typeof child> => !!child)
    const oldContent = oldChildren?.length ? unionBounds(oldChildren.map(child => selectionParentBounds(before, child.id))) : undefined
    const children = outer.children.map(id => draft.nodes[id]).filter((child): child is NonNullable<typeof child> => !!child)
    if (!children.length) break
    const content = unionBounds(children.map(child => selectionParentBounds(draft, child.id)))
    const leadingX = oldSection && oldContent ? Math.max(0, oldContent.x) : SKETCH_SECTION_PADDING
    const leadingY = oldSection && oldContent ? Math.max(0, oldContent.y) : SKETCH_SECTION_PADDING
    const trailingX = oldSection && oldContent
      ? Math.max(0, oldSection.width - (oldContent.x + oldContent.width)) : SKETCH_SECTION_PADDING
    const trailingY = oldSection && oldContent
      ? Math.max(0, oldSection.height - (oldContent.y + oldContent.height)) : SKETCH_SECTION_PADDING
    const expandLeft = content.x < -1e-6 ? leadingX - content.x : 0
    const expandTop = content.y < -1e-6 ? leadingY - content.y : 0
    const width = Math.max(outer.width + expandLeft, content.x + expandLeft + content.width + trailingX)
    const height = Math.max(outer.height + expandTop, content.y + expandTop + content.height + trailingY)
    if (expandLeft > 1e-6 || expandTop > 1e-6) {
      // Left/top growth rebases every direct child. Abort the transaction
      // before moving a locked sibling, including in an enclosing section.
      if (oldChildren?.some(child => child.locked)) throw new Error('Cannot shift locked layers to expand a section')
      const nextTransform = multiply(outer.transform, translate(-expandLeft, -expandTop))
      if (outer.bindings) {
        const next = { ...outer.bindings }
        if (Math.abs(width - outer.width) > 1e-6) delete next.width
        if (Math.abs(height - outer.height) > 1e-6) delete next.height
        if (Object.keys(next).length) outer.bindings = next
        else delete outer.bindings
      }
      const patches = frameCropPatches(draft, outer.id, { transform: nextTransform, width, height })
      for (const [id, patch] of Object.entries(patches)) {
        const targetNode = draft.nodes[id]
        if (targetNode) Object.assign(targetNode, patch)
      }
      rebaseNodeAnimations(draft, outer.children, translate(expandLeft, expandTop))
    } else if (Math.abs(width - outer.width) > 1e-6 || Math.abs(height - outer.height) > 1e-6) {
      growSketchSection(draft, outer, width, height)
    }
    const parent = draft.nodes[parents.get(outer.id) ?? '']
    outer = parent
  }
}

function shiftSubtreeFreeConnectors(draft: DesignDocument, rootId: string, worldDx: number, worldDy: number) {
  if (Math.abs(worldDx) <= 1e-12 && Math.abs(worldDy) <= 1e-12) return
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const current = draft.nodes[id]
    if (!current) continue
    if (current.connector) {
      for (const endpoint of [current.connector.from, current.connector.to]) {
        if (!endpoint.nodeId) {
          const point = clampConnectorPoint({
            x: endpoint.point.x + worldDx,
            y: endpoint.point.y + worldDy,
          })
          if (point) endpoint.point = point
        }
      }
    }
    for (const childId of current.children) stack.push(childId)
  }
}

export function applySketchGrid(editor: Editor, target: MakeGridTarget, options: MakeGridOptions) {
  if (editor.readOnly || !makeGridTargetIsCurrent(editor, target) || !validMakeGridOptions(target, options)) return
  const protectedScope = createProtectedNodeScope(target.document)
  if (isProtectedPage(target.document, target.page) ||
      target.source.cells.some(cell => protectedNodeReason(target.document, cell.id, protectedScope) !== null)) return
  const { cells, template, originX, originY, cellWidth, cellHeight } = target.source
  const bySlot = new Map(cells.map(cell => [cell.row * options.columns + cell.column, cell]))
  const copies = options.rows * options.columns - cells.length
  const copyPlan = copies ? prepareDuplication(target.document, [template.id], { kind: 'world-offset', x: 0, y: 0 },
    { fresh: true, singleStep: true, mutable: false }) : null
  const parentMatrix = makeGridPreviewMatrix(target)
  const templateIsMask = Boolean(target.document.nodes[template.id]?.mask) && copies > 0
  const selection: string[] = []
  return editor.change('制作网格', draft => {
    const copyRoots: string[] = []
    const copyNodes: string[] = []
    for (let row = 0; row < options.rows; row++) {
      for (let column = 0; column < options.columns; column++) {
        const existing = bySlot.get(row * options.columns + column)
        const source = existing ?? template
        const dx = originX + column * (cellWidth + options.gapX) - source.x
        const dy = originY + row * (cellHeight + options.gapY) - source.y
        const worldDx = parentMatrix[0] * dx + parentMatrix[2] * dy
        const worldDy = parentMatrix[1] * dx + parentMatrix[3] * dy
        if (existing) {
          const node = draft.nodes[existing.id]
          if (node && (Math.abs(dx) > 1e-12 || Math.abs(dy) > 1e-12)) {
            const beforeTransform: Matrix = [...node.transform]
            node.transform[4] += dx
            node.transform[5] += dy
            if (node.repeat) node.repeat = repeatAfterLocalTransform(beforeTransform, node.transform, node.repeat)
            shiftSubtreeFreeConnectors(draft, existing.id, worldDx, worldDy)
            rebaseNodeAnimations(draft, [existing.id], [1, 0, 0, 1, dx, dy])
          }
          if (!(templateIsMask && existing.id === template.id)) selection.push(existing.id)
        } else if (copyPlan) {
          const worldDelta: Matrix = [1, 0, 0, 1, worldDx, worldDy]
          const transforms = new Map<string, Matrix>([[template.id, worldDelta]])
          const created = duplicateGraph(draft, copyPlan.content, { transforms, wrapAnimated: true })
          const rootCopy = created.roots[0]
          if (templateIsMask) {
            if (rootCopy) copyRoots.push(rootCopy)
            const nodeCopy = created.ids.get(template.id) ?? rootCopy
            if (nodeCopy) copyNodes.push(nodeCopy)
          } else if (rootCopy) {
            selection.push(rootCopy)
          }
        }
      }
    }
    if (templateIsMask && copyRoots.length) {
      selection.push(...combineMaskCopies(draft, target.document, template.id, copyRoots, copyNodes))
    }
    expandGridSections(draft, target.document, target.source.parentId)
  }, selection)
}

const dialogs = new WeakMap<Editor, (target: MakeGridTarget) => void>()

export function bindMakeGridDialog(editor: Editor, open: (target: MakeGridTarget) => void) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function requestMakeGrid(editor: Editor) {
  const open = dialogs.get(editor), source = gridSource(editor)
  if (!open || !source) return
  const { doc, version, page, selection } = editor.state
  open({ document: doc, revision: version, session: editor.sessionGeneration, page, selection: [...selection], source })
}

/** World transform matrix of the Make Grid parent container (identity for top-level page). */
export function makeGridPreviewMatrix(target: MakeGridTarget): Matrix {
  const { parentId } = target.source
  if (!parentId || parentId === target.page || !target.document.nodes[parentId]) {
    return [1, 0, 0, 1, 0, 0]
  }
  return worldMatrix(target.document, parentId)
}

/** One world-space slot of the live Make Grid preview. Existing cells stay in
 * place; every other slot becomes a new copy when the grid is confirmed. */
export type MakeGridPreviewRect = {
  column: number
  row: number
  x: number
  y: number
  width: number
  height: number
  localX: number
  localY: number
  localWidth: number
  localHeight: number
  transform: Matrix
  existing: boolean
}

export function computeMakeGridPreviewRects(target: MakeGridTarget, options: MakeGridOptions): MakeGridPreviewRect[] {
  if (!validMakeGridOptions(target, options)) return []
  const { originX, originY, cellWidth, cellHeight, cells } = target.source
  const matrix = makeGridPreviewMatrix(target)
  const pureTranslation = matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1
  const occupied = new Set(cells.map(cell => `${cell.row}:${cell.column}`))
  const rects: MakeGridPreviewRect[] = []
  for (let row = 0; row < options.rows; row++) {
    for (let column = 0; column < options.columns; column++) {
      const localX = originX + column * (cellWidth + options.gapX)
      const localY = originY + row * (cellHeight + options.gapY)
      let x = localX + matrix[4]
      let y = localY + matrix[5]
      let width = cellWidth
      let height = cellHeight
      if (!pureTranslation) {
        const corners = boxPoints({ x: localX, y: localY, width: cellWidth, height: cellHeight })
          .map(point => apply(matrix, point))
        const xs = corners.map(p => p.x)
        const ys = corners.map(p => p.y)
        x = Math.min(...xs)
        y = Math.min(...ys)
        width = Math.max(...xs) - x
        height = Math.max(...ys) - y
      }
      rects.push({
        column, row, existing: occupied.has(`${row}:${column}`),
        x, y, width, height,
        localX, localY, localWidth: cellWidth, localHeight: cellHeight,
        transform: matrix,
      })
    }
  }
  return rects
}

export type MakeGridPreviewState = { target: MakeGridTarget; options: MakeGridOptions }

const makeGridPreviewChannel = createEditorPreviewChannel<MakeGridPreviewState>((a, b) => {
  if (a === b) return true
  if (!a || !b) return false
  return a.target === b.target && a.options.rows === b.options.rows && a.options.columns === b.options.columns &&
    a.options.gapX === b.options.gapX && a.options.gapY === b.options.gapY
})

export function getMakeGridPreview(editor: Editor): MakeGridPreviewState | null {
  return makeGridPreviewChannel.get(editor)
}

export function setMakeGridPreview(editor: Editor, next: MakeGridPreviewState | null) {
  makeGridPreviewChannel.set(editor, next)
}

export function clearMakeGridPreview(editor: Editor) {
  makeGridPreviewChannel.clear(editor)
}

export function subscribeMakeGridPreview(editor: Editor, listener: () => void): () => void {
  return makeGridPreviewChannel.subscribe(editor, listener)
}
