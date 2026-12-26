import { editIndex, hasSketchSmartLayout } from './scene-dependencies'
export { sceneDependencies, hasSketchSmartLayout } from './scene-dependencies'
import { peekChangedNodes } from './document-patch'
import { hasProjectedNode, immutableDocument, projectedNode, projectedIds, projectedNodeCount, projectionRoot } from './immutable-document'
import type { ParentMap } from './geometry'
import type { PoseTopology } from './kernel/translation-preview'
import { hasInertSettledReferences } from './local-edit-proof'
import type { DesignDocument, DesignNode } from './model'

/** A committed edit whose node changes stay on one page and do not retarget
 * cross-page component, connector, or instance dependencies. */
export type PageEditScope = {
  pageId: string
  ids: readonly string[]
  /** Ancestor or descendant geometry still needs the layout kernel. */
  layout: boolean
}

export function hasAutoCorners(doc: DesignDocument): boolean {
  return doc.schemaVersion >= 38 && editIndex(doc).autoCorners
}

/** Parent of a node in an immutable snapshot. Used by the op compiler. */
export function snapshotParent(doc: DesignDocument, id: string): string | undefined {
  return editIndex(doc).parents.get(id)
}
/** Shared parent links for an immutable snapshot. Callers must not mutate the map. */
export function snapshotParents(doc: DesignDocument): ReadonlyMap<string, string> {
  return editIndex(doc).parents
}
/** True when a connector, instance, or slot on any page names one of these nodes. */
export function snapshotTargets(doc: DesignDocument, ids: readonly string[], topology?: PoseTopology): boolean {
  // The pose plan already indexed this immutable document. Reuse its parent
  // links while still scanning cross-page references independently.
  const parents = topology?.matches(doc) && topology.permitsPose ? topology : undefined
  const refs = editIndex(doc, parents).externalRefs
  return ids.some(id => refs.has(id))
}
/** True when a connector endpoint is one of `ids` or a descendant of one.
 * The patched id list misses a wire aimed at a child of a transformed parent. */
export function connectorIntoSubtree(doc: DesignDocument, ids: readonly string[]): boolean {
  const index = editIndex(doc)
  if (!index.connectorTargets.size || !ids.length) return false
  // Ancestors depend only on parent links and connector wiring. A shared
  // branch is walked once across all targets and all pose-only revisions.
  if (!index.connectorAncestors) {
    const reached = new Set<string>()
    for (const target of index.connectorTargets) {
      let at: string | undefined = target
      while (at && !reached.has(at)) {
        reached.add(at)
        at = index.parents.get(at)
      }
    }
    index.connectorAncestors = reached
  }
  const affected = index.connectorAncestors
  return ids.some(id => affected.has(id))
}

function sameChildPermutation(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  if (a.every((id, i) => id === b[i])) return true
  const set = new Set(a)
  return set.size === a.length && b.every(id => set.has(id))
}

function crossNode(n: DesignNode | undefined): boolean {
  return !!n && !!(n.autoCorners || n.component || n.componentSet || n.instance || n.instanceOrigin ||
    n.booleanOperation || n.connector || n.repeat || n.textPath ||
    (n.board?.kind === 'code-block' && n.board.language))
}

function changedNodeFields(old: DesignNode, next: DesignNode): Set<string> | undefined {
  if (old === next) return undefined
  const out = new Set<string>()
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (!Object.is(old[key as keyof DesignNode], next[key as keyof DesignNode])) out.add(key)
  }
  return out
}

function needsLayout(doc: DesignDocument, n: DesignNode): boolean {
  return !!(n.graphic || n.constraints || (n.layout && n.layout.mode !== 'none') ||
    (n.sizing && (n.sizing.width !== 'fixed' || n.sizing.height !== 'fixed')) ||
    hasSketchSmartLayout(doc, n))
}

const geometryKeys = ['kind', 'width', 'height', 'transform', 'children', 'text', 'fontSize', 'textStyle', 'textRuns', 'graphic', 'layout', 'sizing', 'constraints', 'visible', 'network', 'vectorGeometry'] as const

function geometryChange(before: DesignNode, after: DesignNode): boolean {
  return geometryKeys.some(key => before[key] !== after[key])
}

function subtree(doc: DesignDocument, id: string, visit: (n: DesignNode) => boolean): boolean {
  const seen = new Set<string>()
  const walk = (current: string): boolean => {
    if (seen.has(current)) return false
    seen.add(current)
    const n = projectedNode(doc, current)
    if (!n) return false
    if (visit(n)) return true
    return n.children.some(walk)
  }
  return walk(id)
}

