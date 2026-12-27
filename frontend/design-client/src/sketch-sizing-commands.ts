/** Sketch 2026.4.1 Size to Fill (both axes + Width/Height) & Width/Height Size to Fit. */
import type { Keyframe } from './animation'
import { rebaseNodeAnimations } from './animation-rebase'
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import { allParents, multiply } from './geometry'
import { kernelScaleGeometry } from './kernel/picking'
import { container, defaultSizing, type Bounds, type DesignDocument, type DesignNode, type Matrix } from './model'
import { createProtectedNodeScope, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { resizedNode } from './selection-properties'
import { variantOwner } from './sketch-variants'
import { unbindNodeBindings } from './node-binding-unbind'
import { applyWholeTextStyle } from './text'
import { isEffectivelyHidden } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { interfacePreference } from './interface-preference'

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

function isOwnedSlotRoot(doc: DesignDocument, childId: string, parentId: string): boolean {
  const origin = doc.nodes[parentId]?.instanceOrigin
  if (!origin || doc.nodes[childId]?.instanceOrigin) return false
  const spec = doc.nodes[origin.owner]?.instance
  if (!spec?.slotContents) return false
  const slots = doc.nodes[spec.componentId]?.component?.slots
  if (!slots) return false
  return Object.entries(spec.slotContents).some(([slotId, roots]) =>
    slots[slotId]?.targetKey === origin.key && roots.includes(childId),
  )
}

function hasBlockedSizingAncestry(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const node = doc.nodes[id]
  if (!node || node.locked || node.instanceOrigin) return true
  const seen = new Set<string>([id])
  let prev = id
  let allowedSlotOwner: string | undefined
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    if (seen.has(at)) return true
    seen.add(at)
    const ancestor = doc.nodes[at]
    if (ancestor.locked) return true
    if (ancestor.instanceOrigin) {
      if (isOwnedSlotRoot(doc, prev, at)) {
        allowedSlotOwner = ancestor.instanceOrigin.owner
      } else if (allowedSlotOwner !== ancestor.instanceOrigin.owner) {
        return true
      }
    } else {
      allowedSlotOwner = undefined
    }
    prev = at
  }
  return false
}

function hasLockedDescendant(doc: DesignDocument, rootId: string): boolean {
  const root = doc.nodes[rootId]
  if (!root?.children.length || root.instance) return false
  const seen = new Set<string>([rootId])
  const stack = [...root.children]
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const child = doc.nodes[id]
    if (!child) continue
    if (child.locked) return true
    if (child.children.length) stack.push(...child.children)
  }
  return false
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

function scaleAnimationKeyframesSize(
  keyframes: Keyframe[] | undefined,
  beforeWidth: number,
  beforeHeight: number,
  afterWidth: number,
  afterHeight: number,
): void {
  if (!keyframes?.length) return
  const sx = beforeWidth > 1e-6 ? afterWidth / beforeWidth : 1
  const sy = beforeHeight > 1e-6 ? afterHeight / beforeHeight : 1
  for (const kf of keyframes) {
    const oldW = kf.value.width
    const oldH = kf.value.height
    const nextW = Math.abs(oldW - beforeWidth) <= 1e-6 ? afterWidth : Math.max(0.01, oldW * sx)
    const nextH = Math.abs(oldH - beforeHeight) <= 1e-6 ? afterHeight : Math.max(0.01, oldH * sy)
    if (!Number.isFinite(nextW) || !Number.isFinite(nextH)) continue
    const kx = oldW > 1e-6 ? nextW / oldW : 1
    const ky = oldH > 1e-6 ? nextH / oldH : 1
    kf.value.width = nextW
    kf.value.height = nextH
    if (Math.abs(kx - 1) > 1e-9 || Math.abs(ky - 1) > 1e-9) {
      if (kf.value.network) {
        kf.value.network = {
          ...kf.value.network,
          vertices: kf.value.network.vertices.map(v => ({ ...v, x: v.x * kx, y: v.y * ky })),
          edges: kf.value.network.edges.map(e => ({
            ...e,
            ...(e.c1 ? { c1: { x: e.c1.x * kx, y: e.c1.y * ky } } : {}),
            ...(e.c2 ? { c2: { x: e.c2.x * kx, y: e.c2.y * ky } } : {}),
          })),
        }
      }
      if (kf.value.vectorGeometry) {
        kf.value.vectorGeometry = kernelScaleGeometry(kf.value.vectorGeometry, kx, ky)
      }
    }
  }
}

