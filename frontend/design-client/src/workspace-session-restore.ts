import { savedCamera, type CameraState } from './camera-state'
import type { CanvasCamera } from './canvas-camera'
import type { DesktopBridge, WorkspaceBridge, WorkspaceOpened } from './desktop'
import { isProtectedPage, realPages } from './fig-document'
import { allParents, type ParentMap } from './geometry'
import { homeStorageKey, isValidHomeStorageScope } from './home-organization'
import type { DesignDocument } from './model'
import type { PreparedDocument } from './prepared-document'
import { interactivePath } from './selection-hierarchy'

type View = CanvasCamera

export const WORKSPACE_SESSION_KEY = 'forma.workspace-session.v1'
export const MAX_OPEN_TAB_VIEWS = 64
export const MAX_PERSISTED_WORKSPACE_TABS = 32
export const MAX_PERSISTED_TAB_SELECTION = 256
const MAX_PERSISTED_SESSION_BYTES = 65536
const SAFE_STORAGE_ID = /^[^\u0000-\u001f\u007f]{1,256}$/

export type WorkspaceTabView = {
  page: string
  selection: string[]
  view: View
  pageViews: Map<string, View>
  pageSelections: Map<string, string[]>
}

export type RestoredTabSelectionHint = Readonly<{
  pageId?: string
  selection: readonly string[]
}>

export type PersistedWorkspaceTab = Readonly<{
  id: string
  pageId?: string
  selection?: readonly string[]
}>

export type PersistedWorkspaceSession = Readonly<{
  version: 1
  activeId: string
  tabs: readonly PersistedWorkspaceTab[]
}>

export type RestoredWorkspaceTabMeta = Readonly<{
  id: string
  name: string
  revision: number
  pageId?: string
  selection?: readonly string[]
}>

export type RestoredWorkspaceSession = Readonly<{
  active: Readonly<{ id: string; document: PreparedDocument; opened: WorkspaceOpened }>
  tabs: readonly RestoredWorkspaceTabMeta[]
  pruned: boolean
}>

type SessionStorageRead = Pick<Storage, 'getItem'>
type SessionStorageWrite = Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'removeItem'>>
type SessionStorage = SessionStorageRead & SessionStorageWrite

function defaultSessionStorage(): SessionStorage | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    return undefined
  }
  return undefined
}

function isSafeStorageId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_STORAGE_ID.test(value)
}

/** Filter a selection to ids that still live under `pageId` in `doc`. */
export function selectionIdsOnPage(
  doc: DesignDocument,
  pageId: string,
  ids: readonly string[],
  parents: ParentMap = allParents(doc),
): string[] {
  if (!ids.length) return []
  const pageIds = new Set(doc.pages.map(item => item.id))
  const seen = new Set<string>()
  return ids.filter(id => {
    if (seen.has(id) || !doc.nodes[id]) return false
    let current = id
    for (let depth = 0; depth < 256; depth++) {
      const parent = parents.get(current)
      if (!parent) return false
      if (pageIds.has(parent)) {
        if (parent !== pageId) return false
        seen.add(id)
        return true
      }
      if (!doc.nodes[parent]) return false
      current = parent
    }
    return false
  })
}

/** Validate an active-page selection for tab switch or cold-start restore. */
export function resolveRestoredActiveSelection(
  doc: DesignDocument,
  pageId: string,
  ids: readonly string[],
  parents: ParentMap = allParents(doc),
): string[] {
  if (!ids.length || isProtectedPage(doc, pageId)) return []
  if (!realPages(doc).some(page => page.id === pageId)) return []
  const seen = new Set<string>()
  return ids.filter(id => {
    if (seen.has(id)) return false
    if (!interactivePath(doc, pageId, id, true, parents).length) return false
    seen.add(id)
    return true
  })
}

