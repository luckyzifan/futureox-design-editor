import { describe, expect, test } from 'vitest'
import { createLocalHomeMetaStore, LOCAL_HOME_META_KEY, MAX_FOLDER_ENTRIES } from './local-home-meta'

function memoryStorage(initial?: string) {
  let value = initial
  return {
    getItem: (key: string) => key === LOCAL_HOME_META_KEY ? value ?? null : null,
    setItem: (key: string, next: string) => { if (key === LOCAL_HOME_META_KEY) value = next },
    peek: () => value ?? null,
  }
}

describe('local home metadata bounds', () => {
  test('sanitizes stored folder entries to a bounded count while keeping folder names', () => {
    const folders = Object.fromEntries(Array.from({ length: MAX_FOLDER_ENTRIES + 40 }, (_, index) => [`doc-${index}`, `Folder ${index % 32}`]))
    const storage = memoryStorage(JSON.stringify({ pinned: [], folders, folderNames: [], thumbnails: {} }))
    const store = createLocalHomeMetaStore(() => storage)
    const snapshot = store.getSnapshot()
    expect(Object.keys(snapshot.folders)).toHaveLength(MAX_FOLDER_ENTRIES)
    expect(Object.keys(snapshot.folders)[0]).toBe('doc-0')
    expect(snapshot.folderNames.length).toBeLessThanOrEqual(32)
  })

  test('assigning a new document folder evicts the oldest entry and unassigning removes it', () => {
    const storage = memoryStorage()
    const store = createLocalHomeMetaStore(() => storage)
    for (let index = 0; index < MAX_FOLDER_ENTRIES; index++) store.setEntryFolder(`doc-${index}`, 'Work')
    store.setEntryFolder('newest', 'Archive')
    const snapshot = store.getSnapshot()
    expect(Object.keys(snapshot.folders)).toHaveLength(MAX_FOLDER_ENTRIES)
    expect(snapshot.folders['doc-0']).toBeUndefined()
    expect(snapshot.folders.newest).toBe('Archive')
    store.setEntryFolder('newest', null)
    expect(store.getSnapshot().folders.newest).toBeUndefined()
    const saved = storage.peek()
    expect(saved).toBeTruthy()
    expect(JSON.parse(saved ?? '{}').folders.newest).toBeUndefined()
  })
})