function rebaseNodeAnimationSizes(
  draft: DesignDocument,
  node: DesignNode,
  beforeWidth: number,
  beforeHeight: number,
): void {
  if (!draft.animations?.length) return
  const widthChanged = Math.abs(node.width - beforeWidth) > 1e-9
  const heightChanged = Math.abs(node.height - beforeHeight) > 1e-9
  if (!widthChanged && !heightChanged) return
  const sx = beforeWidth > 1e-6 ? node.width / beforeWidth : 1
  const sy = beforeHeight > 1e-6 ? node.height / beforeHeight : 1
  for (const clip of draft.animations) {
    for (const track of clip.tracks) {
      if (track.nodeId !== node.id) continue
      scaleAnimationKeyframesSize(track.keyframes, beforeWidth, beforeHeight, node.width, node.height)
      scaleAnimationKeyframesSize(track.authoredKeyframes, beforeWidth, beforeHeight, node.width, node.height)
      if (track.properties?.size?.length) {
        for (const skf of track.properties.size) {
          skf.value = {
            width: Math.abs(skf.value.width - beforeWidth) <= 1e-6 ? node.width : Math.max(0.01, skf.value.width * sx),
            height: Math.abs(skf.value.height - beforeHeight) <= 1e-6 ? node.height : Math.max(0.01, skf.value.height * sy),
          }
        }
      }
    }
  }
}

function rebaseMovedNode(
  draft: DesignDocument,
  node: DesignNode,
  beforeTransform: Matrix,
  beforeWidth = node.width,
  beforeHeight = node.height,
): void {
  if (node.repeat) {
    node.repeat = repeatAfterLocalTransform(beforeTransform, node.transform, node.repeat)
  }
  rebaseNodeAnimations(draft, [node.id], localTransformDelta(beforeTransform, node.transform))
  rebaseNodeAnimationSizes(draft, node, beforeWidth, beforeHeight)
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
  const groupBeforeW = group.width
  const groupBeforeH = group.height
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
      const childBeforeW = child.width
      const childBeforeH = child.height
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
      rebaseMovedNode(draft, child, childBefore, childBeforeW, childBeforeH)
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
  rebaseMovedNode(draft, group, groupBefore, groupBeforeW, groupBeforeH)
}

function canSizeNodeToFill(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
  protectedScope: ProtectedNodeScope,
): boolean {
  const node = doc.nodes[id]
  if (!node || node.instanceOrigin || node.kind === 'slice' || node.connector || isEffectivelyHidden(doc, id, parents)) return false
  if (protectedNodeReason(doc, id, protectedScope) !== null) return false
  if (hasBlockedSizingAncestry(doc, id, parents)) return false
  if (hasLockedDescendant(doc, id)) return false
  const parentId = parents.get(id)
  if (!parentId) return false
  const parent = doc.nodes[parentId]
  // Top-level canvas nodes have a page as parent (not in doc.nodes); keep disabled.
  // Variants inside a ComponentSet must not swallow the whole set (#7486).
  if (!parent || !container(parent) || parent.booleanOperation || parent.componentSet) return false
  if (node.component && variantOwner(doc, id, parents)?.componentSet) return false
  return true
}

export function canSizeToFill(
  doc: DesignDocument,
  ids: readonly string[],
  parents: ReadonlyMap<string, string>,
  readOnly = false,
): boolean {
  if (readOnly || !ids.length) return false
  const protectedScope = createProtectedNodeScope(doc, parents)
  return ids.every(id => canSizeNodeToFill(doc, id, parents, protectedScope))
}

