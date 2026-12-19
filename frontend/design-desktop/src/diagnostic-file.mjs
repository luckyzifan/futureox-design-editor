import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './atomic-replace.mjs'
import { DIAGNOSTIC_BYTES, parseDiagnostics } from './diagnostic-store.mjs'
/** Fixed app-owned path, never a renderer-provided filesystem path. */
export function diagnosticFileAdapter(directory) {
  const filename = path.join(directory, 'local-errors-v1.json')
  // Keep the destination exclusively owned by one writer during replacement.
  // A rejected write must not block the next independent diagnostic snapshot.
  let tail = Promise.resolve()
  return {
    async read() {
      try {
        if ((await stat(filename)).size > DIAGNOSTIC_BYTES) throw new Error('Oversized diagnostic file')
        const file = await open(filename, 'r')
        try { const buffer = Buffer.alloc(DIAGNOSTIC_BYTES + 1); const {bytesRead} = await file.read(buffer, 0, buffer.length, 0); if (bytesRead > DIAGNOSTIC_BYTES) throw new Error('Oversized diagnostic file'); return buffer.subarray(0,bytesRead).toString('utf8') } finally { await file.close() }
      } catch (error) { if (error.code === 'ENOENT') return null; throw error }
    },
    async write(raw) {
      const safe = JSON.stringify(parseDiagnostics(raw))
      const write = tail.then(() => writeFileAtomic(filename, safe))
      tail = write.catch(() => {})
      return write
    },
  }
}
