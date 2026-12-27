import { movePreviewPoseLimit } from './kernel/render-flag-policy'
import { captureImmutableTransforms, immutableDocument, projectedNode, projectedIds, hasProjectedNode, hasSharedRoster, tableIdentity, projectedChanges, publishImmutableRows, projectionRoot, pagedDocument } from './immutable-document'
import { documentNodeCount, rememberDocumentNodeCount } from './document-node-count'
import { createRecordDraft, finishRecordDraft, isRecordDraft, isRecordDraftable, produceDraftWithPatches, recordValue } from './draft'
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
const ownNode = (doc: DesignDocument, id: string): DesignNode | undefined =>
  hasProjectedNode(doc, id) ? projectedNode(doc, id) : undefined
function setOwnProperty<T extends object>(target: T, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true })
  } else {
    ;(target as Record<string, unknown>)[key] = value
  }
}
export function equalValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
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
          if (Object.is(av, bv)) continue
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
    if (Object.is(av, bv)) continue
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
function samePropertyOrder(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return true
  const left = Object.keys(a), right = Object.keys(b)
  return left.length === right.length && left.every((key, index) => key === right[index])
}
/** Property-map order is authored UI state even though equalValue treats plain
 * object key order as insignificant for general JSON equivalence. */
function equalNodeValue(a: unknown, b: unknown): boolean {
  if (!equalValue(a, b)) return false
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return true
  const left = a as DesignNode, right = b as DesignNode
  return samePropertyOrder(left.componentSetProperties, right.componentSetProperties) &&
    samePropertyOrder(left.component?.properties, right.component?.properties)
}
/** Reuse unchanged immutable records instead of retaining 80 complete clones. */
export function shareDocument(before: DesignDocument, candidate: DesignDocument): DesignDocument {
  if (before === candidate) return before
  const witnessed = witnessedIds(before, candidate)
  // An insertion/deletion has already published its new key directory. Keep
  // it and restore only equal rows instead of spreading both full node maps.
  if (witnessed && pagedDocument(candidate) && immutableDocument(candidate) && immutableDocument(before) &&
      !hasSharedRoster(before, candidate)) {
    const restore: [string, DesignNode][] = []
    let membershipChanged = false
    for (const id of witnessed) {
      const a = ownNode(before, id), b = ownNode(candidate, id)
      if (!a || !b) membershipChanged ||= a !== b
      else if (a !== b && equalNodeValue(a, b)) restore.push([id, a])
    }
    if (membershipChanged) {
      const root = projectionRoot(candidate)
      let changedRoot = false
      for (const key of Object.keys(candidate) as (keyof DesignDocument)[]) {
        if (key === 'nodes' || candidate[key] === before[key]) continue
        if (equalValue(candidate[key], before[key])) {
          Object.assign(root, { [key]: before[key] })
          changedRoot = true
        }
      }
      if (!restore.length && !changedRoot) return candidate
      const result = publishImmutableRows(candidate, root, restore)
      if (result) {
        rememberTransition(before, result, [...witnessed])
        return result
      }
    }
  }
  if (witnessed && hasSharedRoster(before,candidate)) {
    let changed = false, restore = false, complete = true
    const updates: [string, DesignNode][] = []
    for (const id of witnessed) {
      const a = ownNode(before, id), b = ownNode(candidate, id)
      if (a === b) continue
      if (equalNodeValue(a, b)) { restore = true; continue }
      changed = true
      if (!b) { complete = false; break }
      updates.push([id, b])
    }
    if (complete) {
      const beforeKeys = Object.keys(before) as (keyof DesignDocument)[]
      const candidateKeys = Object.keys(candidate) as (keyof DesignDocument)[]
      const rootsIdentical = beforeKeys.length === candidateKeys.length && beforeKeys.every(key =>
        key === 'nodes' || (Object.hasOwn(candidate, key) && Object.is(before[key], candidate[key])))
      if (rootsIdentical && !changed) return before
      if (rootsIdentical && !restore) return candidate
      const rootRecord: Record<string, unknown> = Object.create(null)
      let rootsMatch = beforeKeys.length === candidateKeys.length
      for (const key of candidateKeys) {
        if (key === 'nodes') { rootRecord.nodes = undefined; continue }
        let value = (candidate as unknown as Record<string, unknown>)[key]
        const previous = (before as unknown as Record<string, unknown>)[key]
        if (previous !== value && equalValue(previous, value)) value = previous
        rootRecord[key] = value
        if (!Object.hasOwn(before, key)) rootsMatch = false
      }
      if (!changed && rootsMatch && beforeKeys.every(key =>
        key === 'nodes' || Object.is(before[key], rootRecord[key]))) return before
      const result = publishImmutableRows(before, rootRecord, updates)
      if (result) {
        rememberTransition(before, result, [...witnessed])
        return result
      }
    }
  }
  let nodes = candidate.nodes, changed = false
  if (witnessed) {
    // A complete producer/applied-patch witness proves that all other records
    // are unchanged. Never accept caller selection/draft IDs as that proof.
    for (const id of witnessed) {
      const prev = hasOwnProperty(before.nodes, id) ? before.nodes[id] : undefined
      const next = hasOwnProperty(candidate.nodes, id) ? candidate.nodes[id] : undefined
      const same = equalNodeValue(prev, next)
      if (same && next !== prev) {
        if (nodes === candidate.nodes) nodes = { ...nodes }
        if (prev !== undefined) setOwnProperty(nodes, id, prev)
        else delete nodes[id]
      }
      changed ||= !same
    }
  } else {
    changed = documentNodeCount(before.nodes) !== documentNodeCount(candidate.nodes)
    for (const [id, n] of Object.entries(candidate.nodes)) {
      const prev = hasOwnProperty(before.nodes, id) ? before.nodes[id] : undefined
      const same = equalNodeValue(prev, n)
      if (same && n !== prev) {
        if (nodes === candidate.nodes) nodes = { ...nodes }
        setOwnProperty(nodes, id, prev)
      }
      changed ||= !same
    }
  }
  if (!changed) nodes = before.nodes
  let result = nodes === candidate.nodes ? candidate : { ...candidate, nodes }
  for (const key of Object.keys(candidate) as (keyof DesignDocument)[])
    if (key !== 'nodes' && !Object.is(candidate[key], before[key]) && equalValue(before[key], candidate[key])) {
      if (result === candidate) result = { ...candidate, nodes }
      setOwnProperty(result, key, before[key])
    }
  // Do not recursively compare every node again after the complete node diff.
  const keys = Object.keys(before) as (keyof DesignDocument)[]
  if (!changed && keys.length === Object.keys(result).length && keys.every(key =>
    Object.hasOwn(result, key) && Object.is(before[key], result[key]))) return before
  if (witnessed) rememberTransition(before, result, [...witnessed])
  else if (result !== candidate) {
    const bulk = bulkTransitions.get(candidate)
    if (bulk) bulkTransitions.set(result, bulk)
  }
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
  before: WeakRef<DesignDocument>; ids: readonly string[]; idsSet?: Set<string>; structural: boolean; references: boolean
}>()
/** Derived layout snapshots may reflow more than MAX_TRANSITION_IDS siblings.
 * Keep their complete witness separately so generic patch scans stay bounded. */
