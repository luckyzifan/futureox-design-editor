// Host-owned recent document tracking for non-macOS in-app File > Open Recent
// menus (Windows and Linux). Validates every path before storing or exposing it.
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, unlink } from 'node:fs/promises'
import path from 'node:path'
import { renameWithRetry } from './atomic-replace.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
import { isSupportedLaunchFilePath } from './release-launch.mjs'
import { hostResourceLimits } from './resource-budget.mjs'

export const MAX_RECENT_DOCUMENTS = hostResourceLimits().maxRecentDocuments
const MAX_RECENT_FILE_BYTES = 64 * 1024
const reportDefaultRecentError = createHostErrorReporter()

function canonicalKey(filePath, platform) {
  return platform === 'win32' ? filePath.replaceAll('/', '\\').toLowerCase() : filePath
}

export function sanitizeRecentDocuments(paths, platform = process.platform, limit = MAX_RECENT_DOCUMENTS) {
  if (!Array.isArray(paths) || !Number.isFinite(limit) || limit <= 0) return []
  const cap = Math.floor(limit)
  const seen = new Set()
  const cleaned = []
  for (const value of paths) {
    if (cleaned.length >= cap) break
    if (!isSupportedLaunchFilePath(value, platform)) continue
    const key = canonicalKey(value, platform)
    if (seen.has(key)) continue
    seen.add(key)
    cleaned.push(value)
  }
  return cleaned
}

export function recentMenuItemLabel(filePath, allPaths = [], platform = process.platform) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const base = pathApi.basename(filePath)
  const baseKey = canonicalKey(base, platform)
  const fileKey = canonicalKey(filePath, platform)
  const duplicates = allPaths.filter(entry =>
    canonicalKey(pathApi.basename(entry), platform) === baseKey && canonicalKey(entry, platform) !== fileKey)
  if (!duplicates.length) return base

  const directory = pathApi.dirname(filePath)
  const parent = pathApi.basename(directory)
  const parentKey = canonicalKey(parent, platform)
  const ambiguous = duplicates.some(entry =>
    canonicalKey(pathApi.basename(pathApi.dirname(entry)), platform) === parentKey)
  return `${base} (${!parent || ambiguous ? directory : parent})`
}

export async function readRecentDocuments(filename, platform = process.platform, reportError = () => {}) {
  let file
  try {
    if (process.platform === 'win32') {
      const info = await lstat(filename)
      if (info.isSymbolicLink() || !info.isFile()) {
        reportError('recent-documents-read')
        return []
      }
    }
    const flags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
    file = await open(filename, flags)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_RECENT_FILE_BYTES) {
      reportError('recent-documents-read')
      return []
    }
    const buffer = Buffer.alloc(MAX_RECENT_FILE_BYTES + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > MAX_RECENT_FILE_BYTES) {
      reportError('recent-documents-read')
      return []
    }
    const parsed = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
    if (parsed?.version !== 1 || !Array.isArray(parsed.paths)) {
      reportError('recent-documents-read')
      return []
    }
    return sanitizeRecentDocuments(parsed.paths, platform)
  } catch (error) {
    if (error?.code !== 'ENOENT') reportError('recent-documents-read')
    return []
  } finally {
    await file?.close()
  }
}

export async function writeRecentDocuments(filename, paths, platform = process.platform) {
  const cleaned = sanitizeRecentDocuments(paths, platform)
  const temporary = `${filename}.${randomUUID()}.tmp`
  let file
  let created = false
  try {
    file = await open(temporary, 'wx', 0o600)
    created = true
    await file.writeFile(JSON.stringify({ version: 1, paths: cleaned }))
    await file.sync()
    await file.close()
    file = undefined
    await renameWithRetry(temporary, filename)
  } finally {
    await file?.close()
    if (created) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

export class RecentDocumentsStore {
  #entries = []
  #writes = Promise.resolve()
  #queued = undefined
  #writing = false
  #clearedGeneration = 0

  constructor({ filePath, platform = process.platform, getSystemRecent, reportError = reportDefaultRecentError } = {}) {
    this.filePath = filePath
    this.platform = platform
    this.getSystemRecent = getSystemRecent
    this.reportError = reportError
  }

  async load() {
    const startCleared = this.#clearedGeneration
    await this.#writes
    if (this.#clearedGeneration !== startCleared) return this.list()
    const persisted = this.filePath ? await readRecentDocuments(this.filePath, this.platform, this.reportError) : []
    if (this.#clearedGeneration !== startCleared) return this.list()
    let fromSystem = []
    try {
      const candidate = this.getSystemRecent?.()
      if (Array.isArray(candidate)) fromSystem = candidate
    } catch {}
    this.#entries = sanitizeRecentDocuments([...this.#entries, ...persisted, ...fromSystem], this.platform)
    return this.list()
  }

  list() {
    let fromSystem = []
    try {
      const candidate = this.getSystemRecent?.()
      if (Array.isArray(candidate)) fromSystem = candidate
    } catch {}
    if (!fromSystem.length) return [...this.#entries]
    return sanitizeRecentDocuments([...this.#entries, ...fromSystem], this.platform)
  }

  add(filePath) {
    if (!isSupportedLaunchFilePath(filePath, this.platform)) return false
    const key = canonicalKey(filePath, this.platform)
    const next = [filePath, ...this.#entries.filter(item => canonicalKey(item, this.platform) !== key)]
      .slice(0, MAX_RECENT_DOCUMENTS)
    this.#entries = next
    this.#persist(next)
    return true
  }

  clear() {
    this.#clearedGeneration += 1
    this.#entries = []
    this.#persist([])
  }

  flush() {
    return this.#writes
  }

  #persist(snapshot) {
    if (!this.filePath) return
    this.#queued = snapshot
    if (this.#writing) return
    this.#writing = true
    this.#writes = (async () => {
      try {
        while (this.#queued !== undefined) {
          const next = this.#queued
          this.#queued = undefined
          try { await writeRecentDocuments(this.filePath, next, this.platform) }
          catch { try { this.reportError('recent-documents-persist') } catch (failure) { void failure } }
        }
      } finally { this.#writing = false }
    })()
  }
}
