// Host-owned recent document tracking for non-macOS in-app File > Open Recent
// menus (Windows and Linux). Validates every path before storing or exposing it.
import { randomUUID } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import path from 'node:path'
import { renameWithRetry } from './atomic-replace.mjs'
import { isSupportedLaunchFilePath } from './release-launch.mjs'

export const MAX_RECENT_DOCUMENTS = 10
const MAX_RECENT_FILE_BYTES = 64 * 1024

function canonicalKey(filePath, platform) {
  return platform === 'win32' ? filePath.replaceAll('/', '\\').toLowerCase() : filePath
}

export function sanitizeRecentDocuments(paths, platform = process.platform, limit = MAX_RECENT_DOCUMENTS) {
  if (!Array.isArray(paths)) return []
  const seen = new Set()
  const cleaned = []
  for (const value of paths) {
    if (!isSupportedLaunchFilePath(value, platform)) continue
    const key = canonicalKey(value, platform)
    if (seen.has(key)) continue
    seen.add(key)
    cleaned.push(value)
    if (cleaned.length >= limit) break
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

export async function readRecentDocuments(filename, platform = process.platform) {
  let file
  try {
    file = await open(filename, 'r')
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_RECENT_FILE_BYTES) return []
    const buffer = Buffer.alloc(MAX_RECENT_FILE_BYTES + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > MAX_RECENT_FILE_BYTES) return []
    const parsed = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
    if (parsed?.version !== 1 || !Array.isArray(parsed.paths)) return []
    return sanitizeRecentDocuments(parsed.paths, platform)
  } catch {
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

  constructor({ filePath, platform = process.platform, getSystemRecent } = {}) {
    this.filePath = filePath
    this.platform = platform
    this.getSystemRecent = getSystemRecent
  }

  async load() {
    const persisted = this.filePath ? await readRecentDocuments(this.filePath, this.platform) : []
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
    this.#entries = []
    this.#persist([])
  }

  flush() {
    return this.#writes
  }

  #persist(snapshot) {
    if (!this.filePath) return
    this.#writes = this.#writes
      .then(() => writeRecentDocuments(this.filePath, snapshot, this.platform))
      .catch(() => {})
  }
}
