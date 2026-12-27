/**
 * Fine-grained op sync: compiles a TS document edit (before/after states of
 * the editor draft, which stays the projection source) into a kernel op batch
 * that is applied through the binary sync protocol instead of replacing the
 * whole kernel document.
 *
 * The kernel op vocabulary (ops.rs) covers node scalars (name/visible/opacity/
 * transform/resize), facet-mediated fields (clip/mask/blend), structural
 * insert/remove/reorder, and a bounded content replacement. Structural ops are
 * expressed against an augmented projection in which pages and the page list
 * itself are store nodes, so root-level layer operations have real parents.
 * Fills, strokes, effects, text, network and other fields that scalar ops
 * cannot name use `updateNodeContent` when the node id, child order and parent
 * stay put. That op rejects identity or child-list changes and does not rewrite
 * any parent. Remove+insert remains the structural pair for nodes that actually
 * move.
 *
 * Document/page metadata and edits this vocabulary cannot express require an
 * atomic full projection replacement. A no-op anchor cannot represent them:
 * it would advance undo depth while leaving imported font/page/color data stale.
 */
import type { Op } from './graph'
import { documentPatch, equalValue, MAX_TRANSITION_IDS, peekChangedNodes } from '../document-patch'
import { hasProjectedNode, immutableDocument, projectedIds, projectedNode, projectedOrder, projectionRoot, hasSharedRoster } from '../immutable-document'
import { localEditProof } from '../local-edit-proof'
import { snapshotParent } from '../page-edit-scope'
import { poseDocumentSource } from '../pose-document'
import type { DesignDocument, DesignNode } from '../model'

/** Synthetic parent of the per-page pseudo nodes; never a real node id. */
export const PAGES_ROOT_ID = '\u0000forma-pages'

/** Kinds whose kernel facet set includes clip (mirror of facet.rs). */
const CLIP_FACET_KINDS = new Set([
  'frame', 'section', 'group', 'text',
  'rectangle', 'rect', 'ellipse', 'polygon', 'star', 'line', 'path', 'vector',
  'instance', 'boolean',
])
/** Kinds whose kernel facet set includes mask (mirror of facet.rs). */
const MASK_FACET_KINDS = new Set([
  'rectangle', 'rect', 'ellipse', 'polygon', 'star', 'line', 'path', 'vector',
])

function pseudoNode(id: string, name: string, children: string[]): DesignNode {
  return {
    id,
    name,
    kind: 'page' as DesignNode['kind'],
    transform: [1, 0, 0, 1, 0, 0],
    width: 0,
    height: 0,
    children,
    visible: true,
    locked: false,
    opacity: 1,
    blend: 'normal',
    fills: [],
    strokes: [],
    effects: [],
    radii: [0, 0, 0, 0],
    smoothing: 0,
    clip: false,
    mask: false,
    points: 0,
    innerRadius: 0,
    text: '',
    fontSize: 28,
  }
}

/** Augmented node space: real nodes + page pseudo nodes + the pages root. */
type Augmented = {
  entries: Map<string, DesignNode>
  parentOf: Map<string, string>
}

/** What compile() reads of an augmented space: the entries in page-then-key
 * order and the parent that claims a child. The full space is a pair of Maps;
 * scopeStructure() presents the same reads over the ids a diff reaches. */
type Walked = {
  entries: {
    keys(): IterableIterator<string>
    has(id: string): boolean
    get(id: string): DesignNode | undefined
    [Symbol.iterator](): IterableIterator<[string, DesignNode]>
  }
  parentOf: { get(id: string): string | undefined }
}

function augment(document: DesignDocument): Augmented {
  const entries = new Map<string, DesignNode>()
  const parentOf = new Map<string, string>()
  entries.set(PAGES_ROOT_ID, pseudoNode(PAGES_ROOT_ID, PAGES_ROOT_ID, document.pages.map((p) => p.id)))
  for (const page of document.pages) {
    entries.set(page.id, pseudoNode(page.id, page.name, [...page.children]))
    parentOf.set(page.id, PAGES_ROOT_ID)
    for (const child of page.children) if (!parentOf.has(child)) parentOf.set(child, page.id)
  }
  for (const id of projectedIds(document)) {
    const node = projectedNode(document, id)
    entries.set(id, node)
    const children = node.children
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (!parentOf.has(child)) parentOf.set(child, id)
    }
  }
  return { entries, parentOf }
}

const immutableNodeEntryJson = new WeakMap<DesignNode, string>()
function cachedAugmentedNodesPayload(document: DesignDocument): string | undefined {
  const ids = projectedIds(document)
  if (ids.length < 64) return
  if (hasProjectedNode(document, PAGES_ROOT_ID) || document.pages.some(page => hasProjectedNode(document, page.id))) return
  const chunks: string[] = []
  let group: string[] = []
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    const node = projectedNode(document, id)
    if (!node || typeof node !== 'object') return
    let entry: string | undefined
    const canCache = id === node.id && immutableDocument(node)
    if (canCache) entry = immutableNodeEntryJson.get(node)
    if (entry === undefined) {
      entry = `${JSON.stringify(id)}:${JSON.stringify(node)}`
      if (canCache) immutableNodeEntryJson.set(node, entry)
    }
    group.push(entry)
    if (group.length === 256) {
      chunks.push(group.join(','))
      group = []
    }
  }
  if (group.length) chunks.push(group.join(','))
  chunks.push(pageProjectionEntries(document))
  return chunks.join(',')
}
function spliceEmptyNodesShell(shell: string, payload: string): string | undefined {
  if (!shell.startsWith('{')) return
  let index = 1
  while (index < shell.length) {
    while (shell[index] === ' ' || shell[index] === '\n') index++
    if (shell[index] === '}' || shell[index] !== '"') return
    const keyEnd = skipJsonValue(shell, index)
    if (keyEnd < 0) return
    const key = shell.slice(index, keyEnd)
    index = keyEnd
    if (shell[index] !== ':') return
    index++
    if (key === '"nodes"') {
      if (shell[index] !== '{' || shell[index + 1] !== '}') return
      return shell.slice(0, index + 1) + payload + shell.slice(index + 1)
    }
    const next = skipJsonValue(shell, index)
    if (next < 0) return
    index = next
    if (shell[index] === ',') index++
  }
}

