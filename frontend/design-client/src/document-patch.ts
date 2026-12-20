import { movePreviewPoseLimit } from './kernel/render-flag-policy'
import { captureImmutableTransforms, immutableDocument, projectedNode, hasProjectedNode, hasSharedRoster, tableIdentity, projectedChanges } from './immutable-document'
import { documentNodeCount, rememberDocumentNodeCount } from './document-node-count'
import { produceDraftWithPatches } from './draft'
import { certifyLayerTransition } from './layer-row-transition'
import { validNodeTransform, type DesignDocument, type DesignNode, type Matrix } from './model'
export type DocumentPatch = {
  nodes: Record<string, DesignNode | null>
  fields: Record<string, unknown>
}
export type EditResult = {
  /** The shape-faithful authored document. Never reconstruct it from Rust's
   * normalized graph nodes or from this transport-compatible patch. */
  document: DesignDocument
  revision: number
  patch: DocumentPatch
  /** Includes inserted, changed and removed authored nodes; excludes pseudo pages. */
  changedIds: string[]
  undoDepth: number
  redoDepth: number
}
const objectKeys = Object.keys
const hasOwnProperty = Object.hasOwn
const isArray = Array.isArray
const zeroKey = '0'
export function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    isArray(a) !== isArray(b)
  )
    return false
  return equalObject(a, b)
}
/** Matches Object.keys equality semantics for every own enumerable string key,
 * including the original hasOwn check for non-enumerable matching keys. */
