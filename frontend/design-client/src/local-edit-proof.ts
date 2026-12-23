import { editIndex, hasSketchSmartLayout as hasSketchSmartLayoutBinding, type EditIndex } from './scene-dependencies'
import { documentPatch } from './document-patch'
import { hasProjectedNode, projectedNode } from './immutable-document'
import { displacedChildPermutationIds } from './kernel/tile-damage-reuse'
import { validateStructure, type DesignDocument, type DesignNode, type Paint } from './model'

/** Derived dependencies over an immutable, structurally checked snapshot.
 * Only the exact producer transition below can inherit this index. Pages alone,
 * selection hints, document IDs and revisions never establish its validity. */
type DependencyIndex = Pick<EditIndex, 'parents' | 'translationReferences' | 'repeats'>
const indices = new WeakMap<DesignDocument, DependencyIndex>()
// Keep at most eight live snapshot mappings. Old undo snapshots must not pin
// a fresh O(document) index after every structural edit. Eviction only rebuilds
// the proof; it never changes edit semantics or authoritative history.
let recentIndices: WeakRef<DesignDocument>[] = []
function rememberIndex(document: DesignDocument, index: DependencyIndex) {
  recentIndices = recentIndices.filter(ref => { const value = ref.deref(); return value && value !== document })
  while (recentIndices.length >= 8) {
    const oldest = recentIndices.shift()!.deref()
    if (oldest) indices.delete(oldest)
  }
  indices.set(document, index)
  recentIndices.push(new WeakRef(document))
}
function dependencies(document: DesignDocument): DependencyIndex {
  const known = indices.get(document)
  if (known) { rememberIndex(document, known); return known }
  validateStructure(document)
  const index = editIndex(document)
  rememberIndex(document, index)
  return index
}
const EMPTY_KEYS: readonly string[] = []
const INERT_METADATA_BINDING_KEYS = new Set([
  'sketchSourceFonts',
  'sketchTextVerticalAlignment',
  'sketchPluginUserInfo',
  'sketchWindingRule',
  'sketchStaleOverrides',
  'figScrollBehavior',
  'figUntranslated',
  'figComponentKey',
  'prototypeFlow',
])

export function hasActiveBindings(bindings: Record<string, string> | undefined): boolean {
  if (!bindings) return false
  for (const key in bindings) {
    if (Object.hasOwn(bindings, key) && !INERT_METADATA_BINDING_KEYS.has(key)) return true
  }
  return false
}

function resolveVariableInSystem(
  ds: NonNullable<DesignDocument['designSystem']>,
  startId: string,
  modeFor: (collectionId: string, defaultMode: string) => string,
): { kind: string; value: unknown } | undefined {
  let id = startId
  const seen = new Set<string>()
  while (seen.size < 64 && !seen.has(id)) {
    seen.add(id)
    const v = ds.variables?.[id]
    if (!v) return
    const col = ds.collections?.[v.collection]
    if (!col) return
    const mode = modeFor(v.collection, col.defaultMode)
    if (!v.values || !Object.hasOwn(v.values, mode)) return
    const raw = v.values[mode]
    if (raw && typeof raw === 'object' && 'alias' in (raw as Record<string, unknown>) && typeof (raw as { alias?: unknown }).alias === 'string') {
      const aliasId = (raw as { alias: string }).alias
      const target = ds.variables?.[aliasId]
      if (!target || target.kind !== v.kind) return
      id = aliasId
      continue
    }
    return { kind: v.kind, value: raw }
  }
}

/** True when any bindings, styleRefs, and variableModes on `n` are valid against
 * `doc.designSystem`, already settled on `n`, and disjoint from `changedFields`.
 * Missing/unresolved design systems unconditionally fall back to full resolution. */
