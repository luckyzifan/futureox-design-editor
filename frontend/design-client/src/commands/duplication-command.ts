import type { DesignDocument, DesignNode, Matrix } from '../model'
import { identity } from '../model'
import { cloneValue } from '../draft'
import { equalValue } from '../document-patch'
import { allParents, worldMatrix, type ParentMap } from '../geometry'
import { duplicateGraph, type Duplication, type GraphCopy } from '../duplicate-graph'
import { apply, bounds, boxPoints, inverse, multiply, translate, unionBounds } from './affine'
import { assertFreshSelection, assertStructuralParent, indexSelection, SelectionCommandError } from './selection-command'

/** Local command state, never request JSON, identity authority or a replay token. */
export interface DuplicationRepeat {
  roots: readonly string[]
  reference: ReadonlyMap<string, Matrix>
}
export type DuplicationIntent = { kind: 'default' } | { kind: 'world-offset'; x: number; y: number }
/** Desktop Figma puts a duplicated top-level frame to the right of the source.
 * Help text states that direction and which objects, not the gap:
 * copy/paste (top-level frames), FD4B (top-level frames and sections), and
 * Frames (a frame duplicated inside a section grows that section). The native
 * Figma comparison in #2539 measures 40px from the right edge of the row.
 * Ordinary objects, nested frames, groups, mixed selections, and Sketch layout
 * keep the +10,+10 step. */
export const FIGMA_TOP_LEVEL_FRAME_DUPLICATE_GAP = 40
export function duplicationCanvas(uiMode: string | undefined): 'figma' | 'ordinary' {
  return uiMode === 'sketch' ? 'ordinary' : 'figma'
}
/** Native Sketch copy names reuse the source name with a localized suffix:
 * "Panel" → "Panel备份", then "Panel备份 2" on a repeated copy. */
export function sketchCopyName(name: string, suffix: string) {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`^(.*)${escape(suffix)}(?: (\\d+))?$`).exec(name)
  const stem = match ? match[1] : name
  const number = match?.[2] ? Number(match[2]) : 0
  const next = match ? (Number.isSafeInteger(number) && number > 0 ? number + 1 : 2) : 1
  return (next === 1 ? `${stem}${suffix}` : `${stem}${suffix} ${next}`).slice(0, 200)
}
/** An ordinary non-container, non-component layer. */
function isOrdinaryLayer(node: DesignNode | undefined): boolean {
  if (!node) return false
  if (node.kind === 'frame' || node.kind === 'section' || node.kind === 'group' || node.kind === 'slice') return false
  return !node.instance && !node.component && !node.componentSet && !node.instanceOrigin
}
/** A nested ordinary layer duplicates on its source coordinates in Sketch.
 * Frames, sections, groups, symbols and instances keep the +10,+10 default. */
export function sketchNestedOrdinary(doc: DesignDocument, id: string, parents: ParentMap) {
  const parentId = parents.get(id)
  if (!parentId || !doc.nodes[parentId]) return false
  return isOrdinaryLayer(doc.nodes[id])
}
/** A page-root ordinary layer duplicates in place on its first ⌘D in both
 * Sketch 2026.4.2 and Figma 126.13.5 (#2791). */
export function topLevelOrdinary(doc: DesignDocument, id: string, index: { parents: ParentMap; pageId: string }) {
  return index.parents.get(id) === index.pageId && isOrdinaryLayer(doc.nodes[id])
}
export interface DuplicationPlan {
  content: GraphCopy
  transforms: Map<string, Matrix>
  pageId: string
  /** Apply Figma sibling numbering and section growth after the default duplicate. */
  figmaDefault: boolean
  /** Sketch keeps a nested ordinary layer on its source coordinates and names
   * the copy with the native suffix. */
  sketchCopies: boolean
  copySuffix: string
  renameCopies: boolean
}
const reject = (code: string, message: string): never => { throw new SelectionCommandError(code, message) }
/** Explicit MCP axes retain their established world-space meaning, including
 * the missing axis default of 24. No offsets means the shared editor intent. */
