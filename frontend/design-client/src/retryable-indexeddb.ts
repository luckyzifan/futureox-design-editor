// A failed open is only a cache miss for that attempt. Keep successful
// connections and coalesce concurrent retries; never adopt a blocked request
// that succeeds after its callers were already told it failed.
export function retryableIndexedDbOpen(
  name: string,
  version: number,
  upgrade: (request: IDBOpenDBRequest, event: IDBVersionChangeEvent) => void,
  blockedMessage: string,
) {
  let current: Promise<IDBDatabase> | undefined
  return function open(): Promise<IDBDatabase> {
    if (current) return current
    // A blocked open stays queued inside IndexedDB and cannot be cancelled.
    // Keep returning the rejected attempt until its native terminal event so
    // frequent optional-cache calls cannot queue more blocked opens.
    let blocked = false
    const attempt = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, version)
      request.onupgradeneeded = event => upgrade(request, event)
      request.onblocked = () => {
        blocked = true
        reject(new Error(blockedMessage))
      }
      request.onerror = () => {
        blocked = false
        if (current === attempt) current = undefined
        reject(request.error ?? new Error('IndexedDB open failed'))
      }
      request.onsuccess = () => {
        const db = request.result
        if (blocked) {
          db.close()
          if (current === attempt) current = undefined
          return
        }
        db.onversionchange = () => {
          db.close()
          if (current === attempt) current = undefined
        }
        resolve(db)
      }
    })
    current = attempt
    // This runs for both request.onerror and synchronous indexedDB.open throws.
    void attempt.catch(() => { if (!blocked && current === attempt) current = undefined })
    return attempt
  }
}