// A rotated box's parent extents are linear in its two local side lengths.
// Prefer leaving the other side alone for a one-axis edit. At 45 degrees
// the equations can be dependent, so keep the aspect ratio and fit inside.
function rotatedFillScales(n: DesignNode, width: number, height: number, fillWidth: boolean, fillHeight: boolean) {
  const [a, b, c, d] = n.transform.map(Math.abs)
  const x = a * n.width, y = c * n.height, u = b * n.width, v = d * n.height
  const valid = (sx: number, sy: number) => Number.isFinite(sx) && Number.isFinite(sy) &&
    sx * n.width >= 0.01 && sy * n.height >= 0.01 &&
    x * sx + y * sy <= width + 1e-8 && u * sx + v * sy <= height + 1e-8
  if (fillWidth !== fillHeight) {
    const [p, q, extent] = fillWidth ? [x, y, width] : [u, v, height]
    const sx = (extent - q) / p, sy = (extent - p) / q
    if (p >= q && valid(sx, 1)) return [sx, 1]
    if (valid(1, sy)) return [1, sy]
    if (valid(sx, 1)) return [sx, 1]
  }
  const determinant = x * v - y * u
  if (Math.abs(determinant) > 1e-10 * Math.max(x * v, y * u)) {
    const sx = (width * v - height * y) / determinant
    const sy = (height * x - width * u) / determinant
    if (valid(sx, sy)) return [sx, sy]
  }
  const fit = Math.min(width / (x + y), height / (u + v))
  return [fit, fit]
}

const fillLabels = {
  en: { both: 'Size to Fill', width: 'Size Width to Fill', height: 'Size Height to Fill' },
  'zh-CN': { both: '调整为填充', width: '宽度调整为填充', height: '高度调整为填充' },
}

const resolveLocale = (locale: string | undefined): 'en' | 'zh-CN' =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim()) ? 'en' : 'zh-CN'

export function sizeSelectionToFill(
  editor: Editor,
  axes: readonly ('width' | 'height')[] = ['width', 'height'],
): boolean {
  if (!axes.length || editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  const ids = editor.topSelection()
  const parents = editor.parentMap(doc)
  if (!canSizeToFill(doc, ids, parents, editor.readOnly)) return false
  const fillWidth = axes.includes('width')
  const fillHeight = axes.includes('height')
  const labels = fillLabels[resolveLocale(interfacePreference.getSnapshot().locale)]
  const label = fillWidth && fillHeight ? labels.both : fillWidth ? labels.width : labels.height

  const res = editor.change(label, draft => {
    const currentParents = allParents(draft)
    const protectedScope = createProtectedNodeScope(draft, currentParents)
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
      if (!canSizeNodeToFill(draft, id, currentParents, protectedScope)) continue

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
        const beforeWidth = target.width
        const beforeHeight = target.height
        const rotated = (Math.abs(beforeTransform[1]) > 1e-9 || Math.abs(beforeTransform[2]) > 1e-9) &&
          beforeWidth > 0 && beforeHeight > 0
        if (rotated) {
          const [scaleX, scaleY] = rotatedFillScales(target, targetW, targetH, fillWidth, fillHeight)
          const changed = [...axes]
          if (!fillWidth && Math.abs(scaleX - 1) > 1e-9) changed.push('width')
          if (!fillHeight && Math.abs(scaleY - 1) > 1e-9) changed.push('height')
          Object.assign(target, resizedNode(target, multiply(beforeTransform, [scaleX, 0, 0, scaleY, 0, 0]), changed))
          const fitted = selectionParentBounds(draft, target.id)
          const left = fillWidth ? targetX + (targetW - fitted.width) / 2
            : Math.max(targetX, Math.min(targetX + targetW - fitted.width, box.x + (box.width - fitted.width) / 2))
          const top = fillHeight ? targetY + (targetH - fitted.height) / 2
            : Math.max(targetY, Math.min(targetY + targetH - fitted.height, box.y + (box.height - fitted.height) / 2))
          target.transform[4] += left - fitted.x
          target.transform[5] += top - fitted.y
        } else Object.assign(target, resizedNode(target, nextTransform, axes))
        if (Object.hasOwn(target, 'bindings') && target.bindings === undefined) delete target.bindings
        rebaseMovedNode(draft, target, beforeTransform, beforeWidth, beforeHeight)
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