export function duplicationIntent(offsetX?: number, offsetY?: number): DuplicationIntent {
  return offsetX === undefined && offsetY === undefined ? { kind: 'default' }
    : { kind: 'world-offset', x: offsetX ?? 24, y: offsetY ?? 24 }
}
function finite(matrix: Matrix) { return matrix.every(Number.isFinite) }
export function supportedRepeatDelta(current: Matrix, reference: Matrix): Matrix | null {
  if (!finite(current) || !finite(reference)) return null
  if (current.every((v, i) => v === reference[i])) return identity()
  if (current.slice(0, 4).every((v, i) => v === reference[i]))
    return translate(current[4] - reference[4], current[5] - reference[5])
  let delta: Matrix
  try { delta = multiply(current, inverse(reference)) } catch { return null }
  const [a, b, c, d] = delta, epsilon = 1e-8
  return finite(delta) && Math.abs(a * a + b * b - 1) < epsilon && Math.abs(c * c + d * d - 1) < epsilon &&
    Math.abs(a * c + b * d) < epsilon && Math.abs(a * d - b * c - 1) < epsilon ? delta : null
}
export function repeatMatches(repeat: DuplicationRepeat | null | undefined, ids: readonly string[]): repeat is DuplicationRepeat {
  return !!repeat && ids.length === repeat.roots.length && ids.every(id => repeat.reference.has(id))
}
/** Borrow immutable UI roots. A mutable automation draft needs only a shallow
 * source graph plus the containers/behavior arrays changed by duplicateGraph;
 * do not clone image/font resources or introduce another whole-doc layout. */
