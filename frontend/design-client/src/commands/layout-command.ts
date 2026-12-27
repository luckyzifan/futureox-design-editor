import { sketchAlignment } from '../layout-properties'
import { applyLayoutWrap, clearGridPlacement } from '../layout-sizing'
import { applyMaskGroupWraps, hasDirectMaskChild, hasSketchGroupTint, isMaskGroupContainer, planMaskGroupWraps, type MaskGroupWrapPlan } from '../layout-guard-helpers'
import { restoreSketchContainerFit } from '../sketch-container-sizing'
import { isSketchHotspot } from '../sketch-hotspot'
import { interfacePreference } from '../interface-preference'
import { allParents } from '../geometry'
import { defaultLayout, defaultSizing, LAYOUT_GAP_LIMIT, node, type AutoLayout, type DesignDocument, type DesignNode, type Sizing } from '../model'
import { hasControlCharacters, isWellFormedUtf16 } from '../shared/text'
import { equalValue } from '../document-patch'
import { indexSelection, assertUnlocked, assertStructuralParent, SelectionCommandError,
  prepareSelectionWrap, configureSelectionWrapper, applySelectionWrap, type SelectionGeometryState, type SelectionWrap } from './selection-command'

export interface LayoutAddOptions {
  mode: 'horizontal' | 'vertical'
  gap?: number
  padding?: { top: number; right: number; bottom: number; left: number }
  order?: 'scene' | 'axis'
  id?: string
  name?: string
}
const DEFAULT_LAYOUT_WRAPPER_NAME = {
  'zh-CN': { figma: '自动布局', sketch: '层叠' },
  en: { figma: 'Auto layout', sketch: 'Stack' },
} as const
const reject = (code: string, message: string): never => { throw new SelectionCommandError(code, message) }
const active = (n: DesignNode) => !!n.layout && n.layout.mode !== 'none'
const NON_GEOMETRY_BINDING_EXACT = new Set([
  'opacity', 'visible', 'text', 'fontSize', 'cornerRadius', 'layout', 'layoutGrid',
])
const NON_GEOMETRY_BINDING_PREFIX =
  /^(?:fills|strokes|strokeWeights|effects|radii|textStyle|textRuns|layout|layoutGrid|layoutGrids|componentOverrides|componentVariants)\./
/** Variable references are not layout geometry by themselves. Visual, content,
 * typography, corner, stroke-weight, grid, component, and layout-spacing
 * bindings (plus inert import receipts) coexist with auto-layout edits; only
 * solved-geometry bindings (`width`, `height`, `sizing.*`) and unknown paths
 * stay fail-closed. Layout spacing/padding bindings remain valid across mode
 * switches and are cleared atomically when removing auto layout (#2622, #5023). */
function geometryBinding(path: string, _intent: 'add' | 'remove' = 'add') {
  if (NON_GEOMETRY_BINDING_EXACT.has(path) || NON_GEOMETRY_BINDING_PREFIX.test(path)) return false
  if (path.startsWith('fig') || path.startsWith('sketch')) return false
  return true
}
const boundGeometry = (n: DesignNode, intent: 'add' | 'remove' = 'add') =>
  Object.keys(n.bindings || {}).some(path => geometryBinding(path, intent))
/** Shared UI/MCP intent admission. Structural locks reject, property locks
 * remain editable; neither policy filters explicit targets. Instances and
 * bound geometry require dedicated intent; the current phase does not detach. */
