// Host-owned lifecycle management for per-window temporary Electron profiles
// (`local-window-*`) created for secondary local peer windows.
// Every deletion fails closed on strict realpath containment and non-symlink checks.
import path from 'node:path'
import {
  constants,
  copyFileSync,
  renameSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'

export const LOCAL_WINDOW_PREFIX = 'local-window-'
export const LOCAL_WINDOW_OWNER_MARKER = '.local-window-owner.json'
const SAFE_PROFILE_BASENAME = /^local-window-[A-Za-z0-9._-]+$/
const DEFAULT_UNMARKED_GRACE_MS = 2000

function canonicalDirectory(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath || dirPath.includes('\0') || !path.isAbsolute(dirPath)) {
    return null
  }
  try {
    const info = lstatSync(dirPath)
    if (info.isSymbolicLink() || !info.isDirectory()) return null
    return realpathSync(dirPath)
  } catch {
    return null
  }
}

export function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists under another user/sandbox; ESRCH means gone.
    return error?.code !== 'ESRCH'
  }
}

/** Resolves and verifies that `targetPath` is a real (non-symlink) direct child
 * directory of `workspaceRoot` whose basename matches `local-window-*`. Returns
 * the canonical path when safe to remove, or `null` (fail closed) otherwise. */
export function resolveContainedLocalWindowProfile(workspaceRoot, targetPath) {
  if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0') || !path.isAbsolute(targetPath)) {
    return null
  }
  const canonicalRoot = canonicalDirectory(workspaceRoot)
  if (!canonicalRoot) return null

  const normalized = path.resolve(targetPath)
  if (normalized === canonicalRoot) return null

  const basename = path.basename(normalized)
  if (!SAFE_PROFILE_BASENAME.test(basename) || basename === '.' || basename === '..') return null

  // Direct child only: parent must resolve to the canonical workspace root.
  const parentDir = path.dirname(normalized)
  let canonicalParent
  try {
    canonicalParent = realpathSync(parentDir)
  } catch {
    return null
  }
  if (canonicalParent !== canonicalRoot) return null

  const directPath = path.join(canonicalRoot, basename)
  let info
  try {
    info = lstatSync(directPath)
  } catch {
    return null
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return null

  let canonicalTarget
  try {
    canonicalTarget = realpathSync(directPath)
  } catch {
    return null
  }
  if (canonicalTarget !== directPath) return null

  return canonicalTarget
}

/** Creates an isolated `local-window-*` temporary profile directly inside
 * `workspaceRoot` and records the owning process PID so peer sweeps never touch
 * an active window's profile. */
export function createLocalWindowProfile(workspaceRoot, { pid = process.pid, now = Date.now() } = {}) {
  const canonicalRoot = canonicalDirectory(workspaceRoot)
  if (!canonicalRoot) throw new Error('Workspace root is not a valid real directory')
  const profile = mkdtempSync(path.join(canonicalRoot, LOCAL_WINDOW_PREFIX))
  try {
    writeFileSync(
      path.join(profile, LOCAL_WINDOW_OWNER_MARKER),
      JSON.stringify({ pid, createdAt: now }),
      { mode: 0o600, flag: 'wx' },
    )
  } catch {
    // Non-fatal: the directory still cleans up on exit and via grace-window sweep.
  }
  return { root: canonicalRoot, profile }
}

export function resolvePrimaryUserDataProfile(dirPath) {
  return canonicalDirectory(dirPath)
}

const SEED_MAX_FILES = 256
const SEED_MAX_BYTES = 32 * 1024 * 1024
const SEED_SINGLE_FILES = ['interface-locale.txt', 'window-state-v1.json']
const SEED_PARTITION_DIRS = [
  ['Partitions', 'forma-desktop', 'Local Storage'],
]

/** Seeds a newly created peer window profile with the primary profile's user
 * preferences (locale, window/interface mode, Chromium Local Storage) while
 * skipping LevelDB LOCK files and never following symlinks. Bounded in file
 * count and byte size so a peer window starts with the user's preferences
 * without risking corruption or runaway copies. */
