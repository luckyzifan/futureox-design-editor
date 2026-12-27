/** Local file-browser organization. Folder membership and stars live beside the
 * documents; they never change document bytes. Drafts are saved designs that
 * have not been moved into a folder, matching the public Figma file browser. */

import { resourceLimits } from './resource-budget'

export type HomeFolder = { id: string; name: string; parentId?: string }
export type HomeOrganization = {
  folders: HomeFolder[]
  membership: Record<string, string>
  starred: string[]
  /** Folders pinned for one-click access in the Home sidebar. */
  pinnedFolders?: string[]
  /** Pinned documents shown first in Home. */
  pinnedDocuments?: string[]
}
export type HomeSection = 'recent' | 'drafts' | 'starred' | 'projects' | 'templates' | 'libraries' | 'trash'
export type HomeFileFormat = 'fd' | 'fig' | 'sketch'
export type HomeSortKey = 'updated' | 'created' | 'name'
export type HomeSortDirection = 'asc' | 'desc'

export const HOME_ORGANIZATION_KEY = 'futureox.home.organization.v1'
const homeOrgLimits = resourceLimits()
const MAX_FOLDERS = homeOrgLimits.maxHomeFolders
const MAX_NAME = 80
const MAX_STARRED = homeOrgLimits.maxHomeStarred
const MAX_MEMBERSHIPS = homeOrgLimits.maxHomeFolders * 64
const ID = /^[0-9a-zA-Z._:-]{1,80}$/
const STORAGE_SCOPE = /^[0-9a-zA-Z._:-]{1,128}$/

/** Home metadata is browser-local for the web build and scoped to an opaque
 * workspace ID in desktop. `undefined` keeps the legacy unscoped key for
 * standalone/web callers; `null` or an invalid scope fails closed with no
 * persistent storage, so one workspace can never read or delete another's data. */
export function isValidHomeStorageScope(scope: unknown): scope is string {
  return typeof scope === 'string' && STORAGE_SCOPE.test(scope)
}

export function homeStorageKey(baseKey: string, scope?: string | null): string | undefined {
  if (scope === undefined) return baseKey
  if (!isValidHomeStorageScope(scope)) return undefined
  return `${baseKey}.workspace.${scope}`
}

export function homeOrganizationStorageKey(scope?: string | null): string | undefined {
  return homeStorageKey(HOME_ORGANIZATION_KEY, scope)
}

export function homeFileFormat(name: string, explicit?: HomeFileFormat): HomeFileFormat {
  if (explicit) return explicit
  const lower = name.trim().toLowerCase()
  if (lower.endsWith('.fig') || lower.endsWith('.jam') || lower.endsWith('.deck')) return 'fig'
  if (lower.endsWith('.sketch')) return 'sketch'
  return 'fd'
}

export function homeUsesFinderReveal(platform: string): boolean {
  return /Mac|iPhone|iPad/i.test(platform)
}

function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const name = value.replace(/[\u0000-\u001f]/g, '').trim()
  if (!name || name.length > MAX_NAME) return
  return name
}

const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype'])

function cleanId(value: unknown): string | undefined {
  if (typeof value !== 'string' || !ID.test(value)) return undefined
  if (FORBIDDEN_IDS.has(value) || Object.hasOwn(Object.prototype, value)) return undefined
  return value
}

function membershipFolder(membership: Readonly<Record<string, string>>, id: string): string | undefined {
  return Object.hasOwn(membership, id) ? membership[id] : undefined
}

