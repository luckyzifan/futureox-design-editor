import type { Bounds, DesignDocument, DesignNode } from './model'
import { hiddenActiveMaskSelectionEntry, scene, scenePoseChanges, sceneRootId, SpatialIndex, unionBounds, type SceneEntry } from './geometry'
import { pickingGeometryEpoch } from './kernel/picking'
import { documentPatch, equalValue, MAX_TRANSITION_IDS } from './document-patch'
import { immutableDocument, tableIdentity, projectedNode } from './immutable-document'
import { relatedPoseNodeIds } from './kernel/interaction-document-source'
import { paperPageProjection } from './paper-page-projection'

type SnapshotKey = {
  document: DesignDocument
  nodes: object
  pages: DesignDocument['pages']
  fonts: DesignDocument['fonts']
  pageId: string
  geometryEpoch: object
}

/** A borrow of Canvas's existing published-snapshot slots, not another cache.
 * Reading never builds geometry or retains an evicted scene. Only Canvas's
 * immutable Editor publication path may issue this capability. */
export type CanvasSceneBorrow = {
  entriesFor(document: DesignDocument, pageId: string, epoch: number): readonly SceneEntry[] | undefined
  selectedFor?(document: DesignDocument, pageId: string, epoch: number, ids: readonly string[]): readonly SceneEntry[] | undefined
}

function key(document: DesignDocument, pageId: string): SnapshotKey {
  // Paper background is screen-only and does not affect scene entries or
  // spatial hits. Key by its authored owner so Sketch's projected document
  // shares one scene/index with the current authored snapshot instead of
  // rebuilding or retaining a second full copy.
  const source = paperPageProjection(document)?.source ?? document
  return { document: source, nodes: tableIdentity(source), pages: source.pages, fonts: source.fonts,
    pageId, geometryEpoch: pickingGeometryEpoch() }
}

function matches(a: SnapshotKey, b: SnapshotKey) {
  return a.document === b.document && a.nodes === b.nodes && a.pages === b.pages &&
    a.fonts === b.fonts && a.pageId === b.pageId && a.geometryEpoch === b.geometryEpoch
}

function rootOverview(entries: readonly SceneEntry[]): Bounds {
  // Keep the original root order and floating-point evaluation unchanged.
  return unionBounds(entries.filter(entry => entry.depth === 0).map(entry => entry.bounds))
}

function transformOnlyNodeChange(a: DesignNode, b: DesignNode): boolean {
  if (a === b) return true
  const keysA = Object.keys(a) as (keyof DesignNode)[]
  if (keysA.length !== Object.keys(b).length) return false
  for (const key of keysA) {
    if (key === 'transform') continue
    if (!Object.hasOwn(b, key)) return false
    if (a[key] !== b[key] && !equalValue(a[key], b[key])) return false
  }
  return true
}