export function hasInertSettledReferences(
  doc: DesignDocument,
  n: DesignNode,
  changedFields?: ReadonlySet<string>,
  allowBoundGeometry = false,
  inheritedModes?: Readonly<Record<string, string>>,
): boolean {
  if (changedFields && (changedFields.has('bindings') || changedFields.has('styleRefs') || changedFields.has('variableModes'))) {
    return false
  }
  const activeBindings = hasActiveBindings(n.bindings)
  const styleKeys = n.styleRefs ? Object.keys(n.styleRefs) : EMPTY_KEYS
  const modeKeys = n.variableModes ? Object.keys(n.variableModes) : EMPTY_KEYS
  if (!activeBindings && !styleKeys.length && !modeKeys.length) return true
  const ds = doc.designSystem
  if (!ds) return false
  for (const colId of modeKeys) {
    const mode = n.variableModes![colId]
    if (!ds.collections?.[colId]?.modes?.includes(mode)) return false
  }
  for (const field of styleKeys) {
    const style = ds.styles?.[n.styleRefs![field as keyof NonNullable<DesignNode['styleRefs']>]!]
    if (!style || style.sketchCorners != null) return false
    const matches =
      (field === 'fills' && style.kind === 'paint') ||
      (field === 'strokes' && style.kind === 'paint') ||
      (field === 'textStyle' && style.kind === 'text') ||
      (field === 'effects' && style.kind === 'effect')
    if (!matches) return false
    if (changedFields) {
      if (changedFields.has(field) || changedFields.has('sketchLayerStyleOverridden') || changedFields.has('sketchTextStyleOverridden')) return false
      if (field === 'fills' && style.kind === 'paint' && (changedFields.has('strokes') || changedFields.has('effects'))) return false
    }
  }
  if (activeBindings && n.bindings) {
    const modeFor = (collectionId: string, defaultMode: string) =>
      n.variableModes?.[collectionId] ?? inheritedModes?.[collectionId] ?? ds.activeModes?.[collectionId] ?? defaultMode
    for (const path in n.bindings) {
      if (!Object.hasOwn(n.bindings, path) || INERT_METADATA_BINDING_KEYS.has(path)) continue
      const rootField = path.split('.')[0]
      if (changedFields?.has(rootField)) return false
      if (!allowBoundGeometry && (rootField === 'width' || rootField === 'height' || rootField === 'layout' || rootField === 'sizing')) {
        return false
      }
      const resolved = resolveVariableInSystem(ds, n.bindings[path], modeFor)
      if (!resolved) return false
      if (path === 'fontSize' && !Object.is(n.fontSize, resolved.value)) return false
      if (path === 'opacity' && !Object.is(n.opacity, resolved.value)) return false
      if (path === 'visible' && !Object.is(n.visible, resolved.value)) return false
      if (path === 'cornerRadius' && !Object.is(n.cornerRadius, resolved.value)) return false
      if (path === 'width' && !Object.is(n.width, resolved.value)) return false
      if (path === 'height' && !Object.is(n.height, resolved.value)) return false
      if (path === 'text' && typeof resolved.value === 'string' && n.text !== resolved.value) return false
    }
  }
  return true
}

function sameChildSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || a.length < 2) return false
  const set = new Set(a)
  if (set.size !== a.length) return false
  let sameOrder = true
  for (let i = 0; i < b.length; i++) {
    if (!set.has(b[i])) return false
    if (a[i] !== b[i]) sameOrder = false
  }
  return !sameOrder
}

function hasMaskDisplaced(doc: DesignDocument, a: readonly string[], b: readonly string[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (!projectedNode(doc, a[i])) return true
  }
  const displaced = displacedChildPermutationIds(a, b)
  if (!displaced || !displaced.length) return true
  for (let i = 0; i < displaced.length; i++) {
    const c = projectedNode(doc, displaced[i])
    if (!c || c.mask || c.maskChain != null) return true
  }
  return false
}

function hasStructuralReferences(n: DesignNode): boolean {
  return !!(n.component || n.componentSet || n.instance || n.instanceOrigin ||
    n.booleanOperation || n.repeat)
}
function solidRecolor(before: Paint[], after: Paint[]): boolean {
  if (before.length !== after.length) return false
  for (let i = 0; i < before.length; i++) {
    const paint = before[i], next = after[i]
    if (paint.kind !== 'solid' || next?.kind !== 'solid') return false
    for (const key in paint) {
      if (!Object.hasOwn(paint, key)) continue
      if (key !== 'color' && key !== 'opacity' && !Object.is(paint[key as keyof Paint], next[key as keyof Paint])) return false
    }
    for (const key in next) {
      if (!Object.hasOwn(next, key) || Object.hasOwn(paint, key)) continue
      if (key !== 'color' && key !== 'opacity' && !Object.is(paint[key as keyof Paint], next[key as keyof Paint])) return false
    }
  }
  return true
}
export type LocalEditProof = Readonly<{ ids: readonly string[]; translation: boolean }>
const proofs = new WeakMap<DesignDocument, { before: WeakRef<DesignDocument>; proof: LocalEditProof }>()
/** Consume only an exact, already checked transition. Missing/expired evidence
 * is a normal full-path fallback, including undo, branches and deserialization. */
export function localEditProof(before: DesignDocument, after: DesignDocument): LocalEditProof | undefined {
  const known = proofs.get(after)
  return known?.before.deref() === before ? known.proof : undefined
}
/** This is a bounded semantic classifier, not validation. The caller still
 * runs the full document validator and authoritative atomic Graph admission.
 * Unknown fields, topology, dimensions, bindings, text, component and constraint
 * edits unconditionally retain the established dependency/layout path. */
