// Local-first Design Memory store (`design-memory.json`).
// Adapted from Cookieboty/nomi-ai Memory subsystem (MIT License, Copyright (c) 2026
// Cookieboty and contributors): persists design preferences, brand tokens, layout
// habits, and component conventions locally with automatic secret-leak guard.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic-replace.mjs'
import { tokenizeTextTerms } from './text-tokenize.mjs'

const CATEGORIES = new Set(['brand', 'color', 'typography', 'layout', 'component', 'preference'])
const SECRET_LEAK_RE = /(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/
const MAX_ITEMS = 300

const fail = (error, code = error?.code || 'DESIGN_MEMORY') => ({
  status: 'error',
  code: typeof code === 'string' && code ? code : 'DESIGN_MEMORY',
  message: String(error?.message || '设计记忆操作失败').slice(0, 500),
})

const tokenize = text => new Set(tokenizeTextTerms(text, { includeCjkUnigrams: true }))

export function createDesignMemoryHost({ storePath } = {}) {
  const filePath = () => (typeof storePath === 'function' ? storePath() : storePath)
  let cache = null
  let tail = Promise.resolve()
  const enqueue = task => {
    const run = tail.then(task, task)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function load() {
    if (cache) return cache
    const file = filePath()
    if (!file) {
      cache = { enabled: true, items: [] }
      return cache
    }
    const raw = await readFile(file, 'utf8').catch(err => (err?.code === 'ENOENT' ? '' : Promise.reject(err)))
    if (!raw.trim()) {
      cache = { enabled: true, items: [] }
      return cache
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw Object.assign(new Error('本机设计记忆文件已损坏，未覆盖或清空现有记忆。'), { code: 'MEMORY_STORE_CORRUPT' })
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Object.assign(new Error('本机设计记忆文件格式无效，未覆盖现有记忆。'), { code: 'MEMORY_STORE_CORRUPT' })
    }
    cache = {
      enabled: parsed.enabled !== false,
      items: Array.isArray(parsed.items) ? parsed.items : [],
    }
    return cache
  }

  async function persist(state) {
    const file = filePath()
    if (!file) return
    await writeFileAtomic(file, JSON.stringify(state, null, 2), { mode: 0o600 })
  }

  function evictUnpinnedOverflow(items, maxItems = MAX_ITEMS) {
    if (items.length <= maxItems) return items
    const next = [...items]
    let overflow = next.length - maxItems
    // Evict oldest unpinned entries first (from tail to head), never silently evicting pinned items.
    for (let i = next.length - 1; i >= 0 && overflow > 0; i -= 1) {
      if (!next[i]?.pinned) {
        next.splice(i, 1)
        overflow -= 1
      }
    }
    if (next.length > maxItems) {
      throw Object.assign(
        new Error(`已达到置顶记忆数量上限（${maxItems}），请先取消部分置顶或删除旧记忆后再添加。`),
        { code: 'MEMORY_LIMIT' },
      )
    }
    return next
  }

  function statsOf(state) {
    const enabledCount = state.items.filter(i => i.enabled !== false).length
    const pinnedCount = state.items.filter(i => i.pinned).length
    const categories = new Set(state.items.map(i => i.category)).size
    return { total: state.items.length, enabledCount, pinnedCount, categories }
  }

  return {
    async list() {
      try {
        const state = await load()
        return { status: 'ok', enabled: state.enabled, items: state.items.map(i => ({ ...i })), stats: statsOf(state) }
      } catch (err) {
        return fail(err)
      }
    },

    async setEnabled(value) {
      return enqueue(async () => {
        try {
          const state = await load()
          const nextState = { ...state, enabled: value?.enabled !== false }
          await persist(nextState)
          cache = nextState
          return { status: 'ok', enabled: nextState.enabled }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async add(value) {
      return enqueue(async () => {
        try {
          const state = await load()
          const content = String(value?.content || '').trim()
          if (!content || content.length > 800) {
            return fail(new Error('记忆内容需为 1–800 个字符'), 'MEMORY_INVALID')
          }
          if (SECRET_LEAK_RE.test(content)) {
            return fail(new Error('检测到疑似 API 密钥或私钥，已拒绝写入长期记忆'), 'MEMORY_SECRET')
          }
          const category = CATEGORIES.has(value?.category) ? value.category : 'preference'
          // Deduplicate exact content
          const dup = state.items.find(i => i.content === content)
          if (dup) return { status: 'ok', item: { ...dup }, deduplicated: true }
          const item = {
            id: randomUUID(),
            content,
            category,
            pinned: Boolean(value?.pinned),
            enabled: true,
            source: value?.source === 'agent' ? 'agent' : 'user',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }
          const nextItems = evictUnpinnedOverflow([item, ...state.items], MAX_ITEMS)
          const nextState = { ...state, items: nextItems }
          await persist(nextState)
          cache = nextState
          return { status: 'ok', item: { ...item }, stats: statsOf(nextState) }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async update(value) {
      return enqueue(async () => {
        try {
          const state = await load()
          const id = String(value?.id || '')
          const idx = state.items.findIndex(i => i.id === id)
          if (idx < 0) return fail(new Error('未找到该记忆条目'), 'MEMORY_NOT_FOUND')
          const updated = { ...state.items[idx] }
          if (value?.content !== undefined) {
            const content = String(value.content).trim()
            if (!content || content.length > 800) return fail(new Error('记忆内容需为 1–800 个字符'), 'MEMORY_INVALID')
            if (SECRET_LEAK_RE.test(content)) return fail(new Error('检测到疑似密钥，已拒绝保存'), 'MEMORY_SECRET')
            updated.content = content
          }
          if (value?.category !== undefined && CATEGORIES.has(value.category)) updated.category = value.category
          if (value?.pinned !== undefined) updated.pinned = Boolean(value.pinned)
          if (value?.enabled !== undefined) updated.enabled = Boolean(value.enabled)
          updated.updatedAt = Date.now()
          const nextItems = state.items.slice()
          nextItems[idx] = updated
          const nextState = { ...state, items: nextItems }
          await persist(nextState)
          cache = nextState
          return { status: 'ok', item: { ...updated }, stats: statsOf(nextState) }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async remove(value) {
      return enqueue(async () => {
        try {
          const state = await load()
          const id = String(value?.id || '')
          const nextState = { ...state, items: state.items.filter(i => i.id !== id) }
          await persist(nextState)
          cache = nextState
          return { status: 'ok', stats: statsOf(nextState) }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async clear() {
      return enqueue(async () => {
        try {
          const state = await load()
          const nextState = { ...state, items: [] }
          await persist(nextState)
          cache = nextState
          return { status: 'ok', stats: statsOf(nextState) }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async search(value) {
      try {
        const state = await load()
        if (!state.enabled) return { status: 'ok', hits: [] }
        const query = String(value?.query || '').trim()
        const limit = Math.min(20, Math.max(1, Number(value?.limit) || 8))
        const active = state.items.filter(i => i.enabled !== false)
        if (!query) {
          const ordered = [...active].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
          return { status: 'ok', hits: ordered.slice(0, limit) }
        }
        const qTokens = tokenize(query)
        const scored = active
          .map(item => {
            const hay = tokenize(`${item.category} ${item.content}`)
            let score = item.pinned ? 1.5 : 0
            if (item.content.toLowerCase().includes(query.toLowerCase())) score += 4
            for (const tok of qTokens) if (hay.has(tok)) score += 1
            return { item, score }
          })
          .filter(x => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map(x => x.item)
        return { status: 'ok', hits: scored }
      } catch (err) {
        return fail(err)
      }
    },
  }
}
