/** Sketch 2026.4.1 Size to Fill (both axes + Width/Height) & Width/Height Size to Fit. */
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import { multiply } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { container, defaultSizing, type DesignDocument, type DesignNode, type Matrix } from './model'
import { resizedNode } from './selection-properties'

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

function isStackContainer(node: DesignNode | undefined): boolean {
  return node?.layout?.mode === 'horizontal' || node?.layout?.mode === 'vertical'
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

/** Resize a rotated/flipped Group without injecting scale or shear into its
 * affine matrix, keeping `.sketch` export lossless (#4620). */
function resizeGroupWithoutShear(
  draft: DesignDocument,
  group: DesignNode,
  candidateTransform: Matrix,
  axes: readonly ('width' | 'height')[],
  fillWidth: boolean,
  fillHeight: boolean,
  targetW: number,
  targetH: number,
) {
  const [scaleX, scaleY] = projectLocalScales(group.transform, candidateTransform)
  const localBox = selectionLocalBounds(draft, group.id)
  const localScale: Matrix = [scaleX, 0, 0, scaleY, localBox.x * (1 - scaleX), localBox.y * (1 - scaleY)]
  const scaleChildren = (parent: DesignNode, matrix: Matrix) => {
    for (const childId of parent.children) {
      const child = draft.nodes[childId]
      if (!child || child.instanceOrigin) continue
      const childCandidate = multiply(matrix, child.transform)
      if (child.kind === 'group' && !child.instance) {
        const [csx, csy] = projectLocalScales(child.transform, childCandidate)
        const childLocal = selectionLocalBounds(draft, child.id)
        const nestedScale: Matrix = [csx, 0, 0, csy, childLocal.x * (1 - csx), childLocal.y * (1 - csy)]
        scaleChildren(child, nestedScale)
        child.width = Math.max(0.01, child.width * csx)
        child.height = Math.max(0.01, child.height * csy)
        child.transform = [
          child.transform[0], child.transform[1], child.transform[2], child.transform[3],
          childCandidate[4], childCandidate[5],
        ]
      } else {
        Object.assign(child, resizedNode(child, childCandidate, axes))
      }
    }
  }
  if (!group.instance) scaleChildren(group, localScale)
  group.width = Math.max(0.01, group.width * scaleX)
  group.height = Math.max(0.01, group.height * scaleY)
  group.transform = [
    group.transform[0], group.transform[1], group.transform[2], group.transform[3],
    candidateTransform[4], candidateTransform[5],
  ]
  const afterBox = selectionParentBounds(draft, group.id, group.transform)
  if (fillWidth && Number.isFinite(afterBox.x) && Number.isFinite(afterBox.width)) {
    group.transform[4] += (targetW - afterBox.width) / 2 - afterBox.x
  }
  if (fillHeight && Number.isFinite(afterBox.y) && Number.isFinite(afterBox.height)) {
    group.transform[5] += (targetH - afterBox.height) / 2 - afterBox.y
  }
}

export function canSizeToFill(
  doc: DesignDocument,
  ids: readonly string[],
  parents: ReadonlyMap<string, string>,
): boolean {
  if (!ids.length) return false
  return ids.every(id => {
    const node = doc.nodes[id]
    if (!node || isEffectivelyLocked(doc, id, parents) || node.instanceOrigin || node.kind === 'slice') return false
    const parentId = parents.get(id)
    if (!parentId) return false
    const parent = doc.nodes[parentId]
    // Top-level canvas nodes have a page as parent (not in doc.nodes); keep disabled.
    if (!parent || !container(parent) || isEffectivelyLocked(doc, parentId, parents) || parent.booleanOperation) return false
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
    for (const id of ids) {
      const target = draft.nodes[id]
      const parentId = parents.get(id)
      const parent = parentId ? draft.nodes[parentId] : undefined
      if (!target || !parent || isEffectivelyLocked(draft, id, parents) || isEffectivelyLocked(draft, parentId!, parents)) continue

      const inActiveStack = isStackContainer(parent) && !target.sizing?.absolute
      if (inActiveStack) {
        const nextSizing = { ...defaultSizing(), ...target.sizing }
        if (fillWidth) { nextSizing.width = 'fill'; delete nextSizing.widthRatio }
        if (fillHeight) { nextSizing.height = 'fill'; delete nextSizing.heightRatio }
        target.sizing = nextSizing
        continue
      }

      // Non-Stack container (Frame / Graphic / Group / Section) or Ignore-Stack child:
      // expand coordinates & size to fill parent inner bounds atomically.
      const targetW = Math.max(0.01, parent.width)
      const targetH = Math.max(0.01, parent.height)
      const [a, b, c, d, tx, ty] = target.transform
      const axisAligned = Math.abs(a - 1) < 1e-9 && Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9 && Math.abs(d - 1) < 1e-9
      const needsGeometryScale = target.kind === 'group' || target.kind === 'vector' || target.kind === 'line' ||
        !!target.network || !!target.vectorGeometry || !!target.textPath || !!target.vectorBrush

      if (axisAligned && !needsGeometryScale) {
        target.transform = [a, b, c, d, fillWidth ? 0 : tx, fillHeight ? 0 : ty]
        if (fillWidth) target.width = targetW
        if (fillHeight) target.height = targetH
      } else {
        const box = selectionParentBounds(draft, target.id, target.transform)
        const sx = fillWidth && box.width > 1e-9 ? targetW / box.width : 1
        const sy = fillHeight && box.height > 1e-9 ? targetH / box.height : 1
        const dx = fillWidth ? -box.x * sx : 0
        const dy = fillHeight ? -box.y * sy : 0
        const nextTransform = multiply([sx, 0, 0, sy, dx, dy], target.transform)
        if (target.kind === 'group') {
          resizeGroupWithoutShear(draft, target, nextTransform, axes, fillWidth, fillHeight, targetW, targetH)
        } else {
          const resized = resizedNode(target, nextTransform, axes)
          Object.assign(target, resized)
        }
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
