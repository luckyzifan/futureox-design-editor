// Temp-then-rename replacement shared by the host preference files. Windows
// scanners, indexers, and Explorer previews briefly hold a destination open, so
// a rename over it fails with an access or sharing violation (Win32 5/32/33)
// and then succeeds moments later. The Rust side retries the same errors.
import { renameSync } from 'node:fs'
import { chmod, mkdir, rename as renameAsync, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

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

export async function writeFileAtomic(targetPath, data, { mode, platform = process.platform } = {}) {
  const dir = path.dirname(targetPath)
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`)
  await writeFile(tmp, data, mode !== undefined ? { mode } : undefined)
  try {
    if (mode !== undefined) await chmod(tmp, mode).catch(() => {})
    await renameWithRetry(tmp, targetPath, { platform })
    if (mode !== undefined) await chmod(targetPath, mode).catch(() => {})
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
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