/** Page pseudo-nodes appended to an already-stringified document. The certified
 * wire is copied once; node records are not walked again. */
function pageProjectionEntries(document: DesignDocument): string {
  const parts = document.pages.map(page =>
    `${JSON.stringify(page.id)}:${JSON.stringify(pseudoNode(page.id, page.name, [...page.children]))}`)
  parts.push(`${JSON.stringify(PAGES_ROOT_ID)}:${JSON.stringify(pseudoNode(PAGES_ROOT_ID, PAGES_ROOT_ID, document.pages.map(page => page.id)))}`)
  return parts.join(',')
}
function skipJsonValue(json: string, index: number): number {
  const start = json[index]
  if (start === '"') {
    for (let i = index + 1; i < json.length; i++) {
      if (json[i] === '\\') { i++; continue }
      if (json[i] === '"') return i + 1
    }
    return -1
  }
  if (start === '{' || start === '[') {
    const close = start === '{' ? '}' : ']'
    let depth = 0
    for (let i = index; i < json.length; i++) {
      const char = json[i]
      if (char === '"') {
        i++
        while (i < json.length) {
          if (json[i] === '\\') { i++; continue }
          if (json[i] === '"') break
          i++
        }
        continue
      }
      if (char === start) depth++
      else if (char === close && --depth === 0) return i + 1
    }
    return -1
  }
  let i = index
  while (i < json.length && json[i] !== ',' && json[i] !== '}' && json[i] !== ']') i++
  return i
}
/** Insert at the opening of the nodes object to leave its records unread.
 * A duplicate page id needs the old last-key precedence. */
function spliceAugmentedNodes(json: string, document: DesignDocument): string | undefined {
  if (!json.startsWith('{')) return
  let index = 1
  while (index < json.length) {
    while (json[index] === ' ' || json[index] === '\n') index++
    if (json[index] === '}') return
    if (json[index] !== '"') return
    const keyEnd = skipJsonValue(json, index)
    if (keyEnd < 0) return
    const key = json.slice(index, keyEnd)
    index = keyEnd
    if (json[index] !== ':') return
    index++
    if (key === '"nodes"') {
      if (json[index] !== '{') return
      const entries = pageProjectionEntries(document)
      if (!hasProjectedNode(document, PAGES_ROOT_ID) &&
          document.pages.every(page => !hasProjectedNode(document, page.id))) {
        const start = index + 1
        let first = start
        while (json[first] === ' ' || json[first] === '\n' || json[first] === '\r' || json[first] === '\t') first++
        if (json[first] === '}') return json.slice(0, start) + entries + json.slice(start)
        if (json[first] === '"') return json.slice(0, start) + entries + ',' + json.slice(start)
        return
      }
      const close = skipJsonValue(json, index)
      if (close < 0 || json[close - 1] !== '}') return
      const empty = json.slice(index + 1, close - 1).trim() === ''
      return json.slice(0, close - 1) + (empty ? '' : ',') + entries + json.slice(close - 1)
    }
    const next = skipJsonValue(json, index)
    if (next < 0) return
    index = next
    if (json[index] === ',') index++
  }
}
/** Open payload for the editing graph: the document plus the sync projection.
 * `certifiedJson` is the exact post-layout document string. Camera updates do
 * not call this; a settled open reuses that string instead of walking nodes. */
export function augmentedDocumentJson(document: DesignDocument, certifiedJson?: string): string {
  if (certifiedJson) {
    const spliced = spliceAugmentedNodes(certifiedJson, document)
    if (spliced) return spliced
  }
  const cachedPayload = cachedAugmentedNodesPayload(document)
  if (cachedPayload !== undefined) {
    const shell = JSON.stringify({ ...projectionRoot(document), nodes: {} })
    const spliced = spliceEmptyNodesShell(shell, cachedPayload)
    if (spliced) return spliced
  }
  const nodes: Record<string, unknown> = {}
  for (const id of projectedIds(document)) {
    Object.defineProperty(nodes, id, {
      value: projectedNode(document, id), enumerable: true, writable: true, configurable: true,
    })
  }
  for (const page of document.pages)
    nodes[page.id] = pseudoNode(page.id, page.name, [...page.children])
  nodes[PAGES_ROOT_ID] = pseudoNode(PAGES_ROOT_ID, PAGES_ROOT_ID, document.pages.map((p) => p.id))
  return JSON.stringify({ ...projectionRoot(document), nodes })
}

/** Structural mirror of ops.rs apply for insert/remove/reorder, used to
 * compute insert indices against the exact mid-batch store state and to
 * verify the batch reproduces the after-structure before it is applied. */