function pageOf(doc: DesignDocument, id: string, parents: ParentMap, pages: Set<string>): string | undefined {
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at && !seen.has(at)) {
    seen.add(at)
    const parent = parents.get(at)
    if (!parent) return pages.has(at) ? at : undefined
    if (pages.has(parent)) return parent
    at = parent
  }
}

function sameChildListWithAdditions(before: readonly string[], after: readonly string[], added: ReadonlySet<string>): boolean {
  if (after.length <= before.length) return false
  let index = 0
  for (const id of after) {
    if (index < before.length && before[index] === id) { index++; continue }
    if (!added.has(id)) return false
  }
  return index === before.length
}

function coldPagesFrozen(before: DesignDocument, after: DesignDocument, added?: ReadonlySet<string>): boolean {
  if (before.pages === after.pages) return true
  if (before.pages.length !== after.pages.length) return false
  let changed = 0
  for (let i = 0; i < before.pages.length; i++) {
    const left = before.pages[i], right = after.pages[i]
    if (left === right) continue
    changed++
    if (changed > 1 || left.id !== right.id || left.name !== right.name || left.background !== right.background) return false
    if (!sameChildPermutation(left.children, right.children) &&
        !(added?.size && sameChildListWithAdditions(left.children, right.children, added))) return false
  }
  return true
}

/** Feature checks for a page-scoped edit. Cold nodes stay on the admitted schema. */
export function documentForSchema(doc: DesignDocument, ids: readonly string[]): DesignDocument {
  const nodes: DesignDocument['nodes'] = {}
  for (const id of ids) {
    const node = projectedNode(doc, id)
    if (node) nodes[id] = node
  }
  return { ...projectionRoot(doc), nodes }
}