/** Corrupt or oversized organization data becomes an empty browser, not a throw. */
export function parseHomeOrganization(raw: unknown): HomeOrganization {
  if (!raw || typeof raw !== 'object') return { folders: [], membership: {}, starred: [] }
  const record = raw as { folders?: unknown; membership?: unknown; starred?: unknown; pinnedFolders?: unknown; pinnedDocuments?: unknown }
  const rawFolders: Array<HomeFolder & { rawParent?: string }> = []
  const seen = new Set<string>()
  if (Array.isArray(record.folders)) {
    for (const item of record.folders) {
      if (rawFolders.length >= MAX_FOLDERS || !item || typeof item !== 'object') continue
      const id = cleanId((item as { id?: unknown }).id)
      const name = cleanName((item as { name?: unknown }).name)
      if (!id || !name || seen.has(id)) continue
      seen.add(id)
      const rawParent = cleanId((item as { parentId?: unknown }).parentId)
      rawFolders.push({ id, name, ...(rawParent && rawParent !== id ? { rawParent } : {}) })
    }
  }
  const folderIds = new Set(rawFolders.map(folder => folder.id))
  const parentById = new Map<string, string>()
  for (const folder of rawFolders) {
    if (!folder.rawParent || !folderIds.has(folder.rawParent) || folder.rawParent === folder.id) continue
    parentById.set(folder.id, folder.rawParent)
  }
  // Break cycles deterministically; cyclic edges become root folders.
  for (const folder of rawFolders) {
    const visited = new Set<string>([folder.id])
    let current = parentById.get(folder.id)
    while (current) {
      if (visited.has(current)) { parentById.delete(folder.id); break }
      visited.add(current)
      current = parentById.get(current)
    }
  }
  const folders: HomeFolder[] = rawFolders.map(({ rawParent: _rawParent, ...folder }) => {
    const parentId = parentById.get(folder.id)
    return parentId ? { ...folder, parentId } : folder
  })
  const membership: Record<string, string> = {}
  if (record.membership && typeof record.membership === 'object') {
    for (const [key, value] of Object.entries(record.membership)) {
      if (Object.keys(membership).length >= MAX_MEMBERSHIPS) break
      const id = cleanId(key)
      const folder = cleanId(value)
      if (!id || !folder || !seen.has(folder)) continue
      membership[id] = folder
    }
  }
  const starred: string[] = []
  if (Array.isArray(record.starred)) {
    const have = new Set<string>()
    for (const item of record.starred) {
      if (starred.length >= MAX_STARRED) break
      const id = cleanId(item)
      if (!id || have.has(id)) continue
      have.add(id)
      starred.push(id)
    }
  }
  let pinnedFolders: string[] | undefined
  if (Array.isArray(record.pinnedFolders)) {
    const have = new Set<string>()
    for (const item of record.pinnedFolders) {
      if (pinnedFolders && pinnedFolders.length >= MAX_FOLDERS) break
      const id = cleanId(item)
      if (!id || !seen.has(id) || have.has(id)) continue
      have.add(id)
      if (!pinnedFolders) pinnedFolders = []
      pinnedFolders.push(id)
    }
  }
  let pinnedDocuments: string[] | undefined
  if (Array.isArray(record.pinnedDocuments)) {
    const have = new Set<string>()
    for (const item of record.pinnedDocuments) {
      if (pinnedDocuments && pinnedDocuments.length >= MAX_STARRED) break
      const id = cleanId(item)
      if (!id || have.has(id)) continue
      have.add(id)
      if (!pinnedDocuments) pinnedDocuments = []
      pinnedDocuments.push(id)
    }
  }
  return { folders, membership, starred, ...(pinnedFolders ? { pinnedFolders } : {}), ...(pinnedDocuments ? { pinnedDocuments } : {}) }
}

export function loadHomeOrganization(storage: Pick<Storage, 'getItem'> | null | undefined, scope?: string | null): HomeOrganization {
  const key = homeOrganizationStorageKey(scope)
  if (!storage || !key) return { folders: [], membership: {}, starred: [] }
  try { return parseHomeOrganization(JSON.parse(storage.getItem(key) || 'null')) }
  catch { return { folders: [], membership: {}, starred: [] } }
}

export function saveHomeOrganization(storage: Pick<Storage, 'setItem'> | null | undefined, organization: HomeOrganization, scope?: string | null): boolean {
  const key = homeOrganizationStorageKey(scope)
  if (!storage || !key) return false
  try {
    storage.setItem(key, JSON.stringify(parseHomeOrganization(organization)))
    return true
  } catch {
    return false
  }
}

