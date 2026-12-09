// Temp-then-rename replacement shared by the host preference files. Windows
// scanners, indexers, and Explorer previews briefly hold a destination open, so
// a rename over it fails with an access or sharing violation (Win32 5/32/33)
// and then succeeds moments later. The Rust side retries the same errors.
import { renameSync } from 'node:fs'
import { rename as renameAsync } from 'node:fs/promises'

const TRANSIENT_RENAME_CODES = new Set(['EACCES', 'EPERM', 'EBUSY', 'EEXIST'])
const ATTEMPTS = 3

const transient = (error, platform) => platform === 'win32' && TRANSIENT_RENAME_CODES.has(error?.code)
const pause = attempt => new Promise(resolve => setTimeout(resolve, attempt * 2))

export async function renameWithRetry(from, to, { rename = renameAsync, wait = pause, platform = process.platform } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await rename(from, to) }
    catch (error) {
      if (attempt >= ATTEMPTS || !transient(error, platform)) throw error
      await wait(attempt)
    }
  }
}

export function renameWithRetrySync(from, to, { rename = renameSync, platform = process.platform } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return rename(from, to) }
    catch (error) {
      if (attempt >= ATTEMPTS || !transient(error, platform)) throw error
      // The host may be tearing the process down; spin briefly to stay synchronous.
      const until = Date.now() + attempt * 2
      while (Date.now() < until) { /* bounded backoff */ }
    }
  }
}