function equalObject(a: object, b: object): boolean {
  if (isArray(a)) {
    const left = a as unknown[],
      right = b as unknown[],
      length = left.length
    if (length === right.length) {
      const leftKeys = objectKeys(a)
      if (
        leftKeys.length === length &&
        (length === 0 ||
          (leftKeys[0] === zeroKey && leftKeys[length - 1] === String(length - 1)))
      ) {
        // Dense arrays have keys 0..length-1; compare indexed values directly
        // while retaining hasOwn(b, i) for arrays with extra own properties.
        if (objectKeys(b).length !== length) return false
        for (let i = 0; i < length; i++) {
          if (!hasOwnProperty(b, i)) return false
          const av = left[i],
            bv = right[i]
          if (av === bv) continue
          if (
            !av ||
            !bv ||
            typeof av !== 'object' ||
            typeof bv !== 'object' ||
            isArray(av) !== isArray(bv) ||
            !equalObject(av, bv)
          )
            return false
        }
        return true
      }
    }
  }
  const x = objectKeys(a)
  if (x.length !== objectKeys(b).length) return false
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>
  for (let i = 0, n = x.length; i < n; i++) {
    const key = x[i]
    if (!hasOwnProperty(b, key)) return false
    const av = left[key],
      bv = right[key]
    if (av === bv) continue
    if (
      !av ||
      !bv ||
      typeof av !== 'object' ||
      typeof bv !== 'object' ||
      isArray(av) !== isArray(bv) ||
      !equalObject(av, bv)
    )
      return false
  }
  return true
}
/** Reuse unchanged immutable records instead of retaining 80 complete clones. */
export function shareDocument(before: DesignDocument, candidate: DesignDocument): DesignDocument {
  if (before === candidate) return before
  const witnessed = witnessedIds(before, candidate)
  if (witnessed && hasSharedRoster(before,candidate)) {
    const roots=Object.keys(before) as (keyof DesignDocument)[]
    if (roots.length === Object.keys(candidate).length && roots.every(k => k === 'nodes' ||
        Object.hasOwn(candidate,k) && Object.is(before[k],candidate[k]))) {
      let changed=false, restore=false
      for (const id of witnessed) {
        const a=projectedNode(before,id), b=projectedNode(candidate,id)
        if (a===b) continue
        if (equalValue(a,b)) restore=true
        else changed=true
      }
      if (!changed) return before
      if (!restore) return candidate
    }
  }
  let nodes = candidate.nodes, changed = false
  if (witnessed) {
    // A complete producer/applied-patch witness proves that all other records
    // are unchanged. Never accept caller selection/draft IDs as that proof.
    for (const id of witnessed) {
      const same = equalValue(before.nodes[id], candidate.nodes[id])
      if (same && candidate.nodes[id] !== before.nodes[id]) {
        if (nodes === candidate.nodes) nodes = { ...nodes }
        if (before.nodes[id]) nodes[id] = before.nodes[id]
        else delete nodes[id]
      }
      changed ||= !same
    }
  } else {
    changed = documentNodeCount(before.nodes) !== documentNodeCount(candidate.nodes)
    for (const [id, n] of Object.entries(candidate.nodes)) {
      const same = equalValue(before.nodes[id], n)
      if(same&&n!==before.nodes[id]){
        if(nodes===candidate.nodes)nodes={...nodes}
        nodes[id]=before.nodes[id]
      }
      changed ||= !same
    }
  }
  if (!changed) nodes = before.nodes
  let result = nodes === candidate.nodes ? candidate : { ...candidate, nodes }
  for (const key of Object.keys(candidate) as (keyof DesignDocument)[])
    if (key !== 'nodes' && candidate[key] !== before[key] && equalValue(before[key], candidate[key])) {
      if (result === candidate) result = { ...candidate, nodes }
      Object.assign(result, { [key]: before[key] })
    }
  // Do not recursively compare every node again after the complete node diff.
  const keys = Object.keys(before) as (keyof DesignDocument)[]
  if (!changed && keys.length === Object.keys(result).length && keys.every(key =>
    Object.hasOwn(result, key) && before[key] === result[key])) return before
  if (witnessed) rememberTransition(before, result, [...witnessed])
  return result
}
// Contract: published documents and their node records are immutable. This is
// the same identity contract used by the client lane revision snapshots.
// Only complete, computed diffs and applied patches create witnesses. Caller
// hints (selection/draft IDs) are deliberately not accepted. Weak references
// retain neither old documents nor resource payloads; traversal and metadata
// are bounded, with an unconditional full-diff fallback when proof is absent.
export const MAX_TRANSITION_IDS = 4096
const MAX_TRANSITION_HOPS = 32
const documentTransitions = new WeakMap<DesignDocument, {
  before: WeakRef<DesignDocument>; ids: readonly string[]; structural: boolean; references: boolean
}>()
function sameChildList(a: readonly string[] | undefined, b: readonly string[] | undefined) {
  return !!a && !!b && a.length === b.length && a.every((id, index) => id === b[index])
}
function transitionFlags(before: DesignDocument, after: DesignDocument, ids: readonly string[]) {
  let structural = false
  if (before.pages !== after.pages) {
    if (before.pages.length !== after.pages.length) structural = true
    else for (let i = 0; i < before.pages.length; i++) {
      const left = before.pages[i], right = after.pages[i]
      if (left === right) continue
      if (left.id !== right.id || !sameChildList(left.children, right.children)) structural = true
    }
  }
  let references = before.animations !== after.animations
  for (const id of ids) {
    const left = projectedNode(before,id), right = projectedNode(after,id)
    if (!left || !right) { structural = true; references = true; continue }
    if (!sameChildList(left.children, right.children)) structural = true
    if (left.autoCorners !== right.autoCorners || left.connector !== right.connector || left.textPath !== right.textPath || left.repeat !== right.repeat ||
      left.mask !== right.mask || left.maskType !== right.maskType || left.maskChain !== right.maskChain || left.spatial !== right.spatial ||
      left.instance !== right.instance || left.instanceOrigin !== right.instanceOrigin || left.component !== right.component ||
      left.componentSet !== right.componentSet || left.componentKey !== right.componentKey ||
      left.booleanOperation !== right.booleanOperation || left.bindings !== right.bindings ||
      left.styleRefs !== right.styleRefs || left.variableModes !== right.variableModes || left.board !== right.board)
      references = true
  }
  return { structural, references }
}
function rememberTransition(before: DesignDocument, after: DesignDocument, ids: string[]) {
  if (before !== after && ids.length <= MAX_TRANSITION_IDS)
    documentTransitions.set(after, { before: new WeakRef(before), ids, ...transitionFlags(before, after, ids) })
}
/** Record a complete producer-computed transition witness for derived layout/component snapshots. */
export function rememberDocumentTransition(before: DesignDocument, after: DesignDocument, ids: string[]): void {
  rememberTransition(before, after, ids)
}
/** The producing edit, when this snapshot is still the immediate result of one.
 * Unpublished drafts have no transition and must not reuse a parent index. */