function scopeFrom(
  before: DesignDocument,
  after: DesignDocument,
  ids: readonly string[],
  forceLayout: boolean | undefined,
  createdParents?: ReadonlyMap<string, string>,
): PageEditScope | undefined {
  if (!ids.length || ids.length > 4096) return
  if (before.animations?.length || after.animations?.length) return
  const index = editIndex(before)
  const pages = new Set(before.pages.map(page => page.id))
  const added = new Set(ids.filter(id => !projectedNode(before, id) && !!projectedNode(after, id)))
  let pageId: string | undefined
  let layout = false
  for (const id of ids) {
    const old = projectedNode(before, id), next = projectedNode(after, id)
    if (next && !old) {
      const directParent = createdParents?.get(id)
      if (!directParent || crossNode(next)) return
      if (!hasInertSettledReferences(after, next, undefined, false)) return
      let page: string | undefined
      let inheritedModes: Record<string, string> | undefined
      if (pages.has(directParent)) {
        page = directParent
      } else {
        const parent = projectedNode(after, directParent)
        if (!parent || !projectedNode(before, directParent) || crossNode(parent)) return
        const ancestorChain: string[] = []
        let at: string | undefined = directParent
        const seen = new Set<string>([id])
        while (at && projectedNode(after, at) && !seen.has(at)) {
          seen.add(at)
          const nextAt = projectedNode(after, at)
          if (!nextAt || crossNode(nextAt)) return
          const ancOld = projectedNode(before, at), ancNext = nextAt
          if (!ancOld || !ancNext) return
          ancestorChain.push(at)
          at = index.parents.get(at)
        }
        if (!at || !pages.has(at)) return
        page = at
        for (let i = ancestorChain.length - 1; i >= 0; i--) {
          const ancId = ancestorChain[i]
          const ancOld = projectedNode(before, ancId), ancNext = projectedNode(after, ancId)
          if (!ancOld || !ancNext) return
          if (!hasInertSettledReferences(before, ancOld, changedNodeFields(ancOld, ancNext), true, inheritedModes)) return
          if (ancNext.variableModes && Object.keys(ancNext.variableModes).length) {
            inheritedModes = { ...inheritedModes, ...ancNext.variableModes }
          }
        }
        if (!hasInertSettledReferences(after, next, undefined, false, inheritedModes)) return
      }
      if (!pageId) pageId = page
      else if (pageId !== page) return
      if (subtree(after, id, desc => crossNode(desc) || !hasInertSettledReferences(after, desc, undefined, true))) return
      if (index.externalRefs.size && subtree(after, id, n => index.externalRefs.has(n.id))) return
      if (subtree(after, id, n => needsLayout(after, n))) layout = true
      else {
        let cursor: string | undefined = directParent
        const visited = new Set<string>([id])
        while (cursor && projectedNode(after, cursor) && !visited.has(cursor)) {
          visited.add(cursor)
          const cursorNode = projectedNode(after, cursor)
          if (cursorNode && needsLayout(after, cursorNode)) { layout = true; break }
          cursor = index.parents.get(cursor)
        }
      }
      continue
    }
    if (!old || !next) return
    if (!sameChildPermutation(old.children, next.children) &&
        !(added.size && sameChildListWithAdditions(old.children, next.children, added))) return
    const onlyChildOrder = old.children !== next.children && old.children.length === next.children.length &&
      Object.keys(old).length === Object.keys(next).length &&
      Object.keys(next).every(k => k === 'children' || Object.is(old[k as keyof DesignNode], next[k as keyof DesignNode])) &&
      (!next.layout || next.layout.mode === 'none') && !hasSketchSmartLayout(after, next)
    if (crossNode(old) || crossNode(next)) return
    const directParent = index.parents.get(id)
    const ancestorChain: string[] = []
    let at = directParent
    const seen = new Set<string>([id])
    while (at && projectedNode(after, at) && !seen.has(at)) {
      seen.add(at)
      const nextAt = projectedNode(after, at)
      if (!nextAt || crossNode(nextAt)) return
      ancestorChain.push(at)
      at = index.parents.get(at)
    }
    let inheritedModes: Record<string, string> | undefined
    for (let i = ancestorChain.length - 1; i >= 0; i--) {
      const ancId = ancestorChain[i]
      const ancOld = projectedNode(before, ancId), ancNext = projectedNode(after, ancId)
      if (!ancOld || !ancNext) return
      if (!hasInertSettledReferences(before, ancOld, changedNodeFields(ancOld, ancNext), true, inheritedModes)) return
      if (ancNext.variableModes && Object.keys(ancNext.variableModes).length) {
        inheritedModes = { ...inheritedModes, ...ancNext.variableModes }
      }
    }
    if (!hasInertSettledReferences(before, old, changedNodeFields(old, next), false, inheritedModes)) return
    const page = pageOf(after, id, index.parents, pages)
    if (!page) return
    if (!pageId) pageId = page
    else if (pageId !== page) return
    const parentLayout = directParent ? projectedNode(after, directParent)?.layout : undefined
    const strokeChanged = old.strokes !== next.strokes || old.strokeWeights !== next.strokeWeights
    const affectsStackBorder = strokeChanged && (
      (!!parentLayout?.bordersAffectLayout && parentLayout.mode !== 'none') ||
      (!!next.layout?.bordersAffectLayout && next.layout.mode !== 'none')
    )
    const affectsAutoCorners = index.autoCorners &&
      (old.cornerStyle !== next.cornerStyle || old.cornerStyles !== next.cornerStyles || old.smoothing !== next.smoothing || old.radii !== next.radii)
    const geometry = !onlyChildOrder && (affectsAutoCorners || (forceLayout ?? (geometryChange(old, next) || affectsStackBorder)))
    if (geometry) {
      if (subtree(after, id, desc => crossNode(desc) || !hasInertSettledReferences(after, desc, undefined, true))) return
      if (index.externalRefs.size && subtree(after, id, n => index.externalRefs.has(n.id))) return
      if (subtree(after, id, n => needsLayout(after, n))) layout = true
      else {
        let parent = index.parents.get(id)
        const visited = new Set<string>()
        while (parent && projectedNode(after, parent) && !visited.has(parent)) {
          visited.add(parent)
          const parentNode = projectedNode(after, parent)
          if (parentNode && needsLayout(after, parentNode)) { layout = true; break }
          parent = index.parents.get(parent)
        }
      }
    } else if (index.externalRefs.has(id)) return
  }
  if (!pageId) return
  const changedPage = before.pages === after.pages ? undefined : after.pages.find((page, index) => page !== before.pages[index])?.id
  if (changedPage && changedPage !== pageId) return
  return { pageId, ids, layout: forceLayout === false ? false : layout }
}

/** Local proofs are already confined to scalar fields. This only names their page. */
export function singlePageScope(doc: DesignDocument, ids: readonly string[]): PageEditScope | undefined {
  return scopeFrom(doc, doc, ids, false)
}

