import { randomBytes } from 'node:crypto'
import { closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { renameWithRetrySync } from './atomic-replace.mjs'

// The desktop app was renamed in 3917bba91 (2026-10-13): Forma* →
// futureox-desgin*. Electron homes every durable store (catalog/workspace
// sqlite, recovery, window state) under appData/<productName>, so the rename
// stranded older profiles with no code path that could read them again. On the
// first run under the new name the durable document stores are carried forward
// from the most recent legacy profile. Old profiles are copied, never deleted,
// and disposable caches/session state stay behind: they are profile-bound.
export const LEGACY_PRODUCT_NAMES = ['Forma Local', 'Forma', 'Forma Preview', 'Forma Exact']
export const LEGACY_MIGRATION_MARKER = 'legacy-migration-v1.json'

const DB_STEMS = ['catalog-v1', 'workspace-v1']
const SQLITE_SIDECARS = ['sqlite3-wal', 'sqlite3-shm', 'sqlite3-journal']
const hasEntry = (target) => lstatSync(target, { throwIfNoEntry: false }) !== undefined

function durableMtime(dir) {
  let latest = -Infinity
  let durable = false
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name)
    const stem = DB_STEMS.find(
      (candidate) => name === `${candidate}.sqlite3` ||
        SQLITE_SIDECARS.some((side) => name === `${candidate}.${side}`),
    )
    if (stem || name === 'window-state-v1.json') {
      durable = true
      latest = Math.max(latest, lstatSync(file).mtimeMs)
    } else if (name === 'recovery-v1') {
      const stat = lstatSync(file)
      if (stat.isSymbolicLink()) {
        durable = true
        latest = Math.max(latest, stat.mtimeMs)
      } else if (stat.isDirectory()) {
        // The newest recovery write proxies for profile activity; an unreadable
        // recovery directory cannot disqualify the databases beside it.
        try {
          for (const child of readdirSync(file)) {
            durable = true
            latest = Math.max(latest, lstatSync(path.join(file, child)).mtimeMs)
          }
        } catch {
          /* keep whatever the databases alone prove */
        }
      }
    }
  }
  return durable ? latest : -Infinity
}

/** Plan the one-shot forward migration. Returns null when there is nothing to
 * do: the marker already ran, no legacy profile exists, or every durable file
 * is already present in the target profile. */
