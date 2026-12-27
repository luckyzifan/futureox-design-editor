import { documentTransitionNodeIds } from './document-patch'
import { immutableDocument, projectedIds, projectedNode, projectedNodeCount, tableIdentity } from './immutable-document'
import { layerFlowOrder, usesFigmaLayerFlow } from './layer-order'
import type { DesignDocument, DesignNode } from './model'
import { layerTransition, sameLayerChildren } from './layer-row-transition'
import { normalizedOverrideInteractions } from './prototype'
import { isSketchHotspot } from './sketch-hotspot'
import { sketchOverlay } from './sketch-overlay'
import { dormantVariantSet } from './sketch-variants'

/** Locale lowering allocates per node per keystroke; reuse it per immutable node object. */
const loweredNameCache = new WeakMap<DesignNode, { name: string; lower: string }>()
export function loweredLayerName(node: DesignNode): string {
  const cached = loweredNameCache.get(node)
  if (cached && cached.name === node.name) return cached.lower
  const lower = node.name.toLocaleLowerCase()
  loweredNameCache.set(node, { name: node.name, lower })
  return lower
}

export type SketchLayerFilter = 'frame' | 'text' | 'shape' | 'image' | 'group' | 'symbol' | 'prototyping' | 'exportable' | 'slice' | 'section' | 'graphic' | 'instance' | 'hotspot'
const LAYER_FILTER_BITS: Record<SketchLayerFilter, number> = {
  frame: 1, text: 2, shape: 4, image: 8, group: 16, symbol: 32, prototyping: 64, exportable: 128, slice: 256, section: 512,
  graphic: 1024, instance: 2048, hotspot: 4096,
}

export function isImageLayer(node: DesignNode): boolean {
  return node.fills.some(fill => fill.visible !== false && fill.kind === 'image')
}

function isPrototypingLayer(doc: DesignDocument, node: DesignNode): boolean {
  const proto = doc.prototype
  if (proto?.interactions?.[node.id]?.length) return true
  if (proto?.startNode === node.id || proto?.flows?.some(flow => flow.startNode === node.id)) return true
  if (isSketchHotspot(doc, node) || !!sketchOverlay(doc, node)) return true
  if (node.fixedToViewport || node.stickyScroll) return true
  if (node.prototypeOverflow && node.prototypeOverflow !== 'none') return true
  if (node.instance?.overrides) {
    for (const fields of Object.values(node.instance.overrides)) {
      if (normalizedOverrideInteractions(fields)?.length) return true
    }
  }
  return false
}

/** Bitmask of every layer filter `node` matches in `doc`. Computed once per
 * flat index entry so typing only intersects masks and string queries. */
function layerFilterMask(doc: DesignDocument, node: DesignNode): number {
  const image = isImageLayer(node)
  const component = !!node.component || !!node.instance || !!node.componentSet
  let mask = 0
  if ((node.kind === 'frame' || node.kind === 'section') && !component) mask |= LAYER_FILTER_BITS.frame
  if (node.kind === 'section') mask |= LAYER_FILTER_BITS.section
  if (node.kind === 'text') mask |= LAYER_FILTER_BITS.text
  if (image) mask |= LAYER_FILTER_BITS.image
  if ((node.kind === 'rectangle' || node.kind === 'ellipse' || node.kind === 'polygon' ||
      node.kind === 'star' || node.kind === 'line' || node.kind === 'vector' || !!node.booleanOperation) &&
      !image && !component) mask |= LAYER_FILTER_BITS.shape
  if (node.kind === 'group' && !node.booleanOperation && !component) mask |= LAYER_FILTER_BITS.group
  if (component || dormantVariantSet(doc, node)) mask |= LAYER_FILTER_BITS.symbol
  if (isPrototypingLayer(doc, node)) mask |= LAYER_FILTER_BITS.prototyping
  if (node.kind === 'slice') mask |= LAYER_FILTER_BITS.slice
  if (node.kind === 'slice' || (node.exportSettings?.length ?? 0) > 0) mask |= LAYER_FILTER_BITS.exportable
  if (node.graphic) mask |= LAYER_FILTER_BITS.graphic
  if (node.instance) mask |= LAYER_FILTER_BITS.instance
  if (isSketchHotspot(doc, node)) mask |= LAYER_FILTER_BITS.hotspot
  return mask
}

