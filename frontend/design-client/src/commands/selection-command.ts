import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from '../model'
import { defaultSizing, identity } from '../model'
import { allParents, boxPoints, bounds, worldMatrix, type ParentMap } from '../geometry'
import { kernelBounds } from '../kernel/picking'
import { apply, inverse as affineInverse, multiply, translate, unionBounds } from './affine'
import { planArrangement, type ArrangementMode } from './arrangement-plan'
import { planChildReparent, planContainerPlacement, type TransformPatch } from './structure-plan'
import { applyChildListPlan, applyTransformPlan } from './apply-plan'
import { CORE_SELECTION_PROFILE } from './profiles'
import type { AlignCommand } from '../align-engine'
import { isMultiFrameSelection, multiFrameAlignPatches } from '../multi-edit'
import { parentRebaseMatrix, rebaseAnimationTracksForReparent, rebaseNodeAnimations } from '../animation-rebase'
import { absoluteSizing, clearGridPlacement, clearNonLayoutSizing, reconcileWrappedSizing } from '../layout-sizing'
import { clearBooleanOperandOperation, reconcileBooleanContainerOperands } from '../boolean-subpath-ops'
import { isSketchHotspot } from '../sketch-hotspot'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from '../protected-node'

/** Internal command facts, not caller-supplied authority or an API version.
 * A mutable batch draft is fresh only before its first operation. A later
 * geometry command must not reuse derived networks from the original root. */
export interface SelectionGeometryState { fresh: boolean }
export class SelectionCommandError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'SelectionCommandError' }
}
const reject = (code: string, message: string): never => { throw new SelectionCommandError(code, message) }
function inverse(matrix: Matrix): Matrix {
  try { return affineInverse(matrix) }
  catch { return reject('unsupported_transform', 'Selection coordinate basis cannot be inverted safely') }
}
const activeLayout = (n: DesignNode | undefined) => !!n?.layout && n.layout.mode !== 'none'
function list(doc: DesignDocument, parent: string): readonly string[] {
  const result = doc.nodes[parent]?.children ?? doc.pages.find(page => page.id === parent)?.children
  return result ?? reject('invalid_structure', 'Selection has no valid parent')
}
interface SelectionIndex { ids: string[]; parents: ParentMap; pageId: string; order: Map<string, number> }
export function assertUnlocked(doc: DesignDocument, id: string, parents: ParentMap) {
  const seen = new Set<string>()
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
    seen.add(at)
    if (doc.nodes[at].locked) reject('locked_node', 'Selection or an affected ancestor/child is locked')
  }
}
type SlotHostOwnership = { ownerId: string; slotId: string; roots: string[] }
function slotHostOwnership(doc: DesignDocument, hostId: string): SlotHostOwnership | null {
  const origin = doc.nodes[hostId]?.instanceOrigin
  if (!origin) return null
  const spec = doc.nodes[origin.owner]?.instance
  if (!spec?.slotContents) return null
  const slots = doc.nodes[spec.componentId]?.component?.slots
  for (const [slotId, roots] of Object.entries(spec.slotContents)) {
    if (slots?.[slotId]?.targetKey === origin.key) return { ownerId: origin.owner, slotId, roots }
  }
  return null
}
function isOwnedSlotRootInHost(doc: DesignDocument, childId: string, hostId: string): SlotHostOwnership | null {
  if (doc.nodes[childId]?.instanceOrigin) return null
  const info = slotHostOwnership(doc, hostId)
  return info && info.roots.includes(childId) ? info : null
}
export function assertStructuralParent(doc: DesignDocument, id: string, parents: ParentMap, allowInstanceRoot = false) {
  let prev: string | undefined
  const seen = new Set<string>()
  for (let at: string | undefined = id; at && doc.nodes[at]; ) {
    if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
    seen.add(at)
    const n = doc.nodes[at]
    if (n.instanceOrigin) {
      const slot = prev ? isOwnedSlotRootInHost(doc, prev, at) : null
      if (!slot || doc.nodes[slot.ownerId]?.instanceOrigin) {
        return reject('instance_structure', 'Detach the instance before changing its internal structure')
      }
      prev = slot.ownerId
      at = parents.get(slot.ownerId)
      continue
    }
    if (n.instance && !(allowInstanceRoot && at === id)) {
      reject('instance_structure', 'Detach the instance before changing its internal structure')
    }
    prev = at
    at = parents.get(at)
  }
}
/** Complete validation precedes any plan application; UI never silently filters
 * locked or invalid explicit targets and edits the rest of a mixed selection. */