function rootFieldsChanged(before: DesignDocument, after: DesignDocument): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    if (key === 'nodes' || key === 'id' || key === 'pages' || key === 'name') continue
    if ((before as unknown as Record<string, unknown>)[key] !== (after as unknown as Record<string, unknown>)[key]) return true
  }
  return false
}
export function pageEditScope(before: DesignDocument, after: DesignDocument): PageEditScope | undefined {
  if (before === after || before.id !== after.id) return
  // Read-only. documentPatch would record a witness before later normalization
  // and hide those nodes from the component resolver.
  if (rootFieldsChanged(before, after)) return
  // Moving or resizing a frame with cross-node dependencies always fails
  // the geometry island check below. Detect that before constructing an
  // entire parent/reference index for a transient (unpublished) drag.
  if (before.pages === after.pages && !immutableDocument(before)) {
    for (const page of before.pages) for (const id of page.children) {
      const old = projectedNode(before, id), next = projectedNode(after, id)
      if (old !== next && old?.kind === 'frame' && next?.kind === 'frame' &&
          old.children === next.children && geometryChange(old, next) && subtree(after, id, crossNode)) return
    }
  }
  const changed = peekChangedNodes(before, after)
  const ids = Object.keys(changed)
  for (const id of ids) if (!changed[id]) return
  const added = new Set(ids.filter(id => !projectedNode(before, id) && !!projectedNode(after, id)))
  let createdParents: Map<string, string> | undefined
  if (added.size) {
    // Keep the established full-document path for small edits; only large
    // documents benefit enough to justify extending island layout to creates.
    if (projectedNodeCount(after) < 512) return
    createdParents = new Map()
    const containers = ids.filter(id => projectedNode(before, id) && projectedNode(after, id))
    for (const id of added) {
      let parent: string | undefined
      for (const candidate of containers) {
        if (projectedNode(after, candidate)?.children.includes(id)) { parent = candidate; break }
      }
      if (!parent) {
        for (let index = 0; index < after.pages.length; index++) {
          const page = after.pages[index]
          if (before.pages[index] === page || !page.children.includes(id)) continue
          parent = page.id
          break
        }
      }
      if (!parent) return
      createdParents.set(id, parent)
    }
  }
  if (!coldPagesFrozen(before, after, added)) return
  return scopeFrom(before, after, ids, undefined, createdParents)
}

/** An appended plain stroke cannot reposition existing siblings in a fixed
 * top-level frame. Verify the finished immutable delta, including every root
 * field and unchanged node. This bypasses layout only. Admission, bounds,
 * undo and render damage still see the complete structural edit. */
export function independentStrokeAppend(before: DesignDocument, after: DesignDocument, id: string): boolean {
  return !!strokeAppendOwner(before, after, id)
}

/** Prove a pure page-root deletion after reference cleanup. Page roots have
 * no layout parent. Any additional authored change or dependency takes the
 * full solver path. This proof never substitutes for publication admission. */
export function independentPageRemoval(before: DesignDocument, after: DesignDocument): boolean {
  if (before.pages === after.pages || !immutableDocument(before) || !immutableDocument(after) ||
      before.pages.length !== after.pages.length || before.animations?.length ||
      projectedNodeCount(before) < 512 || projectedNodeCount(before) !== projectedNodeCount(after) + 1)
    return false
  const sameExcept = (a: object, b: object, skip: string, other?: string) => {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key =>
      Object.hasOwn(b, key) && (key === skip || key === other || Object.is(Reflect.get(a, key), Reflect.get(b, key))))
  }
  if (!sameExcept(before, after, 'nodes', 'pages')) return false
  const changed = peekChangedNodes(before, after)
  const ids = Object.keys(changed)
  if (ids.length !== 1 || changed[ids[0]] !== null) return false
  const id = ids[0], leaf = projectedNode(before, id)
  // Check the surviving identities and their order too. A missing or stale
  // producer witness must not justify reuse of a flat projection.
  let rank = 0
  const survivors = projectedIds(after)
  for (const key of projectedIds(before)) {
    if (key === id) continue
    if (survivors[rank++] !== key || projectedNode(before, key) !== projectedNode(after, key)) return false
  }
  if (!leaf || leaf.id !== id || leaf.children.length || !['rectangle','ellipse','line','star','polygon'].includes(leaf.kind) ||
      crossNode(leaf) || needsLayout(before, leaf) || leaf.spatial || leaf.mask || leaf.board || leaf.bindings ||
      leaf.variableModes || leaf.styleRefs || leaf.componentKey || leaf.pathOffset) return false
  const index = editIndex(before)
  if (index.hasPoseDisqualifiers || index.externalRefs.has(id)) return false
  let removed = false
  for (let i = 0; i < before.pages.length; i++) {
    const a = before.pages[i], b = after.pages[i]
    if (a === b) continue
    if (removed || !sameExcept(a, b, 'children') || index.parents.get(id) !== a.id ||
        a.children.length !== b.children.length + 1) return false
    const at = a.children.indexOf(id)
    if (at < 0 || !b.children.every((key, j) => a.children[j < at ? j : j + 1] === key)) return false
    removed = true
  }
  return removed
}

