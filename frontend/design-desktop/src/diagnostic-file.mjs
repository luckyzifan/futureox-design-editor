import { chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, lstat, mkdir, open, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { renameWithRetrySync, writeFileAtomic } from './atomic-replace.mjs'
import { DIAGNOSTIC_BYTES, mergeDiagnosticStates, parseDiagnosticExport, parseDiagnostics } from './diagnostic-store.mjs'

const FILENAME = 'local-errors-v1.json'
const PENDING_FILENAME = '.local-errors-v1.pending.json'
const LOCK_FILENAME = '.local-errors-v1.lock'
const ASYNC_LOCK_TIMEOUT_MS = 3000
const SYNC_LOCK_TIMEOUT_MS = 1000
const STALE_LOCK_MS = 2000
const heldLocks = new Set()
const decodeUtf8 = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true})
const SYNC_STALE_LOCK_MS = 2000

function ownEntry(info) {
  return typeof process.getuid !== 'function' || typeof info.uid !== 'number' || info.uid === process.getuid()
}

function checkOwnerDirectorySync(directory) {
  let info = lstatSync(directory)
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Unsafe diagnostic directory')
  if (process.platform === 'win32') return
  if (!ownEntry(info)) throw new Error('Unsafe diagnostic directory')
  if ((info.mode & 0o077) !== 0) {
    chmodSync(directory, 0o700)
    info = lstatSync(directory)
    if (info.isSymbolicLink() || !info.isDirectory() || !ownEntry(info) || (info.mode & 0o077) !== 0) {
      throw new Error('Unsafe diagnostic directory')
    }
  }
}

function ensureOwnerDirectorySync(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  checkOwnerDirectorySync(directory)
}

function checkOwnerFileSync(filename) {
  let info
  try { info = lstatSync(filename) } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe diagnostic file')
  if (process.platform === 'win32') return true
  if (!ownEntry(info)) throw new Error('Unsafe diagnostic file')
  if ((info.mode & 0o077) !== 0) {
    chmodSync(filename, 0o600)
    info = lstatSync(filename)
    if (info.isSymbolicLink() || !info.isFile() || !ownEntry(info) || (info.mode & 0o077) !== 0) {
      throw new Error('Unsafe diagnostic file')
    }
  }
  return true
}

async function checkOwnerDirectory(directory) {
  let info = await lstat(directory)
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Unsafe diagnostic directory')
  if (process.platform === 'win32') return
  if (!ownEntry(info)) throw new Error('Unsafe diagnostic directory')
  if ((info.mode & 0o077) !== 0) {
    await chmod(directory, 0o700)
    info = await lstat(directory)
    if (info.isSymbolicLink() || !info.isDirectory() || !ownEntry(info) || (info.mode & 0o077) !== 0) {
      throw new Error('Unsafe diagnostic directory')
    }
  }
}

async function ensureOwnerDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await checkOwnerDirectory(directory)
}

async function checkOwnerFile(filename) {
  let info
  try {
    info = await lstat(filename)
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe diagnostic file')
  if (process.platform === 'win32') return true
  if (!ownEntry(info)) throw new Error('Unsafe diagnostic file')
  if ((info.mode & 0o077) !== 0) {
    await chmod(filename, 0o600)
    info = await lstat(filename)
    if (info.isSymbolicLink() || !info.isFile() || !ownEntry(info) || (info.mode & 0o077) !== 0) {
      throw new Error('Unsafe diagnostic file')
    }
  }
  return true
}

async function checkExportTarget(targetPath) {
  // Reject traversal before dirname can collapse a component across a link.
  const components = targetPath.split(path.sep === '\\' ? /[\\/]/ : '/')
  if (components.includes('..')) {
    throw new Error('Unsafe diagnostic export path')
  }
  for (let parent = path.dirname(targetPath); parent !== path.dirname(parent); parent = path.dirname(parent)) {
    const info = await lstat(parent)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Unsafe diagnostic export path')
  }
  try {
    const info = await lstat(targetPath)
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe diagnostic export path')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

function decodeFile(filename, bytes) {
  try { return decodeUtf8.decode(bytes) } catch (error) {
    // A crash can interrupt a multibyte write. Treat a truncated journal
    // like invalid JSON, without masking file permission or size failures.
    if (path.basename(filename) === PENDING_FILENAME) return ''
    throw error
  }
}

function readBoundedSync(filename) {
  if (!checkOwnerFileSync(filename)) return null
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0)
  const fd = openSync(filename, flags)
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new Error('Unsafe diagnostic file')
    if (info.size > DIAGNOSTIC_BYTES) throw new Error('Oversized diagnostic file')
    const buffer = Buffer.alloc(DIAGNOSTIC_BYTES + 1)
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0)
    if (bytesRead > DIAGNOSTIC_BYTES) throw new Error('Oversized diagnostic file')
    return decodeFile(filename, buffer.subarray(0, bytesRead))
  } finally {
    closeSync(fd)
  }
}

