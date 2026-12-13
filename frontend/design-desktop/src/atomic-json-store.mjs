// Shared fail-closed local JSON store for desktop host services (mode 0o600 atomic writes).
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic-replace.mjs'

export function createHostErrorFormatter(defaultCode, defaultMessage) {
  return (error, code = error?.code || defaultCode) => ({
    status: 'error',
    code: typeof code === 'string' && code ? code : defaultCode,
    message: String(error?.message || defaultMessage).slice(0, 500),
  })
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
  let cache = null

  async function load() {
    if (cache) return cache
    const file = filePath()
    if (!file) {
      cache = emptyState()
      return cache
    }
    const raw = await readFile(file, 'utf8').catch(err => (err?.code === 'ENOENT' ? '' : Promise.reject(err)))
    if (!raw.trim()) {
      cache = emptyState()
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
    cache = normalize(parsed)
    return cache
  }

  async function persist(state) {
    const file = filePath()
    if (!file) return
    await writeFileAtomic(file, JSON.stringify(state, null, 2), { mode: 0o600 })
  }

  return { load, persist }
}