export function indexSelection(doc: DesignDocument, selected: readonly string[], ordered = true, knownParents?: ParentMap, lockIntent: 'structural' | 'property' = 'structural'): SelectionIndex {
  if (!selected.length) reject('invalid_params', 'Select at least one node')
  const ids = [...new Set(selected)], parents = knownParents ?? allParents(doc), chosen = new Set(ids)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const pageIds = new Set<string>(), top: string[] = []
  for (const id of ids) {
    if (!Object.hasOwn(doc.nodes, id)) reject('not_found', 'A selected node no longer exists')
    const protectedReason = protectedNodeReason(doc, id, protectedScope)
    if (protectedReason === 'library' || protectedReason === 'page') {
      reject('protected_page', 'Cannot modify layers on a protected or read-only page')
    }
    if (protectedReason === 'cycle') reject('invalid_structure', 'Cyclic layer ancestry')
    // Authored lock is not authorization. Only known in-place property intents
    // opt out; every existing structural caller keeps the default guard.
    if (lockIntent === 'structural') assertUnlocked(doc, id, parents)
    let covered = false, at = parents.get(id)
    const seen = new Set<string>([id])
    while (at && doc.nodes[at]) {
      if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
      seen.add(at)
      if (chosen.has(at)) covered = true
      at = parents.get(at)
    }
    if (!at || !doc.pages.some(page => page.id === at)) return reject('invalid_structure', 'Selection has no page owner')
    pageIds.add(at); if (!covered) top.push(id)
  }
  if (pageIds.size !== 1) reject('different_pages', 'Selection commands require one page')
  const pageId = [...pageIds][0], order = new Map<string, number>()
  if (isProtectedPage(doc, pageId)) reject('protected_page', 'Cannot modify layers on a protected or read-only page')
  if (ordered && top.length > 1) {
    // Common case (grouping sibling layers): every selected root shares one
    // parent, so sibling order already equals document pre-order. Skip walking
    // every descendant of the page for a full order map.
    const parent = parents.get(top[0])
    if (parent && top.every(id => parents.get(id) === parent)) {
      const siblings = parent === pageId ? list(doc, pageId) : doc.nodes[parent].children
      const position = new Map<string, number>()
      for (let index = 0; index < siblings.length; index++) position.set(siblings[index], index)
      top.sort((a, b) => (position.get(a) ?? Number.MAX_SAFE_INTEGER) - (position.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b))
    } else {
      const stack = [...list(doc, pageId)].reverse()
      while (stack.length) {
        const id = stack.pop()
        if (id === undefined || order.has(id) || !doc.nodes[id]) continue
        order.set(id, order.size)
        const children = doc.nodes[id].children
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
      }
      top.sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b))
    }
  }
  return { ids: top, parents, pageId, order }
}
function assertPositionable(doc: DesignDocument, index: SelectionIndex) {
  for (const id of index.ids) {
    const n = doc.nodes[id], parent = doc.nodes[index.parents.get(id)!]
    if (activeLayout(parent) && !n.sizing?.absolute && n.kind !== 'slice')
      reject('auto_layout_position', 'Auto-layout flow children must be positioned through layout controls')
  }
}
export function lowestCommonParent(doc: DesignDocument, ids: readonly string[], parents: ParentMap, pageId: string): string {
  if (!ids.length) return pageId
  const chains = ids.map(id => {
    const chain: string[] = []
    const seen = new Set<string>([id])
    for (let at = parents.get(id); at; at = parents.get(at)) {
      if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
      seen.add(at)
      chain.push(at)
      if (at === pageId || !doc.nodes[at]) break
    }
    chain.reverse()
    return chain
  })
  let lca = pageId
  const first = chains[0]
  for (let i = 0; i < first.length; i++) {
    const candidate = first[i]
    if (chains.every(chain => chain[i] === candidate)) lca = candidate
    else break
  }
  return lca
}
export function directChildInParent(id: string, targetParent: string, parents: ParentMap): string {
  let at = id
  const seen = new Set<string>()
  while (parents.get(at) && parents.get(at) !== targetParent) {
    if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
    seen.add(at)
    const next = parents.get(at)
    if (!next) break
    at = next
  }
  return at
}
function assertWrap(doc: DesignDocument, index: SelectionIndex, allowLayoutParent = false, section = false): string {
  const targetParent = lowestCommonParent(doc, index.ids, index.parents, index.pageId)
  const targetSlot = slotHostOwnership(doc, targetParent)
  if (targetSlot) {
    if (doc.nodes[targetSlot.ownerId]?.instanceOrigin) {
      reject('instance_structure', 'Detach the instance before changing its internal structure')
    }
    assertStructuralParent(doc, targetSlot.ownerId, index.parents, true)
    for (const id of index.ids) {
      const direct = directChildInParent(id, targetParent, index.parents)
      if (!isOwnedSlotRootInHost(doc, direct, targetParent)) {
        reject('instance_structure', 'Detach the instance before changing its internal structure')
      }
    }
  } else {
    assertStructuralParent(doc, targetParent, index.parents)
  }
  if (section && doc.nodes[targetParent] && (doc.nodes[targetParent].kind !== 'section' || doc.nodes[targetParent].componentSet))
    reject('invalid_parent', 'Sections must be on a page or inside another section')
  if (!section) {
    const seen = new Set<string>()
    for (let at: string | undefined = targetParent; at && doc.nodes[at]; at = index.parents.get(at)) {
      if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
      seen.add(at)
      const ancestor = doc.nodes[at]
      if (ancestor.componentSet)
        reject('instance_structure', 'Component sets only contain main components and nested sections')
      if (ancestor.component || ancestor.instance || ancestor.instanceOrigin) break
    }
  }
  if (!section && index.ids.some(id => {
    const n = doc.nodes[id]
    return n.kind === 'section' && !n.componentSet
  }))
    reject('invalid_parent', 'Sections must be on a page or inside another section')
  if (doc.nodes[targetParent]?.booleanOperation)
    reject('unsupported_layout_topology', 'Boolean containers require their dedicated structural operations')
  const sourceParents = new Set(index.ids.map(id => index.parents.get(id)!))
  for (const sourceParent of sourceParents) {
    if (!targetSlot || sourceParent !== targetParent) {
      assertStructuralParent(doc, sourceParent, index.parents)
    }
    // Figma/Sketch wrap flow siblings inside one auto-layout parent as a single
    // flow item; moving a layer out of an auto-layout parent across containers
    // still changes its flow ownership and stays rejected.
    if (!allowLayoutParent && sourceParent !== targetParent && activeLayout(doc.nodes[sourceParent]))
      reject('unsupported_layout_topology', 'Grouping in auto-layout requires a layout-aware command')
    const seenAncestors = new Set<string>()
    for (let at: string | undefined = sourceParent; at && at !== targetParent && doc.nodes[at]; at = index.parents.get(at)) {
      if (seenAncestors.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
      seenAncestors.add(at)
      const ancestor = doc.nodes[at]
      if (ancestor.component || ancestor.componentSet || ancestor.instance || ancestor.instanceOrigin)
        reject('instance_structure', 'Component and instance containers require their dedicated structural operations')
      if (ancestor.booleanOperation)
        reject('unsupported_layout_topology', 'Boolean containers require their dedicated structural operations')
      if (!allowLayoutParent && activeLayout(ancestor))
        reject('unsupported_layout_topology', 'Grouping in auto-layout requires a layout-aware command')
    }
  }
  for (const id of index.ids) {
    const n = doc.nodes[id]
    if (n.instanceOrigin)
      reject('instance_structure', 'Component and instance containers require their dedicated structural operations')
  }
  return targetParent
}
function assertUnwrap(doc: DesignDocument, index: SelectionIndex) {
  for (const id of index.ids) {
    const n = doc.nodes[id], parent = index.parents.get(id)
    if (!parent) return reject('invalid_structure', 'Selection has no valid parent')
    if (!['group', 'frame', 'section'].includes(n.kind) && !n.booleanOperation)
      reject('invalid_kind', 'Only groups, frames, sections and boolean containers can be ungrouped')
    if (isSketchHotspot(doc, n))
      reject('invalid_kind', 'Hotspot layers cannot be ungrouped')
    if (n.component || n.componentSet || n.instance || n.instanceOrigin)
      reject('instance_structure', 'Components and instances cannot be ungrouped')
    const slot = isOwnedSlotRootInHost(doc, id, parent)
    if (slot) {
      if (doc.nodes[slot.ownerId]?.instanceOrigin) {
        reject('instance_structure', 'Detach the instance before changing its internal structure')
      }
      assertStructuralParent(doc, slot.ownerId, index.parents, true)
    } else {
      assertStructuralParent(doc, parent, index.parents)
    }
    for (const child of n.children) {
      assertUnlocked(doc, child, index.parents)
      if (doc.nodes[child].instanceOrigin) reject('instance_structure', 'Instance-internal children cannot be reparented')
      if (slot && (doc.nodes[child].kind === 'section' || doc.nodes[child].kind === 'slice')) {
        reject('invalid_parent', 'Sections and slices cannot be assigned to component slots')
      }
    }
  }
}
/** Cheap toolbar/Inspector availability shares admission, not a second geometry
 * implementation. Exact overlap/bounds checks still run at execution time. */
export function selectionCommandAdmission(doc: DesignDocument, ids: readonly string[], command: 'align' | 'distribute' | 'tidy' | 'wrap' | 'section-wrap' | 'boolean-wrap' | 'unwrap', parents?: ParentMap) {
  try {
    const index = indexSelection(doc, ids, false, parents)
    if (command === 'wrap' || command === 'boolean-wrap' || command === 'section-wrap') assertWrap(doc, index, command === 'boolean-wrap', command === 'section-wrap')
    else if (command === 'unwrap') assertUnwrap(doc, index)
    else {
      assertPositionable(doc, index)
      if (command === 'align' && index.ids.length === 1 && !doc.nodes[index.parents.get(index.ids[0])!]) reject('invalid_parent', 'Single-node alignment requires a finite node parent')
      if (command === 'distribute' && index.ids.length < 3) reject('invalid_params', 'Distribution requires at least three nodes')
      if (command === 'tidy' && index.ids.length < 2) reject('invalid_params', 'Tidying requires at least two nodes')
    }
    return { ok: true as const }
  } catch (error) {
    if (error instanceof SelectionCommandError) return { ok: false as const, code: error.code, message: error.message }
    throw error
  }
}
export function assertFreshSelection(doc: DesignDocument, index: SelectionIndex, state: SelectionGeometryState) {
  if (state.fresh) return
  const visited = new Set<string>()
  const derived = (n: DesignNode) => !!(n.booleanOperation || n.instance || n.instanceOrigin || n.component || n.componentSet ||
    n.kind === 'text' || n.textPath || n.connector || n.board || activeLayout(n) || Object.keys(n.bindings || {}).length || Object.keys(n.styleRefs || {}).length || Object.keys(n.variableModes || {}).length ||
    n.constraints || (n.sizing && (n.sizing.width !== 'fixed' || n.sizing.height !== 'fixed')))
  const assertFresh = (id: string) => {
    if (visited.has(id)) return
    visited.add(id)
    const n = doc.nodes[id]
    if (derived(n)) reject('unsupported_derived_batch_geometry', 'Derived geometry after an earlier batch operation is not yet proven fresh; commit first, then read and retry the selection command')
    for (const child of n.children) assertFresh(child)
  }
  for (const id of index.ids) {
    assertFresh(id)
    const seen = new Set<string>([id])
    for (let at = index.parents.get(id); at && doc.nodes[at]; at = index.parents.get(at)) {
      if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
      seen.add(at)
      if (derived(doc.nodes[at])) reject('unsupported_derived_batch_geometry', 'Ancestor-derived batch geometry is not proven fresh; commit first, then read and retry the selection command')
    }
  }
}
function geometry(doc: DesignDocument, index: SelectionIndex, state: SelectionGeometryState, basis: Matrix) {
  assertFreshSelection(doc, index, state)
  const world = new Map<string, Matrix>(), measured = new Map<string, Bounds>()
  const visitingWorld = new Set<string>()
  const visitingMeasure = new Set<string>()
  const matrix = (id: string): Matrix => {
    const found = world.get(id); if (found) return found
    if (visitingWorld.has(id)) reject('invalid_structure', 'Cyclic layer ancestry')
    const n = doc.nodes[id]
    if (!n) return identity()
    visitingWorld.add(id)
    const parentId = index.parents.get(id)
    const value = multiply(parentId ? matrix(parentId) : identity(), n.transform)
    visitingWorld.delete(id)
    world.set(id, value); return value
  }
  const measure = (id: string): Bounds => {
    const known = measured.get(id); if (known) return known
    if (visitingMeasure.has(id)) reject('invalid_structure', 'Cyclic layer ancestry')
    const n = doc.nodes[id]
    if (!n) reject('not_found', 'A selected node no longer exists')
    visitingMeasure.add(id)
    const m = multiply(basis, matrix(id))
    let result: Bounds
    if (n.kind === 'group' && n.children.length) result = unionBounds(n.children.map(measure))
    else if (n.network || n.vectorGeometry || n.textPath || n.pathOffset || n.vectorBrush || n.booleanOperation) {
      // Never use a mutable draft node as the WeakMap key in kernelBounds.
      // The private shallow record is stable for this synchronous measurement.
      const stable = { ...n }
      result = kernelBounds(stable, m) ?? reject('geometry_unavailable', 'Exact selection geometry is unavailable')
    } else result = bounds(boxPoints({ x: 0, y: 0, width: n.width, height: n.height }).map(point => apply(m, point)))
    visitingMeasure.delete(id)
    if (![result.x, result.y, result.width, result.height].every(Number.isFinite) || result.width < 0 || result.height < 0)
      reject('geometry_unavailable', 'Selection geometry is not finite')
    measured.set(id, result); return result
  }
  return { measure, matrix }
}
/** Measure authored descendants in a container's own axes, including nested groups.
 * Pure read-only geometry query; never triggers structural write-lock guards. */
export function containerContentBounds(doc: DesignDocument, id: string, parents: ParentMap): Bounds {
  if (!Object.hasOwn(doc.nodes, id)) reject('not_found', 'A selected node no longer exists')
  const seen = new Set<string>()
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
    seen.add(at)
  }
  const readonlyIndex: SelectionIndex = { ids: [id], parents, pageId: '', order: new Map() }
  const reader = geometry(doc, readonlyIndex, { fresh: true }, inverse(worldMatrix(doc, id, parents)))
  return unionBounds(doc.nodes[id].children.map(reader.measure))
}