export function createHomeFolder(organization: HomeOrganization, name: string, id: string, parentId?: string | null): HomeOrganization {
  const clean = cleanName(name)
  const folderId = cleanId(id)
  if (!clean || !folderId) return organization
  if (organization.folders.length >= MAX_FOLDERS || organization.folders.some(folder => folder.id === folderId)) return organization
  const parent = parentId ? cleanId(parentId) : undefined
  if (parentId && (!parent || parent === folderId || !organization.folders.some(folder => folder.id === parent))) return organization
  return { ...organization, folders: [...organization.folders, { id: folderId, name: clean, ...(parent ? { parentId: parent } : {}) }] }
}

export function renameHomeFolder(organization: HomeOrganization, id: string, name: string): HomeOrganization {
  const folderId = cleanId(id)
  const clean = cleanName(name)
  if (!folderId || !clean) return organization
  const existing = organization.folders.find(folder => folder.id === folderId)
  if (!existing || existing.name === clean) return organization
  return { ...organization, folders: organization.folders.map(folder => folder.id === folderId ? { ...folder, name: clean } : folder) }
}

/** Deleting a folder returns its designs to Drafts. It does not delete designs. */
export function deleteHomeFolder(organization: HomeOrganization, id: string): HomeOrganization {
  const target = organization.folders.find(folder => folder.id === id)
  const hasChildRef = organization.folders.some(folder => folder.parentId === id)
  const hasMembershipRef = Object.values(organization.membership).includes(id)
  const hasPinnedRef = organization.pinnedFolders?.includes(id) ?? false
  if (!target && !hasChildRef && !hasMembershipRef && !hasPinnedRef) return organization
  const membership: Record<string, string> = {}
  for (const [file, folder] of Object.entries(organization.membership)) if (folder !== id) membership[file] = folder
  const grandparent = target?.parentId
  const surviving = organization.folders.filter(folder => folder.id !== id)
  const survivingById = new Map(surviving.map(folder => [folder.id, folder]))
  const canPromoteTo = (childId: string, candidateParent: string | undefined): candidateParent is string => {
    if (!candidateParent || candidateParent === id || candidateParent === childId) return false
    if (!survivingById.has(candidateParent)) return false
    const visited = new Set<string>([childId])
    let cursor: string | undefined = candidateParent
    while (cursor) {
      if (visited.has(cursor)) return false
      visited.add(cursor)
      cursor = survivingById.get(cursor)?.parentId
    }
    return true
  }
  const folders = surviving.map(folder => {
    if (folder.parentId !== id) return folder
    if (canPromoteTo(folder.id, grandparent)) return { ...folder, parentId: grandparent }
    const { parentId: _parentId, ...root } = folder
    return root
  })
  const next: HomeOrganization = { ...organization, folders, membership }
  if (organization.pinnedFolders) {
    const pinnedFolders = organization.pinnedFolders.filter(folder => folder !== id)
    if (pinnedFolders.length) next.pinnedFolders = pinnedFolders
    else delete next.pinnedFolders
  }
  return next
}

export function toggleHomeDocumentPin(organization: HomeOrganization, id: string): HomeOrganization {
  const documentId = cleanId(id)
  if (!documentId) return organization
  const current = organization.pinnedDocuments ?? []
  const pinnedDocuments = current.includes(documentId)
    ? current.filter(item => item !== documentId)
    : current.length >= MAX_STARRED ? current : [...current, documentId]
  if (pinnedDocuments === current || (pinnedDocuments.length === current.length && pinnedDocuments.every((item, index) => item === current[index]))) return organization
  const next: HomeOrganization = { ...organization }
  if (pinnedDocuments.length) next.pinnedDocuments = pinnedDocuments
  else delete next.pinnedDocuments
  return next
}

