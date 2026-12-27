import type { DesignDocument, DesignNode, Matrix } from './model'
import { documentNodeCount, rememberDocumentNodeCount } from './document-node-count'
import { NodeRoster } from './node-roster'

/** Only graphs traversed here can be shared as immutable. A shallow freeze
 * from a caller neither proves the children immutable nor validates a document. */
const immutable = new WeakSet<object>()
const unsupported = Symbol('unsupported publication value')

const SLICE_BUDGET_MS = 12
const SLICE_CHECK_MASK = 511

function assertSupportedObject(value: object) {
  const prototype = Object.getPrototypeOf(value)
  if ((prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) ||
      Object.getOwnPropertySymbols(value).length !== 0) throw unsupported
}

export function immutableDocument(value: object) {
  return immutable.has(value) && Object.isFrozen(value)
}

/** Copy caller-owned additions while preserving already privately frozen branches. */
export function captureImmutable<T>(value: T): T | undefined {
  const copies = new WeakMap<object, object>()
  function copy(input: unknown, depth: number): unknown {
    if (typeof input === 'function' || typeof input === 'symbol') throw unsupported
    if (!input || typeof input !== 'object' || immutable.has(input)) return input
    if (depth > 256) throw unsupported
    const existing = copies.get(input)
    if (existing) return existing
    if (Array.isArray(input)) {
      assertSupportedObject(input)
      const len = input.length
      if (Object.getOwnPropertyNames(input).length !== len + 1) throw unsupported
      const target = new Array(len)
      copies.set(input, target)
      for (let i = 0; i < len; i++) {
        const desc = Object.getOwnPropertyDescriptor(input, i)
        if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
        Object.defineProperty(target, i, {
          value: copy(desc.value, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      Object.freeze(target)
      immutable.add(target)
      return target
    }
    const target = Object.create(Object.getPrototypeOf(input))
    copies.set(input, target)
    assertSupportedObject(input)
    const keys = Object.getOwnPropertyNames(input)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const desc = Object.getOwnPropertyDescriptor(input, key)
      if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
      Object.defineProperty(target, key, {
        value: copy(desc.value, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    Object.freeze(target)
    immutable.add(target)
    return target
  }
  try { return copy(value, 0) as T }
  catch (error) { if (error !== unsupported) throw error }
}

/** Hot path for the common 6-number matrix: same validation/freeze/immutability
 * contract as captureImmutable, without descriptors machinery for 6 indices. */
function captureImmutableMatrix(input: Matrix): Matrix | undefined {
  if (immutable.has(input)) return input
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype ||
      Object.getOwnPropertySymbols(input).length !== 0 ||
      input.length !== 6 || Object.getOwnPropertyNames(input).length !== 7) return captureImmutable(input)
  const values: number[] = []
  for (let i = 0; i < 6; i++) {
    const desc = Object.getOwnPropertyDescriptor(input, i)
    if (!desc || !desc.enumerable || !('value' in desc) || typeof desc.value !== 'number') return captureImmutable(input)
    values.push(desc.value)
  }
  const copy: Matrix = [values[0], values[1], values[2], values[3], values[4], values[5]]
  Object.freeze(copy)
  immutable.add(copy)
  return copy
}

// A transform cannot insert, remove or reorder a key. Reuse the exact own-key
// order across this immutable lineage, without retaining any previous records.
const poseTableKeys = new WeakMap<DesignDocument['nodes'], readonly string[]>()

// A directory contains 64 pages of 128 rows. No predecessor document or
// overlay chain is retained. One writer copies only touched pages and
// directory branches. Export, structuredClone and generic property readers
// still get an ordinary enumerable, frozen node object in original key order.
type Row = DesignDocument['nodes'][string]
type Rows = DesignDocument['nodes']
type Page = (Row | undefined)[]
type Table = { roster: NodeRoster; chunks: Page[][]; key: object; plain?: Rows }
const tables = new WeakMap<DesignDocument, Table>()
const indexed = new WeakMap<Rows, Table>()
const recentTable = new WeakMap<DesignDocument, { ids: string[]; value: WeakRef<Table> }>()
const pageBits = 7, branchBits = 6
const pageSize = 1 << pageBits, branchSize = 1 << branchBits

function initialTable(doc: DesignDocument) {
  const known = tables.get(doc)
  if (known) return known
  const nodes = doc.nodes
  const existing = indexed.get(nodes)
  if (existing) { tables.set(doc,existing); return existing }
  const keys = poseTableKeys.get(nodes) ?? Object.keys(nodes)
  poseTableKeys.set(nodes, keys)
  if (keys.length < 512) return
  const table = denseTable(keys, id => nodes[id])
  table.key = nodes
  table.plain = nodes
  indexed.set(nodes,table)
  tables.set(doc,table)
  return table
}

function denseTable(keys: readonly string[], read: (id: string) => Row): Table {
  const chunks: Page[][] = [], ranks = new Map<string, number>()
  for (let rank=0; rank<keys.length; rank++) {
    const id = keys[rank]
    if (!(rank % (pageSize*branchSize))) chunks.push([])
    const branch = chunks[chunks.length-1]
    if (!(rank % pageSize)) branch.push([])
    branch[branch.length-1].push(read(id))
    ranks.set(id,rank)
  }
  Object.freeze(keys)
  return { roster: new NodeRoster(keys, ranks), chunks, key: {} }
}

function atRank(table: Table, rank: number) {
  // Only live ranks returned by the owning roster can reach this lookup.
  return table.chunks[rank >>> (pageBits+branchBits)][(rank >>> pageBits)&(branchSize-1)][rank&(pageSize-1)] as Row
}

/** Fast keyed reads never force a complete transport object. */
const missingRows: Rows = Object.freeze(Object.create(null))
export function projectedNode(doc: DesignDocument, id: string): Row {
  const table = tables.get(doc)
  if (!table) return doc.nodes[id]
  const rank = table.roster.get(id)
  return rank === undefined ? missingRows[id] : atRank(table,rank)
}
export function hasProjectedNode(doc: DesignDocument, id: string) {
  return tables.get(doc)?.roster.has(id) ?? Object.hasOwn(doc.nodes,id)
}
/** O(1) node count without materializing a paged table's plain view. */
export function projectedNodeCount(doc: DesignDocument): number {
  const table = tables.get(doc)
  return table ? table.roster.size : documentNodeCount(doc.nodes)
}
/** Exact keyed read without materializing a paged table's plain view. A key
 * outside the roster keeps the old inherited-property lookup semantics. */
export function lookupDocumentNode(doc: DesignDocument, id: string): DesignNode | undefined {
  const table = tables.get(doc)
  if (!table) return doc.nodes[id]
  const rank = table.roster.get(id)
  return rank === undefined ? doc.nodes[id] : atRank(table, rank)
}
/** Own enumerable node values without building a paged table's plain view. */
export function documentNodeValues(doc: Pick<DesignDocument, 'nodes'>): DesignNode[] {
  const table = tables.get(doc as DesignDocument)
  if (!table) return Object.values(doc.nodes)
  const values = new Array<DesignNode>(table.roster.size)
  let index = 0
  for (const branch of table.chunks)
    for (const page of branch)
      for (const row of page) if (row !== undefined) values[index++] = row
  return values
}
export function tableIdentity(doc: DesignDocument): object {
  const table = tables.get(doc)
  return table ? table.key : doc.nodes
}
export function hasSharedRoster(a:DesignDocument,b:DesignDocument) {
  const left=tables.get(a)
  return !!left && left.roster === tables.get(b)?.roster
}

const pageTokens = new WeakMap<Page,object>()

/** Private pages are never exposed as mutable arrays. A token denotes the
 * same rows and authored keys, even when a different branch was copied. */
export function projectionPages(value: unknown) {
  if (!value || typeof value !== 'object') return
  const doc = value as DesignDocument
  const table = tables.get(doc)
  if (!table) return
  return {
    doc,
    *pages() {
      let rank = 0
      for (const branch of table.chunks) for (const page of branch) {
        let token = pageTokens.get(page)
        if (!token) { token = {}; pageTokens.set(page,token) }
        const offset = rank
        yield { token, rows: () => {
          const result: Rows = Object.create(null)
          for (let i = 0; i < page.length; i++) {
            const row = page[i]
            if (row !== undefined) result[table.roster.keyAt(offset + i)] = row
          }
          return result
        } }
        rank += page.length
      }
    },
  }
}

/** Whether `doc` holds its nodes in a paged table, where replacing records
 * copies a page instead of the table. */
export function pagedDocument(doc: DesignDocument) { return tables.has(doc) }

/** A worker-validated large document can take its first structural edit
 * through the same record producer as subsequent transforms. */
export function indexPreparedRows(doc: DesignDocument) {
  if (immutableDocument(doc) && projectedNodeCount(doc) >= 512) initialTable(doc)
}

/** Test for an object node table without forcing a paged table's plain view. */
export function hasDocumentNodeTable(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (tables.has(value as DesignDocument)) return true
  const nodes = (value as { nodes?: unknown }).nodes
  return nodes !== null && typeof nodes === 'object' && !Array.isArray(nodes)
}

export function projectedIds(doc: DesignDocument): readonly string[] {
  return tables.get(doc)?.roster.keys ?? Object.keys(doc.nodes)
}

/** Compare shared directories directly when the bounded edit witness has
 * expired. No ancestor chain, object enumeration or transport copy needed. */
export function projectedChanges(a: DesignDocument, b: DesignDocument) {
  const left = tables.get(a), right = tables.get(b)
  if (!left || !right || left.roster !== right.roster) return
  const ids: string[] = []
  for (let i = 0; i < left.chunks.length; i++) {
    const chunk = left.chunks[i], next = right.chunks[i]
    if (chunk === next) continue
    for (let j = 0; j < chunk.length; j++) {
      if (chunk[j] === next[j]) continue
      const first = (i * branchSize + j) * pageSize
      for (let k = 0; k < chunk[j].length; k++)
        if (chunk[j][k] !== next[j][k]) ids.push(left.roster.keyAt(first+k))
    }
  }
  return ids
}

/** Maintain the wire order of known pose IDs without walking untouched rows. */
export function projectedOrder(doc: DesignDocument, ids: string[]) {
  if (ids.length < 2) return ids
  const ranks = tables.get(doc)?.roster
  if (ranks) return ids.filter(id => ranks.has(id)).sort((a,b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0))
  const selected = new Set(ids)
  return Object.keys(doc.nodes).filter(id => selected.has(id))
}

type ProjectionRoot = Omit<DesignDocument, 'nodes'> & { nodes: undefined }
export function projectionRoot(doc: DesignDocument): ProjectionRoot {
  const root = Object.create(null)
  for (const key of Object.keys(doc) as (keyof DesignDocument)[])
    root[key] = key === 'nodes' ? undefined : doc[key]
  return root
}

function replaceRows(source: Table, rows: readonly (readonly [string,Row])[], removed: readonly string[] = [], added: readonly string[] = []): Table {
  const roster = removed.length || added.length ? source.roster.resize(removed, added) : source.roster
  const chunks=source.chunks.slice()
  const write = (rank: number | undefined, node: Row | undefined) => {
    if (rank===undefined) throw Error('Missing projected row')
    const branch=rank >>> (pageBits+branchBits), page=(rank >>> pageBits)&(branchSize-1)
    if (chunks[branch] === source.chunks[branch]) chunks[branch] = source.chunks[branch]?.slice() ?? []
    if (chunks[branch][page] === source.chunks[branch]?.[page]) chunks[branch][page] = source.chunks[branch]?.[page]?.slice() ?? []
    chunks[branch][page][rank&(pageSize-1)]=node
  }
  for (const id of removed) write(source.roster.get(id), undefined)
  for (const [id, node] of rows) write(roster.get(id), node)
  const table = { roster, chunks, key: {} }
  if (roster.needsCompaction) return denseTable(roster.keys, id => atRank(table, roster.get(id) as number))
  return table
}

function plainRows(table: Table): Rows {
  if (table.plain) return table.plain
  const rows:Rows = Object.create(null)
  const keys=table.roster.keys
  let index = 0
  for (const branch of table.chunks) for (const page of branch)
    for (const row of page) if (row !== undefined) rows[keys[index++]] = row
  Object.setPrototypeOf(rows,Object.prototype)
  immutable.add(Object.freeze(rows))
  rememberDocumentNodeCount(rows,keys.length)
  poseTableKeys.set(rows,keys)
  indexed.set(rows,table)
  table.plain=rows
  return rows
}

function publishOverlayTable(base: DesignDocument | ProjectionRoot, table: Table): DesignDocument {
  const root = Object.create(null)
  for (const key of Object.keys(base) as (keyof DesignDocument)[]) {
    if (key === 'nodes') Object.defineProperty(root, key, { enumerable: true, get: () => plainRows(table) })
    else root[key] = base[key]
  }
  Object.setPrototypeOf(root, Object.prototype)
  tables.set(root, table)
  return root as DesignDocument
}

/** Transient read-only overlay over a paged document without materializing
 * `base.nodes` (O(K) page copies instead of O(N) `plainRows`). Falls back to a
 * prototype chain when `base` is unpaged or a patch introduces a new key. */
export function projectedOverlayDocument(
  base: DesignDocument,
  patches: Record<string, Partial<DesignNode>>,
): DesignDocument {
  const table = tables.get(base)
  if (table) {
    const rows: [string, Row][] = []
    let allPresent = true
    for (const [id, patch] of Object.entries(patches)) {
      const rank = table.roster.get(id)
      if (rank === undefined) { allPresent = false; break }
      rows.push([id, { ...atRank(table, rank), ...patch }])
    }
    if (allPresent) {
      return publishOverlayTable(base, rows.length ? replaceRows(table, rows) : table)
    }
  }
  const nodes = Object.create(null) as DesignDocument['nodes']
  for (const key of Object.keys(base.nodes)) nodes[key] = base.nodes[key]
  for (const [id, patch] of Object.entries(patches)) {
    const existing = Object.hasOwn(nodes, id) ? nodes[id] : undefined
    nodes[id] = { ...(existing as DesignNode), ...patch }
  }
  Object.setPrototypeOf(nodes, Object.prototype)
  return { ...base, nodes }
}

/** Update existing node rows without forcing `base.nodes` materialization when
 * `base` is paged. Preserves immutable publication when possible. */
export function patchProjectedRows(
  base: DesignDocument,
  updates: readonly (readonly [string, Row])[],
  rootOverride?: object,
): DesignDocument {
  const table = tables.get(base)
  if (table && updates.every(([id]) => table.roster.has(id))) {
    if (immutableDocument(base)) {
      const published = publishImmutableRows(base, rootOverride ?? base, updates)
      if (published) return published
    }
    const nextTable = updates.length ? replaceRows(table, updates) : table
    return publishOverlayTable((rootOverride ?? base) as DesignDocument, nextTable)
  }
  const nodes = { ...base.nodes }
  for (const [id, row] of updates) nodes[id] = row
  return { ...((rootOverride ?? base) as DesignDocument), nodes }
}

/** Construct a subset document from `base` without triggering `base.nodes`. */
export function createProjectedSubsetDocument(
  base: DesignDocument,
  overrides: Partial<DesignDocument> & { nodes: DesignDocument['nodes'] },
): DesignDocument {
  if (!tables.has(base)) return { ...base, ...overrides }
  const root = Object.assign(Object.create(null), projectionRoot(base), overrides)
  Object.setPrototypeOf(root, Object.prototype)
  return root as DesignDocument
}

function publishTable(base: DesignDocument | ProjectionRoot,table:Table) {
  // Read only the already certified data properties. Object spread of the
  // entire root here would eagerly flatten the preceding version.
  const root = Object.create(null)
  for (const key of Object.keys(base) as (keyof DesignDocument)[]) {
    if (key==='nodes') Object.defineProperty(root,key,{enumerable:true,get:()=>plainRows(table)})
    else root[key]=base[key]
  }
  Object.setPrototypeOf(root,Object.prototype)
  tables.set(root,table)
  immutable.add(Object.freeze(root))
  return root as DesignDocument
}

/** Aggregate shape only, for allocation regression tests and benchmarks. */
export function projectionShape(doc:DesignDocument, base:DesignDocument) {
  const a=tables.get(doc), b=tables.get(base)
  if(!a || !b || a.roster!==b.roster) return
  let copiedPages=0
  a.chunks.forEach((chunk,i)=>{
    if(chunk!==b.chunks[i]) chunk.forEach((page,j)=>{if(page!==b.chunks[i][j]) copiedPages++})
  })
  return {copiedPages,materialized:!!a.plain}
}

function pagedTransforms(before:DesignDocument, source:Table, transforms:readonly [string,Matrix][]) {
  const previous=recentTable.get(before), shared=previous?.value.deref()
  let reuse=!!shared && previous?.ids.length===transforms.length
  const changed:[string,Row][]=[]
  for(const [id,input] of transforms) {
    if(!hasProjectedNode(before,id)) return
    const transform=captureImmutableMatrix(input)
    if(!transform)return
    if(reuse && previous && shared) {
      const rank=shared.roster.get(id)
      const old=rank===undefined?undefined:atRank(shared,rank).transform
      reuse=previous.ids[changed.length]===id && Array.isArray(old) && Array.isArray(transform) &&
        old.length===6 && transform.length===6 && Object.keys(old).length===6 && Object.keys(transform).length===6 &&
        transform.every((v,i)=>Object.is(v,old[i]))
    }
    const row = Object.freeze({...projectedNode(before,id), transform})
    immutable.add(row)
    changed.push([id,row])
  }
  const table = reuse && shared ? shared : replaceRows(source,changed)
  if(changed.length<=4096) recentTable.set(before,{ids:changed.map(pair=>pair[0]),value:new WeakRef(table)})
  return publishTable(before,table)
}

function copyPoseTable(source: DesignDocument['nodes']) {
  let keys = poseTableKeys.get(source)
  if (!keys) {
    keys = Object.keys(source)
    poseTableKeys.set(source, keys)
    rememberDocumentNodeCount(source, keys.length)
  }
  // The null prototype makes even "__proto__" an ordinary own data key.
  // Restore the plain object shape of object spread before publishing.
  const copy: DesignDocument['nodes'] = Object.create(null)
  for (let i = 0; i < keys.length; i++) copy[keys[i]] = source[keys[i]]
  Object.setPrototypeOf(copy, Object.prototype)
  poseTableKeys.set(copy, keys)
  return copy
}

// A worker handoff and the editor can ask for the same pose independently.
// Share only an exact, immutable node table. Each caller still publishes
// its own document and transition proof. No matrix or snapshot is pinned.
const latestPose = new WeakMap<DesignDocument, {
  ids: string[]
  nodes: WeakRef<DesignDocument['nodes']>
}>()

export function captureImmutableTransforms(before: DesignDocument,
  transforms: readonly [string, Matrix][]): DesignDocument | undefined {
  if (!immutableDocument(before)) return
  const paged = initialTable(before)
  if (paged) return pagedTransforms(before, paged, transforms)
  const prior = latestPose.get(before), shared = prior?.nodes.deref()
  let reuse = !!shared && prior?.ids.length === transforms.length
  const prepared: [string, Matrix][] = []
  for (const [id, input] of transforms) {
    if (!Object.hasOwn(before.nodes, id)) return
    const transform = captureImmutableMatrix(input)
    if (!transform) return
    if (reuse && shared && prior) {
      const previous = shared[id]?.transform
      reuse = prior.ids[prepared.length] === id && Array.isArray(previous) && Array.isArray(transform) &&
        previous.length === 6 && transform.length === 6 && Object.keys(transform).length === 6 &&
        Object.keys(previous).length === 6 && transform.every((v, i) => Object.is(v, previous[i]))
    }
    prepared.push([id, transform])
  }
  let nodes = reuse ? shared : undefined
  if (!nodes) {
    nodes = copyPoseTable(before.nodes)
    for (const [id, transform] of prepared) {
      const node = Object.freeze({ ...before.nodes[id], transform })
      immutable.add(node)
      Object.defineProperty(nodes, id, { value: node, enumerable: true, writable: true, configurable: true })
    }
    Object.freeze(nodes)
    immutable.add(nodes)
    rememberDocumentNodeCount(nodes, documentNodeCount(before.nodes))
    if (prepared.length > 0 && prepared.length <= 4096)
      latestPose.set(before, { ids: prepared.map(pair => pair[0]), nodes: new WeakRef(nodes) })
  }
  const after = Object.freeze({ ...before, nodes })
  immutable.add(after)
  return after
}

/** Publish an immutable document that differs from `before` only in the root
 * properties of `root` (other than `nodes`) and in the rows `updates` names.
 * With membership changes the producer also supplies the exact insertion
 * order. Replacing a record alone never moves it to the end. */
export function publishImmutableRows(
  before: DesignDocument,
  root: object,
  updates: readonly (readonly [string, Row])[],
  membership?: { removed: readonly string[]; added: readonly string[] },
): DesignDocument | undefined {
  if (!immutableDocument(before) || !root || typeof root !== 'object') return
  const source = initialTable(before)
  if (!source) return
  if (membership) {
    const changed = new Set(updates.map(([id]) => id))
    const { removed, added } = membership
    if (changed.size !== updates.length ||
        new Set(removed).size !== removed.length || new Set(added).size !== added.length ||
        removed.some(id => !source.roster.has(id) || changed.has(id)) ||
        added.some(id => source.roster.has(id) || !changed.has(id) || id === '__proto__' ||
          String(Number(id) >>> 0) === id && id !== '4294967295') ||
        updates.filter(([id]) => !source.roster.has(id)).length !== added.length) return
  } else if (updates.some(([id]) => !source.roster.has(id))) return
  try {
  assertSupportedObject(root)
  const rootCopy: Record<string, unknown> = {}
  const rootKeys = Object.getOwnPropertyNames(root)
  for (let i = 0; i < rootKeys.length; i++) {
    const key = rootKeys[i]
    if (key === 'nodes') continue
    const desc = Object.getOwnPropertyDescriptor(root, key)
    if (!desc || !desc.enumerable || !('value' in desc)) return
    const prevVal = (before as unknown as Record<string, unknown>)[key]
    const nextVal = Object.is(prevVal, desc.value) ? prevVal : captureImmutable(desc.value)
    if (nextVal === undefined && desc.value !== undefined) return
    Object.defineProperty(rootCopy, key, {
      value: nextVal,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  const rows: [string, Row][] = []
  for (let i = 0; i < updates.length; i++) {
    const row = captureImmutable<Row>(updates[i][1])
    if (!row) return
    rows.push([updates[i][0], row])
  }
  rootCopy.nodes = undefined
  return publishTable(rootCopy as ProjectionRoot, rows.length || membership
    ? replaceRows(source, rows, membership?.removed, membership?.added) : source)
  } catch (error) {
    if (error === unsupported) return
    throw error
  }
}

/** Freeze only changed node records and altered root properties over an already
 * immutable base document, avoiding O(N) Object.defineProperty scans over
 * untouched nodes on scoped edits. */
export function captureImmutableTransition(
  before: DesignDocument,
  after: DesignDocument,
  changedIds: readonly string[],
): DesignDocument | undefined {
  if (!immutableDocument(before)) return
  try {
    assertSupportedObject(after)
    assertSupportedObject(after.nodes)
  } catch (error) {
    if (error === unsupported) return
    throw error
  }
  const rootCopy: Record<string, unknown> = {}
  const afterKeys = Object.getOwnPropertyNames(after)
  for (let i = 0; i < afterKeys.length; i++) {
    const key = afterKeys[i]
    if (key === 'nodes') continue
    const desc = Object.getOwnPropertyDescriptor(after, key)
    if (!desc || !desc.enumerable || !('value' in desc)) return
    const prevVal = (before as unknown as Record<string, unknown>)[key]
    const nextVal = Object.is(prevVal, desc.value) ? prevVal : captureImmutable(desc.value)
    if (nextVal === undefined && desc.value !== undefined) return
    Object.defineProperty(rootCopy, key, {
      value: nextVal,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  const source = initialTable(before)
  if (source && changedIds.every(id => source.roster.has(id) && Object.hasOwn(after.nodes,id))) {
    if (source.roster.size !== Object.keys(after.nodes).length) return
    const updates: [string, Row][] = []
    for (const id of changedIds) {
      const desc = Object.getOwnPropertyDescriptor(after.nodes,id)
      if (!desc?.enumerable || !('value' in desc)) return
      if (desc.value === projectedNode(before,id)) continue
      const row = captureImmutable<Row>(desc.value)
      if (!row) return
      updates.push([id,row])
    }
    rootCopy.nodes = undefined
    return publishTable(rootCopy as ProjectionRoot, updates.length ? replaceRows(source,updates) : source)
  }
  let nodes: DesignDocument['nodes']
  if (after.nodes === before.nodes || changedIds.length === 0) {
    if (after.nodes !== before.nodes && documentNodeCount(after.nodes) !== documentNodeCount(before.nodes)) return
    nodes = before.nodes
  } else {
    const table = { ...before.nodes }
    let count = documentNodeCount(before.nodes)
    for (let i = 0; i < changedIds.length; i++) {
      const id = changedIds[i]
      if (!Object.hasOwn(after.nodes, id)) {
        if (Object.prototype.propertyIsEnumerable.call(table, id)) count--
        delete table[id]
      } else if (after.nodes[id] !== before.nodes[id]) {
        const frozenNode = captureImmutable(after.nodes[id])
        if (!frozenNode) return
        if (!Object.prototype.propertyIsEnumerable.call(table, id)) count++
        Object.defineProperty(table, id, {
          value: frozenNode,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
    }
    if (count !== documentNodeCount(after.nodes)) return
    Object.freeze(table)
    immutable.add(table)
    rememberDocumentNodeCount(table, count)
    nodes = table
  }
  Object.defineProperty(rootCopy, 'nodes', {
    value: nodes,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  const frozenDoc = Object.freeze(rootCopy) as unknown as DesignDocument
  immutable.add(frozenDoc)
  return frozenDoc
}

function prepareFreeze(value: object, sliceBudgetMs = SLICE_BUDGET_MS) {
  const pending = [value], ordered: object[] = [], seen = new WeakSet<object>()
  const bounded = Number.isFinite(sliceBudgetMs)
  let scan = true
  return (): boolean => {
    const deadline = bounded ? performance.now() + sliceBudgetMs : Infinity
    let ticks = 0
    for (;;) {
      if (scan) {
        const next = pending.pop()
        if (!next) { scan = false; continue }
        if (immutable.has(next) || seen.has(next)) continue
        seen.add(next)
        ordered.push(next)
        assertSupportedObject(next)
        if (Array.isArray(next)) {
          const len = next.length
          if (Object.getOwnPropertyNames(next).length !== len + 1) throw unsupported
          for (let i = 0; i < len; i++) {
            const desc = Object.getOwnPropertyDescriptor(next, i)
            if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
            const child = desc.value
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        } else {
          const keys = Object.getOwnPropertyNames(next)
          for (let i = 0; i < keys.length; i++) {
            const desc = Object.getOwnPropertyDescriptor(next, keys[i])
            if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
            const child = desc.value
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        }
      } else {
        const next = ordered.pop()
        if (!next) return true
        Object.freeze(next)
        immutable.add(next)
      }
      if (bounded && (++ticks & SLICE_CHECK_MASK) === 0 && performance.now() >= deadline) return false
    }
  }
}

export function freezeOwnedDocument(value: object) {
  try {
    const step = prepareFreeze(value, Infinity)
    while (!step()) { /* synchronous private ownership transfer */ }
    return true
  } catch (error) { if (error === unsupported) return false; throw error }
}

function prepareTrustedJsonFreeze(value: object, sliceBudgetMs = SLICE_BUDGET_MS) {
  const pending = [value], ordered: object[] = [], seen = new WeakSet<object>()
  const bounded = Number.isFinite(sliceBudgetMs)
  let scan = true
  return (): boolean => {
    const deadline = bounded ? performance.now() + sliceBudgetMs : Infinity
    let ticks = 0
    for (;;) {
      if (scan) {
        const next = pending.pop()
        if (!next) { scan = false; continue }
        if (immutable.has(next) || seen.has(next)) continue
        seen.add(next)
        ordered.push(next)
        const prototype = Object.getPrototypeOf(next)
        if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) throw unsupported
        if (Array.isArray(next)) {
          const len = next.length
          for (let i = 0; i < len; i++) {
            const child = next[i]
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        } else {
          for (const key in next) {
            if (!Object.hasOwn(next, key)) continue
            const child = (next as Record<string, unknown>)[key]
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        }
      } else {
        const next = ordered.pop()
        if (!next) return true
        Object.freeze(next)
        immutable.add(next)
      }
      if (bounded && (++ticks & SLICE_CHECK_MASK) === 0 && performance.now() >= deadline) return false
    }
  }
}

async function runFreezeTasks(step: () => boolean, current: () => boolean) {
  if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
  if (step()) return true
  const channel = typeof MessageChannel === 'function' ? new MessageChannel() : undefined
  try {
    for (;;) {
      await new Promise<void>(resolve => {
        if (channel) {
          channel.port1.onmessage = () => {
            channel.port1.onmessage = null
            resolve()
          }
          channel.port2.postMessage(null)
        } else {
          setTimeout(resolve, 0)
        }
      })
      if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
      if (step()) return true
    }
  } finally {
    if (channel) {
      channel.port1.onmessage = null
      channel.port1.close()
      channel.port2.close()
    }
  }
}

export async function freezeOwnedDocumentInTasks(value: object, current: () => boolean) {
  try {
    return await runFreezeTasks(prepareFreeze(value, SLICE_BUDGET_MS), current)
  } catch (error) { if (error === unsupported) return false; throw error }
}

/** Fast-path deep freeze for documents freshly structured-cloned from an owned
 * preparation/import worker, avoiding millions of descriptor allocations. */
export async function freezeTrustedJsonDocumentInTasks(value: object, current: () => boolean) {
  try {
    // An imported block is one of many messages sharing the UI queue with
    // file progress, the first camera and input. Leave room for those tasks
    // even on displays with an 8 ms frame interval.
    return await runFreezeTasks(prepareTrustedJsonFreeze(value, 3), current)
  } catch (error) { if (error === unsupported) return false; throw error }
}

/** Only immutable tables may carry this key-order proof. A pose already
 * shares its key list. A newly published scalar edit must prove the order
 * once before the history can rebuild a table from the next projection. */
export function sameHistoryTableOrder(a: DesignDocument['nodes'], b: DesignDocument['nodes']) {
  if (a === b) return true
  if (!immutable.has(a) || !immutable.has(b)) return false
  const keys = poseTableKeys.get(a) ?? Object.keys(a)
  if (keys === poseTableKeys.get(b)) return true
  let index = 0
  for (const key in b) if (Object.hasOwn(b, key) && keys[index++] !== key) return false
  if (index !== keys.length) return false
  poseTableKeys.set(a, keys)
  poseTableKeys.set(b, keys)
  return true
}

/** Restore exact authored rows, including optional nulls and unknown fields.
 * The caller owns a complete inverse for an unchanged table layout. */
export function restoreHistoryRows(base: DesignDocument, rows: ReadonlyMap<string, Row>, root: ProjectionRoot) {
  if (!immutable.has(base)) throw Error('Invalid history projection base')
  const source = initialTable(base)
  if (source) {
    const captured = captureImmutable(root)
    if (!captured || !Object.hasOwn(captured,'nodes')) throw Error('Invalid history projection')
    for (const [id,row] of rows)
      if (!source.roster.has(id) || !immutable.has(row) || row.id !== id) throw Error('Invalid history projection row')
    return publishTable(captured, replaceRows(source,[...rows]))
  }
  const nodes = copyPoseTable(base.nodes)
  for (const [id, row] of rows) {
    if (!Object.hasOwn(nodes, id) || !immutable.has(row) || row.id !== id) throw Error('Invalid history projection row')
    nodes[id] = row
  }
  immutable.add(Object.freeze(nodes))
  const restored = { ...root, nodes }
  if (!freezeOwnedDocument(restored)) throw Error('Invalid history projection')
  return restored
}
