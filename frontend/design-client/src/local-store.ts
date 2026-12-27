import { validateDocument, type DesignDocument } from './model'
import { admitDocument, admitDocumentWithJson } from './document-admission'
import { BINARY_DOCUMENT_FORMAT, decodeDocumentBinary, encodeDocumentJsonBinary } from './kernel/binfmt'
import { initializeKernelModule } from './kernel/module'
import { immutableDocument } from './immutable-document'

export type LocalRecord = { document: DesignDocument; revision: number; updatedAt: number }
/**
 * Durable slot shape since format 2: the kernel binary document (binfmt)
 * instead of a structured-clone JSON document. Legacy JSON records remain
 * readable (migration read) and are rewritten in the binary form on save.
 */
export type LocalStoredRecord =
  | { format: typeof BINARY_DOCUMENT_FORMAT; bytes: Uint8Array; revision: number; updatedAt: number }
  | LocalRecord
export type LocalEntry = {
  id: string
  name: string
  revision: number
  updatedAt: number
  createdAt?: number
  deleted: boolean
}
/** Per-document revision snapshots, newest last. Saves append; restores mark a localized "Restored from rN" note. */
export const LOCAL_REVISION_RETENTION = 50
export const LOCAL_MILESTONE_RETENTION = 100
export type LocalRevisionRecord = {
  documentId: string
  revision: number
  summary?: string
  milestoneTitle?: string
  milestoneNote?: string
  isMilestone?: boolean
  format: typeof BINARY_DOCUMENT_FORMAT
  bytes: Uint8Array
  createdAt: number
}
export type LocalRevisionEntry = {
  documentId: string
  revision: number
  summary?: string
  milestoneTitle?: string
  milestoneNote?: string
  isMilestone?: boolean
  createdAt: number
}
export class LocalConflictError extends Error {
  constructor() {
    super('另一标签页已修改此文件；请保存为副本或重新打开，当前画布已保留')
  }
}
const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
const completed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || new Error('本地事务已中断'))
    tx.onerror = () => reject(tx.error || new Error('本地事务失败'))
  })
export async function localTransaction<T>(
  stores: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openLocalDatabase()
  const tx = db.transaction(stores, mode),
    done = completed(tx)
  // Attach immediately: a failed request may reject before work reaches done.
  void done.catch(() => {})
  try {
    const result = await work(tx)
    await done
    return result
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* Already committed/aborted. */
    }
    throw error
  } finally {
    db.close()
  }
}
export const localRequest = request
export function openLocalDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('futureox-design-studio', 3)
    r.onblocked = () => reject(new Error('请关闭使用旧版设计器的标签页后重试，本地原件已保留'))
    r.onupgradeneeded = () => {
      const db = r.result,
        tx = r.transaction!
      if (!db.objectStoreNames.contains('documents')) db.createObjectStore('documents')
      for (const name of ['catalog', 'session', 'outbox', 'remote'])
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
      // Version 3: durable revision history keyed by [documentId, revision].
      if (!db.objectStoreNames.contains('revisions'))
        db.createObjectStore('revisions', { keyPath: ['documentId', 'revision'] })
      const legacy = tx.objectStore('documents').get('current')
      legacy.onsuccess = () => {
        if (!legacy.result) return
        try {
          // This is a provisional migration copy, not admitted editor input.
          // Upgrade transactions cannot await WASM; localOpen performs canonical
          // admission afterward and the original legacy slot remains recoverable.
          const document = validateDocument(legacy.result),
            updatedAt = Date.now()
          tx.objectStore('documents').put({ document, revision: 1, updatedAt }, document.id)
          tx.objectStore('catalog').put(
            { id: document.id, name: document.name, revision: 1, updatedAt, deleted: false },
            document.id,
          )
          tx.objectStore('session').put(document.id, 'current')
        } catch {
          // Keep the original slot intact. Opening reports its validation error;
          // an upgrade must never replace a damaged only copy with an empty file.
        }
      }
    }
    r.onerror = () => reject(r.error)
    r.onsuccess = () => {
      r.result.onversionchange = () => r.result.close()
      resolve(r.result)
    }
  })
}
export async function localOpen(id?: string): Promise<LocalRecord | null> {
  const db = await openLocalDatabase()
  let record: LocalStoredRecord | undefined
  let legacy: unknown
  try {
    const tx = db.transaction(['documents', 'session'], 'readonly'),
      done = completed(tx)
    const selected =
      id || ((await request(tx.objectStore('session').get('current'))) as string | undefined)
    record = selected
      ? ((await request(tx.objectStore('documents').get(selected))) as LocalStoredRecord | undefined)
      : undefined
    legacy = !selected ? await request(tx.objectStore('documents').get('current')) : undefined
    await done
  } finally {
    db.close()
  }
  if (record) {
    // Format 2 slots carry kernel binfmt bytes; legacy JSON documents are the
    // migration-read path and are rewritten in binary form on the next save.
    // Decoding needs the kernel module, so wait for the same idempotent
    // initialization the editor startup races against.
    const bytes = 'bytes' in record ? record.bytes : undefined
    if (bytes) await initializeKernelModule()
    const document = await admitDocument(
      bytes ? decodeDocumentBinary(bytes) : (record as LocalRecord).document,
    )
    return { document, revision: record.revision, updatedAt: record.updatedAt }
  }
  if (legacy) {
    const document = await admitDocument(legacy)
    return { document, revision: 0, updatedAt: Date.now() }
  }
  return null
}
/** Revisions of one document, as an IndexedDB key range over compound keys. */
const revisionRange = (documentId: string) =>
  IDBKeyRange.bound([documentId, -Infinity], [documentId, Infinity])