class StructureSim {
  private readonly children = new Map<string, string[]>()
  private readonly parentOf = new Map<string, string>()
  constructor(entries: Map<string, DesignNode>) {
    for (const [id, node] of entries) {
      const copy = [...node.children]
      this.children.set(id, copy)
      for (const child of copy) this.parentOf.set(child, id)
    }
  }
  has(id: string) {
    return this.children.has(id)
  }
  list(id: string): string[] {
    return this.children.get(id) ?? []
  }
  snapshot(): [string, string[]][] {
    return [...this.children.entries()]
  }
  insert(parent: string, index: number, node: DesignNode): number {
    if (this.children.has(node.id)) throw new Error(`op-sync: node ${node.id} already present`)
    const target = this.children.get(parent)
    if (!target) throw new Error(`op-sync: insert parent ${parent} missing`)
    const copy = [...node.children]
    this.children.set(node.id, copy)
    for (const child of copy) this.parentOf.set(child, node.id)
    const at = Math.min(index, target.length)
    target.splice(at, 0, node.id)
    this.parentOf.set(node.id, parent)
    return at
  }
  remove(id: string) {
    const ownChildren = this.children.get(id)
    if (!ownChildren) throw new Error(`op-sync: removed node ${id} missing`)
    this.children.delete(id)
    for (const child of ownChildren) {
      if (this.parentOf.get(child) === id) this.parentOf.delete(child)
    }
    const parent = this.parentOf.get(id)
    if (parent !== undefined) {
      this.parentOf.delete(id)
      const list = this.children.get(parent)
      if (list) {
        const at = list.indexOf(id)
        if (at >= 0) list.splice(at, 1)
      }
    }
  }
  reorder(parent: string, from: number, to: number) {
    const list = this.children.get(parent)
    if (!list || from >= list.length) return
    const [moved] = list.splice(from, 1)
    list.splice(Math.min(to, list.length), 0, moved)
  }
}

/** The store simulation compile() drives. */
type Sim = {
  has(id: string): boolean
  list(id: string): string[]
  snapshot(): [string, string[]][]
  insert(parent: string, index: number, node: DesignNode): number
  remove(id: string): void
  reorder(parent: string, from: number, to: number): void
}

/** StructureSim over a space no child of which is listed twice, so the parent
 * a removal splices out of is the one the space already names. A list is
 * copied when an op first changes it and read in place until then; every
 * entry whose list an op changed is added to `touched`. snapshot() visits the
 * entries `ranked` names, in the space's order, then the inserted ones. */
class ScopedSim implements Sim {
  private readonly from: Augmented
  private readonly touched: Set<string>
  private readonly ranked: () => string[]
  private readonly lists = new Map<string, string[]>()
  private readonly parents = new Map<string, string | undefined>()
  private readonly gone = new Set<string>()
  private readonly inserted: string[] = []
  constructor(from: Augmented, touched: Set<string>, ranked: () => string[]) {
    this.from = from
    this.touched = touched
    this.ranked = ranked
  }
  private parentOf(id: string) {
    return this.parents.has(id) ? this.parents.get(id) : this.from.parentOf.get(id)
  }
  has(id: string) {
    return this.lists.has(id) || (!this.gone.has(id) && this.from.entries.has(id))
  }
  /** The mutable list of a present entry; undefined when it is not present. */
  private own(id: string): string[] | undefined {
    if (!this.has(id)) return
    const known = this.lists.get(id)
    if (known) return known
    const node = this.from.entries.get(id)
    if (!node) return
    this.touched.add(id)
    const copy = [...node.children]
    this.lists.set(id, copy)
    return copy
  }
  list(id: string): string[] {
    const known = this.lists.get(id)
    if (known) return known
    const node = this.gone.has(id) ? undefined : this.from.entries.get(id)
    return node ? node.children : []
  }
  snapshot(): [string, string[]][] {
    const late = new Set(this.inserted)
    const out: [string, string[]][] = []
    for (const id of this.ranked()) if (!late.has(id) && this.has(id)) out.push([id, this.list(id)])
    for (const id of this.inserted) out.push([id, this.list(id)])
    return out
  }
  insert(parent: string, index: number, node: DesignNode): number {
    if (this.has(node.id)) throw new Error(`op-sync: node ${node.id} already present`)
    const target = this.own(parent)
    if (!target) throw new Error(`op-sync: insert parent ${parent} missing`)
    const copy = [...node.children]
    this.lists.set(node.id, copy)
    this.inserted.push(node.id)
    for (const child of copy) this.parents.set(child, node.id)
    const at = Math.min(index, target.length)
    target.splice(at, 0, node.id)
    this.parents.set(node.id, parent)
    return at
  }
  remove(id: string) {
    if (!this.has(id)) throw new Error(`op-sync: removed node ${id} missing`)
    const ownChildren = this.list(id)
    this.gone.add(id)
    this.lists.delete(id)
    for (const child of ownChildren)
      if (this.parentOf(child) === id) this.parents.set(child, undefined)
    const parent = this.parentOf(id)
    if (parent !== undefined) {
      const list = this.own(parent)
      if (list) {
        const at = list.indexOf(id)
        if (at >= 0) list.splice(at, 1)
      }
    }
  }
  reorder(parent: string, from: number, to: number) {
    const list = this.own(parent)
    if (!list || from >= list.length) return
    const [moved] = list.splice(from, 1)
    list.splice(Math.min(to, list.length), 0, moved)
  }
}

/** Position maintaining final relative order against a subsequence list. */
function insertIndexRanked(current: readonly string[], finalRanks: ReadonlyMap<string, number>, id: string): number {
  const targetRank = finalRanks.get(id) ?? -1
  let index = 0
  for (let i = 0; i < current.length; i++) {
    const rank = finalRanks.get(current[i])
    if (rank !== undefined && rank < targetRank) index++
  }
  return index
}

/** Children lists at least this long count the entries ops take instead of
 * splicing; a shorter list keeps the splice scan, which already costs less. */
const COUNTED_REORDER_CHILDREN = 512
/** Sources counted one by one before a Fenwick tree is built. */
const COUNTED_REORDER_SOURCES = 8
/** Entries the sources may be scanned for, as a multiple of the list, before
 * the list is indexed by id: a few long scans cost less than an index, and
 * more of them cost more. */
const SCANNED_REORDER_ENTRIES = 4

