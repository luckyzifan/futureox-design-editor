import type { Bounds, DesignDocument } from './model'
import { scene, sceneRootId, SpatialIndex, unionBounds, type SceneEntry } from './geometry'
import { pickingGeometryEpoch } from './kernel/picking'
import { documentPatch } from './document-patch'
import { relatedPoseNodeIds } from './kernel/interaction-document-source'

type SnapshotKey = {
  document: DesignDocument
  nodes: DesignDocument['nodes']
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
}

function key(document: DesignDocument, pageId: string): SnapshotKey {
  return { document, nodes: document.nodes, pages: document.pages, fonts: document.fonts,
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

class CanvasSceneSnapshot {
  private spatialIndex?: SpatialIndex
  private rootBounds?: Bounds
  private sceneEntries?: SceneEntry[]
  private readonly rootForId: ReadonlyMap<string, string>
  private readonly ranks: ReadonlyMap<string, number>
  private readonly islands: Map<string, Map<string, SceneEntry>>
  constructor(readonly key: SnapshotKey, previous?: CanvasSceneSnapshot, poseIds?: ReadonlySet<string>) {
    const incremental = previous && previous.key.pageId===key.pageId && previous.key.pages===key.pages &&
      previous.key.fonts===key.fonts && previous.key.geometryEpoch===key.geometryEpoch
        ? this.changedRoots(previous, poseIds) : undefined
    const group = (entries: Iterable<SceneEntry>) => {
      const islands = new Map<string, Map<string, SceneEntry>>()
      for (const entry of entries) {
        const root = sceneRootId(entry)
        let island = islands.get(root)
        if (!island) islands.set(root, island = new Map())
        island.set(entry.id, entry)
      }
      return islands
    }
    if (incremental && previous) {
      this.islands = new Map(previous.islands)
      const rebuilt = group(incremental.size ? scene(key.document, key.pageId, incremental) : [])
      const removed: SceneEntry[] = [], added: SceneEntry[] = []
      let stableRanks = true
      for (const root of incremental) {
        const before = [...(previous.islands.get(root)?.values() || [])]
        const next = rebuilt.get(root)
        const after = [...(next?.values() || [])]
        if (before.length !== after.length || before.some((e, i) => e.id !== after[i].id)) stableRanks = false
        for (const entry of before) removed.push(entry)
        for (const entry of after) added.push(entry)
        if (next) this.islands.set(root, next)
        else this.islands.delete(root)
      }
      if (stableRanks) {
        this.rootForId = previous.rootForId
        this.ranks = previous.ranks
        if (!incremental.size) {
          this.sceneEntries = previous.sceneEntries
          this.spatialIndex = previous.spatialIndex
          this.rootBounds = previous.rootBounds
        } else if (previous.spatialIndex) {
          this.spatialIndex = new SpatialIndex(this.entries, previous.spatialIndex, { removed, added })
        }
        return
      }
      if (previous.spatialIndex) this.spatialIndex = new SpatialIndex(this.entries, previous.spatialIndex)
    } else {
      this.sceneEntries = scene(key.document, key.pageId)
      this.islands = group(this.sceneEntries)
    }
    this.rootForId = new Map(this.entries.map(e => [e.id, sceneRootId(e)]))
    this.ranks = new Map(this.entries.map((e, index) => [e.id, index]))
  }
  private changedRoots(previous: CanvasSceneSnapshot, poseIds?: ReadonlySet<string>): Set<string> | undefined {
    const before = previous.key.document, after = this.key.document
    if (before.id !== after.id) return
    let changed: Iterable<string>
    if (poseIds) changed = poseIds
    else {
      const patch = documentPatch(before, after)
      if (Object.keys(patch.fields).some(key => key !== 'name' && key !== 'schemaVersion')) return
      changed = Object.keys(patch.nodes)
    }
    const roots = new Set<string>()
    for (const id of changed) {
      const a=before.nodes[id],b=after.nodes[id],root=previous.rootForId.get(id)
      if(!a||!b||!root||a.children.length!==b.children.length||a.children.some((child,i)=>child!==b.children[i]))return
      roots.add(root)
    }
    return roots
  }
  get entries(): SceneEntry[] {
    return this.sceneEntries ??= (this.key.document.pages.find(p => p.id === this.key.pageId)?.children || [])
      .flatMap(root => [...(this.islands.get(root)?.values() || [])])
  }
  entry(id: string) {
    const root = this.rootForId.get(id)
    return root === undefined ? undefined : this.islands.get(root)?.get(id)
  }
  selected(ids: readonly string[]) {
    return [...new Set(ids)].flatMap(id => {
      const entry = this.entry(id)
      return entry ? [entry] : []
    }).sort((a, b) => this.ranks.get(a.id)! - this.ranks.get(b.id)!)
  }
  get index() { return this.spatialIndex ??= new SpatialIndex(this.entries) }
  get overview() { return this.rootBounds ??= rootOverview(this.entries) }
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
export class CanvasSceneSnapshots {
  private owner?: object
  private session?: number
  private pageId?: string
  private ready?: boolean
  private borrowScope: object = {}
  private current?: CanvasSceneSnapshot
  private displayed?: CanvasSceneSnapshot
  private refine?: { key: SnapshotKey; overview: Bounds }

  begin(owner: object, session: number, pageId: string, ready: boolean) {
    if (owner !== this.owner || session !== this.session || pageId !== this.pageId || ready !== this.ready) {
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
    const previous = this.current
    const current = new CanvasSceneSnapshot(next, previous, previous && relatedPoseNodeIds(previous.key.document, document))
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
    return { entriesFor: (nextDocument, nextPageId, nextEpoch) => {
      if (this.borrowScope !== scope || !this.ready || this.session !== epoch || nextEpoch !== epoch ||
          this.pageId !== pageId || nextPageId !== pageId || !matches(expected, key(nextDocument, nextPageId))) return
      return this.find(expected)?.entries
    } }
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
      const ids = relatedPoseNodeIds(prior.key.document, document)
      if (ids) return this.displayed = new CanvasSceneSnapshot(next, prior, ids)
    }
    return this.displayed = new CanvasSceneSnapshot(next)
  }

  refineOverview(document: DesignDocument, pageId: string) {
    const next = key(document, pageId)
    if (this.refine && matches(this.refine.key, next)) return this.refine.overview
    const active = this.find(next)
    const overview = active ? active.overview : rootOverview(scene(document, pageId))
    this.refine = { key: next, overview }
    return overview
  }
}