/** Keeps only the newest LOCAL_REVISION_RETENTION automatic snapshots while preserving
 * named milestones (up to LOCAL_MILESTONE_RETENTION), inside the caller's transaction. */
async function pruneRevisions(
  store: IDBObjectStore,
  documentId: string,
  keep = LOCAL_REVISION_RETENTION,
) {
  if (typeof store.openCursor !== 'function') {
    const keys = (await request(store.getAllKeys(revisionRange(documentId)))) as IDBValidKey[]
    for (const stale of keys.slice(0, Math.max(0, keys.length - keep))) store.delete(stale)
    return
  }
  const autoKeys: IDBValidKey[] = []
  await new Promise<void>((resolve, reject) => {
    const cursor = store.openCursor(revisionRange(documentId), 'next')
    cursor.onerror = () => reject(cursor.error)
    cursor.onsuccess = () => {
      const row = cursor.result
      if (!row) { resolve(); return }
      const rec = row.value as LocalRevisionRecord
      if (!rec.isMilestone && !rec.milestoneTitle) {
        autoKeys.push(row.primaryKey ?? [rec.documentId, rec.revision])
      }
      row.continue()
    }
  })
  for (const stale of autoKeys.slice(0, Math.max(0, autoKeys.length - keep))) store.delete(stale)
}
export async function localSave(
  document: DesignDocument,
  expectedRevision = 0,
  summary?: string,
  milestone?: { title: string; note?: string },
): Promise<LocalRecord> {
  const admitted = await admitDocumentWithJson(document)
  document = admitted.document
  const bytes = encodeDocumentJsonBinary(admitted.json)
  const cleanTitle = milestone?.title.trim()
  const cleanNote = milestone?.note?.trim()
  if (milestone && (!cleanTitle || cleanTitle.length > 200)) {
    throw new Error('命名版本标题须为 1–200 个字符')
  }
  if (cleanNote && cleanNote.length > 2000) {
    throw new Error('命名版本说明最多 2000 个字符')
  }
  const db = await openLocalDatabase()
  try {
    const tx = db.transaction(['documents', 'catalog', 'revisions'], 'readwrite'),
      done = completed(tx)
    const old = (await request(tx.objectStore('documents').get(document.id))) as
      | LocalStoredRecord
      | undefined
    if ((old?.revision || 0) !== expectedRevision) {
      tx.abort()
      await done.catch(() => {})
      throw new LocalConflictError()
    }
    if (cleanTitle) {
      let milestoneCount = 0
      await new Promise<void>((resolve, reject) => {
        const cursor = tx.objectStore('revisions').openCursor(revisionRange(document.id))
        cursor.onerror = () => reject(cursor.error)
        cursor.onsuccess = () => {
          const row = cursor.result
          if (!row) { resolve(); return }
          const rec = row.value as LocalRevisionRecord
          if (rec.isMilestone || rec.milestoneTitle) milestoneCount += 1
          row.continue()
        }
      })
      if (milestoneCount >= LOCAL_MILESTONE_RETENTION) {
        tx.abort()
        await done.catch(() => {})
        throw new Error(`此设计已达到 ${LOCAL_MILESTONE_RETENTION} 个命名版本上限，请先编辑或清除较早的命名版本`)
      }
    }
    const priorCatalog = (await request(tx.objectStore('catalog').get(document.id))) as LocalEntry | undefined
    const revision = expectedRevision + 1,
      updatedAt = Date.now(),
      createdAt = typeof priorCatalog?.createdAt === 'number' ? priorCatalog.createdAt : updatedAt
    const stored: LocalStoredRecord = { format: BINARY_DOCUMENT_FORMAT, bytes, revision, updatedAt }
    tx.objectStore('documents').put(stored, document.id)
    tx.objectStore('catalog').put(
      {
        id: document.id,
        name: document.name,
        revision,
        updatedAt,
        createdAt,
        deleted: false,
      },
      document.id,
    )
    // The same transaction also files the revision snapshot and drops stale ones,
    // so a crash can never leave a document head without its history entry.
    tx.objectStore('revisions').put({
      documentId: document.id,
      revision,
      summary: summary ?? (cleanTitle ? cleanTitle : undefined),
      ...(cleanTitle ? { milestoneTitle: cleanTitle, isMilestone: true } : {}),
      ...(cleanNote ? { milestoneNote: cleanNote } : {}),
      format: BINARY_DOCUMENT_FORMAT,
      bytes,
      createdAt: updatedAt,
    } satisfies LocalRevisionRecord)
    await pruneRevisions(tx.objectStore('revisions'), document.id)
    await done
    return { document, revision, updatedAt }
  } finally {
    db.close()
  }
}
/** Newest-first revision list of one local document, without snapshot payloads. */
export async function listRevisions(documentId: string, milestonesOnly = false): Promise<LocalRevisionEntry[]> {
  return localTransaction(['revisions'], 'readonly', (tx) => new Promise<LocalRevisionEntry[]>((resolve, reject) => {
    const entries: LocalRevisionEntry[] = []
    // A value cursor still clones one stored snapshot per step. Retain only its
    // metadata, never an array of all 50 binary snapshots as getAll() would.
    // Compound-key ordering already gives newest-first history for this document.
    const cursor = tx.objectStore('revisions').openCursor(revisionRange(documentId), 'prev')
    cursor.onerror = () => reject(cursor.error)
    cursor.onsuccess = () => {
      try {
        const row = cursor.result
        if (!row) { resolve(entries); return }
        const { documentId: id, revision, summary, milestoneTitle, milestoneNote, isMilestone, createdAt } = row.value as LocalRevisionRecord
        if (!milestonesOnly || isMilestone || milestoneTitle) {
          entries.push({
            documentId: id,
            revision,
            summary,
            ...(milestoneTitle ? { milestoneTitle } : {}),
            ...(milestoneNote ? { milestoneNote } : {}),
            ...(isMilestone ? { isMilestone } : {}),
            createdAt,
          })
        }
        row.continue()
      } catch (error) { reject(error) }
    }
  }))
}
/** Loads one revision snapshot through the same admission path as a local open. */
export async function getRevision(
  documentId: string,
  revision: number,
): Promise<LocalRecord | null> {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('历史版本号无效')
  const db = await openLocalDatabase()
  let record: LocalRevisionRecord | undefined
  try {
    const tx = db.transaction('revisions'),
      done = completed(tx)
    record = (await request(
      tx.objectStore('revisions').get([documentId, revision]),
    )) as LocalRevisionRecord | undefined
    await done
  } finally {
    db.close()
  }
  if (!record) return null
  await initializeKernelModule()
  const document = await admitDocument(decodeDocumentBinary(record.bytes))
  return { document, revision: record.revision, updatedAt: record.createdAt }
}
/** Restores a snapshot as a brand-new head revision; the source history entry stays. */
export async function restoreRevision(
  documentId: string,
  revision: number,
  expectedRevision?: number,
): Promise<LocalRecord> {
  const snapshot = await getRevision(documentId, revision)
  if (!snapshot) throw new Error(`历史版本 r${revision} 不存在；请刷新列表后重试`)
  const headRevision = expectedRevision ?? (await localOpen(documentId))?.revision ?? 0
  return localSave(snapshot.document, headRevision, `恢复自 r${revision}`)
}
/** Creates a named milestone snapshot of the current document in IndexedDB. */
export async function createMilestoneRevision(
  document: DesignDocument,
  expectedRevision: number | undefined,
  title: string,
  note?: string,
): Promise<LocalRecord> {
  const headRevision = expectedRevision ?? (await localOpen(document.id))?.revision ?? 0
  return localSave(document, headRevision, title.trim(), { title, note })
}
/** Attaches, edits, or clears a milestone title/note on an existing IndexedDB revision. */
export async function labelLocalRevision(
  documentId: string,
  revision: number,
  title: string,
  note?: string,
): Promise<LocalRevisionEntry> {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('历史版本号无效')
  const cleanTitle = title.trim()
  const cleanNote = (note ?? '').trim()
  if (cleanTitle.length > 200) throw new Error('命名版本标题最多 200 个字符')
  if (cleanNote.length > 2000) throw new Error('命名版本说明最多 2000 个字符')
  return localTransaction(['revisions'], 'readwrite', async (tx) => {
    const store = tx.objectStore('revisions')
    const existing = (await request(store.get([documentId, revision]))) as LocalRevisionRecord | undefined
    if (!existing) throw new Error(`历史版本 r${revision} 不存在；请刷新列表后重试`)
    if (cleanTitle && !existing.isMilestone && !existing.milestoneTitle) {
      let milestoneCount = 0
      await new Promise<void>((resolve, reject) => {
        const cursor = store.openCursor(revisionRange(documentId))
        cursor.onerror = () => reject(cursor.error)
        cursor.onsuccess = () => {
          const row = cursor.result
          if (!row) { resolve(); return }
          const rec = row.value as LocalRevisionRecord
          if (rec.isMilestone || rec.milestoneTitle) milestoneCount += 1
          row.continue()
        }
      })
      if (milestoneCount >= LOCAL_MILESTONE_RETENTION) {
        throw new Error(`此设计已达到 ${LOCAL_MILESTONE_RETENTION} 个命名版本上限`)
      }
    }
    const updated: LocalRevisionRecord = {
      ...existing,
      milestoneTitle: cleanTitle || undefined,
      milestoneNote: cleanTitle && cleanNote ? cleanNote : undefined,
      isMilestone: cleanTitle ? true : undefined,
      summary: cleanTitle || existing.summary,
    }
    store.put(updated)
    return {
      documentId: updated.documentId,
      revision: updated.revision,
      summary: updated.summary,
      ...(updated.milestoneTitle ? { milestoneTitle: updated.milestoneTitle } : {}),
      ...(updated.milestoneNote ? { milestoneNote: updated.milestoneNote } : {}),
      ...(updated.isMilestone ? { isMilestone: updated.isMilestone } : {}),
      createdAt: updated.createdAt,
    }
  })
}
/** Branches a historical revision into an independent new document in IndexedDB. */
export async function duplicateLocalRevision(
  documentId: string,
  revision: number,
  newName?: string,
): Promise<LocalRecord> {
  const snapshot = await getRevision(documentId, revision)
  if (!snapshot) throw new Error(`历史版本 r${revision} 不存在；请刷新列表后重试`)
  const fallbackName = `${snapshot.document.name} (r${revision} 副本)`.slice(0, 200)
  const copyName = (newName?.trim() || fallbackName).slice(0, 200)
  const branched: DesignDocument = {
    ...structuredClone(snapshot.document),
    id: crypto.randomUUID(),
    name: copyName,
  }
  return localSave(branched, 0, `分支自 r${revision}`)
}
export async function localSelect(id: string) {
  const db = await openLocalDatabase()
  try {
    const tx = db.transaction('session', 'readwrite'),
      done = completed(tx)
    tx.objectStore('session').put(id, 'current')
    await done
  } finally {
    db.close()
  }
}
export type LocalListCursor = { updatedAt: number; id: string }
export type LocalListPage = { entries: LocalEntry[]; hasMore: boolean; nextCursor?: LocalListCursor }
export type LocalListPageRequest = { limit?: number; cursor?: LocalListCursor; includeDeleted?: boolean; deletedOnly?: boolean }
const LOCAL_LIST_DEFAULT_LIMIT = 48
const LOCAL_LIST_MAX_LIMIT = 10_000
/** Keyset page with the same `(updatedAt DESC, id ASC)` ordering as SQLite. */
export function paginateLocalEntries(entries: readonly LocalEntry[], request: LocalListPageRequest = {}): LocalListPage {
  const limit = request.limit ?? LOCAL_LIST_DEFAULT_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LOCAL_LIST_MAX_LIMIT) throw new Error('本地文档列表分页上限无效')
  const cursor = request.cursor
  if (cursor && (!Number.isSafeInteger(cursor.updatedAt) || cursor.updatedAt < 0 || typeof cursor.id !== 'string' || !cursor.id)) throw new Error('本地文档列表分页游标无效')
  const filtered = entries.filter(entry => request.deletedOnly ? entry.deleted : request.includeDeleted ? true : !entry.deleted)
  const sorted = [...filtered].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const after = cursor
    ? sorted.filter(entry => entry.updatedAt < cursor.updatedAt || (entry.updatedAt === cursor.updatedAt && entry.id > cursor.id))
    : sorted
  const page = after.slice(0, limit)
  const hasMore = after.length > limit
  const last = page.at(-1)
  return { entries: page, hasMore, ...(hasMore && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}) }
}
export async function localList(): Promise<LocalEntry[]> {
  const db = await openLocalDatabase()
  try {
    const tx = db.transaction('catalog'),
      done = completed(tx)
    const entries = (await request(tx.objectStore('catalog').getAll())) as LocalEntry[]
    await done
    return entries.sort((a, b) => b.updatedAt - a.updatedAt)
  } finally {
    db.close()
  }
}
export async function localListPage(request: LocalListPageRequest = {}): Promise<LocalListPage> {
  return paginateLocalEntries(await localList(), request)
}
export async function localTrash(id: string, deleted: boolean) {
  const db = await openLocalDatabase()
  try {
    const tx = db.transaction('catalog', 'readwrite'),
      done = completed(tx)
    const store = tx.objectStore('catalog'),
      entry = (await request(store.get(id))) as LocalEntry | undefined
    if (entry) store.put({ ...entry, deleted }, id)
    await done
  } finally {
    db.close()
  }
}