export function toggleHomePin(organization: HomeOrganization, id: string): HomeOrganization {
  const folderId = cleanId(id)
  if (!folderId || !organization.folders.some(folder => folder.id === folderId)) return organization
  const current = organization.pinnedFolders ?? []
  const pinnedFolders = current.includes(folderId)
    ? current.filter(folder => folder !== folderId)
    : current.length >= MAX_FOLDERS ? current : [...current, folderId]
  if (pinnedFolders === current || (pinnedFolders.length === current.length && pinnedFolders.every((folder, index) => folder === current[index]))) return organization
  const next: HomeOrganization = { ...organization }
  if (pinnedFolders.length) next.pinnedFolders = pinnedFolders
  else delete next.pinnedFolders
  return next
}

export type RestoreHomeFolderOptions = {
  /** Direct child folders that were promoted when this folder was deleted. */
  childFolderIds?: readonly string[]
  /** Parent id that deleted children were promoted to (undefined for root). */
  promotedParentId?: string
  /** Whether this folder was pinned in `pinnedFolders` before deletion. */
  pinned?: boolean
  /** Original index in `pinnedFolders` before deletion. */
  pinnedIndex?: number
}

/** Undo a folder deletion without clobbering newer folder moves or stars. */
export function restoreHomeFolder(
  organization: HomeOrganization,
  folder: HomeFolder,
  removedMembership: Readonly<Record<string, string>>,
  options?: RestoreHomeFolderOptions,
): HomeOrganization {
  const clean = cleanId(folder.id)
  const name = cleanName(folder.name)
  if (!clean || !name || organization.folders.some(item => item.id === clean) || organization.folders.length >= MAX_FOLDERS) return organization
  const membership = { ...organization.membership }
  for (const [file, folderId] of Object.entries(removedMembership)) {
    if (folderId !== clean) continue
    const cleanFile = cleanId(file)
    if (!cleanFile || membershipFolder(membership, cleanFile)) continue
    if (Object.keys(membership).length >= MAX_MEMBERSHIPS) break
    membership[cleanFile] = clean
  }
  const parentId = folder.parentId && folder.parentId !== clean && organization.folders.some(item => item.id === folder.parentId) ? folder.parentId : undefined
  const restored: HomeFolder = { id: clean, name, ...(parentId ? { parentId } : {}) }
  const nextFolders = [...organization.folders, restored]
  const childSet = options?.childFolderIds?.length ? new Set(options.childFolderIds.map(cleanId).filter(Boolean)) : null
  if (childSet?.size) {
    const parentById = new Map(nextFolders.map(item => [item.id, item.parentId]))
    const expectedPromotedParent = options && 'promotedParentId' in options ? options.promotedParentId : parentId
    const ancestorsOfRestored = new Set<string>([clean])
    let cursor = parentId
    while (cursor && !ancestorsOfRestored.has(cursor)) {
      ancestorsOfRestored.add(cursor)
      cursor = parentById.get(cursor)
    }
    for (let index = 0; index < nextFolders.length; index++) {
      const candidate = nextFolders[index]
      if (!childSet.has(candidate.id) || ancestorsOfRestored.has(candidate.id)) continue
      if (candidate.parentId !== expectedPromotedParent) continue
      nextFolders[index] = { ...candidate, parentId: clean }
    }
  }
  const next: HomeOrganization = { ...organization, folders: nextFolders, membership }
  if (options?.pinned) {
    const currentPinned = organization.pinnedFolders ?? []
    if (!currentPinned.includes(clean) && currentPinned.length < MAX_FOLDERS) {
      const insertAt = typeof options.pinnedIndex === 'number' && Number.isInteger(options.pinnedIndex) && options.pinnedIndex >= 0
        ? Math.min(options.pinnedIndex, currentPinned.length)
        : currentPinned.length
      const pinnedFolders = [...currentPinned]
      pinnedFolders.splice(insertAt, 0, clean)
      next.pinnedFolders = pinnedFolders
    }
  }
  return next
}

