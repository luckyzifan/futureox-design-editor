/** Sketch 2026.4.1 Size to Fill (both axes + Width/Height) & Width/Height Size to Fit. */
import { rebaseNodeAnimations } from './animation-rebase'
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import { allParents, multiply } from './geometry'
import { container, defaultSizing, type Bounds, type DesignDocument, type DesignNode, type Matrix } from './model'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { resizedNode } from './selection-properties'
import { unbindNodeBindings } from './node-binding-unbind'
import { applyWholeTextStyle } from './text'

export const sketchSizingCommandIds = [
  'size-to-fill',
  'size-to-fill-width',
  'size-to-fill-height',
  'fit-frame-width',
  'fit-frame-height',
] as const

export type SketchSizingCommand = (typeof sketchSizingCommandIds)[number]

export function isSketchSizingCommand(command: string): command is SketchSizingCommand {
  return (sketchSizingCommandIds as readonly string[]).includes(command)
}

function isActiveLayoutContainer(node: DesignNode | undefined): boolean {
  return !!node?.layout && node.layout.mode !== 'none'
}

function projectLocalScales(sourceLinear: Matrix, transform: Matrix): [number, number] {
  const xAxis = sourceLinear[0] * sourceLinear[0] + sourceLinear[1] * sourceLinear[1]
  const yAxis = sourceLinear[2] * sourceLinear[2] + sourceLinear[3] * sourceLinear[3]
  if (!(xAxis > 0) || !(yAxis > 0)) return [1, 1]
  let sx = (transform[0] * sourceLinear[0] + transform[1] * sourceLinear[1]) / xAxis
  let sy = (transform[2] * sourceLinear[2] + transform[3] * sourceLinear[3]) / yAxis
  const sourceXLength = Math.sqrt(xAxis)
  const sourceYLength = Math.sqrt(yAxis)
  const sxLength = Math.hypot(transform[0], transform[1])
  const syLength = Math.hypot(transform[2], transform[3])
  if (Math.abs(sx) <= 1e-6 * sxLength / sourceXLength) sx = sxLength / sourceXLength
  if (Math.abs(sy) <= 1e-6 * syLength / sourceYLength) sy = syLength / sourceYLength
  const scaleX = Number.isFinite(sx) && Math.abs(sx) > 1e-9 ? Math.abs(sx) : 1
  const scaleY = Number.isFinite(sy) && Math.abs(sy) > 1e-9 ? Math.abs(sy) : 1
  return [scaleX, scaleY]
}

function localTransformDelta(before: Matrix, after: Matrix): Matrix {
  if (
    Math.abs(before[0] - after[0]) <= 1e-12 &&
    Math.abs(before[1] - after[1]) <= 1e-12 &&
    Math.abs(before[2] - after[2]) <= 1e-12 &&
    Math.abs(before[3] - after[3]) <= 1e-12
  ) {
    return [1, 0, 0, 1, after[4] - before[4], after[5] - before[5]]
  }
  const det = before[0] * before[3] - before[1] * before[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return [1, 0, 0, 1, after[4] - before[4], after[5] - before[5]]
  }
  const invBefore: Matrix = [
    before[3] / det,
    -before[1] / det,
    -before[2] / det,
    before[0] / det,
    (before[2] * before[5] - before[3] * before[4]) / det,
    (before[1] * before[4] - before[0] * before[5]) / det,
  ]
  return multiply(after, invBefore)
}

function rebaseMovedNode(draft: DesignDocument, node: DesignNode, beforeTransform: Matrix): void {
  if (node.repeat) {
    node.repeat = repeatAfterLocalTransform(beforeTransform, node.transform, node.repeat)
  }
  rebaseNodeAnimations(draft, [node.id], localTransformDelta(beforeTransform, node.transform))
}

/** Resize a rotated/flipped Group without injecting scale or shear into its
 * affine matrix, keeping `.sketch` export lossless (#4620). */