export function matchesSketchLayerFilter(doc: DesignDocument, node: DesignNode, filter: SketchLayerFilter): boolean {
  return (layerFilterMask(doc, node) & LAYER_FILTER_BITS[filter]) !== 0
}

function requestedLayerFilterMask(filters: Iterable<SketchLayerFilter>): number {
  let mask = 0
  for (const filter of filters) mask |= LAYER_FILTER_BITS[filter]
  return mask
}

export type LayerExpansion = ReadonlySet<string> | {
  rootFramesOpen: boolean
  overrides: ReadonlyMap<string, boolean>
}
export type LayerTreeRow = { id: string; depth: number; context: boolean }

export function layerExpanded(node: DesignNode, depth: number, expansion: LayerExpansion) {
  if ('overrides' in expansion) {
    return expansion.overrides.get(node.id) ?? (expansion.rootFramesOpen && depth === 0 && node.kind === 'frame')
  }
  return !expansion.has(node.id)
}

/** Disclosure expansion stops at hidden branches, which remain individually expandable. */
export function visibleLayerBranch(doc: DesignDocument, root: string): string[] {
  const branches: string[] = [], pending = [root], seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const node = projectedNode(doc, id)
    if (!node?.children.length) continue
    branches.push(id)
    for (const child of node.children) if (!seen.has(child) && projectedNode(doc, child)?.visible) pending.push(child)
  }
  return branches
}

export function layerTreeRows(doc: DesignDocument, pageId: string, expansion: LayerExpansion, search: string, figmaFlow = usesFigmaLayerFlow(doc)) {
  const query = search.trim().toLocaleLowerCase(), matches = new Set<string>(), included = new Set<string>()
  const roots = doc.pages.find(page => page.id === pageId)?.children || []
  const scanned = new Set<string>()
  const scan = (id: string): boolean => {
    if (!id || scanned.has(id)) return included.has(id)
    scanned.add(id)
    const node = projectedNode(doc, id)
    if (!node) return false
    let include = loweredLayerName(node).includes(query)
    if (include) matches.add(id)
    let matchingChild = false
    for (const child of node.children) {
      if (scan(child)) include = true
      if (matches.has(child)) matchingChild = true
    }
    if (matchingChild) for (const child of node.children) included.add(child)
    if (include) included.add(id)
    return include
  }
  if (query) roots.forEach(scan)
  const rows: LayerTreeRow[] = []
  const visited = new Set<string>()
  const visit = (id: string, depth: number) => {
    if (!id || visited.has(id)) return
    const n = projectedNode(doc, id); if (!n || (query && !included.has(id))) return
    visited.add(id)
    rows.push({ id, depth, context: !!query && !matches.has(id) })
    if (query || layerExpanded(n, depth, expansion)) {
      const children = n.children
      if (layerFlowOrder(n, figmaFlow)) {
        for (let i = 0; i < children.length; i++) visit(children[i], depth + 1)
      } else {
        for (let i = children.length - 1; i >= 0; i--) visit(children[i], depth + 1)
      }
    }
  }
  for (let i = roots.length - 1; i >= 0; i--) visit(roots[i], 0)
  return rows
}

/** Keep rows related to the selected frame/section scopes: their ancestors,
 * the scopes themselves and their descendants, in the original row order.
 * Depth-ordered rows resolve containment in one pass with a depth stack instead
 * of walking each row's parent chain; flat filtered rows keep that parent walk
 * because their depths are all zero. */
