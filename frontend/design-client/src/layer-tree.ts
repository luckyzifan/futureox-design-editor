import { documentTransitionNodeIds } from './document-patch'
import { immutableDocument, projectedIds, projectedNode, tableIdentity } from './immutable-document'
import { layerFlowOrder, usesFigmaLayerFlow } from './layer-order'
import type { DesignDocument, DesignNode } from './model'
import { layerTransition, sameLayerChildren } from './layer-row-transition'

/** Locale lowering allocates per node per keystroke; reuse it per immutable node object. */
const loweredNameCache = new WeakMap<DesignNode, { name: string; lower: string }>()
export function loweredLayerName(node: DesignNode): string {
  const cached = loweredNameCache.get(node)
  if (cached && cached.name === node.name) return cached.lower
  const lower = node.name.toLocaleLowerCase()
  loweredNameCache.set(node, { name: node.name, lower })
  return lower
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
  const branches: string[] = [], pending = [root]
  while (pending.length) {
    const id = pending.pop()!, node = projectedNode(doc, id)
    if (!node?.children.length) continue
    branches.push(id)
    for (const child of node.children) if (projectedNode(doc, child)?.visible) pending.push(child)
  }
  return branches
}

export function layerTreeRows(doc: DesignDocument, pageId: string, expansion: LayerExpansion, search: string, figmaFlow = usesFigmaLayerFlow(doc)) {
  const query = search.trim().toLocaleLowerCase(), matches = new Set<string>(), included = new Set<string>()
  const roots = doc.pages.find(page => page.id === pageId)?.children || []
  const scan = (id: string): boolean => {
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
  const visit = (id: string, depth: number) => {
    const n = projectedNode(doc, id); if (!n || (query && !included.has(id))) return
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
const MAX_LAYER_ROW_CACHE_ENTRIES = 8

export class LayerRowsCache {
  private previous?: LayerRowsEntry
  private recent: LayerRowsEntry[] = []
  readonly stats = { builds: 0, nodeChecks: 0, certificateHits: 0, rowAllocations: 0 }
  clear() { this.previous = undefined; this.recent = [] }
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
    const rows = reusable && old ? old.rows : layerTreeRows(doc, page, expansion, query, figmaFlow)
    if (!reusable) { this.stats.builds++; this.stats.rowAllocations += rows.length }
    const entry: LayerRowsEntry = { doc, page, expansion, query, figmaFlow, rows }
    this.previous = entry
    this.recent.push(entry)
    if (this.recent.length > MAX_LAYER_ROW_CACHE_ENTRIES) this.recent.shift()
    return rows
  }
}