const MAX_BULK_TRANSITION_IDS = 262144
const bulkTransitions = new WeakMap<DesignDocument, {
  before: WeakRef<DesignDocument>; ids: readonly string[]; idsSet?: Set<string>; structural: boolean; references: boolean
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
    const left = ownNode(before, id), right = ownNode(after, id)
    if (!left || !right) { structural = true; references = true; continue }
    if (!sameChildList(left.children, right.children)) structural = true
    if (left.autoCorners !== right.autoCorners || left.connector !== right.connector || left.textPath !== right.textPath || left.repeat !== right.repeat ||
      left.mask !== right.mask || left.maskType !== right.maskType || left.maskChain !== right.maskChain ||
      left.visible !== right.visible || left.sketchFade !== right.sketchFade || left.spatial !== right.spatial ||
      left.instance !== right.instance || left.instanceOrigin !== right.instanceOrigin || left.component !== right.component ||
      left.componentSet !== right.componentSet || left.componentKey !== right.componentKey ||
      left.booleanOperation !== right.booleanOperation || left.bindings !== right.bindings ||
      left.styleRefs !== right.styleRefs || left.variableModes !== right.variableModes || left.board !== right.board || left.codeLayer !== right.codeLayer)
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
/** Store a complete large derived transition without weakening the generic
 * 4096-id patch proof. Only explicit spatial/document-transition readers use it. */
export function rememberDocumentBulkTransition(before: DesignDocument, after: DesignDocument, ids: string[]): void {
  if (before === after || !ids.length || ids.length > MAX_BULK_TRANSITION_IDS) return
  bulkTransitions.set(after, { before: new WeakRef(before), ids, ...transitionFlags(before, after, ids) })
}
/** The producing edit, when this snapshot is still the immediate result of one.
 * Unpublished drafts have no transition and must not reuse a parent index. */
export function documentTransition(document: DesignDocument): { before: DesignDocument; structural: boolean; references: boolean } | undefined {
  const transition = documentTransitions.get(document) ?? bulkTransitions.get(document)
  const before = transition?.before.deref()
  if (!transition || !before) return
  return { before, structural: transition.structural, references: transition.references }
}
function witnessedIds(before: DesignDocument, after: DesignDocument): Set<string> | undefined {
  let cursor = after
  const ids = new Set<string>()
  const afterChain: { doc: DesignDocument; ids: readonly string[] }[] = []
  for (let hop = 0; hop < MAX_TRANSITION_HOPS; hop++) {
    const transition = documentTransitions.get(cursor)
    const previous = transition?.before.deref()
    if (!transition || !previous) break
    if (hop === 0 && previous === before) return transition.idsSet ??= new Set(transition.ids)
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
  const witnessed = witnessedIds(before, after)
  if (witnessed) return witnessed
  const bulk = bulkTransitions.get(after)
  if (bulk && bulk.before.deref() === before) return bulk.idsSet ??= new Set(bulk.ids)
  return undefined
}
/** Preserve an existing producer witness when freezing an equivalent private publication copy. */
export function inheritDocumentTransition(from: DesignDocument, to: DesignDocument): void {
  if (from === to) return
  const existing = documentTransitions.get(from)
  if (existing) documentTransitions.set(to, existing)
  const bulk = bulkTransitions.get(from)
  if (bulk) bulkTransitions.set(to, bulk)
}
const foreignValue = Symbol('a draft from elsewhere')
const isObject = (value: unknown) => value !== null && typeof value === 'object'

/** The values inside a container that Immer enters: an array's items, a map's
 * or set's values, an object's enumerable values. */
function members(value: object): unknown[] {
  if (value instanceof Map || value instanceof Set) return [...value.values()]
  return Array.isArray(value) ? value : Object.values(value)
}

/** A descriptor for `key` on the chain above `row`, as a draft reads it. */
function inheritedDescriptor(row: object, key: PropertyKey): PropertyDescriptor | undefined {
  for (let proto = Object.getPrototypeOf(row); proto; proto = Object.getPrototypeOf(proto)) {
    const desc = Object.getOwnPropertyDescriptor(proto, key)
    if (desc) return desc
  }
  return undefined
}

/** Whether the finished `value` of a record holds a draft where its row `base`
 * held none. Only what differs from the row is entered: everything else is
 * the row's own data. Immer finalizes a draft only inside its own draft, so a
 * draft taken from another record stays a proxy in the finished value. Frozen
 * and non-draftable containers are not entered, as Immer leaves what they hold. */
function holdsDraft(value: unknown, base: unknown, seen?: Set<object>): boolean {
  if (value === base) return false
  if (!isObject(value)) return false
  try { if (isRecordDraft(value)) return true } catch { return true }
  if (Object.isFrozen(value) || !isRecordDraftable(value)) return false
  const previous = isObject(base) ? base as Record<string, unknown> : undefined
  if (value instanceof Map || value instanceof Set) return members(value).some(member => holdsDraft(member, undefined, seen))
  seen ??= new Set<object>()
  if (seen.has(value)) return false
  seen.add(value)
  for (const key in value) {
    const had = previous?.[key], member = (value as Record<string, unknown>)[key]
    if (member !== had && holdsDraft(member, had, seen)) return true
  }
  return false
}

/** Whether a draft Immer has revoked can be reached from `value`. */
function holdsRevoked(value: unknown): boolean {
  if (!isObject(value)) return false
  try {
    for (const member of members(value)) {
      if (!isObject(member)) continue
      if (isRecordDraft(member)) { if (holdsRevoked(member)) return true; continue }
      if (!Object.isFrozen(member) && isRecordDraftable(member) && holdsRevoked(member)) return true
    }
  } catch { return true }
  return false
}

/** `value` with every draft in it replaced by what that draft holds now. A
 * recipe builds such a value out of drafts, as with a record spread into a new
 * one. The drafts come from records drafted here and are read while those are
 * alive; one revoked, or from elsewhere in the document, cannot be read. */
function resolveDrafts(value: unknown): unknown {
  if (!isObject(value)) return value
  try {
    if (isRecordDraft(value)) {
      const held = recordValue(value)
      // What a draft holds can be another draft it was drafted over.
      return isRecordDraft(held) ? resolveDrafts(held) : held
    }
  } catch { return foreignValue }
  if (Object.isFrozen(value) || !isRecordDraftable(value)) return value
  if (value instanceof Map || value instanceof Set) {
    const map = value instanceof Map
    const copy: Map<unknown, unknown> | Set<unknown> = map ? new Map(value as Map<unknown, unknown>) : new Set(value as Set<unknown>)
    const entries = map ? [...(value as Map<unknown, unknown>)] : [...(value as Set<unknown>)].map(member => [member, member] as const)
    for (const [key, member] of entries) {
      const resolved = resolveDrafts(member)
      if (resolved === foreignValue) return foreignValue
      if (resolved === member) continue
      if (map) (copy as Map<unknown, unknown>).set(key, resolved)
      else { (copy as Set<unknown>).delete(key); (copy as Set<unknown>).add(resolved) }
    }
    return copy
  }
  const keys = Array.isArray(value) ? undefined : Object.keys(value)
  const length = keys ? keys.length : (value as unknown[]).length
  let copy = value
  for (let i = 0; i < length; i++) {
    const key = keys ? keys[i] : i
    const member = (value as Record<number | string, unknown>)[key], resolved = resolveDrafts(member)
    if (resolved === foreignValue) return foreignValue
    if (resolved === member) continue
    if (copy === value) copy = keys ? { ...(value as object) } : [...(value as unknown[])]
    ;(copy as Record<number | string, unknown>)[key] = resolved
  }
  return copy
}

/** One record as the recipe sees it: a view of its row that becomes an Immer
 * draft of its own the first time that is needed. */
type RecordView = { id: string; row: object; proxy: object; entry?: { view: RecordView; base: object; draft: object; value?: unknown } }
// A view names itself through this key, so a record handed around by the recipe is recognised without a lookup table.
const viewKey = Symbol('record view')

type ReadRow = (row: Readonly<DesignNode>, id: string) => void
const draftReaders = new WeakMap<object, (visit: ReadRow) => void>()

/** Inspect the actual draft, including inserted, replaced and already edited
 * rows. Read-only scans need no Immer view for untouched immutable records.
 * Callers must obtain the writable record through draft.nodes before editing. */
export function inspectNodeRows(document: DesignDocument, visit: ReadRow) {
  if (pagedDocument(document)) {
    for (const id of projectedIds(document)) visit(projectedNode(document, id), id)
    return
  }
  const nodes = document.nodes
  const reader = draftReaders.get(nodes)
  if (reader) return reader(visit)
  for (const id of Object.keys(nodes)) visit(nodes[id], id)
}

/** One node table, drafted record by record. Its separate prototype keeps
 * Immer from wrapping the table and copying every key on the first write. */
function draftNodeTable(before: DesignDocument) {
  // The methods of a plain table, such as hasOwnProperty, still resolve.
  const prototype = Object.create(Object.prototype) as Record<string, unknown>
  const records = new Map<string, RecordView>()
  // The drafts made for rows that are arrays, which cannot be a view.
  const views = new Map<object, RecordView>()
  // Every Immer draft made here, in the order the recipe first needed them.
  const entries: NonNullable<RecordView['entry']>[] = []
  // `assigned` holds what the recipe put in place of a record, `added` what it
  // put under a key the table does not hold any more, `deleted` the records it
  // removed from their place: a record deleted and put back is both.
  const assigned = new Map<string, unknown>(), added = new Map<string, unknown>(), deleted = new Set<string>()
  // Writes to the table itself, in order.
  const writes: { remove: boolean; id: string }[] = []
  let order: string[] | undefined
  // The keys of the table as a plain one would hold them by now: a record put
  // back keeps its place unless it was deleted first, and a new one follows
  // the last. Listed only once the shape of the table changed.
  const keys = () => {
    if (!order && (added.size || deleted.size)) {
      order = deleted.size ? projectedIds(before).filter(id => !deleted.has(id)) : projectedIds(before).slice()
      for (const id of added.keys()) order.push(id)
    }
    return order ?? projectedIds(before)
  }
  const exists = (id: string) => added.has(id) || (!deleted.has(id) && hasProjectedNode(before, id))
  const start = (view: RecordView) => {
    if (!view.entry) { view.entry = { view, base: view.row, draft: createRecordDraft(view.row) }; entries.push(view.entry) }
    return view.entry
  }
  // The view a value is, when it is one of this table's records.
  const viewOfValue = (value: unknown): RecordView | undefined => {
    if (!isObject(value)) return undefined
    try { return ((value as Record<PropertyKey, unknown>)[viewKey] as RecordView | undefined) ?? views.get(value) } catch { return undefined }
  }
  // A record is a view of its row. A plain field is read straight from the row,
  // as a draft would hand it back; the first other use makes the record a draft
  // of its own, and everything goes through that draft from then on.
  const recordHandler: ProxyHandler<RecordView> = {
    get(view, key) {
      if (key === viewKey) return view
      if (view.entry) return Reflect.get(view.entry.draft, key)
      if (typeof key === 'string') {
        const desc = Object.getOwnPropertyDescriptor(view.row, key) ?? inheritedDescriptor(view.row, key)
        if (desc && 'value' in desc && !isObject(desc.value)) return desc.value
      }
      return Reflect.get(start(view).draft, key)
    },
    set(view, key, value) { Reflect.set(start(view).draft, key, value); return true },
    deleteProperty(view, key) { return Reflect.deleteProperty(start(view).draft, key) },
    has(view, key) { return view.entry ? Reflect.has(view.entry.draft, key) : Reflect.has(view.row, key) },
    ownKeys(view) { return view.entry ? Reflect.ownKeys(view.entry.draft) : Reflect.ownKeys(view.row) },
    getOwnPropertyDescriptor(view, key) {
      if (view.entry) return Object.getOwnPropertyDescriptor(view.entry.draft, key)
      const desc = Object.getOwnPropertyDescriptor(view.row, key)
      return desc && { writable: true, enumerable: desc.enumerable, configurable: true, value: Reflect.get(view.row, key) }
    },
    getPrototypeOf: view => Object.getPrototypeOf(view.row),
    setPrototypeOf: (view, proto) => Reflect.setPrototypeOf(start(view).draft, proto),
    defineProperty: (view, key, desc) => Reflect.defineProperty(start(view).draft, key, desc),
    isExtensible: view => Object.isExtensible(start(view).draft),
    preventExtensions(view) { Reflect.preventExtensions(start(view).draft); return true },
  }
  const viewOf = (key: string, row: object) => {
    const view: RecordView = { id: key, row, proxy: row }
    records.set(key, view)
    view.proxy = Array.isArray(row) ? start(view).draft : new Proxy(view, recordHandler)
    if (Array.isArray(row)) views.set(view.proxy, view)
    return view.proxy
  }
  const store = (id: string, value: unknown) => {
    // Putting back what the table already holds changes nothing, as with a plain table.
    const held = records.get(id)?.proxy ?? added.get(id) ?? assigned.get(id) ?? (hasProjectedNode(before, id) ? projectedNode(before, id) : undefined)
    if (value === held && exists(id)) return
    records.delete(id); writes.push({ remove: false, id })
    if (hasProjectedNode(before, id) && !deleted.has(id)) assigned.set(id, value)
    else added.set(id, value)
    order = undefined
  }
  const proxy = new Proxy({}, {
    getPrototypeOf: () => prototype,
    get: (_, key) => {
      if (typeof key !== 'string') return undefined
      const view = records.get(key)
      if (view) return view.proxy
      if (!exists(key)) return prototype[key]
      const put = assigned.get(key) ?? added.get(key)
      if (put !== undefined || added.has(key)) {
        // A value the recipe put in is handed back as it is, and edited in place;
        // the record itself put back is drafted as before.
        if (put !== projectedNode(before, key)) return put
      }
      const row = projectedNode(before, key)
      return isRecordDraftable(row) ? viewOf(key, row) : row
    },
    set: (_, key, value) => { if (typeof key !== 'string') return false; store(key, value); return true },
    deleteProperty: (_, key) => {
      // Deleting a missing record changes nothing, as with a plain table.
      if (typeof key !== 'string' || !exists(key)) return true
      records.delete(key); assigned.delete(key); added.delete(key); writes.push({ remove: true, id: key })
      if (hasProjectedNode(before, key)) deleted.add(key)
      order = undefined
      return true
    },
    has: (_, key) => typeof key === 'string' && exists(key),
    ownKeys: () => keys(),
    getOwnPropertyDescriptor: (_, key) => {
      if (typeof key !== 'string' || !exists(key)) return undefined
      const value = records.get(key)?.proxy ?? assigned.get(key) ?? added.get(key) ?? projectedNode(before, key)
      return { value, writable: true, enumerable: true, configurable: true }
    },
    defineProperty: (_, key, descriptor) => {
      if (typeof key !== 'string' || !('value' in descriptor)) return false
      store(key, descriptor.value)
      return true
    },
    setPrototypeOf: () => false,
    preventExtensions: () => false,
  })
  /** Give up on this table: its drafts are finished for the revocation alone. */
  const abandon = () => {
    // A draft finished already, or holding one revoked with its record, refuses; anything else is not expected here.
    for (const { draft } of entries) { try { finishRecordDraft(draft) } catch (error) { if (!(error instanceof TypeError)) throw error } }
  }
  /** Every record whose final value differs from `before`, in first-touch order
   * (`undefined` is a removal), with the writes to the table. `undefined` hands
   * the recipe to the whole draft: a draft from elsewhere in the document
   * cannot be finished here. */
  const finish = () => {
    const giveUp = () => { abandon(); return undefined }
    const changes: { id: string; node: unknown }[] = []
    // A value put into the table can hold drafts handed out of records, and is
    // read while those are still alive.
    const resolved = new Map<string, unknown>()
    for (const [id, value] of [...assigned, ...added]) {
      if (viewOfValue(value)) continue
      const fixed = resolveDrafts(value)
      if (fixed === foreignValue) return giveUp()
      resolved.set(id, fixed)
    }
    // Latest first. A record that took part of an earlier one still finds it
    // alive and reads it; the other way round cannot be finished here.
    for (let entry = entries.pop(); entry; entry = entries.pop()) {
      let value
      try { value = finishRecordDraft(entry.draft) }
      catch (error) {
        if (!(error instanceof TypeError) || !holdsRevoked(entry.draft)) throw error
        entries.push(entry)
        return giveUp()
      }
      // A draft of the root's own is revoked already, and is left where it was put.
      if (holdsDraft(value, entry.base)) {
        const fixed = resolveDrafts(value)
        if (fixed === foreignValue) return giveUp()
        value = fixed
      }
      entry.value = value
      // A record that never became a draft is its row still; only these can differ.
      // Only while the record still answers to that id: it may have been deleted or replaced since.
      const { id } = entry.view
      if (records.get(id)?.entry === entry && value !== projectedNode(before, id)) changes.push({ id, node: value })
    }
    // A record read out and put back, moved to another id, or built from drafts.
    for (const [id, value] of [...assigned, ...added]) {
      if (records.has(id)) continue
      const view = viewOfValue(value)
      const node = view ? (view.entry ? view.entry.value : view.row) : resolved.get(id)
      if (node !== projectedNode(before, id)) changes.push({ id, node })
    }
    for (const id of deleted) {
      if (!added.has(id) && projectedNode(before, id) !== undefined) changes.push({ id, node: undefined })
    }
    return { changes, writes, added, deleted }
  }
  if (immutableDocument(before)) draftReaders.set(proxy, visit => {
    for (const id of keys()) {
      const row = records.get(id)
      if (row?.entry || assigned.has(id) || added.has(id)) visit((proxy as DesignDocument['nodes'])[id], id)
      else visit(projectedNode(before, id), id)
    }
  })
  return { proxy, abandon, finish }
}

/** The whole document drafted by Immer, as every producer edit was before
 * records were drafted one at a time. Still the route for every document
 * without a paged table, and for a recipe that replaces the table or moves a
 * draft somewhere the record producer cannot finish. */
function produceWholeDraft(before: DesignDocument, recipe: (draft: DesignDocument) => void): DesignDocument {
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

/** The producer itself computes the complete changed-node witness. Only a
 * document with a paged table is drafted record by record: everywhere else
 * the whole draft is the cheaper route, and the one every edit always took. */
export function produceDocumentDraft(before: DesignDocument, recipe: (draft: DesignDocument) => void): DesignDocument {
  return pagedDocument(before) ? produceRecordDraft(before, recipe) : produceWholeDraft(before, recipe)
}

/** A paged document drafted record by record: the root by Immer and the node
 * table through views, so an edit that only replaces records copies a page,
 * not the table. The producer computes the complete changed-node witness;
 * whole root/node-map replacement falls back to the ordinary full diff. The
 * witness is process-local acceleration only; documentPatch remains serializable. */
export function produceRecordDraft(before: DesignDocument, recipe: (draft: DesignDocument) => void): DesignDocument {
  const table = draftNodeTable(before)
  const view: Record<string, unknown> = {}
  for (const key of Object.keys(before)) view[key] = key === 'nodes' ? table.proxy : (before as unknown as Record<string, unknown>)[key]
  const [after, patches] = produceDraftWithPatches(view as DesignDocument, recipe)
  // The table, or a record of it, stored anywhere else in the document would
  // stay a proxy in the result: Immer finalizes a draft only inside its own draft.
  const leaks = (value: unknown, seen = new Set<object>()): boolean => {
    if (!isObject(value)) return false
    if (value === table.proxy) return true
    // A draft of the root's own is revoked and was finalized into the result by Immer.
    try { if (isRecordDraft(value)) return true } catch { return false }
    if (Object.isFrozen(value) || !isRecordDraftable(value) || seen.has(value)) return false
    seen.add(value)
    for (const member of members(value)) if (leaks(member, seen)) return true
    return false
  }
  // A state the recipe returns in place of the draft keeps the table where it is.
  const leaksState = (state: unknown): boolean => {
    if (!isObject(state)) return false
    const seen = new Set<object>([state])
    const { nodes, ...rest } = state as DesignDocument
    return (nodes !== table.proxy && leaks(nodes, seen)) || leaks(rest, seen)
  }
  const kept = (after as { nodes?: unknown } | null)?.nodes === table.proxy
  const returned = patches.some(patch => !patch.path.length)
  if (kept ? patches.some(patch => patch.path.length ? leaks(patch.value) : leaksState(patch.value)) : leaks(after)) {
    table.abandon()
    return produceWholeDraft(before, recipe)
  }
  if (!kept) { table.abandon(); return after }
  const outcome = table.finish()
  if (!outcome) return produceWholeDraft(before, recipe)
  const { changes, writes, added, deleted } = outcome
  // Immer refuses a recipe that returns a state in place of a draft it also
  // edited. An edit of the records is not visible to the root draft, so it is refused here.
  if (returned && (changes.length || writes.length)) return produceWholeDraft(before, recipe)
  if (after === view && !changes.length && !writes.length) return before
  let result: DesignDocument | undefined
  if (pagedDocument(before) && immutableDocument(before) && (added.size || deleted.size)) {
    // The record producer owns the final insertion order. Reinsertions and
    // integer keys that would reorder the map take the ordinary replay below.
    const updates: [string, DesignNode][] = []
    for (const { id, node } of changes) if (node !== undefined) updates.push([id, node as DesignNode])
    if (updates.length + deleted.size === changes.length)
      result = publishImmutableRows(before, after, updates, { removed: [...deleted], added: [...added.keys()] })
  } else if (writes.every(write => !write.remove) &&
      changes.every(change => change.node !== undefined && projectedNode(before, change.id) !== undefined))
    result = publishImmutableRows(before, after, changes.map(change => [change.id, change.node] as [string, DesignNode]))
  if (!result) {
    const nodes = { ...before.nodes }
    const final = new Map(changes.map(change => [change.id, change.node]))
    const replayed = new Set<string>()
    for (const { remove, id } of writes) {
      replayed.add(id)
      if (remove) delete nodes[id]
      // A record put back as it was, or added as nothing, has no change of its own.
      else nodes[id] = (final.get(id) ?? (hasProjectedNode(before, id) ? projectedNode(before, id) : undefined)) as DesignNode
    }
    for (const { id, node } of changes) {
      if (replayed.has(id)) continue
      if (node === undefined) delete nodes[id]
      else nodes[id] = node as DesignNode
    }
    result = { ...after, nodes }
  }
  rememberTransition(before, result, changes.map(change => change.id))
  return result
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
    for (const id of ids) {
      const next = ownNode(after, id)
      if (next !== ownNode(before, id)) nodes[id] = next ?? null
    }
    return nodes
  }
  // A mutable gesture copy cannot carry an immutable diff witness. Prove
  // the exact roster while comparing rows and skip a second table walk
  // only when every key (including order) survived. Never cache this proof.
  const left = projectedIds(before), right = projectedIds(after)
  let aligned = left.length === right.length
  const a = before.nodes, b = after.nodes
  for (let i = 0; i < right.length; i++) {
    const id = right[i], next = b[id]
    if (left[i] !== id || !next) aligned = false
    const prev = hasOwnProperty(a, id) ? a[id] : undefined
    if (next !== prev) nodes[id] = next
  }
  if (!aligned) for (const id of left) if (!hasOwnProperty(b, id) || !b[id]) nodes[id] = null
  return nodes
}
/** Compute and certify a complete transform-only patch in a single diff.
 * A decline must not publish a partial witness before normal layout. */
export function documentPosePatch(before: DesignDocument, after: DesignDocument): DocumentPatch | undefined {
  return inspectPoseEdit(before, after)?.patch
}

/** Keep a failed pose check's complete identity diff local to the current
 * synchronous layout call. Mutable previews cannot share it across calls. */
export function inspectPoseEdit(before: DesignDocument, after: DesignDocument) {
  const fields = Object.keys(after) as (keyof DesignDocument)[]
  if (fields.length !== Object.keys(before).length || fields.some(key =>
    key !== 'nodes' && (!Object.hasOwn(before, key) || !Object.is(before[key], after[key])))) return

  const nodes = peekChangedNodes(before, after)
  return { nodes, patch: certifyPose(before, after, nodes) }
}

function certifyPose(before: DesignDocument, after: DesignDocument, nodes: DocumentPatch['nodes']): DocumentPatch | undefined {
  const ids = Object.keys(nodes)
  if (!ids.length || ids.length > 256) return
  for (const id of ids) {
    const old = ownNode(before, id), next = nodes[id]
    // JSON pose receipts cannot preserve signed zero, and transforms must be
    // valid finite invertible 2D affine matrices before certifying a pose diff.
    if (!old || !next || !validNodeTransform(next.transform) || next.transform.some(value => Object.is(value, -0)))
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
    for (const id of ids) {
      const next = ownNode(after, id)
      if (next !== ownNode(before, id)) nodes[id] = next ?? null
    }
  } else {
    for (const [id, n] of Object.entries(after.nodes)) {
      const prev = hasOwnProperty(before.nodes, id) ? before.nodes[id] : undefined
      if (n !== prev) nodes[id] = n
    }
    for (const id of Object.keys(before.nodes)) {
      if (!hasOwnProperty(after.nodes, id) || !after.nodes[id]) nodes[id] = null
    }
    rememberTransition(before, after, Object.keys(nodes))
  }
  // Root fields are small, and include resources, pages and optional extensions.
  // Always inspect them rather than relying on an incomplete edit-field hint.
  const addField = (key: string) => {
    if (key === 'nodes' || key === 'id') return
    const previous = (before as unknown as Record<string, unknown>)[key]
    const next = (after as unknown as Record<string, unknown>)[key]
    if (previous !== next) fields[key] = next ?? null
  }
  for (const key of Object.keys(before)) addField(key)
  for (const key of Object.keys(after))
    if (!Object.prototype.propertyIsEnumerable.call(before, key)) addField(key)
  certifyLayerTransition(before, after, nodes)
  return { nodes, fields }
}
const NULLABLE_NODE_KEYS = [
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
] as const
/** Normalise a kernel-round-tripped node: drop explicit null optionals. */
export function nodeFromKernel(n: DesignNode): DesignNode {
  // Transport records can also be shared authored snapshots. Normalize by
  // copy-on-write, never delete properties from the patch or an older snapshot.
  let result = n
  for (const key of NULLABLE_NODE_KEYS)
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
  if (hasOwnProperty(patch.fields, 'id') && patch.fields.id !== doc.id) {
    throw new Error('编辑操作不能改变文件标识')
  }
  const ids = Object.keys(patch.nodes)
  const replacesNodes = hasOwnProperty(patch.fields, 'nodes')
  if (replacesNodes) {
    const replacement = patch.fields.nodes
    if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) {
      throw new Error('无效的节点表补丁')
    }
  }
  const next = { ...doc, nodes: ids.length && !replacesNodes ? { ...doc.nodes } : doc.nodes }
  for (const [key, value] of Object.entries(patch.fields)) {
    if (key === 'id') continue
    if (key === 'nodes') {
      const replacement = value as Record<string, DesignNode>
      next.nodes = ids.length ? { ...replacement } : replacement
      continue
    }
    if (value === null) delete (next as unknown as Record<string, unknown>)[key]
    else setOwnProperty(next, key, value)
  }
  let count = ids.length && !replacesNodes ? documentNodeCount(doc.nodes) : 0
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index], node = patch.nodes[id]
    if (!replacesNodes) {
      const existed = Object.prototype.propertyIsEnumerable.call(doc.nodes, id)
      if (node) {
        if (!existed) count++
      } else if (existed) count--
    }
    if (node) setOwnProperty(next.nodes, id, nodeFromKernel(node))
    else delete next.nodes[id]
  }
  if (ids.length && !replacesNodes) rememberDocumentNodeCount(next.nodes, count)
  // Reserved root replacement is not produced by documentPatch, but legacy
  // callers may supply it. It has no bounded node-change proof.
  if (!replacesNodes) rememberTransition(doc, next, ids)
  return next
}
