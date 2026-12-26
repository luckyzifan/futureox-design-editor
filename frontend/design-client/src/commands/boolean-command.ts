import { cloneValue } from '../draft'
import { hasControlCharacters } from '../shared/text'
import { allParents } from '../geometry'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import { resourceLimits } from '../resource-budget'
import { localizedGeneratedName, node, type DesignDocument, type DesignNode } from '../model'
import { booleanOperationLabel as localizedBooleanOperationLabel } from '../property-interface-messages'
import { indexSelection, assertUnlocked, assertStructuralParent, lowestCommonParent, prepareSelectionWrap, configureSelectionWrapper,
  applySelectionWrap, SelectionCommandError, type SelectionGeometryState, type SelectionWrap } from './selection-command'
import { bakePaintsForTarget, bakeStrokesForTarget } from './paint-bake'
import { isCompatibleVectorBinding } from './flatten-command'
import { clearBooleanOperandOperation } from '../boolean-subpath-ops'
import { readSketchNodeBinding } from '../sketch-node-bindings'
import { isSketchHotspot } from '../sketch-hotspot'

export type LiveBooleanOperation = 'union' | 'subtract' | 'intersect' | 'exclude'
/** Internal admission policy, never an editor preference or authority grant.
 * existing-fill preserves the historical UI route (including its limitations).
 * verified-fill admits only proven fill geometry; it is not full Figma/Sketch parity. */