export function moveHomeEntries(organization: HomeOrganization, ids: readonly string[], folderId: string | null): HomeOrganization {
  const membership = { ...organization.membership }
  const known = folderId === null || organization.folders.some(folder => folder.id === folderId)
  if (!known) return organization
  for (const id of ids) {
    const clean = cleanId(id)
    if (!clean) continue
    if (folderId === null) delete membership[clean]
    else if (Object.keys(membership).length < MAX_MEMBERSHIPS || membershipFolder(membership, clean)) membership[clean] = folderId
  }
  return { ...organization, membership }
}

/** Remove star and folder metadata for designs that were permanently deleted. */
export function removeHomeEntries(organization: HomeOrganization, ids: readonly string[]): HomeOrganization {
  if (!ids.length) return organization
  const removed = new Set(ids)
  const membership: Record<string, string> = {}
  for (const [file, folder] of Object.entries(organization.membership)) if (!removed.has(file)) membership[file] = folder
  const starred = organization.starred.filter(id => !removed.has(id))
  const pinnedDocuments = organization.pinnedDocuments?.filter(id => !removed.has(id))
  if (starred.length === organization.starred.length && (pinnedDocuments?.length ?? 0) === (organization.pinnedDocuments?.length ?? 0) &&
      Object.keys(membership).length === Object.keys(organization.membership).length)
    return organization
  const next: HomeOrganization = { ...organization, membership, starred }
  if (pinnedDocuments) {
    if (pinnedDocuments.length) next.pinnedDocuments = pinnedDocuments
    else delete next.pinnedDocuments
  }
  return next
}

export function toggleHomeStar(organization: HomeOrganization, id: string): HomeOrganization {
  const clean = cleanId(id)
  if (!clean) return organization
  if (organization.starred.includes(clean)) return { ...organization, starred: organization.starred.filter(item => item !== clean) }
  if (organization.starred.length >= MAX_STARRED) return organization
  return { ...organization, starred: [...organization.starred, clean] }
}

export type HomeListEntry = { id: string; name: string; updatedAt: number; createdAt?: number; deleted: boolean; format?: HomeFileFormat }

type EntryNameCache = { name: string; lower: string }
type EntryFormatCache = { name: string; explicit: HomeFileFormat | undefined; format: HomeFileFormat }
const homeEntryNames = new WeakMap<object, EntryNameCache>()
const homeEntryFormats = new WeakMap<object, EntryFormatCache>()
function homeEntryNameLower(entry: HomeListEntry): string {
  const cached = homeEntryNames.get(entry)
  if (cached && cached.name === entry.name) return cached.lower
  const lower = entry.name.toLocaleLowerCase()
  homeEntryNames.set(entry, { name: entry.name, lower })
  return lower
}
function homeEntryFormat(entry: HomeListEntry): HomeFileFormat {
  const cached = homeEntryFormats.get(entry)
  if (cached && cached.name === entry.name && cached.explicit === entry.format) return cached.format
  const format = homeFileFormat(entry.name, entry.format)
  homeEntryFormats.set(entry, { name: entry.name, explicit: entry.format, format })
  return format
}
type SortedHomeVariant = { sorted: HomeListEntry[]; fields: Array<{ name: string; updatedAt: number; createdAt?: number }> }
type SortedHomeCache = { order: HomeListEntry[]; variants: Map<string, SortedHomeVariant> }
const sortedHomeEntries = new WeakMap<readonly HomeListEntry[], SortedHomeCache>()