export function documentTransition(document: DesignDocument): { before: DesignDocument; structural: boolean; references: boolean } | undefined {
  const transition = documentTransitions.get(document)
  const before = transition?.before.deref()
  if (!transition || !before) return
  return { before, structural: transition.structural, references: transition.references }
}
/** Parent links are unchanged back to this snapshot. Page membership edits do not qualify. */
export function nonStructuralPredecessor(document: DesignDocument): DesignDocument | undefined {
  const link = documentTransition(document)
  if (!link || link.structural) return
  return link.before
}
function witnessedIds(before: DesignDocument, after: DesignDocument): Set<string> | undefined {
  let cursor = after
  const ids = new Set<string>()
  const afterChain: { doc: DesignDocument; ids: readonly string[] }[] = []
  for (let hop = 0; hop < MAX_TRANSITION_HOPS; hop++) {
    const transition = documentTransitions.get(cursor)
    const previous = transition?.before.deref()
    if (!transition || !previous) break
    afterChain.push({ doc: cursor, ids: transition.ids })
    for (const id of transition.ids) ids.add(id)
    if (ids.size > MAX_TRANSITION_IDS) return
    if (previous === before) return ids
    cursor = previous
  }
  if (!immutableDocument(before) || !immutableDocument(after)) return
  const afterRoots = new Map<DesignDocument, number>()
  afterRoots.set(after, 0)
  for (let i = 0; i < afterChain.length; i++) {
    const parent = documentTransitions.get(afterChain[i].doc)?.before.deref()
    if (parent && !afterRoots.has(parent)) afterRoots.set(parent, i + 1)
  }
  let beforeCursor = before
  const combined = new Set<string>()
  for (let hop = 0; hop < MAX_TRANSITION_HOPS; hop++) {
    const matchDepth = afterRoots.get(beforeCursor)
    if (matchDepth !== undefined) {
      for (let i = 0; i < matchDepth; i++) {
        for (const id of afterChain[i].ids) combined.add(id)
        if (combined.size > MAX_TRANSITION_IDS) return
      }
      return combined
    }
    const transition = documentTransitions.get(beforeCursor)
    const previous = transition?.before.deref()
    if (!transition || !previous) return
    for (const id of transition.ids) combined.add(id)
    if (combined.size > MAX_TRANSITION_IDS) return
    beforeCursor = previous
  }
}
/** True when immutable snapshots share an unbroken chain (direct, reverse, or
 * sibling common ancestor) with unchanged parent links and pose/mask/spatial references. */
export function sameTopologyTransition(before: DesignDocument, after: DesignDocument): boolean {
  if (before === after) return true
  if (!immutableDocument(before) || !immutableDocument(after)) return false
  const afterReachable = new Set<DesignDocument>([after])
  let cursor = after
  for (let hop = 0; hop < MAX_TRANSITION_HOPS; hop++) {
    const transition = documentTransitions.get(cursor)
    const previous = transition?.before.deref()
    if (!transition || !previous || transition.structural || transition.references) break
    if (previous === before) return true
    afterReachable.add(previous)
    cursor = previous
  }
  let beforeCursor = before
  for (let hop = 0; hop < MAX_TRANSITION_HOPS; hop++) {
    if (afterReachable.has(beforeCursor)) return true
    const transition = documentTransitions.get(beforeCursor)
    const previous = transition?.before.deref()
    if (!transition || !previous || transition.structural || transition.references) return false
    beforeCursor = previous
  }
  return false
}
/** Read only the existing complete producer witness. No caller-supplied IDs
 * can establish this proof; unknown snapshots must retain their full scan. */
export function documentTransitionNodeIds(before: DesignDocument, after: DesignDocument): ReadonlySet<string> | undefined {
  return witnessedIds(before, after)
}
/** Preserve an existing producer witness when freezing an equivalent private publication copy. */
export function inheritDocumentTransition(from: DesignDocument, to: DesignDocument): void {
  if (from === to) return
  const existing = documentTransitions.get(from)
  if (existing) documentTransitions.set(to, existing)
}
/** The producer itself computes the complete changed-node witness. Whole
 * root/node-map replacement falls back to the ordinary full diff. The witness
 * is process-local acceleration only; documentPatch remains serializable. */
export function produceDocumentDraft(before: DesignDocument, recipe: (draft: DesignDocument) => void): DesignDocument {
  const [after, patches] = produceDraftWithPatches(before, recipe)
  const ids = new Set<string>()
  let complete = true
  for (const patch of patches) {
    if (!patch.path.length || (patch.path[0] === 'nodes' && patch.path.length < 2)) { complete = false; break }
    if (patch.path[0] === 'nodes') ids.add(String(patch.path[1]))
  }
  if (complete) rememberTransition(before, after, [...ids])
  return after
}
/** Copy-on-write batch node transform mutator that bypasses Immer Proxy
 * wrapping and patch allocation across 20k-node documents while recording the
 * exact changed-node witness. */