class CanvasSceneSnapshot {
  private spatialIndex?: SpatialIndex
  private rootBounds?: Bounds
  private sceneEntries?: SceneEntry[]
  private readonly rootForId: ReadonlyMap<string, string>
  private readonly ranks: ReadonlyMap<string, number>
  // A root occupies a contiguous range of paint ranks. Copying this array
  // preserves order without rebuilding a second ID map for every changed pose.
  private readonly islands: Map<string, SceneEntry[]>
  constructor(readonly key: SnapshotKey, previous?: CanvasSceneSnapshot, poseIds?: ReadonlySet<string>) {
    const pagesCompatible = previous && (previous.key.pages===key.pages ||
      (immutableDocument(previous.key.document) && immutableDocument(key.document)))
    const incrementalInfo = previous && previous.key.pageId===key.pageId && pagesCompatible &&
      previous.key.fonts===key.fonts && previous.key.geometryEpoch===key.geometryEpoch
        ? this.changedRoots(previous, previous.key.pages===key.pages ? poseIds : undefined) : undefined
    const incremental = incrementalInfo?.roots
    const effectivePoseIds = incrementalInfo?.poseIds
    const group = (entries: Iterable<SceneEntry>) => {
      const islands = new Map<string, SceneEntry[]>()
      for (const entry of entries) {
        const root = sceneRootId(entry)
        let island = islands.get(root)
        if (!island) islands.set(root, island = [])
        island.push(entry)
      }
      return islands
    }
    if (incremental && previous) {
      this.islands = new Map(previous.islands)
      // Moving just a page root already takes the full-subtree path below.
      const changes = effectivePoseIds && [...effectivePoseIds].some(id => !incremental.has(id))
        ? scenePoseChanges(previous.key.document, key.document, effectivePoseIds, id => previous.entry(id))
        : undefined
      if (changes) {
        this.rootForId = previous.rootForId
        this.ranks = previous.ranks
        this.rootBounds = previous.rootBounds
        for (const root of incremental) this.islands.set(root, previous.islands.get(root)!.slice())
        // An active index already needs the flat array. Copy it directly
        // instead of flattening every other board to construct that index.
        if (previous.spatialIndex && this.islands.size > 1) this.sceneEntries = previous.entries.slice()
        const removed: SceneEntry[] = []
        for (const entry of changes) {
          const root = sceneRootId(entry), island = this.islands.get(root)!
          const rank = this.ranks.get(entry.id)!, index = rank - this.ranks.get(root)!
          removed.push(island[index])
          island[index] = entry
          if (this.sceneEntries) this.sceneEntries[rank] = entry
          if (entry.depth === 0) this.rootBounds = undefined
        }
        if (previous.spatialIndex)
          this.spatialIndex = new SpatialIndex(this.entries, previous.spatialIndex, { removed, added: changes })
        return
      }
      const rebuilt = group(incremental.size ? scene(key.document, key.pageId, incremental) : [])
      const removed: SceneEntry[] = [], added: SceneEntry[] = []
      const prevRoots = previous.key.document.pages.find(p => p.id === key.pageId)?.children || []
      const nextRoots = key.document.pages.find(p => p.id === key.pageId)?.children || []
      let stableRanks = prevRoots.length === nextRoots.length && prevRoots.every((id, i) => id === nextRoots[i])
      for (const root of incremental) {
        const before = previous.islands.get(root) || []
        const next = rebuilt.get(root)
        const after = next || []
        if (before.length !== after.length || before.some((e, i) => e.id !== after[i].id)) stableRanks = false
        for (const entry of before) removed.push(entry)
        for (const entry of after) added.push(entry)
        if (next) this.islands.set(root, next)
        else this.islands.delete(root)
      }
      if (stableRanks) {
        this.rootForId = previous.rootForId
        this.ranks = previous.ranks
        if (!incremental.size && previous.key.pages === key.pages) {
          this.sceneEntries = previous.sceneEntries
          this.spatialIndex = previous.spatialIndex
          this.rootBounds = previous.rootBounds
        } else if (!incremental.size) {
          this.sceneEntries = previous.sceneEntries?.slice()
          this.spatialIndex = previous.spatialIndex
          this.rootBounds = previous.rootBounds
        } else if (previous.spatialIndex) {
          this.spatialIndex = new SpatialIndex(this.entries, previous.spatialIndex, { removed, added })
        }
        return
      }
      // Reordering changes paint ranks. Rebuild lazily from the new rank table.
    } else {
      this.sceneEntries = scene(key.document, key.pageId)
      this.islands = group(this.sceneEntries)
    }
    this.rootForId = new Map(this.entries.map(e => [e.id, sceneRootId(e)]))
    this.ranks = new Map(this.entries.map((e, index) => [e.id, index]))
  }
  private changedRoots(previous: CanvasSceneSnapshot, poseIds?: ReadonlySet<string>): { roots: Set<string>; poseIds?: ReadonlySet<string> } | undefined {
    const before = previous.key.document, after = this.key.document
    if (before.id !== after.id) return
    let changed: Iterable<string>
    let changedList: string[] | undefined
    if (poseIds) changed = poseIds
    else {
      const patch = documentPatch(before, after)
      const fieldKeys = Object.keys(patch.fields)
      for (const key of fieldKeys) {
        if (key === 'name' || key === 'schemaVersion') continue
        if (key === 'pages') {
          if (before.pages.length !== after.pages.length) return
          const prevPage = before.pages.find(p => p.id === this.key.pageId)
          const nextPage = after.pages.find(p => p.id === this.key.pageId)
          if (!prevPage || !nextPage || prevPage.children.length !== nextPage.children.length) return
          const prevSet = new Set(prevPage.children)
          if (prevSet.size !== prevPage.children.length || nextPage.children.some(id => !prevSet.has(id))) return
          continue
        }
        return
      }
      changedList = Object.keys(patch.nodes)
      changed = changedList
    }
    const roots = new Set<string>()
    for (const id of changed) {
      const a = projectedNode(before,id), b = projectedNode(after,id), root = previous.rootForId.get(id)
      if (!a || !b || !root) return
      if (a.children !== b.children) {
        if (a.children.length !== b.children.length) return
        const prevChildren = new Set(a.children)
        if (prevChildren.size !== a.children.length || b.children.some(child => !prevChildren.has(child))) return
      }
      roots.add(root)
    }
    let resolvedPoseIds = poseIds
    if (!resolvedPoseIds && import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        changedList && changedList.length > 0 && changedList.length <= MAX_TRANSITION_IDS &&
        immutableDocument(before) && immutableDocument(after) &&
        changedList.every(id => transformOnlyNodeChange(projectedNode(before,id), projectedNode(after,id)))) {
      resolvedPoseIds = new Set(changedList)
    }
    return { roots, poseIds: resolvedPoseIds }
  }
  get entries(): SceneEntry[] {
    if (!this.sceneEntries) {
      const roots = this.key.document.pages.find(p => p.id === this.key.pageId)?.children || []
      this.sceneEntries = roots.length === 1 ? this.islands.get(roots[0]) || []
        : roots.flatMap(root => this.islands.get(root) || [])
    }
    return this.sceneEntries
  }
  entry(id: string) {
    const rank = this.ranks.get(id)
    if (rank === undefined) return
    if (this.sceneEntries) return this.sceneEntries[rank]
    const root = this.rootForId.get(id)
    if (root === undefined) return
    const start = this.ranks.get(root)
    if (start === undefined) return
    return this.islands.get(root)?.[rank - start]
  }
  selected(ids: readonly string[]) {
    const out: SceneEntry[] = [], hiddenMasks: SceneEntry[] = []
    const seen = ids.length > 1 ? new Set<string>() : undefined
    for (const id of ids) {
      if (seen) {
        if (seen.has(id)) continue
        seen.add(id)
      }
      const entry = this.entry(id)
      if (entry) out.push(entry)
      else {
        const hidden = hiddenActiveMaskSelectionEntry(this.key.document, this.key.pageId, id)
        if (hidden) hiddenMasks.push(hidden)
      }
    }
    const rank = (id: string) => {
      const value = this.ranks.get(id)
      if (value === undefined) throw new Error('Published scene rank missing')
      return value
    }
    if (out.length > 1) out.sort((a, b) => rank(a.id) - rank(b.id))
    if (hiddenMasks.length) out.push(...hiddenMasks)
    return out
  }
  get index() { return this.spatialIndex ??= new SpatialIndex(this.entries, undefined, undefined, this.ranks) }
  get overview() {
    if (!this.rootBounds) {
      const roots = this.key.document.pages.find(p => p.id === this.key.pageId)?.children || []
      const bounds: Bounds[] = []
      for (const root of roots) {
        const entry = this.islands.get(root)?.[0]
        if (entry) bounds.push(entry.bounds)
      }
      this.rootBounds = unionBounds(bounds)
    }
    return this.rootBounds
  }
}