/** Decompose a same-set children permutation into reorder ops; null when the
 * sets differ (insert/remove splices or a replace pair handle those).
 *
 * A settled position is never disturbed again: each later op takes an entry
 * from index >= k and inserts it at k. The unsettled suffix therefore only
 * loses entries and keeps the `current` order, so the source of `final[k]` is
 * its rank among the still-unsettled entries. The scan below finds that rank
 * with `indexOf` and then splices the list twice per op, which is what makes
 * a scattered or reversed list O(k^2). A long list never splices: it counts
 * the entries ops took and only indexes the ids once looking for them by
 * scanning has cost as much, so a single move costs what the scan costs and
 * a scattered list is O(k log k), with the same op sequence. */
function reorderOps(parent: string, current: readonly string[], final: readonly string[]): Op[] | null {
  const n = current.length
  if (n < COUNTED_REORDER_CHILDREN) return scanReorderOps(parent, current, final)
  if (n !== final.length) return null
  let k = 0
  while (k < n && current[k] === final[k]) k++
  if (k === n) return []
  const ops: Op[] = [], moved: number[] = []
  // `head` is the first unsettled entry and `next` the first entry an op took
  // at or after it, so a run of entries that settle in place is one tight
  // comparison each. `gone` marks the taken entries and `taken` counts them
  // below any index.
  const gone = new Uint8Array(n)
  let taken: Int32Array | undefined
  let head = k, next = n, top = 1
  while (top * 2 <= n) top *= 2
  // Ids are unique, so a scan from `head` finds a source's only position and
  // skips nothing: a position ops already took is a repeated id. The index
  // replaces the scan once its walk is longer than an index costs to build;
  // it also proves the ids unique.
  let origin: Map<string, number> | undefined, scanned = 0
  // The first entry an op took at or after `from`, or `n`.
  const firstTaken = (from: number): number => {
    if (!taken) {
      let best = n
      for (let s = 0; s < moved.length; s++) if (moved[s] >= from && moved[s] < best) best = moved[s]
      return best
    }
    let at = 0, want = 1
    for (let p = from; p > 0; p -= p & -p) want += taken[p]
    for (let bit = top; bit > 0; bit >>= 1) {
      const p = at + bit
      if (p <= n && taken[p] < want) { at = p; want -= taken[at] }
    }
    return at
  }
  while (k < n) {
    while (k < n && head < next && current[head] === final[k]) { head++; k++ }
    if (k === n) break
    if (head === next) { next = firstTaken(++head); continue }
    const x = final[k]
    let i: number
    if (origin) i = origin.get(x) ?? -1
    else {
      i = current.indexOf(x, head)
      if (i >= 0 && (scanned += i - head) > n * SCANNED_REORDER_ENTRIES) {
        origin = new Map<string, number>()
        for (let s = 0; s < n; s++) origin.set(current[s], s)
        if (origin.size !== n) return null
      }
    }
    // A settled entry never reappears, so an id behind `head`, gone or
    // unknown is a mismatch.
    if (i < 0 || i < head || gone[i]) return null
    // Between `head` and `i`, only the entries earlier ops took are settled.
    let rank = i - head
    if (taken) {
      for (let p = i; p > 0; p -= p & -p) rank -= taken[p]
      for (let p = head; p > 0; p -= p & -p) rank += taken[p]
    } else for (let s = 0; s < moved.length; s++) if (moved[s] >= head && moved[s] < i) rank--
    ops.push({ type: 'reorderChild', parent, from: k + rank, to: k })
    gone[i] = 1
    if (taken) for (let p = i + 1; p <= n; p += p & -p) taken[p]++
    else if (moved.push(i) === COUNTED_REORDER_SOURCES) {
      taken = new Int32Array(n + 1)
      for (let s = 0; s < moved.length; s++) taken[moved[s] + 1] = 1
      for (let p = 1; p <= n; p++) { const up = p + (p & -p); if (up <= n) taken[up] += taken[p] }
    }
    if (i < next) next = i
    k++
  }
  // Without an index the ids are proved unique the way the scan proves them.
  if (!origin && new Set(current).size !== n) return null
  return ops
}

/** The splice-based decomposition for short lists, and the reference the
 * counting above is held to. */
function scanReorderOps(parent: string, current: readonly string[], final: readonly string[]): Op[] | null {
  if (current.length !== final.length || new Set(current).size !== current.length) return null
  const list = [...current]
  const ops: Op[] = []
  for (let k = 0; k < final.length; k++) {
    if (list[k] === final[k]) continue
    const from = list.indexOf(final[k], k)
    if (from < 0) return null
    const [moved] = list.splice(from, 1)
    list.splice(k, 0, moved)
    ops.push({ type: 'reorderChild', parent, from, to: k })
  }
  return ops
}

function finiteTransform6(matrix: readonly number[]): boolean {
  if (!matrix || matrix.length !== 6) return false
  for (let i = 0; i < 6; i++) {
    if (!Object.hasOwn(matrix, i) || typeof matrix[i] !== 'number' || !Number.isFinite(matrix[i])) return false
  }
  return true
}

