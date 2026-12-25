import { apply, bounds, boxPoints, multiply, translate } from './geometry'
import { clearNonLayoutSizing } from './layout-sizing'
import { node, uid, type AutoLayout, type DesignDocument, type DesignNode } from './model'

const MASK_GROUP_NAME: Readonly<Record<'zh-CN' | 'en', string>> = {
  'zh-CN': '蒙版组',
  en: 'Mask group',
}

/** Whether a plain group carries visible Sketch Group Tint fills that would
 * become an opaque frame background if converted directly to a frame. */
export function hasSketchGroupTint(target: DesignNode | undefined): boolean {
  return !!target &&
    target.kind === 'group' &&
    !target.booleanOperation &&
    !target.mask &&
    target.fills.some(paint => paint.visible && paint.opacity > 0)
}

/** Whether a container directly owns at least one `mask: true` child layer. */
export function hasDirectMaskChild(doc: DesignDocument, target: DesignNode | undefined): boolean {
  return !!target && target.children.some(childId => !!doc.nodes[childId]?.mask)
}

/** A plain group that directly hosts a mask layer acts as an atomic Mask Group
 * and must be wrapped rather than flattened when applying Auto Layout. */
export function isMaskGroupContainer(doc: DesignDocument, target: DesignNode | undefined): boolean {
  return !!target && target.kind === 'group' && hasDirectMaskChild(doc, target)
}

export interface MaskGroupWrapPlan {
  groupId: string
  name: string
  childIds: string[]
  x: number
  y: number
  width: number
  height: number
}

function localChildBounds(child: DesignNode) {
  const pts = boxPoints({ x: 0, y: 0, width: child.width, height: child.height }).map(pt =>
    apply(child.transform, pt),
  )
  return bounds(pts)
}

/** Partition a container's direct children into preserved mask-group wraps and
 * effective sibling order so Auto Layout never reorders a mask above its
 * masked siblings or pulls overlapping mask pairs apart into separate slots. */
export function planMaskGroupWraps(
  doc: DesignDocument,
  container: DesignNode,
  locale: 'zh-CN' | 'en' = 'zh-CN',
): { wraps: MaskGroupWrapPlan[]; nextChildren: string[] } {
  const children = container.children
  const wraps: MaskGroupWrapPlan[] = []
  const nextChildren: string[] = []
  let i = 0
  while (i < children.length) {
    const childId = children[i]
    const child = doc.nodes[childId]
    if (!child?.mask) {
      nextChildren.push(childId)
      i++
      continue
    }
    const run: string[] = [childId]
    let j = i + 1
    while (j < children.length) {
      const sibling = doc.nodes[children[j]]
      if (!sibling || sibling.mask || sibling.maskChain === 'break') break
      run.push(children[j])
      j++
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const id of run) {
      const item = doc.nodes[id]
      if (!item) continue
      const box = localChildBounds(item)
      minX = Math.min(minX, box.x)
      minY = Math.min(minY, box.y)
      maxX = Math.max(maxX, box.x + box.width)
      maxY = Math.max(maxY, box.y + box.height)
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      minX = 0
      minY = 0
      maxX = 1
      maxY = 1
    }
    const groupId = uid()
    wraps.push({
      groupId,
      name: MASK_GROUP_NAME[locale],
      childIds: run,
      x: minX,
      y: minY,
      width: Math.max(0.01, maxX - minX),
      height: Math.max(0.01, maxY - minY),
    })
    nextChildren.push(groupId)
    i = j
  }
  return { wraps, nextChildren }
}

/** Materialize planned mask-group wraps inside `containerId`, preserving exact
 * local geometry and z-order of every mask and masked sibling. */
export function applyMaskGroupWraps(
  doc: DesignDocument,
  containerId: string,
  wraps: readonly MaskGroupWrapPlan[],
): void {
  if (!wraps.length) return
  const target = doc.nodes[containerId]
  if (!target) return
  const byFirstChild = new Map<string, MaskGroupWrapPlan>()
  const wrappedIds = new Set<string>()
  for (const wrap of wraps) {
    if (!wrap.childIds.length) continue
    byFirstChild.set(wrap.childIds[0], wrap)
    for (const id of wrap.childIds) wrappedIds.add(id)
  }
  const shift = (x: number, y: number) => translate(-x, -y)
  for (const wrap of wraps) {
    const group = node('group', wrap.x, wrap.y, wrap.width, wrap.height)
    group.id = wrap.groupId
    group.name = wrap.name
    group.fills = []
    group.strokes = []
    group.effects = []
    group.clip = false
    group.children = [...wrap.childIds]
    const rebase = shift(wrap.x, wrap.y)
    for (const childId of wrap.childIds) {
      const child = doc.nodes[childId]
      if (!child) continue
      child.transform = multiply(rebase, child.transform)
      if (child.constraints) {
        child.constraints = { ...child.constraints, referenceWidth: null, referenceHeight: null }
      }
      if (child.sizing) {
        const cleaned = clearNonLayoutSizing(child.sizing)
        if (cleaned) child.sizing = cleaned
        else delete child.sizing
      }
    }
    doc.nodes[group.id] = group
  }
  const updated: string[] = []
  for (const childId of target.children) {
    const wrap = byFirstChild.get(childId)
    if (wrap) updated.push(wrap.groupId)
    else if (!wrappedIds.has(childId)) updated.push(childId)
  }
  target.children = updated
}

/** Preserve visual placement when wrapping direct mask runs leaves a single
 * child inside a container with no multi-item inferred layout padding. */
export function singleChildPreservedPadding(
  frame: DesignNode,
  child: DesignNode | undefined,
): AutoLayout['padding'] | undefined {
  if (!child) return undefined
  const box = localChildBounds(child)
  const pad: AutoLayout['padding'] = [
    Math.max(0, box.y),
    Math.max(0, frame.width - (box.x + box.width)),
    Math.max(0, frame.height - (box.y + box.height)),
    Math.max(0, box.x),
  ]
  return pad.every(v => Number.isFinite(v) && v >= 0 && v <= 1e5) ? pad : undefined
}