/** Canvas-only reuse of published Editor snapshots, never mutable edit drafts.
 * Editor publishes copy-on-write documents; previews, history and imports replace
 * the document rather than mutate it. The identity guards also catch replacement
 * of its top-level containers. They do not make arbitrary mutable inputs safe.
 *
 * Retention is exactly two active scene slots, current and displayed, matching
 * Canvas's existing scene/index owners. No WeakMap, undo-history cache or extra
 * refine scene is retained. A standalone refine overview keeps only its key and
 * four-number Bounds; its temporary scene is released after the calculation.
 * Consumers only read entries and indexes (query returns a new array).
 */
const MAX_PAGE_SNAPSHOTS = 8

export class CanvasSceneSnapshots {
  private owner?: object
  private session?: number
  private pageId?: string
  private ready?: boolean
  private borrowScope: object = {}
  private current?: CanvasSceneSnapshot
  private displayed?: CanvasSceneSnapshot
  private refine?: { key: SnapshotKey; overview: Bounds }
  /** Bounded per-document LRU of inactive pages for the active immutable
   * document so multi-page switching avoids rebuilding full scene geometry and
   * SpatialIndex on recently visited pages. Cleared immediately whenever the
   * owner, session, readiness, document, containers, or geometry epoch change. */
  private readonly pageCache = new Map<string, CanvasSceneSnapshot>()

  clearInactivePages() {
    this.pageCache.clear()
  }

  private rememberPage(snapshot: CanvasSceneSnapshot | undefined) {
    if (!snapshot || !immutableDocument(snapshot.key.document)) return
    const first = this.pageCache.values().next().value as CanvasSceneSnapshot | undefined
    if (first && (
      first.key.document !== snapshot.key.document ||
      first.key.nodes !== snapshot.key.nodes ||
      first.key.pages !== snapshot.key.pages ||
      first.key.fonts !== snapshot.key.fonts ||
      first.key.geometryEpoch !== snapshot.key.geometryEpoch
    )) {
      this.pageCache.clear()
    }
    this.pageCache.delete(snapshot.key.pageId)
    this.pageCache.set(snapshot.key.pageId, snapshot)
    while (this.pageCache.size > MAX_PAGE_SNAPSHOTS) {
      const oldest = this.pageCache.keys().next().value
      if (oldest === undefined) break
      this.pageCache.delete(oldest)
    }
  }

