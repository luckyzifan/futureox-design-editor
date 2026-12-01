type Kind = 'preview' | 'fig'
type Entry = { key: string; bytes: number; revision?: number }
const limits = {
  preview: { entries: 8, bytes: 8 * 1024 ** 2 },
  fig: { entries: 4, bytes: 32 * 1024 ** 2 },
}

let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('futureox-startup-artifacts', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('payloads')
      request.result.createObjectStore('index')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); database = undefined }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Startup artifact cache is busy'))
  })
}

export async function readStartupArtifact(kind: Kind, key: string): Promise<unknown> {
  if (typeof indexedDB === 'undefined') return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = openDatabase().then(db => new Promise((resolve, reject) => {
      const request = db.transaction('payloads').objectStore('payloads').get(`${kind}/${key}`)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }))
    return await Promise.race([read, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 150)
    })])
  } catch { /* Optional cache miss. */ }
  finally { clearTimeout(timer) }
}

export async function writeStartupArtifact(kind: Kind, key: string, payload: unknown, bytes: number, revision?: number) {
  const limit = limits[kind]
  if (typeof indexedDB === 'undefined' || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > limit.bytes) return
  try {
    const db = await openDatabase()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['payloads', 'index'], 'readwrite')
      const index = tx.objectStore('index'), payloads = tx.objectStore('payloads')
      const storedKey = `${kind}/${key}`
      const existing = index.get(kind)
      existing.onsuccess = () => {
        const entries: Entry[] = Array.isArray(existing.result) ? existing.result : []
        const prior = entries.find(entry => entry.key === storedKey)
        // An older desktop window can finish encoding its preview after a newer one.
        if (revision !== undefined && prior?.revision !== undefined && prior.revision > revision) return
        const next = entries.filter(entry => entry.key !== storedKey)
        let total = next.reduce((sum, entry) => sum + entry.bytes, bytes)
        while (next.length >= limit.entries || total > limit.bytes) {
          const oldest = next.shift()!
          payloads.delete(oldest.key)
          total -= oldest.bytes
        }
        next.push({ key: storedKey, bytes, revision })
        payloads.put(payload, storedKey)
        index.put(next, kind)
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
  } catch { /* Storage pressure leaves the authoritative document untouched. */ }
}