export function captureWorkspaceTabView(input: {
  doc: DesignDocument
  page: string
  selection: readonly string[]
  view: View
  pageViews: ReadonlyMap<string, View>
  pageSelections: ReadonlyMap<string, readonly string[]>
  inViewScope: boolean
  inSelectionScope: boolean
  parents: ParentMap
}): WorkspaceTabView {
  const validPages = new Set(input.doc.pages.map(item => item.id))
  const nextPageViews = new Map<string, View>()
  if (input.inViewScope) {
    for (const [pageId, view] of input.pageViews) {
      if (!validPages.has(pageId)) continue
      const normalized = savedCamera(view)
      if (normalized) nextPageViews.set(pageId, { ...normalized })
    }
  }
  const activeView = savedCamera(input.view) ?? { ...input.view }
  nextPageViews.set(input.page, { ...activeView })

  const nextPageSelections = new Map<string, string[]>()
  if (input.inSelectionScope) {
    for (const [pageId, ids] of input.pageSelections) {
      if (!validPages.has(pageId) || !ids.length) continue
      const filtered = selectionIdsOnPage(input.doc, pageId, ids, input.parents)
      if (filtered.length) nextPageSelections.set(pageId, filtered)
    }
  }
  const activeSelection = selectionIdsOnPage(input.doc, input.page, input.selection, input.parents)
  if (activeSelection.length) nextPageSelections.set(input.page, activeSelection)
  else nextPageSelections.delete(input.page)

  return {
    page: input.page,
    selection: [...activeSelection],
    view: { ...activeView },
    pageViews: nextPageViews,
    pageSelections: nextPageSelections,
  }
}

export function rememberWorkspaceTabView(map: Map<string, WorkspaceTabView>, docId: string, entry: WorkspaceTabView) {
  map.delete(docId)
  map.set(docId, entry)
  while (map.size > MAX_OPEN_TAB_VIEWS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function applyRestoredPageStates(input: {
  doc: DesignDocument
  activePage: string
  sourcePageViews: ReadonlyMap<string, View>
  sourcePageSelections: ReadonlyMap<string, readonly string[]>
  targetPageViews: Map<string, View>
  targetPageSelections: Map<string, string[]>
  parents: ParentMap
}) {
  const validPages = new Set(
    realPages(input.doc)
      .filter(page => !isProtectedPage(input.doc, page.id))
      .map(page => page.id),
  )
  for (const [pageId, view] of input.sourcePageViews) {
    if (pageId === input.activePage || !validPages.has(pageId)) continue
    const normalized = savedCamera(view)
    if (normalized) input.targetPageViews.set(pageId, { ...normalized })
  }
  for (const [pageId, ids] of input.sourcePageSelections) {
    if (!validPages.has(pageId) || !ids.length) continue
    const filtered = selectionIdsOnPage(input.doc, pageId, ids, input.parents)
    if (filtered.length) input.targetPageSelections.set(pageId, filtered)
  }
}

export function workspaceSessionStorageKey(scope?: string | null): string | undefined {
  return homeStorageKey(WORKSPACE_SESSION_KEY, scope)
}

export function sanitizePersistedWorkspaceSession(raw: unknown): PersistedWorkspaceSession | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.version !== 1 || !Array.isArray(record.tabs)) return undefined
  const seenTabs = new Set<string>()
  const tabs: PersistedWorkspaceTab[] = []
  for (const item of record.tabs) {
    if (tabs.length >= MAX_PERSISTED_WORKSPACE_TABS) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    if (!isSafeStorageId(entry.id) || seenTabs.has(entry.id)) continue
    seenTabs.add(entry.id)
    const pageId = isSafeStorageId(entry.pageId) ? entry.pageId : undefined
    let selection: readonly string[] | undefined
    if (Array.isArray(entry.selection)) {
      const seenSelection = new Set<string>()
      const validIds: string[] = []
      for (const id of entry.selection) {
        if (validIds.length >= MAX_PERSISTED_TAB_SELECTION) break
        if (isSafeStorageId(id) && !seenSelection.has(id)) {
          seenSelection.add(id)
          validIds.push(id)
        }
      }
      if (validIds.length) selection = Object.freeze(validIds)
    }
    tabs.push(Object.freeze({
      id: entry.id,
      ...(pageId ? { pageId } : {}),
      ...(selection ? { selection } : {}),
    }))
  }
  if (!tabs.length) return undefined
  const activeId = isSafeStorageId(record.activeId) && seenTabs.has(record.activeId)
    ? record.activeId
    : tabs[tabs.length - 1].id
  return Object.freeze({ version: 1, activeId, tabs: Object.freeze(tabs) })
}