function strokeAppendOwner(before: DesignDocument, after: DesignDocument, id: string): false | { frame?: string } {
  const added = projectedNode(after, id)
  if (!added || hasProjectedNode(before, id) || added.id !== id || added.children.length ||
      !(added.kind === 'vector' && added.network || added.kind === 'ellipse') ||
      before.id !== after.id || before.name !== after.name || rootFieldsChanged(before, after) ||
      before.animations?.length || before.pages.length !== after.pages.length) return false
  const changedIds = Object.keys(peekChangedNodes(before, after))
  if (!changedIds.includes(id) || changedIds.length > 2) return false
  let addedCount = 0
  for (const key of changedIds) {
    if (!hasProjectedNode(before, key)) {
      if (key !== id) return false
      addedCount++
    } else if (!hasProjectedNode(after, key)) return false
  }
  if (addedCount !== 1) return false
  const index = editIndex(before)
  if (index.hasPoseDisqualifiers || index.externalRefs.has(id)) return false
  const fixed = (n: DesignNode) => !crossNode(n) && !needsLayout(after, n) && !n.spatial &&
    !n.variableModes && !n.styleRefs && !n.bindings && !n.board && !n.graphic && !n.componentKey
  if (!fixed(added) || added.mask || added.layout || added.textStyle || added.pathOffset) return false
  const sameOwner = (a: object, b: object) => {
    const changed = new Set([...Object.keys(a), ...Object.keys(b)])
    changed.delete('children')
    for (const k of changed) if (Reflect.get(a, k) !== Reflect.get(b, k)) return false
    return true
  }
  const appended = (a: { children: string[] }, b: { children: string[] }) =>
    sameOwner(a, b) && b.children.length === a.children.length + 1 && b.children.at(-1) === id &&
      a.children.every((v, i) => b.children[i] === v)
  let owner = false
  const pages = new Set(before.pages.map(page => page.id))
  for (let i = 0; i < before.pages.length; i++) {
    const a = before.pages[i], b = after.pages[i]
    if (a === b) continue
    if (a.children.length === b.children.length && a.children.every((v, j) => b.children[j] === v) &&
        sameOwner(a, b)) continue
    if (owner || !appended(a, b)) return false
    owner = true
  }
  for (const key of changedIds) {
    if (key === id) continue
    const a = projectedNode(before, key), b = projectedNode(after, key)
    if (a === b) continue
    if (owner || !a || !b || a.kind !== 'frame' || !pages.has(index.parents.get(key) ?? '') ||
        index.externalRefs.has(key) || !fixed(a) || !appended(a, b)) return false
    const metadata = before.designSystem?.sketchContainers?.nodeMetadata as Record<string, {bindings?: Record<string, unknown>}> | undefined
    if (metadata?.[key]?.bindings?.sketchInferredGroupLayout) return false
    owner = true
  }
  if (!owner) return false
  return { frame: changedIds.find(key => key !== id) }
}

/** Scope for a freehand leaf append proven by independentStrokeAppend. The
 * new leaf's features still promote the authored schema, and admission still
 * validates the new node and the changed parent; cold pages/nodes are not
 * scanned or proxied again on pointer release. */
export function appendedStrokeScope(
  before: DesignDocument,
  after: DesignDocument,
  id: string,
): PageEditScope | undefined {
  // Page-root appends alter a page record, so they still require full
  // admission. Decline before diffing every node or building an edit index.
  if (before === after || before.pages !== after.pages || before.id !== after.id) return
  if (before.animations?.length || after.animations?.length) return
  const verified = strokeAppendOwner(before, after, id)
  if (!verified || verified.frame === undefined) return
  const owner = verified.frame
  const pages = before.pages.filter(page => page.children.includes(owner))
  if (pages.length !== 1) return
  return { pageId: pages[0].id, ids: [id, owner], layout: false }
}
