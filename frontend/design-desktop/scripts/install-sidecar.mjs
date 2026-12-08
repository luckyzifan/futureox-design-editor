import { copyFile, chmod, readdir, rename as renameFile, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// A rename that fails while another process still holds the file is transient
// on Windows: the holder may release it a moment later. Node reports these as
// EPERM/EACCES/EBUSY and maps the Win32 codes ERROR_SHARING_VIOLATION (32),
// ERROR_ACCESS_DENIED (5), and ERROR_LOCK_VIOLATION (33) onto them.
const TRANSIENT_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const TRANSIENT_ERRNOS = new Set([5, 32, 33])
const ATTEMPTS = 3
const DELAY_MS = 50

export function isTransientRenameError(error) {
  if (!error) return false
  if (TRANSIENT_CODES.has(error.code)) return true
  // Raw Win32 errno values are positive; libuv's negative errnos are already
  // covered by the codes above and must not be matched loosely (EIO is -5).
  return Number.isInteger(error.errno) && error.errno > 0 && TRANSIENT_ERRNOS.has(error.errno)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Small bounded retry around a single rename. Only the Windows error codes are
// retried, so a genuine failure still surfaces with its own code.
export async function renameWithRetry(from, to, { attempts = ATTEMPTS, delay = DELAY_MS, rename: doRename = renameFile, pause = wait } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await doRename(from, to)
      return
    } catch (error) {
      if (attempt >= attempts || !isTransientRenameError(error)) throw error
      await pause(delay)
    }
  }
}

function structuredError(code, message, { destination, staged, aside, restored }, cause) {
  const error = new Error(message, { cause })
  error.code = code
  error.destination = destination
  error.staged = staged
  error.aside = aside
  if (restored !== undefined) error.restored = restored
  return error
}

function besidePath(destination, suffix) {
  return path.join(path.dirname(destination), `.${path.basename(destination)}.${suffix}-${randomUUID()}`)
}

// A running or memory-mapped image keeps its directory entry but refuses to be
// overwritten in place. Windows does allow renaming it aside, so the new image
// can take the expected name while the old process keeps its own mapping.
export async function replaceMapped({
  destination,
  staged,
  aside = besidePath(destination, 'old'),
  rename = (from, to) => renameWithRetry(from, to),
  remove = (file) => rm(file, { force: true }),
  warn = (message) => console.warn(message),
}) {
  try {
    await rename(destination, aside)
  } catch (cause) {
    throw structuredError(
      'SIDECAR_REPLACE_BLOCKED',
      `Cannot replace ${destination}: the existing file could not be moved aside to ${aside} (${cause?.code ?? cause?.message}). Close the running application and build again.`,
      { destination, staged, aside },
      cause,
    )
  }
  try {
    await rename(staged, destination)
  } catch (cause) {
    let restored = false
    try {
      await rename(aside, destination)
      restored = true
    } catch {
      // Keep the moved-aside file: reporting its path beats dropping the only
      // remaining copy of the previous executable.
    }
    throw structuredError(
      'SIDECAR_REPLACE_FAILED',
      restored
        ? `Cannot install ${destination}: the new file could not be moved into place (${cause?.code ?? cause?.message}); the previous file was restored.`
        : `Cannot install ${destination}: the new file could not be moved into place (${cause?.code ?? cause?.message}); the previous file is kept at ${aside}.`,
      { destination, staged, aside, restored },
      cause,
    )
  }
  try {
    await remove(aside)
  } catch (error) {
    // A mapped image stays undeletable until its process exits. The build is
    // already correct, so this is reported, never fatal.
    warn(`install-sidecar: the previous ${path.basename(destination)} is still mapped and stays at ${aside} (${error?.code ?? error?.message}); delete it once that process exits.`)
  }
  return aside
}

// Remove save-aside files this destination left behind in earlier builds. A
// leftover is only deletable once the process that mapped it has exited, so
// this is best effort and never fails an install.
async function sweepAsides(destination) {
  const prefix = `.${path.basename(destination)}.old-`
  const directory = path.dirname(destination)
  let entries = []
  try {
    entries = await readdir(directory)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue
    try {
      await rm(path.join(directory, entry), { force: true })
    } catch {
      // Still mapped by a running application; the next build retries.
    }
  }
}

// macOS caches executable signatures by vnode. Never overwrite an executable
// that a running or previously launched process may still reference.
export async function installSidecar(source, destination) {
  const staged = besidePath(destination, 'staging')
  try {
    await copyFile(source, staged, constants.COPYFILE_EXCL)
    if (process.platform !== 'win32') {
      await chmod(staged, 0o755)
      await renameFile(staged, destination)
      return
    }
    await sweepAsides(destination)
    try {
      await renameWithRetry(staged, destination)
    } catch (error) {
      // A mapped executable refuses the overwrite (EPERM). Move it aside and
      // take its name; anything else is a real failure and is rethrown.
      if (!isTransientRenameError(error)) throw error
      await replaceMapped({ destination, staged })
    }
  } finally {
    await rm(staged, { force: true })
  }
}