export function readPersistedWorkspaceSession(
  scope?: string | null,
  storage: SessionStorageRead | undefined = defaultSessionStorage(),
): PersistedWorkspaceSession | undefined {
  const key = workspaceSessionStorageKey(scope)
  if (!key || !storage) return undefined
  try {
    const raw = storage.getItem(key)
    if (!raw || raw.length > MAX_PERSISTED_SESSION_BYTES) return undefined
    return sanitizePersistedWorkspaceSession(JSON.parse(raw))
  } catch {
    return undefined
  }
}

export function writePersistedWorkspaceSession(
  session: PersistedWorkspaceSession | null,
  scope?: string | null,
  storage: SessionStorageWrite | undefined = defaultSessionStorage(),
): boolean {
  const key = workspaceSessionStorageKey(scope)
  if (!key || !storage) return false
  try {
    const clean = session ? sanitizePersistedWorkspaceSession(session) : undefined
    if (!clean) {
      if (typeof storage.removeItem === 'function') storage.removeItem(key)
      else storage.setItem(key, '')
      return true
    }
    const encoded = JSON.stringify(clean)
    if (encoded.length > MAX_PERSISTED_SESSION_BYTES) return false
    storage.setItem(key, encoded)
    return true
  } catch {
    return false
  }
}

export function prunePersistedWorkspaceTab(
  id: string,
  scope?: string | null,
  storage: SessionStorage | undefined = defaultSessionStorage(),
): void {
  const existing = readPersistedWorkspaceSession(scope, storage)
  if (!existing || !existing.tabs.some(tab => tab.id === id)) return
  const remaining = existing.tabs.filter(tab => tab.id !== id)
  if (!remaining.length) {
    writePersistedWorkspaceSession(null, scope, storage)
    return
  }
  const activeId = remaining.some(tab => tab.id === existing.activeId)
    ? existing.activeId
    : remaining[remaining.length - 1].id
  writePersistedWorkspaceSession({ version: 1, activeId, tabs: remaining }, scope, storage)
}

export function buildPersistedWorkspaceSession(input: {
  activeId: string
  tabs: readonly { id: string; persisted: boolean }[]
  excludeIds?: ReadonlySet<string>
  tabState: (id: string) => { pageId?: string; selection?: readonly string[] } | undefined
}): PersistedWorkspaceSession | undefined {
  const tabs: PersistedWorkspaceTab[] = []
  for (const tab of input.tabs) {
    if (!tab.persisted || input.excludeIds?.has(tab.id)) continue
    const state = input.tabState(tab.id)
    tabs.push({
      id: tab.id,
      ...(state?.pageId ? { pageId: state.pageId } : {}),
      ...(state?.selection?.length ? { selection: state.selection } : {}),
    })
  }
  if (!tabs.length) return undefined
  return sanitizePersistedWorkspaceSession({ version: 1, activeId: input.activeId, tabs })
}