export function relatedLayerRows(
  doc: DesignDocument,
  rows: LayerTreeRow[],
  selection: readonly string[],
  parents: ReadonlyMap<string, string>,
  flatRows = false,
): LayerTreeRow[] {
  if (!selection.length) return rows
  const scopes = new Set<string>()
  for (const selected of selection) {
    let scope: string | undefined
    for (let id = parents.get(selected); id; id = parents.get(id)) {
      const node = projectedNode(doc, id)
      if (!node) break
      if (node.kind === 'section' && scope) break
      if (node.kind === 'frame' || node.kind === 'section') scope = id
    }
    if (!scope) return rows
    scopes.add(scope)
  }
  const ancestors = new Set<string>()
  for (const scope of scopes)
    for (let id = parents.get(scope); id && projectedNode(doc, id); id = parents.get(id)) ancestors.add(id)
  if (!flatRows) {
    const result: LayerTreeRow[] = [], scopeDepths: number[] = [], hasAncestors = ancestors.size > 0
    for (const row of rows) {
      while (scopeDepths.length && scopeDepths[scopeDepths.length - 1] >= row.depth) scopeDepths.pop()
      const inherited = scopeDepths.length > 0, scope = !inherited && scopes.has(row.id)
      if ((hasAncestors && ancestors.has(row.id)) || (projectedNode(doc, row.id) && (inherited || scope))) result.push(row)
      if (scope) scopeDepths.push(row.depth)
    }
    return result
  }
  // Flat (type-filtered) rows have no usable depth; keep their parent walk.
  return rows.filter(row => {
    if (ancestors.has(row.id)) return true
    for (let id: string | undefined = row.id; id && projectedNode(doc, id); id = parents.get(id))
      if (scopes.has(id)) return true
    return false
  })
}

/** One panel's current ordering only. Metadata is read from the current document
 * by Layers, never cached in these rows. Structural edits intentionally rebuild:
 * no copied subtree arrays or second whole-document index are maintained.
 * Inputs follow the editor's immutable snapshot/Set contract.
 */
type LayerRowsEntry = { doc: DesignDocument; page: string; expansion: LayerExpansion; query: string; figmaFlow: boolean; rows: ReturnType<typeof layerTreeRows> }
type FilteredLayerRowsEntry = { doc: DesignDocument; page: string; filterMask: number; query: string; figmaFlow: boolean; rows: LayerTreeRow[] }
const MAX_LAYER_ROW_CACHE_ENTRIES = 8

/** Lightweight flat preorder for one page. Names and type-filter masks are
 * precomputed once when the index is built (names per immutable node via the
 * WeakMap above) so typing only intersects masks and string queries. */
export type LayerTreeFlatEntry = { id: string; depth: number; parent: number; lower: string; mask: number }
export type LayerTreeSearchIndex = { doc: DesignDocument; page: string; figmaFlow: boolean; entries: readonly LayerTreeFlatEntry[] }

export function createLayerTreeSearchIndex(
  doc: DesignDocument,
  pageId: string,
  figmaFlow = usesFigmaLayerFlow(doc),
): LayerTreeSearchIndex {
  return finishSearchIndex(buildSearchIndex(doc, pageId, figmaFlow))
}

// Iterate one row at a time. Even a single very wide frame can yield without
// first pushing every sibling, and a foreground search can finish this pass.
function* buildSearchIndex(doc: DesignDocument, page: string, figmaFlow: boolean) {
  const entries: LayerTreeFlatEntry[] = []
  const roots = doc.pages.find(p => p.id === page)?.children || []
  const stack = [{ ids: roots, next: roots.length - 1, step: -1, parent: -1 }]
  const seen = new Set<string>()
  while (stack.length) {
    const branch = stack[stack.length - 1]
    if (branch.next < 0 || branch.next >= branch.ids.length) {
      stack.pop()
      continue
    }
    const id = branch.ids[branch.next]
    branch.next += branch.step
    if (!id || seen.has(id)) continue
    const node = projectedNode(doc, id)
    if (!node) continue
    seen.add(id)
    const at = entries.length
    entries.push({ id, depth: stack.length - 1, parent: branch.parent, lower: loweredLayerName(node), mask: layerFilterMask(doc, node) })
    if (node.children.length) {
      const forward = layerFlowOrder(node, figmaFlow)
      stack.push({ ids: node.children, next: forward ? 0 : node.children.length - 1, step: forward ? 1 : -1, parent: at })
    }
    if ((entries.length & 127) === 0) yield
  }
  return { doc, page, figmaFlow, entries }
}

function finishSearchIndex(scan: ReturnType<typeof buildSearchIndex>): LayerTreeSearchIndex {
  let step = scan.next()
  while (!step.done) step = scan.next()
  return step.value
}

/** Filter a prebuilt flat index with the exact inclusion semantics of
 * layerTreeRows (own matches, ancestors, and direct siblings of a matching
 * child). O(nodes) without per-node Sets or tree recursion. */