async function readBounded(filename, limit = DIAGNOSTIC_BYTES) {
  if (!(await checkOwnerFile(filename))) return null
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0)
  const file = await open(filename, flags)
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new Error('Unsafe diagnostic file')
    if (info.size > limit) throw new Error('Oversized diagnostic file')
    const buffer = Buffer.alloc(limit + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > limit) throw new Error('Oversized diagnostic file')
    return decodeFile(filename, buffer.subarray(0, bytesRead))
  } finally {
    await file.close()
  }
}

function acquireLockSync(directory) {
  const lockPath = path.resolve(directory, LOCK_FILENAME)
  if (heldLocks.has(lockPath)) throw Object.assign(new Error('Diagnostic storage busy'), { code: 'BUSY' })
  const deadline = Date.now() + SYNC_LOCK_TIMEOUT_MS
  for (;;) {
    try {
      const fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
      try { writeFileSync(fd, `${process.pid}\n`) } finally { closeSync(fd) }
      return () => { try { unlinkSync(lockPath) } catch {} }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        const info = lstatSync(lockPath)
        if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe diagnostic lock')
        let owner = null
        if (info.size <= 32) {
          try { owner = readFileSync(lockPath, 'utf8').trim() } catch {}
        }
        if (owner === String(process.pid) || Date.now() - info.mtimeMs > SYNC_STALE_LOCK_MS) { unlinkSync(lockPath); continue }
      } catch (readError) {
        if (readError?.code === 'ENOENT') continue
        throw readError
      }
      if (Date.now() >= deadline) throw Object.assign(new Error('Diagnostic storage busy'), { code: 'BUSY' })
      const until = Date.now() + 5
      while (Date.now() < until) { /* bounded wait for the writer holding the lock */ }
    }
  }
}

async function acquireLock(directory) {
  const lockPath = path.resolve(directory, LOCK_FILENAME)
  const deadline = Date.now() + ASYNC_LOCK_TIMEOUT_MS
  for (;;) {
    try {
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0)
      const file = await open(lockPath, flags, 0o600)
      heldLocks.add(lockPath)
      let foldedPending = null
      try {
        try { await file.writeFile(`${process.pid}\n`) } finally { await file.close() }
        foldedPending = foldPendingCrash(directory)
      } catch (error) {
        try { unlinkSync(lockPath) } finally { heldLocks.delete(lockPath) }
        throw error
      }
      const release = () => {
        // Do not yield between draining this process's crash journal and
        // releasing ownership, including when a mutator or disk write failed.
        try { foldPendingCrash(directory) }
        finally {
          try { unlinkSync(lockPath) } finally { heldLocks.delete(lockPath) }
        }
      }
      release.foldedPending = foldedPending
      return release
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        const info = await lstat(lockPath)
        if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe diagnostic lock')
        if (!heldLocks.has(lockPath) && info.size <= 32) {
          const owner = await readBounded(lockPath,32)
          if (!heldLocks.has(lockPath) && owner?.trim() === String(process.pid)) {
            const current = await lstat(lockPath)
            if (current.dev === info.dev && current.ino === info.ino && !heldLocks.has(lockPath))
              await rm(lockPath, { force:true })
            continue
          }
        }
        if (!heldLocks.has(lockPath) && Date.now() - info.mtimeMs > STALE_LOCK_MS) {
          await rm(lockPath, { force: true })
          continue
        }
      } catch (readError) {
        if (readError?.code === 'ENOENT') continue
        throw readError
      }
      if (Date.now() >= deadline) throw Object.assign(new Error('Diagnostic storage busy'), { code: 'BUSY' })
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
}