/** Node diffs expressible as scalar/facet ops; null when a pair is needed. */
function scalarOps(id: string, before: DesignNode, after: DesignNode): Op[] | null {
  const ops: Op[] = []
  let resize = false
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'id') continue
    if (key === 'children') {
      if (!equalValue(before.children, after.children)) return null
      continue
    }
    const differs = !equalValue(
      (before as unknown as Record<string, unknown>)[key],
      (after as unknown as Record<string, unknown>)[key],
    )
    if (!differs) continue
    if (key === 'name') ops.push({ type: 'setName', id, name: after.name })
    else if (key === 'visible') ops.push({ type: 'setVisible', id, visible: after.visible })
    else if (key === 'opacity') {
      if (typeof after.opacity !== 'number' || !Number.isFinite(after.opacity)) return null
      ops.push({ type: 'setOpacity', id, opacity: after.opacity })
    } else if (key === 'transform') {
      if (!finiteTransform6(after.transform)) return null
      ops.push({ type: 'setTransform', id, matrix: [...after.transform] })
    } else if (key === 'width' || key === 'height') {
      // Kernel resize rescales vector networks; only safe for network-free nodes.
      if (
        after.network ||
        typeof after.width !== 'number' ||
        !Number.isFinite(after.width) ||
        typeof after.height !== 'number' ||
        !Number.isFinite(after.height)
      )
        return null
      resize = true
    } else if (key === 'blend') {
      if (typeof after.opacity !== 'number' || !Number.isFinite(after.opacity)) return null
      ops.push({
        type: 'applyFacet',
        id,
        kind: 'blend',
        facet: { kind: 'blend', mode: after.blend, opacity: after.opacity },
      })
    } else if (key === 'clip') {
      if (!CLIP_FACET_KINDS.has(after.kind)) return null
      ops.push({ type: 'applyFacet', id, kind: 'clip', facet: { kind: 'clip', on: after.clip } })
    } else if (key === 'mask' || key === 'maskType') {
      if (ops.some((op) => op.type === 'applyFacet' && op.kind === 'mask')) continue
      if (!MASK_FACET_KINDS.has(after.kind)) return null
      ops.push({
        type: 'applyFacet',
        id,
        kind: 'mask',
        facet: { kind: 'mask', on: after.mask, maskType: after.maskType },
      })
    } else return null
  }
  if (resize) ops.push({ type: 'resize', id, width: after.width, height: after.height })
  return ops
}

const stripChildren = (n: DesignNode): DesignNode => ({ ...n, children: [] })

export type CompiledEdit =
  | { mode: 'ops'; ops: Op[] }
  | { mode: 'replace'; reason: string }

/** Compile one committed edit. Callers must install the whole after-state for
 * `replace`; it is never safe to substitute an idempotent undo anchor. */
export function compileEditOps(before: DesignDocument, after: DesignDocument): CompiledEdit {
  const pose=poseDocumentSource(before,after)
  if(pose){
    // Preserve the existing node-map wire order for a multi-target batch.
    const order=projectedOrder(before,Object.keys(pose))
    if(order.every(id=>finiteTransform6(pose[id]))){
      return {mode:'ops',ops:order.filter(id=>!equalValue(projectedNode(before,id).transform,pose[id]))
        .map(id=>({type:'setTransform' as const,id,matrix:[...pose[id]]}))}
    }
  }
  // Page pseudo nodes do not update GraphApi.base.pages. Include every base
  // field, including unknown forward-compatible metadata, in this comparison.
  const beforeBase = projectionRoot(before), afterBase = projectionRoot(after)
  if (!equalValue(beforeBase, afterBase)) return replacement('document metadata changed')
  try {
    const appended = !hasSharedRoster(before,after) && compileSingleLeafAppend(before, after)
    if (appended) return { mode: 'ops', ops: appended }
    const local = localEditProof(before, after)
    if (local?.ids.length === 1) {
      const ops: Op[] = []
      let complete = true
      for (const id of local.ids) {
        const batch = scalarOps(id, projectedNode(before,id), projectedNode(after,id))
        if (!batch) { complete = false; break }
        ops.push(...batch)
      }
      // The proof excludes topology/ID/base-field changes. A single scalar
      // target keeps this direct order and does not build parent maps.
      // Multi-target unmoved edits, including content, are handled below
      // without the structural simulator. Structural edits still use compile().
      if (complete) return { mode: 'ops', ops }
    }
    const patch = documentPatch(before, after)
    // A single scalar needs no wire-order scan. Preserve multi-transform
    // wire ordering when the batch could actually consist of poses.
    const changes = Object.keys(patch.nodes)
    if (changes.length > 1 && changes.length <= MAX_TRANSITION_IDS &&
        changes.every(id => projectedNode(before,id) && patch.nodes[id] && projectedNode(before,id).transform !== patch.nodes[id]?.transform)) {
      const poses = sparseTransformOps(before, after, changes)
      if (poses) return { mode: 'ops', ops: poses }
    }
    const unmoved = compileUnmovedContent(before, after, patch)
    if (unmoved) return unmoved
    const stable = compileStableNode(before, after, patch)
    if (stable) return stable
    const reordered = compileChildReorder(before, after, patch)
    if (reordered) return reordered
    return compile(before, after, patch)
  } catch (error) {
    return replacement(`compile failed: ${String(error)}`)
  }
}

/** Fast path for pure sibling child-list permutation on a single existing container
 * node, emitting exact `reorderChild` ops without allocating `augment` + `StructureSim`
 * across tens of thousands of untouched nodes. */
function compileChildReorder(before: DesignDocument, after: DesignDocument, patch: ReturnType<typeof documentPatch>): CompiledEdit | undefined {
  if (Object.keys(patch.fields).length) return
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1) return
  const id = ids[0]
  const prior = projectedNode(before,id)
  const next = patch.nodes[id]
  if (!prior || !next || prior.id !== id || next.id !== id) return
  if (prior.children === next.children || prior.children.length !== next.children.length) return
  if (Object.keys(prior).length !== Object.keys(next).length) return
  for (const key of Object.keys(next) as (keyof DesignNode)[]) {
    if (key === 'children') continue
    if (!Object.hasOwn(prior, key) || !Object.is(prior[key], next[key])) return
  }
  for (const childId of next.children) {
    if (!projectedNode(after, childId)) return
  }
  const ops = reorderOps(id, prior.children, next.children)
  if (!ops || !ops.length) return
  return { mode: 'ops', ops }
}