  begin(owner: object, session: number, pageId: string, ready: boolean) {
    const scopeChanged = owner !== this.owner || session !== this.session || ready !== this.ready
    if (scopeChanged || pageId !== this.pageId) {
      if (scopeChanged) this.pageCache.clear()
      else this.rememberPage(this.current)
      this.borrowScope = {}
      this.current = this.displayed = undefined
      this.refine = undefined
      this.owner = owner; this.session = session; this.pageId = pageId; this.ready = ready
    }
  }

  private find(next: SnapshotKey) {
    return this.current && matches(this.current.key, next) ? this.current
      : this.displayed && matches(this.displayed.key, next) ? this.displayed : undefined
  }

  currentScene(document: DesignDocument, pageId: string, displayed?: DesignDocument | null) {
    const next = key(document, pageId)
    // Publish only a completely built scene. A throwing build leaves no partial
    // scene or index available to another owner.
    const cached = this.find(next)
    if (cached) return this.current = cached
    if (this.pageCache.size) {
      const pageHit = this.pageCache.get(pageId)
      if (pageHit && matches(pageHit.key, next)) {
        this.pageCache.delete(pageId)
        this.pageCache.set(pageId, pageHit)
        return this.current = pageHit
      }
      const sample = this.pageCache.values().next().value as CanvasSceneSnapshot | undefined
      if (sample && (
        sample.key.document !== next.document ||
        sample.key.nodes !== next.nodes ||
        sample.key.pages !== next.pages ||
        sample.key.fonts !== next.fonts ||
        sample.key.geometryEpoch !== next.geometryEpoch
      )) {
        this.pageCache.clear()
      }
    }
    const previous = this.current
    const current = new CanvasSceneSnapshot(next, previous, previous && relatedPoseNodeIds(previous.key.document, next.document))
    // At commit the screen can still show the previous revision. Transfer its
    // existing index to the display slot before replacing the current owner.
    if (previous && displayed === previous.key.document && matches(previous.key, key(displayed, pageId)))
      this.displayed = previous
    return this.current = current
  }

  /** Borrow only a scene already built for this published current document.
   * Keep the key and scope token, never the snapshot/entries: a later read
   * succeeds only while the same scene is still in one of the original slots.
   * Session/page/readiness ABA and font installation revoke old borrows. */
  borrowCurrentScene(document: DesignDocument, pageId: string, epoch: number): CanvasSceneBorrow | undefined {
    if (!this.ready || this.session !== epoch || this.pageId !== pageId) return
    const expected = key(document, pageId)
    if (!this.current || !matches(this.current.key, expected)) return
    const scope = this.borrowScope
    return {
      entriesFor: (nextDocument, nextPageId, nextEpoch) => {
        if (this.borrowScope !== scope || !this.ready || this.session !== epoch || nextEpoch !== epoch ||
            this.pageId !== pageId || nextPageId !== pageId || !matches(expected, key(nextDocument, nextPageId))) return
        return this.find(expected)?.entries
      },
      selectedFor: (nextDocument, nextPageId, nextEpoch, ids) => {
        if (this.borrowScope !== scope || !this.ready || this.session !== epoch || nextEpoch !== epoch ||
            this.pageId !== pageId || nextPageId !== pageId || !matches(expected, key(nextDocument, nextPageId))) return
        return this.find(expected)?.selected(ids)
      },
    }
  }

  displayedScene(document: DesignDocument | undefined, pageId: string | undefined, build = true) {
    if (!document || pageId === undefined) { this.displayed = undefined; return null }
    const next = key(document, pageId)
    const existing = this.find(next)
    if (existing || !build) {
      this.displayed = existing
      return existing ?? null
    }
    for (const prior of [this.displayed, this.current]) {
      if (!prior) continue
      const ids = relatedPoseNodeIds(prior.key.document, next.document)
      if (ids) return this.displayed = new CanvasSceneSnapshot(next, prior, ids)
    }
    if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && immutableDocument(next.document)) {
      for (const prior of [this.displayed, this.current]) {
        if (prior && immutableDocument(prior.key.document))
          return this.displayed = new CanvasSceneSnapshot(next, prior)
      }
    }
    return this.displayed = new CanvasSceneSnapshot(next)
  }

  refineOverview(document: DesignDocument, pageId: string) {
    const next = key(document, pageId)
    if (this.refine && matches(this.refine.key, next)) return this.refine.overview
    const active = this.find(next)
    const overview = active ? active.overview : rootOverview(scene(next.document, pageId))
    this.refine = { key: next, overview }
    return overview
  }
}

export function sourceScene(scene: CanvasSceneBorrow, source: (doc: DesignDocument) => DesignDocument): CanvasSceneBorrow {
  return {
    entriesFor: (doc, page, epoch) => scene.entriesFor(source(doc), page, epoch),
    selectedFor: scene.selectedFor
      ? (doc, page, epoch, ids) => scene.selectedFor?.(source(doc), page, epoch, ids)
      : undefined,
  }
}