export function seedLocalWindowProfile(primaryProfile, peerProfile) {
  const sourceRoot = canonicalDirectory(primaryProfile)
  const targetRoot = canonicalDirectory(peerProfile)
  if (!sourceRoot || !targetRoot || sourceRoot === targetRoot) {
    return { copied: 0, skipped: 0 }
  }
  const budget = { files: 0, bytes: 0, copied: 0, skipped: 0 }

  const copyRegularFile = (sourceFile, targetFile) => {
    let info
    try { info = lstatSync(sourceFile) } catch { return false }
    if (info.isSymbolicLink() || !info.isFile()) { budget.skipped++; return false }
    if (budget.files + 1 > SEED_MAX_FILES || budget.bytes + info.size > SEED_MAX_BYTES) {
      budget.skipped++
      return false
    }
    try {
      mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 })
      copyFileSync(sourceFile, targetFile, constants.COPYFILE_EXCL)
      if (lstatSync(targetFile).size !== info.size) throw new Error('Storage changed during seed')
      budget.files++
      budget.bytes += info.size
      budget.copied++
      return true
    } catch {
      budget.skipped++
      return false
    }
  }

  const copyTree = (sourceDir, targetDir, depth = 0) => {
    if (depth > 4) return false
    let info
    try { info = lstatSync(sourceDir) } catch { return }
    if (info.isSymbolicLink() || !info.isDirectory()) { budget.skipped++; return }
    let entries
    try { entries = readdirSync(sourceDir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name === 'LOCK' || entry.name === 'LOG' || entry.name === 'LOG.old') continue
      if (entry.isSymbolicLink()) {
        budget.skipped++
        if (/^(?:leveldb|CURRENT|IDENTITY|MANIFEST-.*|OPTIONS-.*|.*\.(?:ldb|sst|log))$/i.test(entry.name)) return false
        continue
      }
      const from = path.join(sourceDir, entry.name)
      const to = path.join(targetDir, entry.name)
      if (entry.isDirectory()) {
        if (!copyTree(from, to, depth + 1)) return false
      } else if (!entry.isFile() || !copyRegularFile(from, to)) return false
    }
    return true
  }

  for (const filename of SEED_SINGLE_FILES) {
    copyRegularFile(path.join(sourceRoot, filename), path.join(targetRoot, filename))
  }
  for (const segments of SEED_PARTITION_DIRS) {
    // CURRENT, the manifest and all tables are one unit. Publish the
    // partition only after every ordinary file has fit and copied safely.
    const previous = { ...budget }
    let staging
    try {
      let source = sourceRoot
      for (const part of segments) {
        source = path.join(source, part)
        if (!lstatSync(source).isDirectory()) throw new Error('Unsafe storage directory')
      }
      staging = mkdtempSync(path.join(targetRoot, '.seed-'))
      if (!copyTree(source, staging)) throw new Error('Incomplete local storage')
      let parent = targetRoot
      for (const part of segments.slice(0, -1)) {
        parent = path.join(parent, part)
        try { mkdirSync(parent, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
        if (!lstatSync(parent).isDirectory()) throw new Error('Unsafe storage directory')
      }
      renameSync(staging, path.join(parent, segments.at(-1)))
      staging = undefined
    } catch (error) {
      const skipped = budget.skipped + budget.copied - previous.copied
      Object.assign(budget, previous, { skipped: Math.max(skipped, previous.skipped + (error.code === 'ENOENT' ? 0 : 1)) })
    } finally {
      if (staging) rmSync(staging, { recursive: true, force: true })
    }
  }
  return { copied: budget.copied, skipped: budget.skipped }
}

/** Safely deletes a single `local-window-*` profile directory after strict
 * containment verification. Never follows symlinks or leaves `workspaceRoot`. */
export function cleanupLocalWindowProfile(workspaceRoot, profilePath) {
  const safePath = resolveContainedLocalWindowProfile(workspaceRoot, profilePath)
  if (!safePath) return false
  try {
    rmSync(safePath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    return true
  } catch {
    return false
  }
}

function readOwnerPid(profileDir) {
  const markerPath = path.join(profileDir, LOCAL_WINDOW_OWNER_MARKER)
  let info
  try {
    info = lstatSync(markerPath)
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'invalid', pid: null }
  }
  if (info.isSymbolicLink() || !info.isFile() || info.size > 512) {
    return { status: 'invalid', pid: null }
  }
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8'))
    const pid = parsed?.pid
    if (Number.isSafeInteger(pid) && pid > 0) return { status: 'owned', pid }
    return { status: 'invalid', pid: null }
  } catch {
    return { status: 'invalid', pid: null }
  }
}

/** Sweeps orphaned `local-window-*` directories directly inside `workspaceRoot`.
 * Skips `currentProfile`, any profile owned by a live process, symlinks, and
 * unmarked directories newer than `unmarkedGraceMs`. */
export function sweepOrphanedLocalWindowProfiles(
  workspaceRoot,
  {
    currentProfile = null,
    selfPid = process.pid,
    isAlive = isProcessAlive,
    now = Date.now(),
    unmarkedGraceMs = DEFAULT_UNMARKED_GRACE_MS,
  } = {},
) {
  const removed = []
  const kept = []
  const canonicalRoot = canonicalDirectory(workspaceRoot)
  if (!canonicalRoot) return { removed, kept }

  const canonicalCurrent = currentProfile
    ? resolveContainedLocalWindowProfile(canonicalRoot, currentProfile)
    : null

  let entries
  try {
    entries = readdirSync(canonicalRoot, { withFileTypes: true })
  } catch {
    return { removed, kept }
  }

  for (const entry of entries) {
    if (!entry.name.startsWith(LOCAL_WINDOW_PREFIX)) continue
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      kept.push(entry.name)
      continue
    }
    const candidate = resolveContainedLocalWindowProfile(canonicalRoot, path.join(canonicalRoot, entry.name))
    if (!candidate) {
      kept.push(entry.name)
      continue
    }
    if (canonicalCurrent && candidate === canonicalCurrent) {
      kept.push(entry.name)
      continue
    }

    const owner = readOwnerPid(candidate)
    if (owner.status === 'invalid') {
      kept.push(entry.name)
      continue
    }
    if (owner.status === 'owned') {
      if (owner.pid === selfPid || isAlive(owner.pid)) {
        kept.push(entry.name)
        continue
      }
    } else {
      // Unmarked legacy directory: wait past the brief startup grace
      // window so we never race a peer between mkdtempSync and owner marker write.
      let mtimeMs = now
      try {
        mtimeMs = lstatSync(candidate).mtimeMs
      } catch {
        kept.push(entry.name)
        continue
      }
      if (now - mtimeMs < unmarkedGraceMs) {
        kept.push(entry.name)
        continue
      }
    }

    if (cleanupLocalWindowProfile(canonicalRoot, candidate)) removed.push(entry.name)
    else kept.push(entry.name)
  }

  return { removed, kept }
}