function resizeGroupWithoutShear(
  draft: DesignDocument,
  group: DesignNode,
  candidateTransform: Matrix,
  axes: readonly ('width' | 'height')[],
  fillWidth: boolean,
  fillHeight: boolean,
  targetX: number,
  targetY: number,
  targetW: number,
  targetH: number,
) {
  const groupBefore: Matrix = [...group.transform]
  const [scaleX, scaleY] = projectLocalScales(group.transform, candidateTransform)
  const localBox = selectionLocalBounds(draft, group.id)
  const localScale: Matrix = [scaleX, 0, 0, scaleY, localBox.x * (1 - scaleX), localBox.y * (1 - scaleY)]
  const scaledAxes = (sx: number, sy: number): ('width' | 'height')[] => {
    const paths: ('width' | 'height')[] = [...axes]
    if (Math.abs(sx - 1) > 1e-6 && !paths.includes('width')) paths.push('width')
    if (Math.abs(sy - 1) > 1e-6 && !paths.includes('height')) paths.push('height')
    return paths
  }
  const scaleChildren = (parent: DesignNode, matrix: Matrix) => {
    for (const childId of parent.children) {
      const child = draft.nodes[childId]
      if (!child || child.instanceOrigin) continue
      const childBefore: Matrix = [...child.transform]
      const childCandidate = multiply(matrix, child.transform)
      if (child.kind === 'group' && !child.instance) {
        const [csx, csy] = projectLocalScales(child.transform, childCandidate)
        const childLocal = selectionLocalBounds(draft, child.id)
        const nestedScale: Matrix = [csx, 0, 0, csy, childLocal.x * (1 - csx), childLocal.y * (1 - csy)]
        scaleChildren(child, nestedScale)
        child.width = Math.max(0.01, child.width * csx)
        child.height = Math.max(0.01, child.height * csy)
        unbindNodeBindings(child, scaledAxes(csx, csy))
        child.transform = [
          child.transform[0], child.transform[1], child.transform[2], child.transform[3],
          childCandidate[4], childCandidate[5],
        ]
      } else {
        const [csx, csy] = projectLocalScales(child.transform, childCandidate)
        Object.assign(child, resizedNode(child, childCandidate, scaledAxes(csx, csy)))
        if (Object.hasOwn(child, 'bindings') && child.bindings === undefined) delete child.bindings
      }
      rebaseMovedNode(draft, child, childBefore)
    }
  }
  if (!group.instance) scaleChildren(group, localScale)
  group.width = Math.max(0.01, group.width * scaleX)
  group.height = Math.max(0.01, group.height * scaleY)
  unbindNodeBindings(group, scaledAxes(scaleX, scaleY))
  group.transform = [
    group.transform[0], group.transform[1], group.transform[2], group.transform[3],
    candidateTransform[4], candidateTransform[5],
  ]
  const afterBox = selectionParentBounds(draft, group.id, group.transform)
  if (fillWidth && Number.isFinite(afterBox.x) && Number.isFinite(afterBox.width)) {
    group.transform[4] += targetX + (targetW - afterBox.width) / 2 - afterBox.x
  }
  if (fillHeight && Number.isFinite(afterBox.y) && Number.isFinite(afterBox.height)) {
    group.transform[5] += targetY + (targetH - afterBox.height) / 2 - afterBox.y
  }
  rebaseMovedNode(draft, group, groupBefore)
}

export function canSizeToFill(
  doc: DesignDocument,
  ids: readonly string[],
  parents: ReadonlyMap<string, string>,
): boolean {
  if (!ids.length) return false
  return ids.every(id => {
    const node = doc.nodes[id]
    if (!node || node.instanceOrigin || node.kind === 'slice') return false
    for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
      const ancestor = doc.nodes[at]
      if (ancestor.locked || ancestor.instanceOrigin) return false
    }
    const parentId = parents.get(id)
    if (!parentId) return false
    const parent = doc.nodes[parentId]
    // Top-level canvas nodes have a page as parent (not in doc.nodes); keep disabled.
    if (!parent || !container(parent) || parent.booleanOperation) return false
    return true
  })
}