export async function resolveRestorableWorkspaceTabs(
  store: WorkspaceBridge,
  manifest: PersistedWorkspaceSession,
  parse: (json: string) => Promise<PreparedDocument>,
): Promise<RestoredWorkspaceSession | undefined> {
  type Candidate = {
    id: string
    name: string
    revision: number
    pageId?: string
    selection?: readonly string[]
    opened?: WorkspaceOpened
  }
  const surviving: Candidate[] = []
  let active: { id: string; document: PreparedDocument; opened: WorkspaceOpened } | undefined
  let pruned = false

  const tryOpenAndParse = async (id: string, preloaded?: WorkspaceOpened) => {
    try {
      let opened = preloaded
      if (!opened) {
        const res = await store.open({ id })
        if (res.status !== 'ok' || res.deleted || res.id !== id || !Number.isSafeInteger(res.revision) || res.revision < 1) {
          return undefined
        }
        opened = res
      }
      const document = await parse(opened.documentJson)
      if (document.id !== id) return undefined
      return { id, document, opened }
    } catch {
      return undefined
    }
  }

  for (const entry of manifest.tabs) {
    if (entry.id === manifest.activeId) {
      const loaded = await tryOpenAndParse(entry.id)
      if (loaded) {
        active = loaded
        surviving.push({
          id: entry.id,
          name: loaded.opened.name,
          revision: loaded.opened.revision,
          ...(entry.pageId ? { pageId: entry.pageId } : {}),
          ...(entry.selection?.length ? { selection: entry.selection } : {}),
        })
      } else {
        pruned = true
      }
      continue
    }
    try {
      const res = store.head ? await store.head({ id: entry.id }) : await store.open({ id: entry.id })
      if (res.status === 'ok' && !res.deleted && res.id === entry.id && Number.isSafeInteger(res.revision) && res.revision >= 1) {
        const openedDoc: WorkspaceOpened | undefined = 'documentJson' in res && typeof res.documentJson === 'string'
          ? { id: res.id, name: res.name, revision: res.revision, hash: res.hash, updatedAt: res.updatedAt, deleted: res.deleted, documentJson: res.documentJson }
          : undefined
        surviving.push({
          id: entry.id,
          name: res.name,
          revision: res.revision,
          ...(entry.pageId ? { pageId: entry.pageId } : {}),
          ...(entry.selection?.length ? { selection: entry.selection } : {}),
          ...(openedDoc ? { opened: openedDoc } : {}),
        })
      } else {
        pruned = true
      }
    } catch {
      pruned = true
    }
  }

  if (!active) {
    for (let i = surviving.length - 1; i >= 0; i--) {
      const candidate = surviving[i]
      const loaded = await tryOpenAndParse(candidate.id, candidate.opened)
      if (loaded) {
        active = loaded
        candidate.name = loaded.opened.name
        candidate.revision = loaded.opened.revision
        break
      }
      surviving.splice(i, 1)
      pruned = true
    }
  }

  if (!active || !surviving.length) return undefined
  return {
    active,
    tabs: surviving.map(({ id, name, revision, pageId, selection }) => ({
      id,
      name,
      revision,
      ...(pageId ? { pageId } : {}),
      ...(selection?.length ? { selection } : {}),
    })),
    pruned,
  }
}

export function snapshotWorkspaceTabState(input: {
  id: string
  currentDoc: DesignDocument
  currentPage: string
  currentSelection: readonly string[]
  parents: () => ParentMap
  tabViews: ReadonlyMap<string, WorkspaceTabView>
  restoredHints: ReadonlyMap<string, RestoredTabSelectionHint>
}): { pageId?: string; selection?: readonly string[] } | undefined {
  if (input.id === input.currentDoc.id) {
    const selection = selectionIdsOnPage(input.currentDoc, input.currentPage, input.currentSelection, input.parents())
    return { pageId: input.currentPage, ...(selection.length ? { selection } : {}) }
  }
  const live = input.tabViews.get(input.id)
  if (live) return { pageId: live.page, ...(live.selection.length ? { selection: live.selection } : {}) }
  const seeded = input.restoredHints.get(input.id)
  return seeded
    ? { ...(seeded.pageId ? { pageId: seeded.pageId } : {}), ...(seeded.selection.length ? { selection: seeded.selection } : {}) }
    : undefined
}