async function deleteRevisionKeys(store: IDBObjectStore, documentId: string) {
  const keys = (await request(store.getAllKeys(revisionRange(documentId)))) as IDBValidKey[]
  for (const key of keys) store.delete(key)
}

/** Permanently remove one IndexedDB document, its catalog row and revisions.
 * Callers must have confirmed the trash state; the current session pointer is
 * cleared only when it still names this document. */
export async function localPurge(id: string) {
  return localTransaction(['documents', 'catalog', 'revisions', 'session'], 'readwrite', async tx => {
    const catalog = tx.objectStore('catalog')
    const entry = (await request(catalog.get(id))) as LocalEntry | undefined
    if (!entry) return false
    if (!entry.deleted) throw new Error('请先移入回收站，再永久删除')
    tx.objectStore('documents').delete(id)
    catalog.delete(id)
    const session = tx.objectStore('session')
    const current = (await request(session.get('current'))) as string | undefined
    if (current === id) session.delete('current')
    await deleteRevisionKeys(tx.objectStore('revisions'), id)
    return true
  })
}

/** Permanently remove every IndexedDB document already in the trash in one
 * transaction so bulk cleanup does not reopen the database or rescan the
 * catalog once per document. */
export async function localEmptyTrash() {
  return localTransaction(['documents', 'catalog', 'revisions', 'session'], 'readwrite', async tx => {
    const catalog = tx.objectStore('catalog')
    const entries = (await request(catalog.getAll())) as LocalEntry[]
    const documents = entries.sort((a, b) => b.updatedAt - a.updatedAt).filter(entry => entry.deleted)
    if (!documents.length) return { documents, reclaimedBytes: 0 }
    const documentsStore = tx.objectStore('documents'), revisions = tx.objectStore('revisions'), session = tx.objectStore('session')
    const current = (await request(session.get('current'))) as string | undefined
    for (const entry of documents) {
      documentsStore.delete(entry.id)
      catalog.delete(entry.id)
      if (current === entry.id) session.delete('current')
      await deleteRevisionKeys(revisions, entry.id)
    }
    return { documents, reclaimedBytes: 0 }
  })
}