function sortedHomeVariant(entries: readonly HomeListEntry[], sort: HomeSortKey, direction: 1 | -1, locale: string): HomeListEntry[] {
  let cache = sortedHomeEntries.get(entries)
  if (!cache || cache.order.length !== entries.length || cache.order.some((entry, index) => entry !== entries[index])) {
    cache = { order: [...entries], variants: new Map() }
    sortedHomeEntries.set(entries, cache)
  }
  const key = `${sort}|${direction}|${locale}`
  const cached = cache.variants.get(key)
  if (cached && cached.sorted.length === entries.length && cached.sorted.every((entry, index) =>
    entry.name === cached.fields[index].name && entry.updatedAt === cached.fields[index].updatedAt &&
    entry.createdAt === cached.fields[index].createdAt)) return cached.sorted
  const timestamp = (entry: HomeListEntry) => sort === 'created' ? (entry.createdAt ?? entry.updatedAt) : entry.updatedAt
  const sorted = [...entries].sort((a, b) => {
    const compared = sort === 'name'
      ? a.name.localeCompare(b.name, locale) || a.updatedAt - b.updatedAt
      : timestamp(a) - timestamp(b) || a.name.localeCompare(b.name, locale)
    return compared * direction
  })
  cache.variants.set(key, {
    sorted,
    fields: sorted.map(entry => ({ name: entry.name, updatedAt: entry.updatedAt, createdAt: entry.createdAt })),
  })
  if (cache.variants.size > 8) {
    const oldest = cache.variants.keys().next().value
    if (oldest !== undefined) cache.variants.delete(oldest)
  }
  return sorted
}

export function visibleHomeEntries<T extends HomeListEntry>(entries: readonly T[], options: {
  section: HomeSection
  folderId?: string | null
  query: string
  format: 'all' | HomeFileFormat
  sort: HomeSortKey
  direction: HomeSortDirection
  organization: HomeOrganization
  locale: string
  pinnedIds?: readonly string[]
}): T[] {
  const query = options.query.trim().toLocaleLowerCase()
  const direction = options.direction === 'asc' ? 1 : -1
  const locale = options.locale === 'en' ? 'en' : 'zh-Hans'
  const sorted = sortedHomeVariant(entries, options.sort, direction, locale)
  const starred = options.section === 'starred' ? new Set(options.organization.starred) : undefined
  const folderIds = options.section === 'projects' && !options.folderId
    ? new Set(options.organization.folders.map(folder => folder.id))
    : undefined
  const pinned = new Set(options.pinnedIds ?? options.organization.pinnedDocuments ?? [])
  const visible: T[] = []
  const pinnedVisible: T[] = []
  for (const entry of sorted) {
    if (options.section === 'trash') { if (!entry.deleted) continue }
    else if (entry.deleted || options.section === 'templates' || options.section === 'libraries') continue
    else if (options.section === 'drafts' && membershipFolder(options.organization.membership, entry.id)) continue
    else if (options.section === 'starred' && !(starred?.has(entry.id) ?? false)) continue
    else if (options.section === 'projects') {
      const assigned = membershipFolder(options.organization.membership, entry.id)
      if (options.folderId) {
        if (assigned !== options.folderId) continue
      } else if (!assigned || !(folderIds?.has(assigned) ?? false)) {
        continue
      }
    }
    if (options.format !== 'all' && homeEntryFormat(entry) !== options.format) continue
    if (query && !homeEntryNameLower(entry).includes(query)) continue
    if (options.section !== 'trash' && pinned.has(entry.id)) pinnedVisible.push(entry as T)
    else visible.push(entry as T)
  }
  return [...pinnedVisible, ...visible]
}

export function defaultHomeSortDirection(sort: HomeSortKey): HomeSortDirection {
  return sort === 'name' ? 'asc' : 'desc'
}

export function nextHomeSelection(selected: readonly string[], orderedIds: readonly string[], id: string, shift: boolean, anchor: string | null) {
  if (shift && anchor && orderedIds.includes(anchor) && orderedIds.includes(id)) {
    const start = orderedIds.indexOf(anchor)
    const end = orderedIds.indexOf(id)
    const [from, to] = start < end ? [start, end] : [end, start]
    return { selected: [...new Set(orderedIds.slice(from, to + 1))], anchor }
  }
  const removing = selected.includes(id)
  const next = removing ? selected.filter(item => item !== id) : [...selected, id]
  const nextAnchor = next.length === 0
    ? null
    : removing
      ? (anchor === id ? (next[next.length - 1] ?? null) : anchor)
      : id
  return { selected: next, anchor: nextAnchor }
}