/** Check actual node membership and every distinct record. The public
 * document can be versioned in place, so caller hints cannot certify a diff.
 * A pose edits no child list. The original node order is also the op order. */
function sparseTransformOps(before: DesignDocument, after: DesignDocument, changes:string[]): Op[] | undefined {
  const shared = hasSharedRoster(before,after)
  const ids = shared ? projectedOrder(before,changes) : projectedIds(before)
  if (!shared && ids.length !== projectedIds(after).length) return
  const ops: Op[] = []
  for (const id of ids) {
    if (!shared && !hasProjectedNode(after, id)) return
    const a = projectedNode(before,id), b = projectedNode(after,id)
    if (a === b) continue
    if (ops.length >= MAX_TRANSITION_IDS || a.id !== id || b.id !== id || a.transform === b.transform) return
    const change = scalarOps(id, a, b)
    if (change?.length !== 1 || change[0].type !== 'setTransform') return
    ops.push(change[0])
  }
  return ops.length ? ops : undefined
}

function replacement(reason: string): CompiledEdit {
  return { mode: 'replace', reason }
}

function sameChildren(before: readonly string[], after: readonly string[]) {
  return before === after || (before.length === after.length && before.every((id, index) => id === after[index]))
}

/** Several nodes whose child lists did not change. Page membership is part of
 * the base document and has already been rejected by the caller. A parent move
 * rewrites some children list, so any such patch falls through to compile().
 * Scalar and content batches both stay here: falling through would build a
 * full parent map and structural simulator after the diff is already known.
 * Independent scalar ops commute, so witness order does not change the result. */
function compileUnmovedContent(before: DesignDocument, after: DesignDocument, patch: ReturnType<typeof documentPatch>): CompiledEdit | undefined {
  if (Object.keys(patch.fields).length) return
  const ids = Object.keys(patch.nodes)
  if (!ids.length) return
  const ops: Op[] = []
  for (const id of ids) {
    const prior = projectedNode(before,id)
    const next = patch.nodes[id]
    if (!prior || !next || prior.id !== id || next.id !== id) return
    if (!Array.isArray(prior.children) || !Array.isArray(next.children) || !sameChildren(prior.children, next.children)) return
    const scalar = scalarOps(id, prior, next)
    if (scalar) {
      if (scalar.length) ops.push(...scalar)
      continue
    }
    ops.push({ type: 'updateNodeContent', id, node: next })
  }
  if (!ops.length) return
  return { mode: 'ops', ops }
}

/** One content node whose parent and children did not move. Scalar fields stay
 * scalar ops. Anything else is one content replacement at the same id.
 * The payload keeps the real children list. Multi-node index shifts stay on compile(). */
function compileStableNode(before: DesignDocument, after: DesignDocument, patch: ReturnType<typeof documentPatch>): CompiledEdit | undefined {
  if (Object.keys(patch.fields).length) return
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1) return
  const id = ids[0]
  const prior = projectedNode(before,id)
  const next = patch.nodes[id]
  if (!prior || !next) return
  if (prior.children.length !== next.children.length || prior.children.some((child, index) => child !== next.children[index])) return
  if (next.children.some(child => !projectedNode(after, child))) return
  const scalar = scalarOps(id, prior, next)
  if (scalar) return scalar.length ? { mode: 'ops', ops: scalar } : undefined
  const parent = snapshotParent(before, id)
  if (!parent || snapshotParent(after, id) !== parent) return
  const siblings = projectedNode(after, parent)?.children ?? after.pages.find(page => page.id === parent)?.children
  if (!siblings) return
  const index = siblings.indexOf(id)
  if (index < 0 || siblings.indexOf(id, index + 1) !== -1) return
  return {
    mode: 'ops',
    ops: [{ type: 'updateNodeContent', id, node: next }],
  }
}

/** compile()'s walk over one edit. The before-state is indexed in full and
 * visited only where the after-state lacks it; the after-state is read from
 * its own keys, and the diff only names the records that may have changed.
 * Undefined whenever the walk could differ from augment(after): a page id or
 * the root is also a node, a record does not hold an array of children, a
 * child is listed twice before (the first lister in key order wins and the
 * diff does not carry that order), two named records list one child after,
 * a named record lists a child an unnamed record still lists, or the diff
 * leaves a changed record unnamed. compile() then takes the full walk.
 * Exported so the tests can name the pairs that are declined. */