const layerTreeSearchScratch = new WeakMap<LayerTreeSearchIndex, {
  matches: Uint8Array
  childOwn: Uint8Array
  included: Uint8Array
}>()
function searchLayerTreeIndex(index: LayerTreeSearchIndex, search: string): LayerTreeRow[] {
  const query = search.trim().toLocaleLowerCase()
  if (!query) return []
  const entries = index.entries, count = entries.length
  let scratch = layerTreeSearchScratch.get(index)
  if (!scratch || scratch.matches.length !== count) {
    scratch = {
      matches: new Uint8Array(count),
      childOwn: new Uint8Array(count),
      included: new Uint8Array(count),
    }
    layerTreeSearchScratch.set(index, scratch)
  }
  const { matches, childOwn, included } = scratch
  matches.fill(0)
  childOwn.fill(0)
  included.fill(0)
  for (let i = 0; i < count; i++) {
    if (!entries[i].lower.includes(query)) continue
    included[i] = 1
    matches[i] = 1
    const parent = entries[i].parent
    if (parent >= 0) childOwn[parent] = 1
  }
  for (let i = 0; i < count; i++) {
    const parent = entries[i].parent
    if (parent >= 0 && childOwn[parent]) included[i] = 1
  }
  for (let i = count - 1; i >= 0; i--) {
    if (!included[i]) continue
    const parent = entries[i].parent
    if (parent >= 0) included[parent] = 1
  }
  const rows: LayerTreeRow[] = []
  for (let i = 0; i < count; i++) {
    const entry = entries[i]
    if (included[i]) rows.push({ id: entry.id, depth: entry.depth, context: !matches[i] })
  }
  return rows
}

/** Type-filtered rows preserve the flat preorder of the index exactly: every
 * matching entry becomes a depth-zero context-free row, without expansion. */
function filterLayerTreeIndex(index: LayerTreeSearchIndex, filterMask: number, query: string): LayerTreeRow[] {
  if (!filterMask) return []
  const entries = index.entries, rows: LayerTreeRow[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if ((entry.mask & filterMask) === 0) continue
    if (query && !entry.lower.includes(query)) continue
    rows.push({ id: entry.id, depth: 0, context: false })
  }
  return rows
}

function sameFilterDocumentRoots(a: DesignDocument, b: DesignDocument): boolean {
  const keys = Object.keys(a) as (keyof DesignDocument)[]
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) {
    if (key === 'nodes' || key === 'pages') continue
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false
  }
  return true
}

/** Filtered rows depend on membership and order, not only children/name/flow.
 * Compare the active mask as well because ordinary layer certificates do not
 * record attribute changes such as fills, kinds, prototype flags or exports. */
function sameFilteredLayerNode(
  oldDoc: DesignDocument,
  a: DesignNode | undefined,
  doc: DesignDocument,
  b: DesignNode | undefined,
  filterMask: number,
  query: string,
  figmaFlow: boolean,
): boolean {
  if (!a || !b) return false
  if (a === b) return true
  return sameLayerChildren(a.children, b.children) &&
    layerFlowOrder(a, figmaFlow) === layerFlowOrder(b, figmaFlow) &&
    (!query || a.name === b.name) &&
    (layerFilterMask(oldDoc, a) & filterMask) === (layerFilterMask(doc, b) & filterMask)
}

