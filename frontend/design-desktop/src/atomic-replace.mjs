// Temp-then-rename replacement shared by the host preference files. Windows
// scanners, indexers, and Explorer previews briefly hold a destination open, so
// a rename over it fails with an access or sharing violation (Win32 5/32/33)
// and then succeeds moments later. The Rust side retries the same errors.
import { randomBytes } from 'node:crypto'
import { constants, renameSync } from 'node:fs'
import { chmod, copyFile, mkdir, open, rename as renameAsync, rm } from 'node:fs/promises'
import path from 'node:path'

const TRANSIENT_RENAME_CODES = new Set(['EACCES', 'EPERM', 'EBUSY', 'EEXIST'])
// Writers replacing one file at once each lose the race to the others, so the
// awaited form keeps retrying while they settle (measured on Windows: 5-10 of
// 16 concurrent diagnostic writers needed up to six attempts, within 60 ms).
const ATTEMPTS = 10
// The synchronous form runs while the host tears down and only ever races
// other processes, so it keeps its former short budget.
const SYNC_ATTEMPTS = 3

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
  const tmp = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`)
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
    (platform === 'win32' ? 0 : (constants.O_NOFOLLOW || 0))
  const handle = await open(tmp, flags, mode ?? 0o666)
  let closed = false
  try {
    if (mode !== undefined && platform !== 'win32') {
      await handle.chmod(mode)
    }
    await handle.writeFile(data)
    await handle.sync()
    await handle.close()
    closed = true
    await renameWithRetry(tmp, targetPath, { platform })
  } catch (error) {
    if (!closed) await handle.close().catch(() => {})
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

export async function copyFileAtomic(sourcePath, targetPath, {
  copy = copyFile,
  openFile = open,
  rename = renameAsync,
  wait = pause,
  platform = process.platform,
  random = randomBytes,
} = {}) {
  const dir = path.dirname(targetPath)
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${random(12).toString('hex')}.tmp`)
  let handle = null
  try {
    await copy(sourcePath, tmp, constants.COPYFILE_EXCL)
    let restoredReadOnly = false
    if (platform === 'win32') {
      // Win32 FlushFileBuffers requires GENERIC_WRITE; if the source had the
      // read-only attribute, temporarily clear it on the private temp copy.
      try {
        handle = await openFile(tmp, constants.O_RDWR)
      } catch (error) {
        if (error?.code !== 'EACCES' && error?.code !== 'EPERM') throw error
        await chmod(tmp, 0o600)
        restoredReadOnly = true
        handle = await openFile(tmp, constants.O_RDWR)
      }
    } else {
      handle = await openFile(tmp, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    }
    await handle.sync()
    await handle.close()
    handle = null
    if (restoredReadOnly) await chmod(tmp, 0o444)
    await renameWithRetry(tmp, targetPath, { rename, wait, platform })
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

export function renameWithRetrySync(from, to, { rename = renameSync, platform = process.platform } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return rename(from, to) }
    catch (error) {
      if (attempt >= SYNC_ATTEMPTS || !transient(error, platform)) throw error
      // The host may be tearing the process down; spin briefly to stay synchronous.
      const until = Date.now() + attempt * 2
      while (Date.now() < until) { /* bounded backoff */ }
    }
  }
}