export function scopeStructure(
  before: DesignDocument,
  after: DesignDocument,
  patch: ReturnType<typeof documentPatch>,
  index: Augmented,
): { from: Walked; to: Walked; sim: Sim } | undefined {
  // The diff only names records to look at. Everything below is read from the
  // two states; a diff that leaves a changed record out declines the walk.
  const hinted = new Set(Object.keys(patch.nodes))
  const pseudo = new Map<string, DesignNode>()
  for (const page of after.pages) {
    if (hasProjectedNode(after, page.id) || hasProjectedNode(before, page.id)) return
    pseudo.set(page.id, pseudoNode(page.id, page.name, [...page.children]))
  }
  if (hasProjectedNode(after, PAGES_ROOT_ID) || hasProjectedNode(before, PAGES_ROOT_ID)) return
  // No child of the before-state is listed twice, or under a page id.
  let slots = 0
  for (const [id, node] of index.entries) {
    if (id === PAGES_ROOT_ID) continue
    if (!Array.isArray(node.children)) return
    slots += node.children.length
  }
  if (index.parentOf.size !== slots + pseudo.size) return
  pseudo.set(PAGES_ROOT_ID, pseudoNode(PAGES_ROOT_ID, PAGES_ROOT_ID, after.pages.map((p) => p.id)))
  // The after-state's record under a key. A key that is not a string is not
  // a key at all; indexing would read an inherited property under its name.
  const record = (id: string): DesignNode | undefined =>
    pseudo.get(id) ?? (typeof id === 'string' && hasProjectedNode(after, id) ? projectedNode(after, id) : undefined)

  // A before-state lister that the after-state still holds and the diff did
  // not name. The after-key walk below proves such a record unchanged; an
  // unnamed key the after-state lacks is removed instead.
  const stays = (id: string) => pseudo.has(id) || (!hinted.has(id) && hasProjectedNode(after, id))
  const moved = new Set<string>()
  const claim = new Map<string, string>()
  for (const id of hinted) {
    const prior = index.entries.get(id)
    if (prior) for (const child of prior.children) moved.add(child)
    const next = record(id)
    if (!next) continue
    if (typeof next !== 'object' || !Array.isArray(next.children)) return
    for (const child of next.children) {
      // Two named records claim it, or a record the diff did not name still does.
      if (claim.has(child)) return
      const first = index.parentOf.get(child)
      if (first !== undefined && stays(first)) return
      claim.set(child, id)
      moved.add(child)
    }
  }

  // Removed keys, in the before-state's order. A removed container's children
  // may have lost their only lister, whether or not the diff named it.
  const gone: string[] = []
  for (const id of index.entries.keys()) {
    if (id === PAGES_ROOT_ID || pseudo.has(id) || hasProjectedNode(after, id)) continue
    gone.push(id)
    const prior = index.entries.get(id)
    if (prior) for (const child of prior.children) moved.add(child)
  }

  // Named and moved keys, in the after-state's key order. A key the diff did
  // not name must still hold the before-state's record.
  const afterKeys = projectedIds(after)
  const ids: string[] = []
  for (const id of afterKeys) {
    if (hinted.has(id)) ids.push(id)
    else {
      const next = projectedNode(after, id)
      if (!next || index.entries.get(id) !== next) return
      if (moved.has(id)) ids.push(id)
    }
  }
  const scoped = new Set(ids)

  const touched = new Set<string>()
  const to: Walked = {
    entries: {
      keys: () => ids[Symbol.iterator](),
      has: id => pseudo.has(id) || (typeof id === 'string' && hasProjectedNode(after, id)),
      get: record,
      *[Symbol.iterator]() {
        // The sweep also visits a parent only an op changed the list of. Pages
        // precede the node keys and are not among them.
        const visited = [...touched].every(id => scoped.has(id) || pseudo.has(id))
          ? ids : afterKeys.filter(id => scoped.has(id) || touched.has(id))
        for (const [id, node] of pseudo)
          if (id !== PAGES_ROOT_ID && touched.has(id)) yield [id, node]
        for (const id of visited) {
          const node = record(id)
          if (node) yield [id, node]
        }
      },
    },
    // A moved child's one before-lister (none was listed twice) is named or
    // gone, and a lister that stayed already declined the walk, so after the
    // edit only a named record lists it, if anyone does.
    parentOf: { get: id => (moved.has(id) ? claim.get(id) : index.parentOf.get(id)) },
  }
  const sim = new ScopedSim(index, touched, () => {
    // The before-state's order over the visited ids and the parents an op touched.
    const all = new Set([...scoped, ...touched]), order: string[] = []
    for (const id of index.entries.keys()) if (all.has(id)) order.push(id)
    return order
  })
  return {
    from: {
      entries: {
        keys: () => gone[Symbol.iterator](),
        has: id => index.entries.has(id),
        get: id => index.entries.get(id),
        [Symbol.iterator]: () => index.entries[Symbol.iterator](),
      },
      parentOf: index.parentOf,
    },
    to,
    sim,
  }
}

/** The structural path. One full index of the before-state; the after-state
 * and the simulator come from scopeStructure() when the two states let it
 * read them exactly, and from augment() and StructureSim() otherwise. */