export function produceNodeTransformsDraft(
  before: DesignDocument,
  transforms: Readonly<Record<string, Matrix>>,
): DesignDocument {
  const entries = Object.entries(transforms)
  if (!entries.length) return before
  const pairs: [string, Matrix][] = []
  const changed: string[] = []
  for (let i = 0; i < entries.length; i++) {
    const [id, transform] = entries[i]
    if (!hasProjectedNode(before, id) || !validNodeTransform(transform)) continue
    const previous = projectedNode(before,id)
    if (previous.transform.every((v, j) => Object.is(v, transform[j]))) continue
    pairs.push([id, transform])
    changed.push(id)
  }
  if (!changed.length) return before
  if (immutableDocument(before)) {
    const captured = captureImmutableTransforms(before, pairs)
    if (captured) {
      rememberTransition(before, captured, changed)
      return captured
    }
  }
  const nodes = { ...before.nodes }
  for (let i = 0; i < pairs.length; i++) {
    const [id, transform] = pairs[i]
    nodes[id] = { ...before.nodes[id], transform: [...transform] as Matrix }
  }
  const after: DesignDocument = { ...before, nodes }
  rememberTransition(before, after, changed)
  return after
}

/** Publish absolute poses with a complete changed-node witness. Copy the
 * node table once, and own the six numbers supplied by each gesture. */
export function producePoseDocument(before: DesignDocument, patches: Readonly<Record<string, Partial<DesignNode>>>, owned = false) {
  const ids = Object.keys(patches)
  if (!ids.length || ids.length > movePreviewPoseLimit(import.meta.env?.VITE_DESIGN_WIDE_MOVE_PREVIEW)) return
  let nodes: DesignDocument['nodes'] | undefined
  const changed: string[] = []
  const transforms: [string, Matrix][] | undefined = owned && immutableDocument(before) ? [] : undefined
  for (const id of ids) {
    const patch = patches[id], input = patch.transform
    if (!hasProjectedNode(before, id) || Object.keys(patch).length !== 1 ||
        !Object.hasOwn(patch, 'transform') || !Array.isArray(input) || input.length !== 6) return
    const transform = Array.from({ length: 6 }, (_, i) => Object.getOwnPropertyDescriptor(input, i)?.value)
    if (!validNodeTransform(transform)) return
    const previous = projectedNode(before,id)
    if (previous.transform.every((value,i) => Object.is(value, transform[i]))) continue
    if (transforms) transforms.push([id, transform])
    else {
      nodes ??= { ...before.nodes }
      nodes[id] = { ...previous, transform }
    }
    changed.push(id)
  }
  if (!changed.length) return before
  const after = transforms ? captureImmutableTransforms(before, transforms) : { ...before, nodes:nodes ?? before.nodes }
  if (after) rememberTransition(before, after, changed)
  return after
}

/** Node identity diff without recording a transition. */
export function peekChangedNodes(before: DesignDocument, after: DesignDocument): Record<string, DesignNode | null> {
  const nodes: Record<string, DesignNode | null> = Object.create(null)
  const ids = tableIdentity(before) === tableIdentity(after) ? new Set<string>() :
    immutableDocument(before)&&immutableDocument(after)?witnessedIds(before, after) ?? projectedChanges(before, after):undefined
  if (ids) {
    for (const id of ids) if (projectedNode(after,id) !== projectedNode(before,id)) nodes[id] = projectedNode(after,id) ?? null
    return nodes
  }
  for (const id of Object.keys(after.nodes)) {
    const next = after.nodes[id]
    if (next !== before.nodes[id]) nodes[id] = next
  }
  for (const id of Object.keys(before.nodes)) if (!after.nodes[id]) nodes[id] = null
  return nodes
}
/** Compute and certify a complete transform-only patch in a single diff.
 * A decline must not publish a partial witness before normal layout. */
export function documentPosePatch(before: DesignDocument, after: DesignDocument): DocumentPatch | undefined {
  const fields = Object.keys(after) as (keyof DesignDocument)[]
  if (fields.length !== Object.keys(before).length || fields.some(key =>
    key !== 'nodes' && (!Object.hasOwn(before, key) || !Object.is(before[key], after[key])))) return

  const nodes = peekChangedNodes(before, after)
  const ids = Object.keys(nodes)
  if (!ids.length || ids.length > 256) return
  for (const id of ids) {
    const old = projectedNode(before,id), next = nodes[id]
    // JSON pose receipts cannot preserve signed zero. Use canonical layout.
    if (!old || !next || !Array.isArray(next.transform) || next.transform.some(value => Object.is(value, -0)))
      return
    const keys = Object.keys(next) as (keyof DesignNode)[]
    if (keys.length !== Object.keys(old).length || keys.some(key =>
      !Object.hasOwn(old, key) || (key !== 'transform' && !Object.is(old[key], next[key])))) return
  }
  rememberTransition(before, after, ids)
  certifyLayerTransition(before, after, nodes)
  return { fields: {}, nodes }
}

