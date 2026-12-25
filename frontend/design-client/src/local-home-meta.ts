import { useSyncExternalStore } from 'react'
import { resourceLimits } from './resource-budget'
import { homeStorageKey } from './home-organization'

export const LOCAL_HOME_META_KEY = 'forma.home-meta.v1'
export function localHomeMetaStorageKey(scope?: string | null): string | undefined {
  return homeStorageKey(LOCAL_HOME_META_KEY, scope)
}
export type HomeDesignFormat = 'fd' | 'fig' | 'sketch'
export type LocalHomeMeta = Readonly<{
  pinned: readonly string[]
  folders: Readonly<Record<string, string>>
  folderNames: readonly string[]
  thumbnails: Readonly<Record<string, string>>
  formats: Readonly<Record<string, HomeDesignFormat>>
}>

const homeLimits = resourceLimits()
const MAX_PINNED = homeLimits.maxHomePinned
const MAX_FOLDERS = homeLimits.maxHomeFolders
export const MAX_FOLDER_ENTRIES = homeLimits.maxHomeFolderEntries
const MAX_THUMBNAILS = homeLimits.maxHomeThumbnails
const MAX_FORMATS = homeLimits.maxHomeFormats
const MAX_THUMBNAIL_BYTES = homeLimits.maxHomeThumbnailBytes
const SAFE_THUMBNAIL_URL = /^(?:data:image\/(?:png|jpeg|webp|svg\+xml);base64,[a-z0-9+/=]+|blob:[^\s]+)$/i

const EMPTY_META: LocalHomeMeta = Object.freeze({
  pinned: Object.freeze([]),
  folders: Object.freeze({}),
  folderNames: Object.freeze([]),
  thumbnails: Object.freeze({}),
  formats: Object.freeze({}),
})

export function isSafeHomeThumbnail(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_THUMBNAIL_BYTES && SAFE_THUMBNAIL_URL.test(value.trim())
}

export function isSupportedHomeDropFile(file: Pick<File, 'name'>): boolean {
  return /\.(?:fd|fig|jam|deck|sketch|svg|svgz|pdf|json)$/i.test(file.name.trim())
}

/** Open every dropped LocalHome design file in sequence instead of silently
 * discarding files 2..N (#5063/#6108). Stops early only when a blocking surface
 * (such as large-document mode) takes over; failures are reported so files
 * opened after Home unmounts never lose their error feedback. */
export async function openDroppedHomeFiles(
  files: readonly File[],
  openOne: (file: File) => Promise<boolean | void> | boolean | void,
  shouldStop?: () => boolean,
  onFailure?: (file: File, error?: unknown) => void,
): Promise<false | 'pending'> {
  if (!files.length) return false
  for (const dropped of files) {
    if (shouldStop?.()) break
    try {
      if (await openOne(dropped) === false) onFailure?.(dropped)
    } catch (error) {
      onFailure?.(dropped, error)
    }
  }
  return 'pending'
}

function sanitizeMeta(input: unknown): LocalHomeMeta {
  if (!input || typeof input !== 'object') return EMPTY_META
  const record = input as Record<string, unknown>
  const pinned = Array.isArray(record.pinned)
    ? Object.freeze([...new Set(record.pinned.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256))].slice(0, MAX_PINNED))
    : EMPTY_META.pinned
  const folderNamesSet = new Set<string>()
  if (Array.isArray(record.folderNames)) {
    for (const name of record.folderNames) {
      if (typeof name === 'string' && name.trim() && name.trim().length <= 64 && folderNamesSet.size < MAX_FOLDERS) {
        folderNamesSet.add(name.trim())
      }
    }
  }
  const folders: Record<string, string> = {}
  if (record.folders && typeof record.folders === 'object' && !Array.isArray(record.folders)) {
    let folderEntries = 0
    for (const [id, folder] of Object.entries(record.folders as Record<string, unknown>)) {
      if (folderEntries >= MAX_FOLDER_ENTRIES) break
      if (id.length > 0 && id.length <= 256 && typeof folder === 'string' && folder.trim() && folder.trim().length <= 64) {
        const clean = folder.trim()
        folders[id] = clean
        folderEntries += 1
        if (folderNamesSet.size < MAX_FOLDERS) folderNamesSet.add(clean)
      }
    }
  }
  const thumbnails: Record<string, string> = {}
  if (record.thumbnails && typeof record.thumbnails === 'object' && !Array.isArray(record.thumbnails)) {
    let count = 0
    for (const [id, url] of Object.entries(record.thumbnails as Record<string, unknown>)) {
      if (count >= MAX_THUMBNAILS) break
      if (id.length > 0 && id.length <= 256 && isSafeHomeThumbnail(url)) {
        thumbnails[id] = url
        count++
      }
    }
  }
  const formats: Record<string, HomeDesignFormat> = {}
  if (record.formats && typeof record.formats === 'object' && !Array.isArray(record.formats)) {
    let count = 0
    for (const [id, fmt] of Object.entries(record.formats as Record<string, unknown>)) {
      if (count >= MAX_FORMATS) break
      if (id.length > 0 && id.length <= 256 && (fmt === 'fd' || fmt === 'fig' || fmt === 'sketch')) {
        formats[id] = fmt
        count++
      }
    }
  }
  return Object.freeze({
    pinned,
    folders: Object.freeze(folders),
    folderNames: Object.freeze([...folderNamesSet]),
    thumbnails: Object.freeze(thumbnails),
    formats: Object.freeze(formats),
  })
}