function compile(before: DesignDocument, after: DesignDocument, patch: ReturnType<typeof documentPatch>): CompiledEdit {
  const index = augment(before)
  const scoped = scopeStructure(before, after, patch, index)
  const from: Walked = scoped ? scoped.from : index
  const to = scoped ? scoped.to : augment(after)
  const sim: Sim = scoped ? scoped.sim : new StructureSim(index.entries)

  const removed: string[] = []
  const paired = new Set<string>()
  const scalar: Op[] = []

  for (const id of from.entries.keys()) if (!to.entries.has(id)) removed.push(id)

  for (const id of to.entries.keys()) {
    if (id === PAGES_ROOT_ID || !from.entries.has(id)) continue
    const a = from.entries.get(id)!
    const b = to.entries.get(id)!
    const parentMoved = from.parentOf.get(id) !== to.parentOf.get(id)
    // Published unchanged records already compare equal in the original
    // algorithm. Avoid cloning all their properties just to prove it again;
    // unchanged records moved to another parent still require structural ops.
    if (!parentMoved && a === b) continue
    if (!parentMoved) {
      const childrenEqual = equalValue(a.children, b.children)
      const restEqual = equalValue(stripChildren(a), stripChildren(b))
      if (restEqual) {
        // Pure membership/order change; child ops (or the reorder sweep)
        // move the list. The parent itself needs no content op.
        continue
      }
      if (childrenEqual) {
        if (from.parentOf.get(id) === PAGES_ROOT_ID) {
          // Page pseudo nodes carry only name and membership.
          const nameOnly = equalValue(stripChildren({ ...a, name: '' }), stripChildren({ ...b, name: '' }))
          if (nameOnly) {
            scalar.push({ type: 'setName', id, name: b.name })
            continue
          }
        } else {
          const ops = scalarOps(id, a, b)
          if (ops) {
            scalar.push(...ops)
            continue
          }
          // Child order and parent are unchanged, so a content replacement
          // keeps the existing store links. Remove+insert would rescan them.
          scalar.push({ type: 'updateNodeContent', id, node: b })
          continue
        }
      }
    }
    paired.add(id)
  }

  // Removals run deepest-first: the kernel inverts each op against the
  // mid-batch store, so a child's RemoveNode must run while its parent (which
  // may itself be removed or pair-replaced in this batch) is still present.
  const removalOps: Op[] = []
  const depth = (id: string): number => {
    let at = from.parentOf.get(id),
      count = 0
    const seen = new Set([id])
    while (at) {
      if (seen.has(at)) throw new Error(`op-sync: cyclic parent for ${id}`)
      seen.add(at)
      at = from.parentOf.get(at)
      count++
    }
    return count
  }
  const removalOrder = [...removed, ...paired].sort((a, b) => depth(b) - depth(a))
  for (const id of removalOrder) {
    sim.remove(id)
    removalOps.push({ type: 'removeNode', id })
  }

  // Inserts in dependency order; each carries only children already present,
  // later inserts splice themselves in at order-preserving positions.
  const insertOps: Op[] = []
  let pending = [...to.entries.keys()].filter((id) => !from.entries.has(id) || paired.has(id))
  const pendingSet = new Set(pending)
  const finalRanksByParent = new Map<string, Map<string, number>>()
  const getFinalRanks = (parent: string): ReadonlyMap<string, number> => {
    let ranks = finalRanksByParent.get(parent)
    if (!ranks) {
      ranks = new Map()
      const finalChildren = to.entries.get(parent)!.children
      for (let i = 0; i < finalChildren.length; i++) {
        if (!ranks.has(finalChildren[i])) ranks.set(finalChildren[i], i)
      }
      finalRanksByParent.set(parent, ranks)
    }
    return ranks
  }
  let progress = true
  while (pending.length && progress) {
    progress = false
    const deferred: string[] = []
    for (let i = 0; i < pending.length; i++) {
      const id = pending[i]
      const parent = to.parentOf.get(id)!
      if (parent !== PAGES_ROOT_ID && pendingSet.has(parent)) {
        deferred.push(id)
        continue
      }
      const node = to.entries.get(id)!
      const children = node.children.filter((child) => sim.has(child))
      const payload = { ...node, children }
      const insertedAt = sim.insert(
        parent,
        insertIndexRanked(sim.list(parent), getFinalRanks(parent), id),
        payload,
      )
      insertOps.push({
        type: 'insertNode',
        parent,
        index: insertedAt,
        node: payload,
      })
      pendingSet.delete(id)
      progress = true
    }
    pending = deferred
  }
  if (pending.length) return replacement('unresolved insert parents')

  // Same-set permutations (pure layer/page reorders) land here, after every
  // insert has spliced into place.
  const reorderSweep: Op[] = []
  for (const [id, node] of to.entries) {
    if (sameChildren(sim.list(id), node.children)) continue
    const ops = reorderOps(id, sim.list(id), node.children)
    if (!ops) return replacement(`structure mismatch at ${id}`)
    for (const op of ops) {
      reorderSweep.push(op)
      if (op.type === 'reorderChild') sim.reorder(op.parent, op.from, op.to)
    }
  }

  for (const id of to.entries.keys()) if (!sim.has(id)) return replacement(`missing ${id}`)
  for (const [id, list] of sim.snapshot())
    if (!to.entries.has(id) || !sameChildren(list, to.entries.get(id)!.children))
      return replacement(`structure mismatch at ${id}`)
  for (const op of scalar)
    if (op.type !== 'reorderChild' && op.type !== 'insertNode' && !sim.has(op.id))
      return replacement(`scalar target ${JSON.stringify(op.type)} missing`)

  const ops = [...removalOps, ...insertOps, ...reorderSweep, ...scalar]
  return { mode: 'ops', ops }
}

/** One new childless leaf appended last under an existing node (for example a
 * freehand stroke released inside a board). Emit the exact insertNode op the
 * structural simulator would produce without augmenting every document node. */
function compileSingleLeafAppend(before: DesignDocument, after: DesignDocument): Op[] | undefined {
  if (!immutableDocument(before) || !immutableDocument(after)) return
  const changed = peekChangedNodes(before, after)
  const ids = Object.keys(changed)
  if (ids.length !== 2) return
  const addedId = !hasProjectedNode(before, ids[0]) ? ids[0] : !hasProjectedNode(before, ids[1]) ? ids[1] : undefined
  if (!addedId) return
  const parentId = ids[0] === addedId ? ids[1] : ids[0]
  if (parentId === PAGES_ROOT_ID || addedId === PAGES_ROOT_ID ||
      after.pages.some(page => page.id === parentId || page.id === addedId) ||
      !hasProjectedNode(after, addedId)) return
  const added = projectedNode(after, addedId), oldParent = projectedNode(before, parentId), newParent = projectedNode(after, parentId)
  if (!added || added.id !== addedId || !Array.isArray(added.children) || added.children.length ||
      !oldParent || !newParent || !Array.isArray(oldParent.children) || !Array.isArray(newParent.children)) return
  if (newParent.children.length !== oldParent.children.length + 1 ||
      newParent.children[newParent.children.length - 1] !== addedId ||
      !oldParent.children.every((id, index) => newParent.children[index] === id)) return
  const keys = Object.keys(oldParent) as (keyof DesignNode)[]
  if (keys.length !== Object.keys(newParent).length ||
      keys.some(key => key !== 'children' && !Object.is(oldParent[key], newParent[key]))) return
  return [{ type: 'insertNode', parent: parentId, index: oldParent.children.length,
    node: { ...added, children: [] } }]
}