export function resolveTabLoadTarget(input: {
  doc: DesignDocument
  previousPage: string
  previousSelection: readonly string[]
  previousView: View
  preserveView: boolean
  restoreTabView: boolean
  rememberViewport: boolean
  tabViews: ReadonlyMap<string, WorkspaceTabView>
  restoredHints: Map<string, RestoredTabSelectionHint>
  cameraState: CameraState
}) {
  const { doc, preserveView, restoreTabView } = input
  const visiblePages = realPages(doc)
  const visiblePage = (id: unknown) =>
    typeof id === 'string' && !isProtectedPage(doc, id) && visiblePages.some(page => page.id === id) ? id : undefined
  const tabView = restoreTabView && !preserveView ? input.tabViews.get(doc.id) : undefined
  const remember = !preserveView && input.rememberViewport
  const restoredHint = restoreTabView && !tabView && remember ? input.restoredHints.get(doc.id) : undefined
  const tabPage = visiblePage(tabView?.page)
  const restoredPage = visiblePage(restoredHint?.pageId)
  const pageIds = doc.pages.map(page => page.id)
  const saved = remember
    ? (restoredPage ? input.cameraState.recall(doc.id, pageIds, restoredPage) : input.cameraState.recall(doc.id, pageIds))
    : undefined
  const sketch = doc.designSystem?.sketchContainers
  const archivedIndex = sketch?.currentPageIndex
  const archivedPage = typeof sketch?.sketchCurrentPageId === 'string'
    ? sketch.sketchCurrentPageId
    : typeof archivedIndex === 'number' && Number.isSafeInteger(archivedIndex) ? doc.pages[archivedIndex]?.id : undefined
  const page = tabPage ?? visiblePage(saved?.pageId) ?? restoredPage
    ?? (preserveView ? visiblePage(input.previousPage) : undefined)
    ?? visiblePage(archivedPage) ?? visiblePages[0]?.id ?? doc.pages[0].id
  const selection = preserveView
    ? resolveRestoredActiveSelection(doc, page, input.previousSelection)
    : tabPage && tabView
      ? resolveRestoredActiveSelection(doc, tabPage, tabView.selection)
      : restoredHint && restoredPage && page === restoredPage
        ? resolveRestoredActiveSelection(doc, page, restoredHint.selection)
        : []
  const view = (tabPage && tabView?.view) || saved?.view || (preserveView ? input.previousView : { x: 40, y: 40, zoom: 1 })
  if (restoredHint && restoredPage && page === restoredPage) input.restoredHints.delete(doc.id)
  return { tabView, saved, page, selection, view }
}

export class WorkspaceSessionScopeResolver {
  private scope: string | null | undefined
  private resolved: boolean
  private pending?: Promise<string | null | undefined>
  constructor(private readonly bridge: Pick<DesktopBridge, 'workspaceRoot'>) {
    this.scope = bridge.workspaceRoot ? null : undefined
    this.resolved = !bridge.workspaceRoot
  }
  get current() { return this.scope }
  get isResolved() { return this.resolved }
  resolve(): Promise<string | null | undefined> {
    if (this.resolved) return Promise.resolve(this.scope)
    return this.pending ??= this.readScope()
  }
  private async readScope() {
    try {
      const root = this.bridge.workspaceRoot
      if (typeof root?.status !== 'function') this.scope = undefined
      else {
        const res = await root.status()
        this.scope = res?.status === 'ok' && isValidHomeStorageScope(res.workspaceId) ? res.workspaceId : null
      }
    } catch {
      this.scope = null
    }
    this.resolved = true
    return this.scope
  }
}

export function attachPageHideListener(listener: () => void): (() => void) | undefined {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || typeof window.removeEventListener !== 'function') {
    return undefined
  }
  const remove = window.removeEventListener.bind(window)
  window.addEventListener('pagehide', listener)
  return () => remove('pagehide', listener)
}