export function createLocalHomeMetaStore(storage: () => Pick<Storage, 'getItem' | 'setItem'> | undefined, initialScope?: string | null) {
  let snapshot: LocalHomeMeta = EMPTY_META
  let initialized = false
  let scope = initialScope
  let key = localHomeMetaStorageKey(initialScope)
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const read = () => {
    initialized = true
    if (!key) { snapshot = EMPTY_META; return }
    try {
      const raw = storage()?.getItem(key)
      snapshot = raw ? sanitizeMeta(JSON.parse(raw)) : EMPTY_META
    } catch {
      snapshot = EMPTY_META
    }
  }
  const write = (next: LocalHomeMeta) => {
    snapshot = sanitizeMeta(next)
    try { if (key) storage()?.setItem(key, JSON.stringify(snapshot)) } catch { /* Session fallback if storage unavailable. */ }
    emit()
  }
  const external = (event: StorageEvent) => {
    if (!key) {
      if (event.key === null) { read(); emit() }
      return
    }
    if (event.key === key || event.key === null) {
      read()
      emit()
    }
  }
  return {
    getSnapshot: (): LocalHomeMeta => {
      if (!initialized) read()
      return snapshot
    },
    setScope(next: string | null | undefined) {
      const nextKey = localHomeMetaStorageKey(next)
      if (scope === next && key === nextKey) return
      scope = next
      key = nextKey
      read()
      emit()
    },
    togglePin(id: string) {
      const current = this.getSnapshot()
      const has = current.pinned.includes(id)
      const pinned = has ? current.pinned.filter(item => item !== id) : [id, ...current.pinned].slice(0, MAX_PINNED)
      write({ ...current, pinned })
    },
    addFolder(name: string) {
      const clean = name.trim()
      if (!clean || clean.length > 64) return false
      const current = this.getSnapshot()
      if (current.folderNames.includes(clean) || current.folderNames.length >= MAX_FOLDERS) return false
      write({ ...current, folderNames: [...current.folderNames, clean] })
      return true
    },
    setEntryFolder(id: string, folder: string | null) {
      const current = this.getSnapshot()
      const folders = { ...current.folders }
      const folderNames = new Set(current.folderNames)
      const clean = folder?.trim() || ''
      if (clean) {
        folders[id] = clean
        folderNames.add(clean)
      } else {
        delete folders[id]
      }
      const folderIds = Object.keys(folders)
      if (folderIds.length > MAX_FOLDER_ENTRIES) {
        for (const stale of folderIds.slice(0, folderIds.length - MAX_FOLDER_ENTRIES)) delete folders[stale]
      }
      write({ ...current, folders, folderNames: [...folderNames] })
    },
    setThumbnail(id: string, dataUrl: string) {
      if (!isSafeHomeThumbnail(dataUrl)) return false
      const current = this.getSnapshot()
      const entries = Object.entries(current.thumbnails).filter(([key]) => key !== id).slice(-(MAX_THUMBNAILS - 1))
      const thumbnails = Object.fromEntries([...entries, [id, dataUrl]])
      write({ ...current, thumbnails })
      return true
    },
    setEntryFormat(id: string, format: HomeDesignFormat) {
      if (!id || id.length > 256) return
      const current = this.getSnapshot()
      if (current.formats[id] === format) return
      const entries = Object.entries(current.formats).filter(([key]) => key !== id).slice(-(MAX_FORMATS - 1))
      const formats = Object.fromEntries([...entries, [id, format]]) as Record<string, HomeDesignFormat>
      write({ ...current, formats })
    },
    reset() {
      write(EMPTY_META)
    },
    subscribe(listener: () => void) {
      if (!initialized) read()
      listeners.add(listener)
      if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', external)
      return () => {
        listeners.delete(listener)
        if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', external)
      }
    },
  }
}

export const localHomeMetaStore = createLocalHomeMetaStore(() => typeof localStorage === 'undefined' ? undefined : localStorage)
export function useLocalHomeMeta(): LocalHomeMeta {
  return useSyncExternalStore(localHomeMetaStore.subscribe, localHomeMetaStore.getSnapshot, () => EMPTY_META)
}