function copyForDuplication(doc: DesignDocument, roots: string[], mutable: boolean, parents: ParentMap): GraphCopy {
  const nodes: Record<string, DesignNode> = {}, stack = [...roots]
  while (stack.length) {
    const id = stack.pop()!, n = doc.nodes[id]
    if (nodes[id]) continue
    nodes[id] = cloneValue(n)
    for (const child of n.children) stack.push(child)
  }
  if (!mutable) return { nodes, roots, document: doc }
  const source = { ...doc, nodes: { ...doc.nodes }, pages: doc.pages.map(p => ({ ...p, children: [...p.children] })) }
  // Parent child-lists are the only existing node fields this primitive edits.
  for (const parent of new Set(roots.map(id => parents.get(id)!))) {
    const n = source.nodes[parent]
    if (n) source.nodes[parent] = { ...n, children: [...n.children] }
  }
  if (doc.prototype) source.prototype = { ...doc.prototype, interactions: { ...doc.prototype.interactions } }
  if (doc.animations) source.animations = doc.animations.map(clip => ({ ...clip, tracks: [...clip.tracks] }))
  return { nodes, roots, document: source }
}
export function prepareDuplication(doc: DesignDocument, selected: readonly string[], intent: DuplicationIntent,
  state: { fresh: boolean; singleStep: boolean; mutable: boolean; repeat?: DuplicationRepeat | null; destination?: string; canvas?: 'figma' | 'ordinary'; copySuffix?: string; renameCopies?: boolean }): DuplicationPlan {
  const index = indexSelection(doc, selected)
  for (const id of index.ids) {
    assertStructuralParent(doc, index.parents.get(id)!, index.parents)
    if (doc.nodes[id].instanceOrigin) reject('instance_structure', 'Duplicate the complete instance, not a generated internal node')
  }
  assertFreshSelection(doc, index, state)
  if (state.destination && doc.nodes[state.destination]) {
    const destination = indexSelection(doc, [state.destination], false, index.parents)
    assertStructuralParent(doc, state.destination, index.parents)
    assertFreshSelection(doc, destination, state)
  }
  const repeat = intent.kind === 'default' && repeatMatches(state.repeat, index.ids) ? state.repeat : null
  if (repeat && !state.singleStep) reject('unsupported_duplicate_repeat_batch', 'Implicit duplicate repeat requires one normalized operation, not a multi-operation batch')
  // Bounds run only when every root is a page-level frame/section or a direct
  // child of a non-flow section. A group, shape, nested frame, or mixed
  // selection stops at the first miss and keeps translate(10, 10).
  const rightDuplicate = state.canvas === 'figma' && intent.kind === 'default' && !repeat
    && index.ids.every(id => figmaRightDuplicate(doc, id, index))
  const inPlaceTopLevel = intent.kind === 'default' && !repeat
    && index.ids.every(id => topLevelOrdinary(doc, id, index))
  const figmaDefault = state.canvas === 'figma' && intent.kind === 'default'
  const sketchCopies = state.canvas === 'ordinary' && intent.kind === 'default'
  const copySuffix = state.copySuffix ?? '备份'
  const frameShift = rightDuplicate ? figmaDuplicateShift(doc, index) : null
  const transforms = new Map<string, Matrix>()
  for (const id of index.ids) {
    const delta = intent.kind === 'world-offset' ? translate(intent.x, intent.y) : repeat
      ? supportedRepeatDelta(worldMatrix(doc, id, index.parents), repeat.reference.get(id)!)
      : frameShift !== null ? translate(frameShift, 0)
      : inPlaceTopLevel || (sketchCopies && sketchNestedOrdinary(doc, id, index.parents)) ? identity()
      : translate(10, 10)
    if (!delta || !finite(delta)) throw new SelectionCommandError('unsupported_duplicate_transform', 'Duplicate repeat supports finite translation and rotation only')
    transforms.set(id, delta)
  }
  return { content: copyForDuplication(doc, index.ids, state.mutable, index.parents), transforms, pageId: index.pageId,
    figmaDefault, sketchCopies, copySuffix, renameCopies: state.renameCopies !== false }
}
function figmaDuplicateShift(doc: DesignDocument, index: { ids: string[]; parents: ParentMap; pageId: string }) {
  const box = unionBounds(index.ids.map(id => {
    const n = doc.nodes[id], matrix = worldMatrix(doc, id, index.parents)
    return bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(matrix, point)))
  }))
  const onRow = (node: DesignNode) => {
    const [scaleX, skewY, skewX, scaleY, , y] = node.transform
    return node.kind === 'frame' && node.visible && skewY === 0 && skewX === 0 && scaleX > 0 && scaleY > 0 && y === box.y
  }
  let rowWidth = box.width
  // An aligned page row can contain unselected frames to the right.
  if (index.ids.every(id => index.parents.get(id) === index.pageId && onRow(doc.nodes[id]))) {
    const page = doc.pages.find(page => page.id === index.pageId)!
    for (const id of page.children) {
      const frame = doc.nodes[id]
      if (onRow(frame)) rowWidth = Math.max(rowWidth, frame.transform[4] + frame.width * frame.transform[0] - box.x)
    }
  }
  return rowWidth + FIGMA_TOP_LEVEL_FRAME_DUPLICATE_GAP
}
function activeFlow(node: DesignNode | undefined) {
  return !!node?.layout && node.layout.mode !== 'none'
}
/** Page children, and direct children of a section that is not auto-layout. */
function figmaRightDuplicate(doc: DesignDocument, id: string, index: { parents: ParentMap; pageId: string }) {
  const node = doc.nodes[id]
  if (!node || (node.kind !== 'frame' && node.kind !== 'section')) return false
  const parentId = index.parents.get(id)
  if (!parentId || activeFlow(doc.nodes[parentId])) return false
  return parentId === index.pageId || doc.nodes[parentId]?.kind === 'section'
}
function localBox(node: DesignNode) {
  return bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(node.transform, point)))
}
/** Grow a section to the listed direct children. No padding. Existing siblings
 * keep their world position when the section origin has to move. */