export function proveLocalEdit(before: DesignDocument, after: DesignDocument): LocalEditProof | undefined {
  if (before.schemaVersion < 2 || !before.rasterProfile || before.animations?.length) return
  const patch = documentPatch(before, after)
  const fieldKeys = Object.keys(patch.fields)
  const ids = Object.keys(patch.nodes)
  if (fieldKeys.length === 1 && fieldKeys[0] === 'pages' && ids.length === 0) {
    if (before.pages.length !== after.pages.length) return
    let displacedPageRoots: string[] | null = null
    for (let i = 0; i < before.pages.length; i++) {
      const lp = before.pages[i], rp = after.pages[i]
      if (lp === rp) continue
      if (displacedPageRoots || lp.id !== rp.id || lp.name !== rp.name || lp.background !== rp.background) return
      if (!sameChildSet(lp.children, rp.children) || hasMaskDisplaced(before, lp.children, rp.children)) return
      displacedPageRoots = displacedChildPermutationIds(lp.children, rp.children)
      if (!displacedPageRoots) return
    }
    if (!displacedPageRoots) return
    const index = dependencies(before)
    if (index.repeats) return
    rememberIndex(after, index)
    const proof = Object.freeze({ ids: Object.freeze(displacedPageRoots), translation: false })
    proofs.set(after, { before: new WeakRef(before), proof })
    return proof
  }
  if (fieldKeys.length) return
  if (!ids.length || ids.length > 4096) return
  let translation = false
  let childOrderChanged = false
  const changedFieldsById = new Map<string, Set<string>>()
  for (const id of ids) {
    const old = projectedNode(before, id), next = patch.nodes[id]
    if (!old || !next || old.id !== next.id || old.kind !== next.kind ||
      old.board || old.connector || old.textPath || old.pathOffset) return
    if (old.children !== next.children) {
      if (ids.length !== 1 || !sameChildSet(old.children, next.children)) return
      if ((old.layout && old.layout.mode !== 'none') || hasSketchSmartLayoutBinding(before, old) || hasMaskDisplaced(before, old.children, next.children)) return
      childOrderChanged = true
    }
    const nodeChangedFields = new Set<string>()
    const oldKeys = Object.keys(old), fields = oldKeys.slice()
    for (const key of Object.keys(next)) if (!Object.hasOwn(old, key)) fields.push(key)
    for (const field of fields) {
      if (Object.is(old[field as keyof DesignNode], next[field as keyof DesignNode])) continue
      nodeChangedFields.add(field)
      if (field === 'children' && childOrderChanged) continue
      if (childOrderChanged) return
      if (field === 'name' || field === 'locked' || field === 'opacity' || field === 'blend') continue
      if (field === 'fills' && old.kind !== 'text' && solidRecolor(old.fills, next.fills)) continue
      if (field === 'transform' && !next.children.length && next.transform.length === 6 &&
        next.transform.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) &&
        Object.is(next.transform[0], old.transform[0]) && Object.is(next.transform[1], old.transform[1]) &&
        Object.is(next.transform[2], old.transform[2]) && Object.is(next.transform[3], old.transform[3])) {
        translation = true
        continue
      }
      return
    }
    changedFieldsById.set(id, nodeChangedFields)
  }
  const index = dependencies(before)
  if (index.repeats || (translation && index.translationReferences)) return
  for (const id of ids) {
    const chain: string[] = []
    let at: string | undefined = id
    while (at) {
      const n = projectedNode(before, at)
      if (!n || hasStructuralReferences(n) || (translation && (n.autoCorners || n.constraints ||
        (n.layout && n.layout.mode !== 'none') ||
        (n.sizing && (n.sizing.width !== 'fixed' || n.sizing.height !== 'fixed'))))) return
      chain.push(at)
      const parent: string | undefined = index.parents.get(at)
      // The shared graph also includes page pseudo-parents.
      at = parent && hasProjectedNode(before, parent) ? parent : undefined
    }
    let inheritedModes: Record<string, string> | undefined
    for (let i = chain.length - 1; i >= 0; i--) {
      const n = projectedNode(before, chain[i])
      if (!n) return
      if (!hasInertSettledReferences(before, n, changedFieldsById.get(n.id), false, inheritedModes)) return
      if (n.variableModes && Object.keys(n.variableModes).length) {
        inheritedModes = { ...inheritedModes, ...n.variableModes }
      }
    }
  }
  // These fields cannot change parent edges or derived-reference membership.
  rememberIndex(after, index)
  const proof = Object.freeze({ ids: Object.freeze(ids), translation })
  proofs.set(after, { before: new WeakRef(before), proof })
  return proof
}