export class LayerRowsCache {
  private previous?: LayerRowsEntry
  private recent: LayerRowsEntry[] = []
  private previousFiltered?: FilteredLayerRowsEntry
  private recentFiltered: FilteredLayerRowsEntry[] = []
  private searchIndex?: LayerTreeSearchIndex
  private warming?: { doc: DesignDocument; page: string; figmaFlow: boolean; scan: ReturnType<typeof buildSearchIndex> }
  readonly stats = { builds: 0, nodeChecks: 0, certificateHits: 0, rowAllocations: 0 }
  clear() {
    this.previous = undefined; this.recent = []
    this.previousFiltered = undefined; this.recentFiltered = []
    this.searchIndex = undefined
    this.warming = undefined
  }
  private indexFor(doc: DesignDocument, page: string, figmaFlow: boolean) {
    const current = this.searchIndex
    if (current && current.doc === doc && current.page === page && current.figmaFlow === figmaFlow) return current
    const pending = this.warming
    this.warming = undefined
    if (pending && pending.doc === doc && pending.page === page && pending.figmaFlow === figmaFlow)
      return finishSearchIndex(pending.scan)
    return createLayerTreeSearchIndex(doc, page, figmaFlow)
  }
  /** Only mounted panels schedule speculative work. Cleanup cancels both the
   * idle callback and its private partial index on a document switch. */
  warmSearch(doc: DesignDocument, page: string, figmaFlow: boolean) {
    if (this.searchIndex && this.searchIndex.doc === doc &&
      this.searchIndex.page === page && this.searchIndex.figmaFlow === figmaFlow) return
    this.searchIndex = undefined
    if (typeof requestIdleCallback !== 'function') return
    const pending = this.warming = { doc, page, figmaFlow, scan: buildSearchIndex(doc, page, figmaFlow) }
    const work = (deadline: IdleDeadline) => {
      if (this.warming !== pending) return
      const end = performance.now() + 3
      do {
        const step = pending.scan.next()
        if (step.done) {
          this.searchIndex = step.value
          this.warming = undefined
          return
        }
      } while (deadline.timeRemaining() > 1 && performance.now() < end)
      handle = requestIdleCallback(work)
    }
    let handle = requestIdleCallback(work)
    return () => {
      cancelIdleCallback(handle)
      if (this.warming === pending) this.warming = undefined
    }
  }
  read(doc: DesignDocument, page: string, expansion: LayerExpansion, search: string, figmaFlow = usesFigmaLayerFlow(doc)) {
    const query = search.trim().toLocaleLowerCase(), old = this.previous
    if (old && old.doc === doc) {
      const hitIndex = this.recent.findIndex(entry =>
        entry.doc === doc && entry.page === page && entry.query === query && entry.figmaFlow === figmaFlow &&
        (query !== '' || entry.expansion === expansion))
      if (hitIndex >= 0) {
        const hit = this.recent[hitIndex]
        if (hitIndex !== this.recent.length - 1) {
          this.recent.splice(hitIndex, 1)
          this.recent.push(hit)
        }
        this.previous = hit
        return hit.rows
      }
    } else if (this.recent.length) {
      // Never retain previous document snapshots across edits or document switches.
      this.recent = []
    }
    let reusable = !!old && old.doc.id === doc.id && old.page === page && old.query === query && old.figmaFlow === figmaFlow &&
      (query !== '' || old.expansion === expansion)
    if (reusable && old && old.doc !== doc) {
      const roots = (d: DesignDocument) => d.pages.find(p => p.id === page)?.children || []
      reusable = sameLayerChildren(roots(old.doc), roots(doc))
      if (reusable && tableIdentity(old.doc) !== tableIdentity(doc)) {
        const certificate = layerTransition(old.doc, doc)
        if (certificate) {
          this.stats.certificateHits++
          reusable = !certificate.topology && !certificate.flow && (!query || !certificate.names)
        } else {
          const witnessed = immutableDocument(old.doc) && immutableDocument(doc)
            ? documentTransitionNodeIds(old.doc, doc)
            : undefined
          if (witnessed) {
            this.stats.certificateHits++
            for (const id of witnessed) {
              if (!reusable) break
              const a = projectedNode(old.doc, id), b = projectedNode(doc, id)
              reusable = !!a && !!b && (a === b || (sameLayerChildren(a.children, b.children) && layerFlowOrder(a, figmaFlow) === layerFlowOrder(b, figmaFlow) && (!query || a.name === b.name)))
            }
          } else {
            // Preview, import, skipped publications, and other uncertified paths
            // must validate all references, not assume a revision implies safety.
            const ids = projectedIds(doc)
            reusable = ids.length === projectedIds(old.doc).length
            for (const id of ids) {
              if (!reusable) break
              this.stats.nodeChecks++
              const a = projectedNode(old.doc, id), b = projectedNode(doc, id)
              reusable = !!a && (a === b || (sameLayerChildren(a.children, b.children) && layerFlowOrder(a, figmaFlow) === layerFlowOrder(b, figmaFlow) && (!query || a.name === b.name)))
            }
          }
        }
      }
    }
    let rows: ReturnType<typeof layerTreeRows>
    if (reusable && old) rows = old.rows
    else if (query) {
      this.searchIndex = this.indexFor(doc, page, figmaFlow)
      rows = searchLayerTreeIndex(this.searchIndex, query)
    } else {
      rows = layerTreeRows(doc, page, expansion, query, figmaFlow)
      if (projectedNodeCount(doc) < 512) this.searchIndex = this.indexFor(doc, page, figmaFlow)
    }
    if (!reusable) { this.stats.builds++; this.stats.rowAllocations += rows.length }
    const entry: LayerRowsEntry = { doc, page, expansion, query, figmaFlow, rows }
    this.previous = entry
    this.recent.push(entry)
    if (this.recent.length > MAX_LAYER_ROW_CACHE_ENTRIES) this.recent.shift()
    return rows
  }
  /** Type-filtered flat rows do not depend on expansion. Membership is applied
   * from precomputed masks; transitions reuse rows only when the active mask,
   * query names, child order and flow are all proven unchanged. */
  readFiltered(
    doc: DesignDocument,
    page: string,
    filters: Iterable<SketchLayerFilter>,
    search: string,
    figmaFlow = usesFigmaLayerFlow(doc),
  ): LayerTreeRow[] {
    const filterMask = requestedLayerFilterMask(filters)
    const query = search.trim().toLocaleLowerCase(), old = this.previousFiltered
    if (old && old.doc === doc) {
      const hitIndex = this.recentFiltered.findIndex(entry =>
        entry.doc === doc && entry.page === page && entry.query === query &&
        entry.figmaFlow === figmaFlow && entry.filterMask === filterMask)
      if (hitIndex >= 0) {
        const hit = this.recentFiltered[hitIndex]
        if (hitIndex !== this.recentFiltered.length - 1) {
          this.recentFiltered.splice(hitIndex, 1)
          this.recentFiltered.push(hit)
        }
        this.previousFiltered = hit
        return hit.rows
      }
    } else if (this.recentFiltered.length) {
      this.recentFiltered = []
    }
    let reusable = !!old && old.doc.id === doc.id && old.page === page && old.query === query &&
      old.figmaFlow === figmaFlow && old.filterMask === filterMask
    if (reusable && old && old.doc !== doc) {
      const roots = (d: DesignDocument) => d.pages.find(p => p.id === page)?.children || []
      reusable = sameLayerChildren(roots(old.doc), roots(doc)) && sameFilterDocumentRoots(old.doc, doc)
      if (reusable && tableIdentity(old.doc) !== tableIdentity(doc)) {
        const certificate = layerTransition(old.doc, doc)
        let certified = false
        if (certificate) {
          this.stats.certificateHits++
          certified = true
          reusable = !certificate.topology && !certificate.flow && (!query || !certificate.names)
        }
        if (reusable) {
          const witnessed = immutableDocument(old.doc) && immutableDocument(doc)
            ? documentTransitionNodeIds(old.doc, doc)
            : undefined
          if (witnessed) {
            if (!certified) this.stats.certificateHits++
            for (const id of witnessed) {
              if (!reusable) break
              reusable = sameFilteredLayerNode(old.doc, projectedNode(old.doc, id), doc, projectedNode(doc, id),
                filterMask, query, figmaFlow)
            }
          } else {
            // Without a complete transition witness, validate every current
            // reference and active mask before reusing filtered membership.
            const ids = projectedIds(doc)
            reusable = ids.length === projectedIds(old.doc).length
            for (const id of ids) {
              if (!reusable) break
              this.stats.nodeChecks++
              reusable = sameFilteredLayerNode(old.doc, projectedNode(old.doc, id), doc, projectedNode(doc, id),
                filterMask, query, figmaFlow)
            }
          }
        }
      }
    }
    let rows: LayerTreeRow[]
    if (reusable && old) rows = old.rows
    else if (!filterMask) rows = []
    else {
      this.searchIndex = this.indexFor(doc, page, figmaFlow)
      rows = filterLayerTreeIndex(this.searchIndex, filterMask, query)
    }
    if (!reusable) { this.stats.builds++; this.stats.rowAllocations += rows.length }
    const entry: FilteredLayerRowsEntry = { doc, page, filterMask, query, figmaFlow, rows }
    this.previousFiltered = entry
    this.recentFiltered.push(entry)
    if (this.recentFiltered.length > MAX_LAYER_ROW_CACHE_ENTRIES) this.recentFiltered.shift()
    return rows
  }
}