export type BooleanAdmissionPolicy = 'existing-fill' | 'verified-fill'
export interface BooleanCreateOptions { operation: NonNullable<DesignNode['booleanOperation']>; id?: string; name?: string }
export interface BooleanCreatePlan { wrap: SelectionWrap; wrapper: DesignNode; policy: BooleanAdmissionPolicy; styleSourceId: string }
const reject = (code: string, message: string): never => { throw new SelectionCommandError(code, message) }
type BooleanOperation = NonNullable<DesignNode['booleanOperation']>
const booleanOperations: ReadonlySet<BooleanOperation> = new Set([
  'union', 'subtract', 'intersect', 'exclude', 'compoundNonzero', 'compoundEvenodd',
])
export function booleanOperationLabel(operation: BooleanOperation, locale: InterfaceLocale = interfacePreference.getSnapshot().locale) {
  return localizedBooleanOperationLabel(operation, locale, 'figma')
}
function booleanLayerName(operation: BooleanOperation, locale: InterfaceLocale, uiMode: 'figma' | 'sketch') {
  return uiMode === 'sketch'
    ? localizedGeneratedName(locale, '形状结合', 'Combined Shape')
    : booleanOperationLabel(operation, locale)
}
function commonAdmission(doc: DesignDocument, ids: readonly string[]) {
  const maxOperands = resourceLimits().maxBooleanOperands
  if (ids.length < 2 || ids.length > maxOperands || new Set(ids).size !== ids.length)
    reject('invalid_params', `Live boolean creation requires 2–${maxOperands} unique operands`)
  const index = indexSelection(doc, ids)
  if (index.ids.length !== ids.length) reject('invalid_params', 'Select distinct operands, not an operand and its descendant')
  let count = 0
  const visit = (id: string) => {
    if (++count > 10000) reject('request_budget', 'Boolean operand subtree exceeds 10000 nodes')
    const n = doc.nodes[id]
    assertUnlocked(doc, id, index.parents); assertStructuralParent(doc, id, index.parents)
    if (n.component || n.componentSet) reject('instance_structure', 'Component operands require a dedicated boolean command')
    if (isSketchHotspot(doc, n)) reject('unsupported_boolean_operand', 'Hotspot layers cannot be combined with boolean operations')
    if (!['rectangle', 'ellipse', 'polygon', 'star', 'vector'].includes(n.kind) || (n.children.length && !n.booleanOperation))
      reject('unsupported_boolean_operand', 'verified-fill supports closed shapes, vectors and nested live booleans; text, frames and Symbols are not yet supported')
    if (n.mask || n.maskType || n.repeat || n.vectorBrush || n.pathOffset || n.textPath || n.connector || n.board || n.bindings || n.styleRefs || n.variableModes || n.layout || n.constraints || (n.sizing && (n.sizing.width !== 'fixed' || n.sizing.height !== 'fixed')))
      reject('unsupported_boolean_operand', 'Masks, repeated, bound and dependent operand geometry require a dedicated boolean command')
    if (n.strokes.some(s => s.visible && s.width > 0))
      reject('unsupported_boolean_stroke', 'Native live booleans currently use fill geometry only; outline visible strokes first')
    if (!n.fills.some(p => p.visible)) reject('unsupported_boolean_operand', 'verified-fill requires a visible operand fill')
    if (!n.transform.every(Number.isFinite) || Math.abs(n.transform[0] * n.transform[3] - n.transform[1] * n.transform[2]) < 1e-12)
      reject('unsupported_transform', 'Boolean operand transforms must be finite and invertible')
    if (n.kind === 'vector' && !n.booleanOperation) {
      const g = n.network
      if (!g || !g.edges.length) reject('unsupported_boolean_operand', 'Vector operands require a nonempty closed network')
      const degrees = new Map<string, number>()
      for (const e of g!.edges) { degrees.set(e.from, (degrees.get(e.from) ?? 0) + 1); degrees.set(e.to, (degrees.get(e.to) ?? 0) + 1) }
      if ([...degrees.values()].some(degree => degree !== 2)) reject('unsupported_boolean_operand', 'Open or branching vector networks are not supported by verified-fill')
    }
    for (const child of n.children) visit(child)
  }
  for (const id of index.ids) visit(id)
  const targetParent = lowestCommonParent(doc, index.ids, index.parents, index.pageId)
  const affectedParents = new Set<string>([targetParent, ...index.ids.map(id => index.parents.get(id)!)])
  for (const sourceParent of affectedParents) {
    for (let at: string | undefined = sourceParent; at && doc.nodes[at]; at = index.parents.get(at)) {
      const n = doc.nodes[at]
      // An auto-layout ancestor is a normal Figma parent: the boolean becomes
      // one fixed flow item and the layout pass reflows. Masks, components and
      // nested booleans still need their own command.
      if (n.mask || n.booleanOperation || n.repeat || n.bindings || n.styleRefs || n.variableModes || n.component || n.componentSet)
        reject('unsupported_boolean_context', 'Derived or masked ancestors require a dedicated boolean command')
    }
    const siblings = doc.nodes[sourceParent]?.children ?? doc.pages.find(p => p.id === sourceParent)!.children
    if (siblings.some(id => doc.nodes[id].mask)) reject('unsupported_boolean_context', 'Mask sibling scopes must be resolved before boolean grouping')
  }
  return index
}
function existingFillAdmission(doc: DesignDocument, ids: readonly string[]) {
  const maxOperands = resourceLimits().maxBooleanOperands
  if (ids.length < 2 || ids.length > maxOperands || new Set(ids).size !== ids.length)
    reject('invalid_params', `Live boolean creation requires 2–${maxOperands} unique operands`)
  const index = indexSelection(doc, ids)
  if (index.ids.length < 2)
    reject('invalid_params', 'Select distinct operands, not an operand and its descendant')
  for (const id of index.ids) {
    const n = doc.nodes[id]
    assertUnlocked(doc, id, index.parents)
    // Component/instance roots are editable placement layers and may enter a
    // combined shape; generated instance descendants and locked ancestors stay
    // protected by the shared structural check.
    assertStructuralParent(doc, id, index.parents, true)
    if (n.component || n.componentSet)
      reject('instance_structure', 'Component operands require a dedicated boolean command')
    const frameOrInstance = n.kind === 'frame' || !!n.instance
    if (
      n.kind === 'section' ||
      n.kind === 'slice' ||
      isSketchHotspot(doc, n) ||
      (n.kind === 'group' && !n.booleanOperation) ||
      (n.children.length > 0 && !n.booleanOperation && !frameOrInstance && n.kind !== 'text')
    ) {
      reject('unsupported_boolean_operand', 'Boolean operations support shapes, vectors, text, frames, component instances, and nested live booleans; sections, groups, slices, and hotspots cannot be combined')
    }
    if (n.repeat)
      reject('unsupported_boolean_operand', 'Boolean operations cannot include repeated layers before baking')
  }
  return index
}
/** Plan only: native normalization remains the sole owner of result geometry. */
export function prepareBooleanCreate(doc: DesignDocument, ids: readonly string[], options: BooleanCreateOptions, state: SelectionGeometryState, policy: BooleanAdmissionPolicy): BooleanCreatePlan {
  if (!['existing-fill', 'verified-fill'].includes(policy) || !booleanOperations.has(options.operation) ||
      (policy === 'verified-fill' && options.operation.startsWith('compound')))
    reject('invalid_params', 'Invalid boolean operation or policy')
  const index = policy === 'verified-fill' ? commonAdmission(doc, ids) : existingFillAdmission(doc, ids)
  // Figma places the boolean where the front-most selected sibling was, including
  // inside an auto-layout parent. Ordinary grouping keeps the back-most slot.
  const wrap = prepareSelectionWrap(doc, ids, state, index, { allowLayoutParent: true, stack: 'front' })
  const wrapper = node('vector', 0, 0, wrap.width, wrap.height)
  if (options.id !== undefined) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.id)) reject('invalid_params', 'Boolean identifiers must be UUIDs')
    wrapper.id = options.id
  }
  if (Object.hasOwn(doc.nodes, wrapper.id) || doc.pages.some(p => p.id === wrapper.id)) reject('duplicate_id', 'Boolean identifier already exists')
  if (options.name !== undefined && (!options.name.trim() || options.name.length > 200 || hasControlCharacters(options.name))) reject('invalid_params', 'Boolean name must contain 1–200 characters without control characters')
  configureSelectionWrapper(wrapper, wrap)
  const { locale, uiMode } = interfacePreference.getSnapshot()
  wrapper.name = options.name ?? booleanLayerName(options.operation, locale, uiMode)
  wrapper.booleanOperation = options.operation
  // Scene children are bottom-to-top. Figma semantics: only subtract takes the
  // bottom base style; union/intersect/exclude inherit the front-most operand.
  // Sketch 2026.4.2 booleans always inherit the bottom operand's style.
  const styleSourceId = uiMode === 'sketch' || options.operation === 'subtract'
    ? wrap.ids[0] : wrap.ids[wrap.ids.length - 1]
  const source = doc.nodes[styleSourceId]
  const parents = allParents(doc)
  const visibleFill = (n: DesignNode | undefined) => !!n?.fills.some(p => p.visible && p.opacity > 0)
  const strokeOnlyOperands = wrap.ids.every(id => !visibleFill(doc.nodes[id]))
  let strokeDonor: DesignNode = source
  let promotedStrokeIndex = source.strokes.findIndex(s => s.visible && s.width > 0)
  if (promotedStrokeIndex < 0) promotedStrokeIndex = source.strokes.findIndex(s => s.visible)
  if (promotedStrokeIndex < 0) {
    for (const id of wrap.ids) {
      const candidate = doc.nodes[id]
      if (!candidate) continue
      const idx = candidate.strokes.findIndex(s => s.visible && s.width > 0)
      const fallback = idx >= 0 ? idx : candidate.strokes.findIndex(s => s.visible)
      if (fallback >= 0) {
        strokeDonor = candidate
        promotedStrokeIndex = fallback
        break
      }
    }
  }
  const inheritedStroke = promotedStrokeIndex >= 0 ? strokeDonor.strokes[promotedStrokeIndex] : undefined
  const hasOpenStrokeOperand = wrap.ids.some(id => {
    const operand = doc.nodes[id]
    return operand.kind === 'line' || readSketchNodeBinding(doc, operand, 'sketchOpenPath') === 'true'
  })
  const promotedStroke = uiMode === 'sketch' && strokeOnlyOperands && !!inheritedStroke && !hasOpenStrokeOperand
  if (promotedStroke && inheritedStroke) {
    // Sketch/Combined Shape: combining border-only shapes promotes the border
    // paint to the result's fill instead of leaving the combined shape hollow.
    // Open Sketch contours/lines must keep centerline strokes for the solver.
    const promoted = cloneValue(inheritedStroke.paint)
    wrapper.fills = bakePaintsForTarget(doc, wrap.parent, parents, strokeDonor, [promoted], wrapper)
    wrapper.strokes = []
  } else {
    wrapper.fills = bakePaintsForTarget(doc, wrap.parent, parents, source, source.fills, wrapper)
    wrapper.strokes = bakeStrokesForTarget(doc, wrap.parent, parents, source, source.strokes, wrapper)
  }
  wrapper.effects = cloneValue(source.effects)
  wrapper.opacity = source.opacity
  wrapper.blend = source.blend
  if (source.sketchFade !== undefined) wrapper.sketchFade = cloneValue(source.sketchFade)
  const copiedStyleRefs: Record<string, string> = {}
  if (source.styleRefs?.effects) copiedStyleRefs.effects = source.styleRefs.effects
  const strokeStyleId = promotedStroke ? strokeDonor.styleRefs?.strokes : undefined
  const strokeStyle = strokeStyleId ? doc.designSystem?.styles[strokeStyleId] : undefined
  if (promotedStroke) {
    if (
      strokeStyleId &&
      promotedStrokeIndex === 0 &&
      strokeStyle?.kind === 'paint' &&
      !strokeStyle.strokes?.length &&
      !strokeStyle.effects?.length &&
      Array.isArray(strokeStyle.value) &&
      strokeStyle.value.length === 1
    ) {
      copiedStyleRefs.fills = strokeStyleId
    }
  } else {
    if (source.styleRefs?.fills) copiedStyleRefs.fills = source.styleRefs.fills
    if (source.styleRefs?.strokes) copiedStyleRefs.strokes = source.styleRefs.strokes
  }
  if (Object.keys(copiedStyleRefs).length) wrapper.styleRefs = copiedStyleRefs

  const copiedBindings: Record<string, string> = {}
  if (promotedStroke) {
    if (source.bindings) {
      for (const [field, varId] of Object.entries(source.bindings)) {
        if ((field === 'opacity' || field === 'visible' || field.startsWith('effects.')) &&
            isCompatibleVectorBinding(wrapper, field)) {
          copiedBindings[field] = varId
        }
      }
    }
    const prefix = `strokes.${promotedStrokeIndex}.paint.`
    const promotePaintBindings = (entries: Record<string, string> | undefined) => {
      if (!entries) return
      for (const [field, varId] of Object.entries(entries)) {
        if (!field.startsWith(prefix)) continue
        const targetField = `fills.0.${field.slice(prefix.length)}`
        if (!copiedBindings[targetField] && isCompatibleVectorBinding(wrapper, targetField)) {
          copiedBindings[targetField] = varId
        }
      }
    }
    promotePaintBindings(strokeDonor.bindings)
    if (!copiedStyleRefs.fills) promotePaintBindings(strokeStyle?.bindings)
  } else if (source.bindings) {
    for (const [field, varId] of Object.entries(source.bindings)) {
      if (isCompatibleVectorBinding(wrapper, field)) copiedBindings[field] = varId
    }
  }
  if (Object.keys(copiedBindings).length) wrapper.bindings = copiedBindings

  const variableModes = {
    ...(promotedStroke && strokeDonor !== source && strokeDonor.variableModes ? cloneValue(strokeDonor.variableModes) : {}),
    ...(source.variableModes ? cloneValue(source.variableModes) : {}),
  }
  if (Object.keys(variableModes).length) wrapper.variableModes = variableModes
  if (source.sketchLayerStyleOverridden && !promotedStroke && wrapper.styleRefs?.fills) wrapper.sketchLayerStyleOverridden = true
  return { wrap, wrapper, policy, styleSourceId }
}
export function applyBooleanCreate(doc: DesignDocument, plan: BooleanCreatePlan): void {
  if (plan.wrapper.booleanOperation?.startsWith('compound') && doc.schemaVersion < 16) doc.schemaVersion = 16
  applySelectionWrap(doc, plan.wrap, plan.wrapper)
  // The boolean group is not an auto-layout frame. Freeze fill/hug on the
  // operands so their sizes stay the ones measured at the merge.
  for (const id of plan.wrap.ids) {
    const child = doc.nodes[id]
    if (!child) continue
    if (child.sizing && (child.sizing.width !== 'fixed' || child.sizing.height !== 'fixed'))
      child.sizing = { ...child.sizing, width: 'fixed', height: 'fixed' }
    clearBooleanOperandOperation(child)
  }
}
