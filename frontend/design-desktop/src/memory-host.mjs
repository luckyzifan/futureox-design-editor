// Local-first Design Memory store (`design-memory.json`).
// Adapted from Cookieboty/nomi-ai Memory subsystem (MIT License, Copyright (c) 2026
// Cookieboty and contributors): persists design preferences, brand tokens, layout
// habits, and component conventions locally with automatic secret-leak guard.
import { randomUUID } from 'node:crypto'
import { createAtomicJsonStore, createHostErrorFormatter } from './atomic-json-store.mjs'
import { tokenizeTextTerms } from './text-tokenize.mjs'

const CATEGORIES = new Set(['brand', 'color', 'typography', 'layout', 'component', 'preference'])
const SECRET_LEAK_RE = /(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/
const MAX_ITEMS = 300

const fail = createHostErrorFormatter('DESIGN_MEMORY', '设计记忆操作失败')
const CORRUPT_CODE = 'MEMORY_STORE_CORRUPT'
const CORRUPT_MESSAGE = '本机设计记忆文件已损坏，未覆盖或清空现有记忆。'
const INVALID_MESSAGE = '本机设计记忆文件格式无效，未覆盖现有记忆。'

const tokenize = text => new Set(tokenizeTextTerms(text, { includeCjkUnigrams: true }))

function isValidItem(item) {
  return Boolean(item) && typeof item === 'object' && !Array.isArray(item) &&
    typeof item.id === 'string' && typeof item.content === 'string' && typeof item.category === 'string'
}

export function createDesignMemoryHost({ storePath } = {}) {
  const { load, persist, enqueue } = createAtomicJsonStore({
    storePath,
    emptyState: () => ({ enabled: true, items: [] }),
    normalize: parsed => {
      const items = Array.isArray(parsed.items) ? parsed.items : []
      if (!items.every(isValidItem)) {
        throw Object.assign(new Error(INVALID_MESSAGE), { code: CORRUPT_CODE })
      }
      return { enabled: parsed.enabled !== false, items }
    },
    corruptCode: CORRUPT_CODE,
    corruptMessage: CORRUPT_MESSAGE,
    invalidMessage: INVALID_MESSAGE,
  })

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

  // At most 300 live items exist, so a WeakMap bounds cache lifetime naturally;
  // comparing content/category also catches in-place mutation of an item object.
  const itemAnalysisCache = new WeakMap()

  function analyzeItem(item) {
    const cached = itemAnalysisCache.get(item)
    if (cached && cached.content === item.content && cached.category === item.category) return cached
    const analysis = {
      content: item.content,
      category: item.category,
      contentLower: item.content.toLowerCase(),
      hay: tokenize(`${item.category} ${item.content}`),
    }
    itemAnalysisCache.set(item, analysis)
    return analysis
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
            if (state.items.some((item, i) => i !== idx && item.content === content)) {
              return fail(new Error('已存在相同内容的记忆条目'), 'MEMORY_DUPLICATE')
            }
            updated.content = content
          }
          if (value?.category !== undefined) {
            if (!CATEGORIES.has(value.category)) {
              return fail(new Error('无效的记忆分类'), 'MEMORY_INVALID_CATEGORY')
            }
            updated.category = value.category
          }
          if (value?.pinned !== undefined) updated.pinned = Boolean(value.pinned)
          if (value?.enabled !== undefined) updated.enabled = Boolean(value.enabled)
          updated.updatedAt = Date.now()
          const nextItems = state.items.slice()
          nextItems[idx] = updated
          const nextState = { ...state, items: nextItems }
          await persist(nextState)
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
          return { status: 'ok', hits: ordered.slice(0, limit).map(item => ({ ...item })) }
        }
        const qLower = query.toLowerCase()
        const qTokens = tokenize(query)
        const scored = active
          .map(item => {
            const analysis = analyzeItem(item)
            let score = 0
            if (analysis.contentLower.includes(qLower)) score += 4
            for (const tok of qTokens) if (analysis.hay.has(tok)) score += 1
            // Pinned items get a ranking boost only after an actual query match;
            // they must never match every unrelated query.
            if (score > 0 && item.pinned) score += 1.5
            return { item, score }
          })
          .filter(x => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map(x => ({ ...x.item }))
        return { status: 'ok', hits: scored }
      } catch (err) {
        return fail(err)
      }
    },
  }
}
