import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open } from 'node:fs/promises'
import path from 'node:path'
import { writeFileAtomic } from './atomic-replace.mjs'
import { DIAGNOSTIC_BYTES, parseDiagnosticExport, parseDiagnostics } from './diagnostic-store.mjs'

const FILENAME = 'local-errors-v1.json'

function ownEntry(info) {
  return typeof process.getuid !== 'function' || typeof info.uid !== 'number' || info.uid === process.getuid()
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
  try {
    const info = await lstat(targetPath)
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe diagnostic export path')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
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
        if (!(await checkOwnerFile(filename))) return null
        const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0)
        const file = await open(filename, flags)
        try {
          const info = await file.stat()
          if (!info.isFile()) throw new Error('Unsafe diagnostic file')
          if (info.size > DIAGNOSTIC_BYTES) throw new Error('Oversized diagnostic file')
          const buffer = Buffer.alloc(DIAGNOSTIC_BYTES + 1)
          const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
          if (bytesRead > DIAGNOSTIC_BYTES) throw new Error('Oversized diagnostic file')
          return buffer.subarray(0, bytesRead).toString('utf8')
        } finally {
          await file.close()
        }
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
        await writeFileAtomic(filename, safe, { mode: 0o600 })
      })
      tail = write.catch(() => {})
      return write
    },
  }
}

/** Explicit user-triggered export: preserve exportedAt and sanitize records. */
export async function writeDiagnosticExport(targetPath, raw) {
  const parsed = parseDiagnosticExport(raw)
  await checkExportTarget(targetPath)
  await writeFileAtomic(targetPath, JSON.stringify(parsed, null, 2), { mode: 0o600 })
  return parsed
}
