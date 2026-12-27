// Shared fail-closed local JSON store for desktop host services (mode 0o600 atomic writes).
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { writeFileAtomic } from './atomic-replace.mjs'

// Host errors are shown to users and logs. Filesystem failures carry absolute
// paths, file:// URLs, UNC shares, and temp-file names, so only authored host
// codes keep their message.
const PATH_LEAK = /(?:^|[\s'"(:=\[{,<])(?:[A-Za-z]:[\\/]|\\\\|\/|~\/|file:\/\/)[^\s'")]*/im
export function createHostErrorFormatter(defaultCode, defaultMessage) {
  const safeMessage = error => {
    const message = typeof error?.message === 'string' ? error.message : ''
    // Raw fs errors expose absolute paths; their known code is enough.
    if (typeof error?.code === 'string' && /^E[A-Z]+$/.test(error.code)) return defaultMessage
    if (!message || PATH_LEAK.test(message)) return defaultMessage
    return message.slice(0, 500)
  }
  return (error, code = error?.code || defaultCode) => {
    const resolved = typeof code === 'string' && code ? code : defaultCode
    return { status: 'error', code: resolved, message: safeMessage(error) }
  }
}

export function createAtomicJsonStore({
  storePath,
  emptyState,
  normalize,
  corruptCode,
  corruptMessage,
  invalidMessage,
}) {
  const filePath = () => (typeof storePath === 'function' ? storePath() : storePath)
  let cache = null, cacheKey = null
  let tail = Promise.resolve()
  const enqueue = task => {
    const run = tail.then(task, task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function load() {
    const file = filePath()
    // A host may be re-pointed at a different file; never serve another path's
    // cache (workspace/profile switches would otherwise cross-read stores).
    if (cache && cacheKey === (file ?? null)) return cache
    const key = file ?? null
    if (!file) {
      cache = emptyState(); cacheKey = key
      return cache
    }
    let stat
    try {
      stat = await lstat(file)
    } catch (err) {
      if (err?.code === 'ENOENT') {
        cache = emptyState(); cacheKey = key
        return cache
      }
      throw err
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw Object.assign(new Error(invalidMessage), { code: corruptCode })
    }
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW || 0))
    let raw = ''
    let handle
    try {
      handle = await open(file, flags)
      const opened = await handle.stat()
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
        throw Object.assign(new Error(invalidMessage), { code: corruptCode })
      }
      raw = await handle.readFile('utf8')
    } catch (err) {
      if (err?.code === 'ENOENT') {
        cache = emptyState(); cacheKey = key
        return cache
      }
      if (err?.code === 'ELOOP') {
        throw Object.assign(new Error(invalidMessage), { code: corruptCode })
      }
      throw err
    } finally {
      await handle?.close().catch(() => {})
    }
    if (!raw.trim()) {
      cache = emptyState(); cacheKey = key
      return cache
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw Object.assign(new Error(corruptMessage), { code: corruptCode })
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Object.assign(new Error(invalidMessage), { code: corruptCode })
    }
    cache = normalize(parsed); cacheKey = key
    return cache
  }

  async function persist(state) {
    const file = filePath()
    if (file) {
      let existing = null
      try { existing = await lstat(file) }
      catch (err) { if (err?.code !== 'ENOENT') throw err }
      if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
        throw Object.assign(new Error(invalidMessage), { code: corruptCode })
      }
      await writeFileAtomic(file, JSON.stringify(state, null, 2), { mode: 0o600 })
    }
    cache = state; cacheKey = file ?? null
  }

  return { load, persist, enqueue }
}