export function sizeSelectionToFill(
  editor: Editor,
  axes: readonly ('width' | 'height')[] = ['width', 'height'],
): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const ids = editor.topSelection()
  const parents = editor.parentMap(doc)
  if (!canSizeToFill(doc, ids, parents)) return false
  const fillWidth = axes.includes('width')
  const fillHeight = axes.includes('height')
  const label = fillWidth && fillHeight ? '调整为填充' : fillWidth ? '宽度调整为填充' : '高度调整为填充'

  const res = editor.change(label, draft => {
    const currentParents = allParents(draft)
    // Snapshot non-layout group content bounds before mutating selected siblings
    // so multi-selection inside one group fills the same original bounding box.
    const groupParentBounds = new Map<string, Bounds>()
    for (const id of ids) {
      const parentId = currentParents.get(id)
      const parent = parentId ? draft.nodes[parentId] : undefined
      if (parent && parent.kind === 'group' && !isActiveLayoutContainer(parent) && !groupParentBounds.has(parent.id)) {
        groupParentBounds.set(parent.id, selectionLocalBounds(draft, parent.id))
      }
    }
    for (const id of ids) {
      const target = draft.nodes[id]
      const parentId = currentParents.get(id)
      const parent = parentId ? draft.nodes[parentId] : undefined
      if (!target || !parent) continue
      let locked = false
      for (let at: string | undefined = id; at && draft.nodes[at]; at = currentParents.get(at)) {
        const ancestor = draft.nodes[at]
        if (ancestor.locked || ancestor.instanceOrigin) { locked = true; break }
      }
      if (locked) continue

      const inActiveLayout = isActiveLayoutContainer(parent) && !target.sizing?.absolute
      if (inActiveLayout) {
        const nextSizing = { ...defaultSizing(), ...target.sizing }
        if (fillWidth) { nextSizing.width = 'fill'; delete nextSizing.widthRatio }
        if (fillHeight) { nextSizing.height = 'fill'; delete nextSizing.heightRatio }
        target.sizing = nextSizing
        unbindNodeBindings(target, axes)
        // A layout width that is no longer auto-width must wrap the text box,
        // exactly like the `sketch-width-*` menu commands do (#5431, #5840).
        if (fillWidth) applyWholeTextStyle(target, { wrap: nextSizing.width !== 'hug' })
        else if (target.kind === 'text' && (nextSizing.width === 'fill' || nextSizing.width === 'relative') &&
            target.textStyle?.wrap !== true) {
          applyWholeTextStyle(target, { wrap: true })
        }
        continue
      }

      // Non-layout container (Frame / Graphic / Group / Section) or Ignore-Layout child:
      // expand coordinates & size to fill parent inner bounds atomically.
      const parentBox = parent.kind === 'group' && !isActiveLayoutContainer(parent)
        ? (groupParentBounds.get(parent.id) ?? selectionLocalBounds(draft, parent.id))
        : { x: 0, y: 0, width: parent.width, height: parent.height }
      const targetX = parentBox.x
      const targetY = parentBox.y
      const targetW = Math.max(0.01, parentBox.width)
      const targetH = Math.max(0.01, parentBox.height)
      const box = selectionParentBounds(draft, target.id, target.transform)
      const sx = fillWidth && box.width > 1e-9 ? targetW / box.width : 1
      const sy = fillHeight && box.height > 1e-9 ? targetH / box.height : 1
      if (!(sx > 0) || !(sy > 0) || !Number.isFinite(sx) || !Number.isFinite(sy)) continue
      const dx = fillWidth ? targetX - box.x * sx : 0
      const dy = fillHeight ? targetY - box.y * sy : 0
      const nextTransform = multiply([sx, 0, 0, sy, dx, dy], target.transform)
      if (target.kind === 'group') {
        resizeGroupWithoutShear(draft, target, nextTransform, axes, fillWidth, fillHeight, targetX, targetY, targetW, targetH)
      } else {
        const beforeTransform: Matrix = [...target.transform]
        Object.assign(target, resizedNode(target, nextTransform, axes))
        if (Object.hasOwn(target, 'bindings') && target.bindings === undefined) delete target.bindings
        rebaseMovedNode(draft, target, beforeTransform)
      }

      if (target.sizing) {
        const nextSizing = { ...defaultSizing(), ...target.sizing }
        if (fillWidth && nextSizing.width !== 'fixed') nextSizing.width = 'fixed'
        if (fillHeight && nextSizing.height !== 'fixed') nextSizing.height = 'fixed'
        if (nextSizing.width !== 'relative') delete nextSizing.widthRatio
        if (nextSizing.height !== 'relative') delete nextSizing.heightRatio
        target.sizing = nextSizing
      }
    }
  })
  return res.status === 'committed' || res.status === 'unchanged'
}