export function planLegacyUserDataMigration({
  appData,
  userData,
  productNames = process.platform === 'win32' ? [...LEGACY_PRODUCT_NAMES, 'futureox-desgin'] : LEGACY_PRODUCT_NAMES,
}) {
  if (!appData || !userData || appData === userData) return null
  if (hasEntry(path.join(userData, LEGACY_MIGRATION_MARKER))) return null
  const candidates = productNames
    .map((name) => path.join(appData, name))
    .filter((dir) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
    .map((dir) => ({ dir, mtime: durableMtime(dir) }))
    .filter((candidate) => candidate.mtime > -Infinity)
    .sort((a, b) => b.mtime - a.mtime)
  let unsafeSource
  for (const { dir } of candidates) {
    const entries = []
    for (const stem of DB_STEMS) {
      // A database moves as one unit with its WAL siblings, and only when the
      // target lacks the main file: a stray -wal beside a foreign database
      // would feed another profile's frames to SQLite.
      if (
        !hasEntry(path.join(dir, `${stem}.sqlite3`)) ||
        hasEntry(path.join(userData, `${stem}.sqlite3`))
      )
        continue
      for (const name of [`${stem}.sqlite3`, ...SQLITE_SIDECARS.map((side) => `${stem}.${side}`)]) {
        const from = path.join(dir, name)
        if (hasEntry(from)) entries.push({ kind: 'file', from, to: path.join(userData, name) })
      }
    }
    const recovery = path.join(dir, 'recovery-v1')
    if (hasEntry(recovery) && !hasEntry(path.join(userData, 'recovery-v1')))
      entries.push({ kind: 'dir', from: recovery, to: path.join(userData, 'recovery-v1') })
    const windowState = path.join(dir, 'window-state-v1.json')
    if (hasEntry(windowState) && !hasEntry(path.join(userData, 'window-state-v1.json')))
      entries.push({ kind: 'file', from: windowState, to: path.join(userData, 'window-state-v1.json') })
    if (!entries.length) continue
    // Select one complete profile. Never mix databases or recovery files
    // across profiles, and still recheck each source immediately before copy.
    try {
      for (const entry of entries) assertLegacySource(entry.from, entry.kind)
    } catch (error) {
      if (error?.code !== 'ELOOP' && error?.code !== 'EINVAL') throw error
      unsafeSource ??= error
      continue
    }
    return { source: dir, userData, entries, marker: path.join(userData, LEGACY_MIGRATION_MARKER) }
  }
  if (unsafeSource) throw unsafeSource
  return null
}

function writeFileAtomicSync(targetPath, data) {
  const dir = path.dirname(targetPath)
  mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`)
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
    (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW || 0))
  let fd
  try {
    fd = openSync(tmp, flags, 0o600)
    writeSync(fd, data, 0, 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameWithRetrySync(tmp, targetPath)
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
    try { unlinkSync(tmp) } catch {}
    throw error
  }
}

function assertLegacySource(from, kind) {
  const stat = lstatSync(from)
  if (stat.isSymbolicLink()) {
    throw Object.assign(new Error('Legacy migration source must not be a symbolic link'), { code: 'ELOOP' })
  }
  if (kind === 'dir' || (kind === 'any' && stat.isDirectory())) {
    if (!stat.isDirectory()) throw Object.assign(new Error('Legacy migration source is not a directory'), { code: 'EINVAL' })
    for (const name of readdirSync(from)) assertLegacySource(path.join(from, name), 'any')
  } else if (kind === 'file') {
    if (!stat.isFile()) throw Object.assign(new Error('Legacy migration source is not a regular file'), { code: 'EINVAL' })
  } else if (!stat.isFile() && !stat.isDirectory()) {
    throw Object.assign(new Error('Legacy migration source is not a regular file or directory'), { code: 'EINVAL' })
  }
}

function copyDirectoryChildrenSync(fromDir, toDir) {
  for (const name of readdirSync(fromDir)) {
    const src = path.join(fromDir, name)
    const dst = path.join(toDir, name)
    const stat = lstatSync(src)
    if (stat.isSymbolicLink()) {
      throw Object.assign(new Error('Legacy migration source must not be a symbolic link'), { code: 'ELOOP' })
    }
    if (stat.isDirectory()) {
      mkdirSync(dst, { mode: 0o700 })
      copyDirectoryChildrenSync(src, dst)
    } else if (stat.isFile()) {
      copyFileSync(src, dst, constants.COPYFILE_EXCL)
    } else {
      throw Object.assign(new Error('Legacy migration source is not a regular file or directory'), { code: 'EINVAL' })
    }
  }
}

/** Execute a plan. All source entries are validated and staged before any
 * destination is published; a failure rolls back newly published targets and
 * writes no migration marker. Existing targets are never overwritten. */
export function runLegacyUserDataMigration(plan) {
  if (!plan) return null
  for (const entry of plan.entries) assertLegacySource(entry.from, entry.kind)
  mkdirSync(plan.userData, { recursive: true, mode: 0o700 })
  const stagingRoot = path.join(plan.userData, `.legacy-migration-${process.pid}.${randomBytes(12).toString('hex')}.tmp`)
  mkdirSync(stagingRoot, { mode: 0o700 })
  const staged = []
  const published = []
  const copied = []
  try {
    for (const [index, entry] of plan.entries.entries()) {
      const stagePath = path.join(stagingRoot, String(index))
      if (entry.kind === 'dir') {
        mkdirSync(stagePath, { mode: 0o700 })
        copyDirectoryChildrenSync(entry.from, stagePath)
      } else {
        copyFileSync(entry.from, stagePath, constants.COPYFILE_EXCL)
      }
      if (entry.kind === 'dir') assertLegacySource(stagePath, 'dir')
      staged.push({ entry, stagePath })
    }
    for (const { entry, stagePath } of staged) {
      mkdirSync(path.dirname(entry.to), { recursive: true })
      if (entry.kind === 'dir') {
        // Creating the destination directory atomically without `recursive`
        // fails closed with EEXIST if a target already exists, and registers
        // rollback ownership before copying children so mid-copy failures clean
        // up any partial directory.
        mkdirSync(entry.to, { mode: 0o700 })
        published.push({ kind: 'dir', to: entry.to })
        copyDirectoryChildrenSync(stagePath, entry.to)
      } else {
        try {
          copyFileSync(stagePath, entry.to, constants.COPYFILE_EXCL)
        } catch (error) {
          if (error.code !== 'EEXIST') { try { unlinkSync(entry.to) } catch {} }
          throw error
        }
        published.push({ kind: 'file', to: entry.to })
      }
      copied.push(path.relative(plan.userData, entry.to))
    }
    writeFileAtomicSync(
      plan.marker,
      `${JSON.stringify({ source: plan.source, copied, at: new Date().toISOString() }, null, 2)}\n`,
    )
  } catch (error) {
    for (const entry of published.reverse()) {
      try {
        if (entry.kind === 'dir') rmSync(entry.to, { recursive: true, force: true })
        else unlinkSync(entry.to)
      } catch {}
    }
    try { rmSync(stagingRoot, { recursive: true, force: true }) } catch {}
    throw error
  }
  try { rmSync(stagingRoot, { recursive: true, force: true }) } catch {}
  return { source: plan.source, copied }
}
