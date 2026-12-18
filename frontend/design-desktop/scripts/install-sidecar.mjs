import { copyFile, chmod, link, open, rename as renameFile, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// COFF machine types of the Windows images this product ships.
export const PE_MACHINES = { 0x8664: 'x64', 0xaa64: 'arm64', 0x14c: 'x86' }

// A PE header lives in the first sectors of the image; e_lfanew is 0x80 or 0xF8
// for every toolchain we build with, so one bounded read covers it.
const PE_HEADER_BYTES = 4096

/**
 * The architecture recorded in a PE/COFF header, or null when the bytes are not
 * a PE image at all (a shell or JavaScript sidecar has no header to check).
 * A file that starts with "MZ" but is not a complete PE fails closed.
 */
export function peMachineArchitecture(header) {
  if (header.length < 64 || header.readUInt16LE(0) !== 0x5a4d) return null
  const offset = header.readUInt32LE(60)
  if (offset < 64 || offset + 6 > header.length) throw new Error('Truncated or unsupported PE header')
  if (header.readUInt32LE(offset) !== 0x4550) throw new Error('Missing PE signature')
  const machine = header.readUInt16LE(offset + 4)
  const arch = PE_MACHINES[machine]
  if (!arch) throw new Error(`Unsupported PE machine 0x${machine.toString(16)}`)
  return arch
}

export async function peFileArchitecture(file) {
  const buffer = Buffer.alloc(PE_HEADER_BYTES)
  const handle = await open(file, 'r')
  try {
    const { bytesRead } = await handle.read(buffer, 0, PE_HEADER_BYTES, 0)
    return peMachineArchitecture(buffer.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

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
      // A second build may have published a complete executable meanwhile.
      // Restore only into a free name; otherwise preserve the backup.
      await link(aside, destination)
      restored = true
      await remove(aside).catch(() => {})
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

const LINK_FALLBACK_CODES = new Set(['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

async function finalizeStagedSidecar(staged, sourceLabel, destination, { expectedArch, setExecutableMode = true }) {
  if (expectedArch) {
    const arch = await peFileArchitecture(staged)
    if (!arch && path.extname(destination).toLowerCase() === '.exe') {
      throw new Error(`${path.basename(sourceLabel)} is not a valid PE image`)
    }
    if (arch && arch !== expectedArch) {
      throw new Error(`${path.basename(sourceLabel)} is a ${arch} image, expected ${expectedArch}`)
    }
  }
  if (process.platform !== 'win32') {
    if (setExecutableMode) await chmod(staged, 0o755)
    await renameFile(staged, destination)
    return
  }
  try {
    await renameWithRetry(staged, destination)
  } catch (error) {
    // A mapped executable refuses the overwrite (EPERM). Move it aside and
    // take its name; anything else is a real failure and is rethrown.
    if (!isTransientRenameError(error)) throw error
    await replaceMapped({ destination, staged })
  }
}

// macOS caches executable signatures by vnode. Never overwrite an executable
// that a running or previously launched process may still reference.
export async function installSidecar(source, destination, { expectedArch = process.platform === 'win32' ? process.arch : null } = {}) {
  const staged = besidePath(destination, 'staging')
  try {
    await copyFile(source, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await finalizeStagedSidecar(staged, source, destination, { expectedArch, setExecutableMode: true })
  } finally {
    await rm(staged, { force: true })
  }
}

// Stage a multi-call role alias (`design-render`, `design-prepare`) as an
// atomic hardlink to the already-installed primary sidecar binary so all roles
// share one inode and one physical `.text`/`.rodata` mapping in the OS page
// cache, falling back to an atomic copy only on filesystems without hardlinks.
export async function installSidecarLink(
  installedPrimary,
  destination,
  { expectedArch = process.platform === 'win32' ? process.arch : null, linkFile = link } = {},
) {
  const staged = besidePath(destination, 'staging')
  let copied = false
  try {
    try {
      await linkFile(installedPrimary, staged)
    } catch (error) {
      if (!LINK_FALLBACK_CODES.has(error?.code)) throw error
      copied = true
      await copyFile(installedPrimary, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    }
    await finalizeStagedSidecar(staged, installedPrimary, destination, {
      expectedArch,
      setExecutableMode: copied,
    })
    return { linked: !copied }
  } finally {
    await rm(staged, { force: true })
  }
}