export function documentPatch(before: DesignDocument, after: DesignDocument): DocumentPatch {
  if (before.id !== after.id) throw new Error('编辑操作不能改变文件标识')
  const nodes: DocumentPatch['nodes'] = Object.create(null),
    fields: DocumentPatch['fields'] = {}
  const ids = tableIdentity(before) === tableIdentity(after) ? new Set<string>() : witnessedIds(before, after) ?? projectedChanges(before, after)
  if (ids) {
    for (const id of ids)
      if (projectedNode(after,id) !== projectedNode(before,id)) nodes[id] = projectedNode(after,id) ?? null
  } else {
    for (const [id, n] of Object.entries(after.nodes)) if (n !== before.nodes[id]) nodes[id] = n
    for (const id of Object.keys(before.nodes)) if (!after.nodes[id]) nodes[id] = null
    rememberTransition(before, after, Object.keys(nodes))
  }
  // Root fields are small, and include resources, pages and optional extensions.
  // Always inspect them rather than relying on an incomplete edit-field hint.
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (
      key !== 'nodes' &&
      key !== 'id' &&
      (before as unknown as Record<string, unknown>)[key] !==
        (after as unknown as Record<string, unknown>)[key]
    )
      fields[key] = (after as unknown as Record<string, unknown>)[key] ?? null
  certifyLayerTransition(before, after, nodes)
  return { nodes, fields }
}
/** Normalise a kernel-round-tripped node: drop explicit null optionals. */
export function nodeFromKernel(n: DesignNode): DesignNode {
  // Transport records can also be shared authored snapshots. Normalize by
  // copy-on-write, never delete properties from the patch or an older snapshot.
  let result = n
  for (const key of [
    'network',
    'vectorGeometry',
    'layout',
    'sizing',
    'constraints',
    'component',
    'instance',
    'instanceOrigin',
    'componentKey',
    'textStyle',
  ] as const)
    if (n[key] === null) {
      if (result === n) result = { ...n }
      delete result[key]
    }
  if (n.fills?.some(paint => paint.image === null)) {
    if (result === n) result = { ...n }
    result.fills = n.fills.map(paint => {
      if (paint.image !== null) return paint
      const copy = { ...paint }; delete copy.image; return copy
    })
  }
  if (n.strokes?.some(stroke => stroke.paint.image === null)) {
    if (result === n) result = { ...n }
    result.strokes = n.strokes.map(stroke => {
      if (stroke.paint.image !== null) return stroke
      const paint = { ...stroke.paint }; delete paint.image
      return { ...stroke, paint }
    })
  }
  return result
}
export function applyDocumentPatch(doc: DesignDocument, patch: DocumentPatch): DesignDocument {
  const ids = Object.keys(patch.nodes)
  const replacesNodes = Object.hasOwn(patch.fields, 'nodes')
  const next = { ...doc, nodes: ids.length ? { ...doc.nodes } : doc.nodes }
  for (const [key, value] of Object.entries(patch.fields)) {
    if (value === null) delete (next as unknown as Record<string, unknown>)[key]
    else Object.assign(next, { [key]: value })
  }
  let count = ids.length && !replacesNodes ? documentNodeCount(doc.nodes) : 0
  for (const [id, node] of Object.entries(patch.nodes)) {
    if (!replacesNodes) {
      const existed = Object.prototype.propertyIsEnumerable.call(doc.nodes, id)
      if (node) {
        // Assigning a fresh "__proto__" key reaches the inherited setter on
        // the copied plain table and creates no own enumerable key.
        if (!existed && id !== '__proto__') count++
      } else if (existed) count--
    }
    if (node) next.nodes[id] = nodeFromKernel(node)
    else delete next.nodes[id]
  }
  if (ids.length && !replacesNodes) rememberDocumentNodeCount(next.nodes, count)
  // Reserved root replacement is not produced by documentPatch, but legacy
  // callers may supply it. It has no bounded node-change proof.
  if (!replacesNodes) rememberTransition(doc, next, ids)
  return next
}