export interface SelectionArrangement { ids: string[]; patches: TransformPatch[]; pixelPatches?: TransformPatch[] }
export type AlignmentTarget = { kind: 'layer' | 'frame'; id: string }
export function prepareSelectionArrangement(doc: DesignDocument, selected: readonly string[], axis: 'x' | 'y', mode: ArrangementMode,
  state: SelectionGeometryState, target?: AlignmentTarget, fitPixels = false): SelectionArrangement {
  const index = indexSelection(doc, selected); assertPositionable(doc, index)
  if (mode === 'distribute' && index.ids.length < 3) reject('invalid_params', 'Distribution requires at least three nodes')
  if (target !== undefined) {
    if (target.kind === 'layer') {
      if (!Object.hasOwn(doc.nodes, target.id) || !index.ids.includes(target.id)) {
        reject('invalid_params', 'Alignment target layer must be part of the selection')
      }
    } else if (target.kind !== 'frame') {
      reject('invalid_params', 'Unsupported alignment target')
    }
  }
  if (!target && mode !== 'distribute' && isMultiFrameSelection(doc, index.ids)) {
    const command: AlignCommand = axis === 'x' ? (mode === 'start' ? 'align-left' : mode === 'center' ? 'align-hcenter' : 'align-right')
      : (mode === 'start' ? 'align-top' : mode === 'center' ? 'align-vcenter' : 'align-bottom')
    const patches = multiFrameAlignPatches(doc, index.pageId, index.ids, command)
    return { ids: index.ids, patches: Object.entries(patches ?? {}).map(([id, patch]) => ({ id, transform: patch.transform })) }
  }
  const single = index.ids.length === 1, parent = index.parents.get(index.ids[0])!, parentNode = doc.nodes[parent]
  if (single && !parentNode) reject('invalid_parent', 'Single-node alignment requires a finite node parent')
  // Build the parent basis once; the geometry reader independently memoizes
  // world matrices for every measured node and its ancestry.
  const world = (id: string, seen = new Set<string>()): Matrix => {
    if (seen.has(id)) reject('invalid_structure', 'Cyclic layer ancestry')
    const n = doc.nodes[id]
    if (!n) return identity()
    seen.add(id)
    const parentId = index.parents.get(id)
    return multiply(parentId ? world(parentId, seen) : identity(), n.transform)
  }
  const alignToFrame = target?.kind === 'frame' && mode !== 'distribute'
  const frameTarget = target?.kind === 'frame' ? doc.nodes[target.id] : undefined
  if (target?.kind === 'frame' && (!frameTarget || frameTarget.kind !== 'frame' || index.ids.some(id => {
    const seen = new Set<string>([id])
    for (let at = index.parents.get(id); at && doc.nodes[at]; at = index.parents.get(at)) {
      if (seen.has(at)) reject('invalid_structure', 'Cyclic layer ancestry')
      seen.add(at)
      if (at === frameTarget.id) return false
    }
    return true
  }))) reject('invalid_parent', 'The selection must share the alignment frame')
  const frame = alignToFrame ? frameTarget : undefined
  const frameWorld = frame ? world(frame.id) : undefined
  const basis = frameWorld ? inverse(frameWorld) : single ? inverse(world(parent)) : identity()
  const reader = geometry(doc, index, state, basis)
  const rects = index.ids.map(reader.measure)
  const reference = frame ? { x: 0, y: 0, width: frame.width, height: frame.height } :
    !single && target?.kind === 'layer' ? reader.measure(target.id) : undefined
  const parentBounds = single ? reference ?? (parentNode.kind === 'group' ? reader.measure(parent) :
    { x: 0, y: 0, width: parentNode.width, height: parentNode.height }) : undefined
  const plan = planArrangement(CORE_SELECTION_PROFILE, rects, axis, mode, parentBounds, reference, fitPixels)!
  const transforms = (offsets: readonly Point[]) => index.ids.map((id, i) => {
    const delta = offsets[i]
    if (delta.x === 0 && delta.y === 0) return { id, transform: doc.nodes[id].transform }
    if (single && !frameWorld) return { id, transform: multiply(translate(delta.x, delta.y), doc.nodes[id].transform) }
    const { x, y } = frameWorld ? {
      x: frameWorld[0] * delta.x + frameWorld[2] * delta.y, y: frameWorld[1] * delta.x + frameWorld[3] * delta.y,
    } : delta
    return { id, transform: multiply(inverse(reader.matrix(index.parents.get(id)!)), multiply(translate(x, y), reader.matrix(id))) }
  }).filter(patch => patch.transform.some((value, i) => value !== doc.nodes[patch.id].transform[i]))
  return { ids: index.ids, patches: transforms(plan.offsets),
    ...(plan.pixelOffsets ? { pixelPatches: transforms(plan.pixelOffsets) } : {}) }
}
export interface SelectionWrap {
  ids: string[]; parent: string; sources?: { id: string; parent: string }[]; index: number; transform: Matrix; width: number; height: number; transforms: TransformPatch[]
}
export function prepareSelectionWrap(doc: DesignDocument, selected: readonly string[], state: SelectionGeometryState, knownIndex?: ReturnType<typeof indexSelection>, placementMode?: { section?: boolean; allowLayoutParent?: boolean; stack?: 'back' | 'front' }): SelectionWrap {
  const index = knownIndex ?? indexSelection(doc, selected)
  const parent = assertWrap(doc, index, placementMode?.allowLayoutParent, placementMode?.section)
  const world = (id: string, seen = new Set<string>()): Matrix => {
    if (seen.has(id)) reject('invalid_structure', 'Cyclic layer ancestry')
    const n = doc.nodes[id]
    if (!n) return identity()
    seen.add(id)
    const parentId = index.parents.get(id)
    return multiply(parentId ? world(parentId, seen) : identity(), n.transform)
  }
  const parentWorld = world(parent), reader = geometry(doc, index, state, inverse(parentWorld))
  const box = unionBounds(index.ids.map(reader.measure)), placement = planContainerPlacement(CORE_SELECTION_PROFILE, box, parentWorld), transform = placement.transform
  const childBasis = inverse(multiply(parentWorld, transform))
  const siblingList = list(doc, parent)
  const siblingIndex = new Map(siblingList.map((id, at) => [id, at]))
  const chosen = new Set(index.ids)
  const slots = index.ids.map(id => siblingIndex.get(directChildInParent(id, parent, index.parents))!)
  let at: number
  if (placementMode?.stack === 'front') {
    const maxSlot = Math.max(...slots)
    const frontAnchor = siblingList[maxSlot]
    at = chosen.has(frontAnchor) ? maxSlot : maxSlot + 1
  } else {
    at = Math.min(...slots)
  }
  return {
    ids: index.ids,
    parent,
    sources: index.ids.map(id => ({ id, parent: index.parents.get(id)! })),
    index: at,
    transform,
    width: placement.width,
    height: placement.height,
    transforms: index.ids.map(id => ({ id, transform: multiply(childBasis, reader.matrix(id)) })),
  }
}
function resetReparentedConstraints(doc: DesignDocument, ids: readonly string[]) {
  // Like Editor.reparentMany, adopt the new parent's dimensions on the next
  // native layout pass instead of applying a resize delta from the old parent.
  for (const id of ids) if (doc.nodes[id].constraints)
    doc.nodes[id].constraints = { ...doc.nodes[id].constraints!, referenceWidth: null, referenceHeight: null }
}
export function applySelectionWrap(doc: DesignDocument, plan: SelectionWrap, wrapper: DesignNode) {
  if (Object.hasOwn(doc.nodes, wrapper.id) || doc.pages.some(page => page.id === wrapper.id)) reject('duplicate_id', 'Container identifier already exists')
  const moving = plan.sources ?? plan.ids.map(id => ({ id, parent: plan.parent }))
  let animationRebase: Map<string, Matrix> | undefined
  if (doc.animations?.length) {
    const parents = allParents(doc)
    const parentWorld = worldMatrix(doc, plan.parent, parents)
    const newParentWorld = multiply(parentWorld, wrapper.transform)
    animationRebase = new Map<string, Matrix>()
    for (const entry of moving) {
      const oldParentWorld = worldMatrix(doc, entry.parent, parents)
      const rebase = parentRebaseMatrix(oldParentWorld, newParentWorld)
      if (rebase) animationRebase.set(entry.id, rebase)
    }
  }
  const parentNode = doc.nodes[plan.parent]
  const siblings = parentNode?.children ?? doc.pages.find(page => page.id === plan.parent)!.children
  siblings.splice(plan.index, 0, wrapper.id); doc.nodes[wrapper.id] = wrapper
  const directParents = new Map(moving.map(entry => [entry.id, entry.parent]))
  const affectedParents = new Set<string>([plan.parent, ...moving.map(entry => entry.parent)])
  const lists = [...affectedParents].map(parent => ({
    parent,
    children: parent === plan.parent ? siblings : list(doc, parent),
  }))
  lists.push({ parent: wrapper.id, children: [] })
  applyChildListPlan(doc, planChildReparent(CORE_SELECTION_PROFILE, moving, lists, wrapper.id))
  const targetSlot = slotHostOwnership(doc, plan.parent)
  if (targetSlot) {
    const owner = doc.nodes[targetSlot.ownerId]
    const slotContents = owner?.instance?.slotContents
    if (slotContents && Object.hasOwn(slotContents, targetSlot.slotId)) {
      const previousRoots = new Set(targetSlot.roots)
      const hostChildren = doc.nodes[plan.parent]?.children ?? []
      slotContents[targetSlot.slotId] = hostChildren.filter(cid => cid === wrapper.id || previousRoots.has(cid))
    }
  }
  applyTransformPlan(doc, plan.transforms)
  if (animationRebase?.size) rebaseAnimationTracksForReparent(doc, animationRebase)
  reconcileWrappedSizing(doc, plan.parent, wrapper, plan.ids, directParents)
  resetReparentedConstraints(doc, plan.ids)
}
export interface SelectionUnwrap { ids: string[]; entries: { id: string; parent: string; children: string[]; transforms: TransformPatch[] }[] }
export function prepareSelectionUnwrap(doc: DesignDocument, selected: readonly string[], state: SelectionGeometryState): SelectionUnwrap {
  const index = indexSelection(doc, selected); assertUnwrap(doc, index); assertFreshSelection(doc, index, state)
  return { ids: index.ids, entries: index.ids.map(id => ({ id, parent: index.parents.get(id)!, children: [...doc.nodes[id].children],
    transforms: doc.nodes[id].children.map(child => ({ id: child, transform: multiply(doc.nodes[id].transform, doc.nodes[child].transform) })),
  })) }
}
export function applySelectionUnwrap(doc: DesignDocument, plan: SelectionUnwrap): string[] {
  const revealed: string[] = [], replacements = new Map(plan.entries.map(entry => [entry.id, entry.children]))
  const lists = [...new Set(plan.entries.map(entry => entry.parent))].map(parent => {
    const children: string[] = []
    for (const id of list(doc, parent)) {
      const lifted = replacements.get(id)
      if (lifted) for (const child of lifted) children.push(child)
      else children.push(id)
    }
    return { parent, children }
  })
  // Rewrite each affected sibling list once, not once per selected wrapper.
  applyChildListPlan(doc, { profile: CORE_SELECTION_PROFILE, lists })
  for (const entry of plan.entries) {
    const wrapperTransform = doc.nodes[entry.id]?.transform
    applyTransformPlan(doc, entry.transforms)
    if (wrapperTransform) rebaseNodeAnimations(doc, entry.children, wrapperTransform)
    resetReparentedConstraints(doc, entry.children)
    const parentNode = doc.nodes[entry.parent]
    const parentFlows = activeLayout(parentNode)
    const parentIsGrid = parentNode?.layout?.mode === 'grid'
    const containerNode = doc.nodes[entry.id]
    const containerSizing = containerNode?.sizing
    const singleChild = entry.children.length === 1
    // Release only the removed container's direct mask scope. Nested scopes stay.
    // The mask layer itself stops being a mask entirely, so its mode and chain
    // marker must not survive as orphan metadata (#2621).
    for (const id of entry.children) {
      const child = doc.nodes[id]
      if (!parentFlows) {
        if (child.sizing) {
          const next = clearNonLayoutSizing(child.sizing)
          if (next) child.sizing = next
        }
      } else if (containerSizing?.absolute) {
        const next = absoluteSizing(child.sizing)
        clearGridPlacement(next)
        child.sizing = next
        if (containerNode?.constraints && !child.constraints) {
          child.constraints = { ...containerNode.constraints, referenceWidth: null, referenceHeight: null }
        }
      } else if (child.sizing?.absolute) {
        const next = absoluteSizing(child.sizing)
        clearGridPlacement(next)
        child.sizing = next
      } else if (singleChild && containerSizing) {
        const canHug = child.kind === 'text' || activeLayout(child)
        const next = { ...defaultSizing(), ...child.sizing }
        let changed = false
        if (containerSizing.width === 'fill' || containerSizing.width === 'relative') {
          next.width = containerSizing.width
          if (containerSizing.width === 'relative' && containerSizing.widthRatio !== undefined) next.widthRatio = containerSizing.widthRatio
          else delete next.widthRatio
          changed = true
        }
        if (containerSizing.height === 'fill' || containerSizing.height === 'relative') {
          next.height = containerSizing.height
          if (containerSizing.height === 'relative' && containerSizing.heightRatio !== undefined) next.heightRatio = containerSizing.heightRatio
          else delete next.heightRatio
          changed = true
        }
        if (containerSizing.alignSelf && !child.sizing?.alignSelf) {
          next.alignSelf = containerSizing.alignSelf
          changed = true
        }
        if (parentIsGrid) {
          if ((containerSizing.columnSpan ?? 1) > 1) { next.columnSpan = containerSizing.columnSpan; changed = true }
          if ((containerSizing.rowSpan ?? 1) > 1) { next.rowSpan = containerSizing.rowSpan; changed = true }
          if (containerSizing.columnStart !== undefined) { next.columnStart = containerSizing.columnStart; changed = true }
          if (containerSizing.rowStart !== undefined) { next.rowStart = containerSizing.rowStart; changed = true }
          if (containerSizing.justifySelf !== undefined) { next.justifySelf = containerSizing.justifySelf; changed = true }
        } else if (clearGridPlacement(next)) {
          changed = true
        }
        if (!canHug) {
          if (next.width === 'hug') { next.width = 'fixed'; changed = true }
          if (next.height === 'hug') { next.height = 'fixed'; changed = true }
        }
        if (changed) child.sizing = next
      } else if (!parentIsGrid && child.sizing) {
        const next = { ...child.sizing }
        if (clearGridPlacement(next)) child.sizing = next
      }
      if (child.mask) {
        child.mask = false
        delete child.maskType
        if (child.maskChain === 'start') delete child.maskChain
      }
      clearBooleanOperandOperation(child)
      revealed.push(id)
    }
    if (parentNode?.booleanOperation) reconcileBooleanContainerOperands(doc, entry.parent)
    const slot = slotHostOwnership(doc, entry.parent)
    if (slot && slot.roots.includes(entry.id)) {
      const owner = doc.nodes[slot.ownerId]
      const slotContents = owner?.instance?.slotContents
      if (slotContents && Object.hasOwn(slotContents, slot.slotId)) {
        const allowed = new Set([...slotContents[slot.slotId].filter(cid => cid !== entry.id), ...entry.children])
        const hostChildren = doc.nodes[entry.parent]?.children ?? []
        const nextRoots = hostChildren.filter(cid => allowed.has(cid))
        if (nextRoots.length) slotContents[slot.slotId] = nextRoots
        else {
          delete slotContents[slot.slotId]
          if (!Object.keys(slotContents).length && owner.instance) delete owner.instance.slotContents
        }
      }
    }
    delete doc.nodes[entry.id]
  }
  return revealed
}

/** Defaults of wrapping a selection, intentionally not the empty-frame factory. */
export function configureSelectionWrapper(wrapper: DesignNode, plan: SelectionWrap): void {
  wrapper.transform = plan.transform; wrapper.width = plan.width; wrapper.height = plan.height
  wrapper.fills = []; wrapper.strokes = []; wrapper.effects = []; wrapper.blend = 'pass-through'; wrapper.clip = false
}