export type SaveStatus = { documentId: string; version: number; dirty: boolean; error?: string }
/** Version-aware serial saves. A completion only confirms its own snapshot. */
export class SaveCoordinator {
  private queue: Promise<unknown> = Promise.resolve()
  private revisions = new Map<string, number>()
  private durable = new Map<string, number>()
  private epochs = new Map<string, number>()
  private current?: { document: DesignDocument; version: number }
  constructor(
    private commit = localSave,
    private publish: (status: SaveStatus) => void = () => {},
    private onDurable: (record: LocalRecord, version: number) => void = () => {},
  ) {}
  expectRevision(id: string, revision: number) {
    this.revisions.set(id, revision)
  }
  open(record: LocalRecord, version: number) {
    const id = record.document.id
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1)
    this.revisions.set(id, record.revision)
    this.durable.set(id, version)
    this.observe(record.document, version)
  }
  observe(document: DesignDocument, version: number) {
    this.current = { document, version }
    this.emit()
  }
  get dirty() {
    return !!this.current && this.durable.get(this.current.document.id) !== this.current.version
  }
  durableRevision(documentId: string, version: number) {
    return this.durable.get(documentId) === version ? this.revisions.get(documentId) : undefined
  }
  private emit(error?: string) {
    if (this.current)
      this.publish({
        documentId: this.current.document.id,
        version: this.current.version,
        dirty: this.dirty,
        error,
      })
  }
  save(document: DesignDocument, version: number): Promise<void> {
    const documentId = document.id
    const epoch = this.epochs.get(documentId) ?? 0
    let snapshot: DesignDocument
    try {
      snapshot = immutableDocument(document) ? document : structuredClone(document)
    } catch (error) {
      if (this.current?.document.id === documentId) this.emit(String(error))
      return Promise.reject(error)
    }
    const attempt = this.queue
      .catch(() => {})
      .then(async () => {
        if ((this.epochs.get(documentId) ?? 0) !== epoch) return
        if ((this.durable.get(documentId) ?? -1) >= version) return
        const record = await this.commit(snapshot, this.revisions.get(documentId) || 0)
        if (record.document.id !== documentId) throw new Error('保存回执不属于请求文档；当前修改已保留')
        if ((this.epochs.get(documentId) ?? 0) !== epoch) return
        this.revisions.set(documentId, record.revision)
        this.durable.set(documentId, version)
        this.emit()
        this.onDurable(record, version)
      })
      .catch((error) => {
        if (this.current?.document.id === documentId && (this.epochs.get(documentId) ?? 0) === epoch)
          this.emit(String(error))
        throw error
      })
    this.queue = attempt
    return attempt
  }
}