function layoutAffectedAdmission(doc: DesignDocument, ids: readonly string[], intent: 'add' | 'remove', sketch = false) {
  if (!ids.length || ids.length > 1000 || new Set(ids).size !== ids.length) reject('invalid_params', 'Supply 1–1000 unique node identifiers')
  // Derive the policy from the real operation and target kinds, never request
  // metadata. Existing frames (and Sketch Sections, which support native
  // Stacks) retain identity/topology: stack switches are properties.
  const isPropertyContainer = (id: string) => {
    const n = doc.nodes[id]
    if (!n || isSketchHotspot(doc, n)) return false
    return n.kind === 'frame' || (sketch && n.kind === 'section')
  }
  const propertyIntent = intent === 'remove'
    ? ids.every(isPropertyContainer)
    : ids.length === 1 && isPropertyContainer(ids[0])
  const index = indexSelection(doc, ids, true, undefined, propertyIntent ? 'property' : 'structural')
  let count = 0
  const visit = (id: string) => {
    if (++count > 10000) reject('request_budget', 'Layout affected subtree exceeds 10000 nodes')
    const n = doc.nodes[id]
    if (!propertyIntent) assertUnlocked(doc, id, index.parents)
    // Layout edits may wrap a whole instance/component/set or lay out a plain
    // frame containing instances. Only generated instance internals remain
    // off-limits; their placement roots participate as ordinary items.
    if (n.instanceOrigin)
      reject('instance_structure', 'Layout commands cannot restructure components or edit instance internals')
    if (boundGeometry(n, intent) || n.board || n.connector || n.textPath) reject('unsupported_layout_topology', 'Bound or dependent layout geometry is not supported by this command')
    if (!n.transform.every(Number.isFinite) || Math.abs(n.transform[0] * n.transform[3] - n.transform[1] * n.transform[2]) < 1e-12 || !Number.isFinite(n.width) || !Number.isFinite(n.height)) reject('unsupported_transform', 'Layout geometry must have a finite invertible basis')
    // Instance internals are materialized by the master and never authored or
    // restructured by a layout edit on an ancestor/placement root.
    if (n.instance) return
    for (const child of n.children) visit(child)
  }
  for (const id of index.ids) {
    const node = doc.nodes[id]
    if (node?.instanceOrigin)
      reject('instance_structure', 'Layout commands cannot restructure components or edit instance internals')
    if (node?.kind === 'slice' || isSketchHotspot(doc, node))
      reject('invalid_kind', 'Slices and hotspots do not support Auto Layout')
    const parent = index.parents.get(id)
    if (parent && doc.nodes[parent]) assertStructuralParent(doc, parent, index.parents)
    visit(id)
  }
  if (sketch && intent === 'add' && index.ids.length === 1 && doc.nodes[index.ids[0]]?.instance)
    reject('instance_structure', 'Symbol instances cannot be converted to stacks in place')
  if (sketch && intent === 'remove' && index.ids.some(id => !!doc.nodes[id]?.instance))
    reject('instance_structure', 'Symbol instances cannot have stacks removed in place')
  return index
}
export function layoutCommandAdmission(doc: DesignDocument, ids: readonly string[], intent: 'add' | 'remove' = 'add', sketch = false) {
  const index = layoutAffectedAdmission(doc, ids, intent, sketch)
  for (const id of index.ids) {
    for (let at = index.parents.get(id); at && doc.nodes[at]; at = index.parents.get(at)) {
      const p = doc.nodes[at]
      if (p.board || p.connector || p.textPath)
        reject('unsupported_layout_topology', 'Derived ancestor layout is not supported')
      if (!p.transform.every(Number.isFinite) || Math.abs(p.transform[0] * p.transform[3] - p.transform[1] * p.transform[2]) < 1e-12) reject('unsupported_transform', 'Ancestor basis must be finite and invertible')
    }
  }
  return index
}
function fresh(state: SelectionGeometryState) {
  if (!state.fresh) reject('unsupported_derived_batch_geometry', 'Commit earlier operations, then read and retry layout.add/remove on the normalized document')
}
function childOrder(
  doc: DesignDocument,
  children: readonly string[],
  mode: LayoutAddOptions['mode'],
  order: 'scene' | 'axis',
  wrapCoords?: ReadonlyMap<string, readonly [number, number]>,
) {
  if (order === 'scene') return [...children]
  const axis = mode === 'vertical' ? 5 : 4
  const coord = (id: string) => {
    const wrapped = wrapCoords?.get(id)
    if (wrapped) return mode === 'vertical' ? wrapped[1] : wrapped[0]
    return doc.nodes[id].transform[axis]
  }
  const inFlow = (id: string) => {
    if (wrapCoords?.has(id)) return true
    const item = doc.nodes[id]
    return !!item && item.visible && !item.sizing?.absolute
  }
  // Hidden/absolute children retain their slots; stable ties use scene order.
  const flow = children.filter(inFlow)
  const rank = new Map(children.map((id, i) => [id, i]))
  flow.sort((a, b) => coord(a) - coord(b) || (rank.get(a) ?? 0) - (rank.get(b) ?? 0))
  let i = 0
  return children.map(id => (inFlow(id) ? flow[i++] : id))
}
export interface LayoutAddPlan { pageId: string; target: string; wrapper?: DesignNode; wrap?: SelectionWrap; maskWraps?: MaskGroupWrapPlan[]; layout: AutoLayout; childOrder: string[]; changed: boolean; sketch?: boolean }
export function prepareLayoutAdd(doc: DesignDocument, ids: readonly string[], options: LayoutAddOptions, state: SelectionGeometryState, sketch = false): LayoutAddPlan {
  const index = layoutCommandAdmission(doc, ids, 'add', sketch); fresh(state)
  if (!['horizontal', 'vertical'].includes(options.mode) || (options.order !== undefined && !['scene', 'axis'].includes(options.order))) reject('invalid_params', 'Invalid layout mode or child order')
  const selected = index.ids.map(id => doc.nodes[id]), target = selected[0]
  if (!sketch && selected.some(n => n.kind === 'section')) reject('invalid_parent', 'Sections do not support Auto Layout')
  if (sketch && selected.length > 1 && selected.some(n => n.kind === 'section')) reject('invalid_parent', 'Sections cannot be nested in a frame')
  if (selected.some(n => n.booleanOperation || (n.mask && n.children.length))) reject('unsupported_layout_topology', 'Boolean and mask containers require their dedicated operations')
  const inplace = selected.length === 1 && !isMaskGroupContainer(doc, target) && (target.kind === 'frame' || target.kind === 'group' || sketch && target.kind === 'section')
  if (inplace && (target.booleanOperation || target.mask)) reject('unsupported_layout_topology', 'Boolean and mask groups cannot be converted to layout frames')
  if (inplace && hasSketchGroupTint(target)) reject('unsupported_layout_topology', 'Remove the group tints before converting this group to a frame.')
  if (inplace && (options.id !== undefined || options.name !== undefined)) reject('invalid_params', 'id and name apply only to newly created wrappers')
  const layout = { ...defaultLayout(), ...(inplace ? target.layout : undefined), mode: options.mode }
  if (layout.mode !== 'horizontal' && layout.align === 'baseline') layout.align = 'start'
  const newSketchStack = sketch && (inplace ? !target.layout || target.layout.mode === 'none' : true)
  if (newSketchStack && layout.stackingOrder === undefined && !layout.reverseFlow) layout.stackingOrder = 'first-on-top'
  const storageOrder = (ids: string[]) => {
    if (layout.stackingOrder !== 'first-on-top' || !newSketchStack) return ids
    const flowing = ids.filter(id => !doc.nodes[id]?.sizing?.absolute).reverse()
    let at = 0
    return ids.map(id => doc.nodes[id]?.sizing?.absolute ? id : flowing[at++])
  }
  if (sketch) {
    layout.justify = sketchAlignment(layout.justify) as AutoLayout['justify']
    layout.align = sketchAlignment(layout.align) as AutoLayout['align']
  }
  if (options.gap !== undefined) {
    if (!Number.isFinite(options.gap) || Math.abs(options.gap) > LAYOUT_GAP_LIMIT)
      reject('invalid_params', 'Gap must be within -100000 to 100000')
    layout.gap = options.gap
  }
  if (options.padding) {
    const { top, right, bottom, left } = options.padding
    const padding = [top, right, bottom, left] as AutoLayout['padding']
    if (padding.some(value => !Number.isFinite(value) || value < 0 || value > 1e5))
      reject('invalid_params', 'Padding must be within 0 to 100000')
    layout.padding = padding
  }
  if (inplace) {
    const planned = hasDirectMaskChild(doc, target) ? planMaskGroupWraps(doc, target) : undefined
    const wrapCoords = planned?.wraps.length
      ? new Map(planned.wraps.map(w => [w.groupId, [w.x, w.y] as const]))
      : undefined
    const baseChildren = planned ? planned.nextChildren : target.children
    const children = storageOrder(childOrder(doc, baseChildren, options.mode, options.order ?? 'scene', wrapCoords))
    const needsSketchTag = sketch && target.bindings?.sketchStack !== 'true'
    return {
      pageId: index.pageId,
      target: target.id,
      ...(planned?.wraps.length ? { maskWraps: planned.wraps } : {}),
      layout,
      childOrder: children,
      changed: !!planned?.wraps.length || target.kind !== 'frame' || !equalValue(target.layout, layout) || !equalValue(target.children, children) || needsSketchTag,
      sketch,
    }
  }
  const wrap = prepareSelectionWrap(doc, index.ids, state, index, { allowLayoutParent: true }), wrapper = node('frame', 0, 0, wrap.width, wrap.height)
  if (options.id !== undefined) {
    if (
      !options.id.trim() ||
      options.id !== options.id.trim() ||
      options.id.length > 128 ||
      hasControlCharacters(options.id) ||
      !isWellFormedUtf16(options.id) ||
      ['__proto__', 'constructor', 'prototype'].includes(options.id)
    ) reject('invalid_params', 'Invalid wrapper identifier')
    wrapper.id = options.id
  }
  if (Object.hasOwn(doc.nodes, wrapper.id) || doc.pages.some(p => p.id === wrapper.id)) reject('duplicate_id', 'Wrapper identifier already exists')
  if (
    options.name !== undefined &&
    (!options.name.trim() || options.name.length > 200 || hasControlCharacters(options.name) || !isWellFormedUtf16(options.name))
  ) reject('invalid_params', 'Wrapper name must contain 1–200 characters without control characters')
  const locale = interfacePreference.getSnapshot().locale
  configureSelectionWrapper(wrapper, wrap); wrapper.name = options.name ?? DEFAULT_LAYOUT_WRAPPER_NAME[locale][sketch ? 'sketch' : 'figma']
  wrapper.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  return { pageId: index.pageId, target: wrapper.id, wrapper, wrap, layout, childOrder: storageOrder(childOrder(doc, wrap.ids, options.mode, options.order ?? 'axis')), changed: true, sketch }
}
export function applyLayoutAdd(doc: DesignDocument, plan: LayoutAddPlan, flow = true) {
  if (!plan.changed) return
  if (plan.wrapper && plan.wrap) {
    // The wrapper becomes an auto-layout frame immediately; children moving
    // into it keep their flow sizing instead of being frozen as free layers.
    plan.wrapper.layout = plan.layout
    applySelectionWrap(doc, plan.wrap, plan.wrapper)
  }
  const target = doc.nodes[plan.target]
  if (plan.maskWraps?.length) applyMaskGroupWraps(doc, target.id, plan.maskWraps)
  if (target.kind !== 'section') target.kind = 'frame'
  target.layout = plan.layout; target.children = [...plan.childOrder]
  if (!plan.sketch && flow && plan.layout.wrap) applyLayoutWrap(target, true)
  if (plan.sketch && (plan.layout.mode === 'horizontal' || plan.layout.mode === 'vertical')) {
    target.bindings = { ...target.bindings, sketchStack: 'true' }
  }
  restoreSketchContainerFit(doc, target)
}
export interface LayoutRemovePlan { pageId: string; ids: string[]; changedIds: string[]; sketch?: boolean }
export function prepareLayoutRemove(doc: DesignDocument, ids: readonly string[], state: SelectionGeometryState, sketch = false): LayoutRemovePlan {
  const index = layoutCommandAdmission(doc, ids, 'remove', sketch)
  fresh(state)
  // Explicit overlapping selections must all be processed, not just roots.
  for (const id of ids) {
    const n = doc.nodes[id]
    const groupStack = sketch && n.kind === 'group' && !n.mask && !n.booleanOperation &&
      (n.layout?.mode === 'horizontal' || n.layout?.mode === 'vertical')
    if (n.kind !== 'frame' && !(sketch && n.kind === 'section') && !groupStack) reject('invalid_kind', 'layout.remove requires ordinary frames')
    if (!active(n)) continue
    for (const target of [n, ...n.children.map(child => doc.nodes[child])]) {
      const s = target.sizing
      if (s && (target.width < s.minWidth || target.width > s.maxWidth || target.height < s.minHeight || target.height > s.maxHeight)) reject('unsupported_layout_topology', 'Current geometry conflicts with min/max sizing constraints')
    }
  }
  return { pageId: index.pageId, ids: [...ids], changedIds: ids.filter(id => active(doc.nodes[id])), sketch }
}
export function applyLayoutRemove(doc: DesignDocument, plan: LayoutRemovePlan) {
  const parents = allParents(doc)
  for (const id of plan.changedIds) {
    const n = doc.nodes[id]
    const layout = n.layout!
    const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }> | undefined
    const sketchStack = layout.mode !== 'grid' && (n.bindings?.sketchStack ?? metadata?.[id]?.bindings?.sketchStack) === 'true'
    delete n.layout
    // Bound gap/padding values no longer address an existing layout object.
    // Drop them with the layout so validation and later resolution stay valid.
    if (n.bindings) {
      for (const path of Object.keys(n.bindings))
        if (path === 'layout' || path.startsWith('layout.') || path === 'sketchStack') delete n.bindings[path]
      if (!Object.keys(n.bindings).length) delete n.bindings
    }
    const parentId = parents.get(id)
    const parent = parentId ? doc.nodes[parentId] : undefined
    const inActiveParent = !!parent && active(parent)
    // In Sketch, an unstacked non-graphic Frame legitimately hosts Relative children (#4620).
    const inUnstackedFrame = !!parent && parent.kind === 'frame' && !parent.graphic && !inActiveParent
    const prev = n.sizing
    const keepAxis = (mode: Sizing['width'] | undefined): Sizing['width'] => {
      if (inActiveParent && (mode === 'fill' || mode === 'relative')) return mode
      if (plan.sketch && inUnstackedFrame && mode === 'relative') return 'relative'
      return 'fixed'
    }
    n.sizing = {
      ...defaultSizing(),
      ...prev,
      width: keepAxis(prev?.width),
      height: keepAxis(prev?.height),
    }
    if (n.sizing.width !== 'relative') delete n.sizing.widthRatio
    if (n.sizing.height !== 'relative') delete n.sizing.heightRatio
    for (const childId of n.children) {
      const child = doc.nodes[childId]
      if (child.sizing) {
        const sizing = child.sizing
        const inFlow = child.visible && !sizing.absolute
        const stretched = inFlow && (sizing.alignSelf ?? layout.align) === 'stretch'
        // Parent stretch may override a hug axis (including intrinsic text).
        // Freeze only the axis actually assigned by that parent, not all hug.
        // Native fit_axis maps each container axis to its dominant local
        // dimension, while a Sketch stack fits the local axis directly.
        const [a, b, c, d] = child.transform.map(Math.abs)
        const xSwapped = !sketchStack && c > a + 1e-9, ySwapped = !sketchStack && b > d + 1e-9
        const xFit = (inFlow && sizing.width === 'fill' || stretched && sizing.width !== 'relative' && (layout.mode === 'vertical' || layout.mode === 'grid')) &&
          (sketchStack || (xSwapped ? c : a) > 1e-9)
        const yFit = (inFlow && sizing.height === 'fill' || stretched && sizing.height !== 'relative' && (layout.mode === 'horizontal' || layout.mode === 'grid')) &&
          (sketchStack || (ySwapped ? b : d) > 1e-9)
        // Native aspect-locked fitting may assign both local dimensions.
        const paired = child.constrainProportions && (xFit && sizing.height !== 'fill' || yFit && sizing.width !== 'fill')
        const widthAssigned = paired || xFit && !xSwapped || yFit && ySwapped
        const heightAssigned = paired || xFit && xSwapped || yFit && !ySwapped
        const nextChildSizing: Sizing = { ...sizing,
          width: sizing.width === 'fill' || (widthAssigned && sizing.width === 'hug') ? 'fixed' : sizing.width,
          height: sizing.height === 'fill' || (heightAssigned && sizing.height === 'hug') ? 'fixed' : sizing.height }
        if (nextChildSizing.width !== 'relative') delete nextChildSizing.widthRatio
        if (nextChildSizing.height !== 'relative') delete nextChildSizing.heightRatio
        clearGridPlacement(nextChildSizing)
        child.sizing = nextChildSizing
      }
      if (child.constraints) child.constraints = { ...child.constraints, referenceWidth: n.width, referenceHeight: n.height }
    }
  }
}