function writeReplaceSync(directory, filename, data) {
  const temporary = path.join(directory, `.${randomUUID()}.tmp`)
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
  let committed = false
  try {
    try {
      if (!fstatSync(fd).isFile()) throw new Error('Unsafe diagnostic file')
      writeFileSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameWithRetrySync(temporary, filename)
    committed = true
  } finally {
    if (!committed) try { unlinkSync(temporary) } catch {}
  }
}

function mergePendingCrash(raw, pending) {
  let current = null
  if (raw != null) {
    try { current = parseDiagnostics(raw) } catch { /* Recover the bounded crash records. */ }
  }
  let journal
  try { journal = parseDiagnostics(pending) } catch {
    // Only the lock holder removes the journal, after writing this state.
    journal = { schema: 1, records: [], dropped: (current?.dropped ?? 0) + 1 }
  }
  if (journal.records.length === 0 && journal.dropped === 0) {
    return JSON.stringify(current ?? journal)
  }
  return JSON.stringify(mergeDiagnosticStates(current, journal))
}

// A fatal callback cannot wait for an async mutator on its own event loop.
// Journal under the already-held lock. If the process exits before release,
// the next reader sees the crash and the next lock holder folds it in.
function foldPendingCrash(directory) {
  const journal = path.join(directory, PENDING_FILENAME)
  const pending = readBoundedSync(journal)
  if (pending === null) return null
  const filename = path.join(directory, FILENAME)
  writeReplaceSync(directory, filename, mergePendingCrash(readBoundedSync(filename), pending))
  unlinkSync(journal)
  return pending
}

/** Synchronous atomic merge for fatal host crashes (Node exits immediately
 * after uncaughtExceptionMonitor returns; Promise I/O never completes). */
export function appendDiagnosticSync(directory, row) {
  ensureOwnerDirectorySync(directory)
  const nested = heldLocks.has(path.resolve(directory, LOCK_FILENAME))
  const filename = path.join(directory, nested ? PENDING_FILENAME : FILENAME)
  const release = nested ? null : acquireLockSync(directory)
  try {
    if (!nested) foldPendingCrash(directory)
    checkOwnerFileSync(filename)
    const raw = readBoundedSync(filename)
    let state = { schema: 1, dropped: 0, records: [] }
    if (raw != null) {
      try { state = parseDiagnostics(raw) } catch { state = { schema: 1, dropped: 0, records: [] } }
    }
    const next = mergeDiagnosticStates(state, { schema: 1, dropped: 0, records: [row] })
    const safe = JSON.stringify(parseDiagnostics(JSON.stringify(next)))
    writeReplaceSync(directory, filename, safe)
    return parseDiagnostics(safe)
  } finally {
    release?.()
  }
}

/** Fixed app-owned path, never a renderer-provided filesystem path. */
export function diagnosticFileAdapter(directory) {
  const filename = path.join(directory, FILENAME)
  // Keep the destination exclusively owned by one writer during replacement.
  // A rejected write must not block the next independent diagnostic snapshot.
  let tail = Promise.resolve()
  return {
    async read() {
      await tail
      try {
        await checkOwnerDirectory(directory)
        const pending = await readBounded(path.join(directory, PENDING_FILENAME))
        const raw = await readBounded(filename)
        return pending === null ? raw : mergePendingCrash(raw, pending)
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw error
      }
    },
    async write(raw) {
      const safe = JSON.stringify(parseDiagnostics(raw))
      const write = tail.then(async () => {
        await ensureOwnerDirectory(directory)
        await checkOwnerFile(filename)
        const release = await acquireLock(directory)
        try {
          const payload = release.foldedPending === null ? safe : mergePendingCrash(safe, release.foldedPending)
          await checkOwnerFile(filename)
          await writeFileAtomic(filename, payload, { mode: 0o600 })
        } finally {
          await release()
        }
      })
      tail = write.catch(() => {})
      return write
    },
    /** Serialize a read-merge-write across processes sharing this profile. */
    async update(mutator) {
      const run = tail.then(async () => {
        await ensureOwnerDirectory(directory)
        await checkOwnerFile(filename)
        const release = await acquireLock(directory)
        try {
          await checkOwnerFile(filename)
          const raw = await readBounded(filename)
          let current = null
          if (raw != null) {
            try { current = parseDiagnostics(raw) } catch { current = null }
          }
          const next = await mutator(current)
          const safe = JSON.stringify(parseDiagnostics(JSON.stringify(next)))
          await checkOwnerFile(filename)
          await writeFileAtomic(filename, safe, { mode: 0o600 })
          return parseDiagnostics(safe)
        } finally {
          await release()
        }
      })
      tail = run.catch(() => {})
      return run
    },
  }
}

/** Explicit user-triggered export: preserve exportedAt and sanitize records. */
export async function writeDiagnosticExport(targetPath, raw) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) throw new Error('Invalid diagnostic destination')
  const parsed = parseDiagnosticExport(raw)
  await checkExportTarget(targetPath)
  await writeFileAtomic(targetPath, JSON.stringify(parsed, null, 2), { mode: 0o600 })
  return parsed
}