function expandSection(doc: DesignDocument, sectionId: string, childIds: readonly string[]): boolean {
  const section = doc.nodes[sectionId]
  if (!section || section.kind !== 'section' || !childIds.length) return false
  let minX = 0, minY = 0, maxX = section.width, maxY = section.height
  for (const id of childIds) {
    const child = doc.nodes[id]
    if (!child) continue
    const box = localBox(child)
    minX = Math.min(minX, box.x)
    minY = Math.min(minY, box.y)
    maxX = Math.max(maxX, box.x + box.width)
    maxY = Math.max(maxY, box.y + box.height)
  }
  if (minX === 0 && minY === 0 && maxX === section.width && maxY === section.height) return false
  if (minX !== 0 || minY !== 0) {
    section.transform = multiply(section.transform, translate(minX, minY))
    for (const id of section.children) {
      const child = doc.nodes[id]
      if (!child) continue
      child.transform[4] -= minX
      child.transform[5] -= minY
    }
    if (section.guides) section.guides = section.guides.map(guide => ({
      ...guide, position: guide.position - (guide.axis === 'x' ? minX : minY),
    }))
  }
  section.width = maxX - minX
  section.height = maxY - minY
  for (const id of section.children) {
    const child = doc.nodes[id]
    if (child?.constraints) child.constraints = { ...child.constraints, referenceWidth: section.width, referenceHeight: section.height }
  }
  return true
}
function fittingSection(doc: DesignDocument, id: string | undefined) {
  const section = id ? doc.nodes[id] : undefined
  return !!section && section.kind === 'section' && !activeFlow(section)
}
/** After a Figma duplicate, keep each ancestor section around the new frame
 * or section. Deeper sections grow before their parents see the new box. */
function accommodateFigmaDuplicateSections(doc: DesignDocument, created: Duplication, sourceParents: ParentMap) {
  const pending = new Map<string, string[]>()
  const queued = new Set<string>()
  const enqueue = (sectionId: string | undefined, childId: string) => {
    if (!fittingSection(doc, sectionId) || !sectionId) return
    const list = pending.get(sectionId)
    if (list) { if (!list.includes(childId)) list.push(childId) }
    else pending.set(sectionId, [childId])
    queued.add(sectionId)
  }
  const depth = (id: string) => {
    let count = 0, at: string | undefined = id
    const seen = new Set<string>()
    while (at && !seen.has(at)) { seen.add(at); count += 1; at = sourceParents.get(at) }
    return count
  }
  created.roots.forEach((root, index) => {
    const node = doc.nodes[root]
    if (!node || (node.kind !== 'frame' && node.kind !== 'section')) return
    enqueue(sourceParents.get(created.sourceRoots[index]), root)
  })
  while (queued.size) {
    let next = '', best = -1
    for (const id of queued) {
      const value = depth(id)
      if (value > best) { best = value; next = id }
    }
    queued.delete(next)
    if (expandSection(doc, next, pending.get(next)!)) enqueue(sourceParents.get(next), next)
  }
}
export function applyDuplication(doc: DesignDocument, plan: DuplicationPlan, behindSource = false, omitInteractions = false): Duplication {
  const created = duplicateGraph(doc, plan.content, { transforms: plan.transforms, behindSource, numberFigmaCopies: plan.figmaDefault, omitInteractions })
  if (plan.figmaDefault) accommodateFigmaDuplicateSections(doc, created, allParents(plan.content.document))
  if (plan.sketchCopies) created.roots.forEach((id, index) => {
    const copy = doc.nodes[id], source = doc.nodes[created.sourceRoots[index]]
    if (copy && source && plan.renameCopies) copy.name = sketchCopyName(source.name, plan.copySuffix)
  })
  return created
}
/** Retain repeat only across a provable authored root transform-only chain.
 * Any other property/topology/behavior edit clears it. No hidden recomputation. */
export function canContinueDuplication(before: DesignDocument, after: DesignDocument, repeat: DuplicationRepeat): boolean {
  const roots = new Set(repeat.roots)
  if (Object.keys(before).length !== Object.keys(after).length || Object.keys(before.nodes).length !== Object.keys(after.nodes).length) return false
  for (const key of Object.keys(before) as (keyof DesignDocument)[]) if (key !== 'nodes' && before[key] !== after[key] && !equalValue(before[key], after[key])) return false
  const beforeParents = allParents(before), afterParents = allParents(after)
  for (const [id, previous] of Object.entries(before.nodes)) {
    const next = after.nodes[id]
    if (next === previous) continue
    if (!next || !roots.has(id) || !equalValue({ ...previous, transform: next.transform }, next)) return false
    if (!supportedRepeatDelta(worldMatrix(after, id, afterParents), worldMatrix(before, id, beforeParents))) return false
  }
  return repeat.roots.every(id => !!after.nodes[id])
}
