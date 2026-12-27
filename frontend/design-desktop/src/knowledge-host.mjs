// Local-first Design Knowledge Base (`design-knowledge.json`) with offline
// chunking and BM25-inspired keyword/CJK-bigram retrieval (zero cloud deps).
// Adapted from Cookieboty/nomi-ai KnowledgePanel & KnowledgeService (MIT License,
// Copyright (c) 2026 Cookieboty and contributors).
import { randomUUID } from 'node:crypto'
import { createAtomicJsonStore, createHostErrorFormatter } from './atomic-json-store.mjs'
import { tokenizeTextTerms } from './text-tokenize.mjs'

const MAX_DOCS = 80
const MAX_TITLE_CHARS = 120
const MAX_DOC_CHARS = 200_000
const MAX_TAGS = 12
const MAX_TAG_CHARS = 40
const MAX_TOTAL_TAG_CHARS = 240
const MAX_LEGACY_TAG_CHARS = 10_000
const CHUNK_TARGET = 560
// Search analysis caches tokenized chunks by document object identity. Updates
// replace doc objects, so changed/removed docs can never reuse stale entries.
// Both entry count and total source characters are strictly bounded.
const SEARCH_CACHE_MAX_DOCS = 32
const SEARCH_CACHE_MAX_SOURCE_CHARS = 2_000_000

const fail = createHostErrorFormatter('DESIGN_KB', '知识库操作失败')
const CORRUPT_CODE = 'KNOWLEDGE_STORE_CORRUPT'
const CORRUPT_MESSAGE = '本机知识库文件已损坏，未覆盖或清空现有文档。'
const INVALID_MESSAGE = '本机知识库文件格式无效，未覆盖现有文档。'

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isValidChunk(value) {
  return isPlainRecord(value) && typeof value.heading === 'string' && typeof value.text === 'string'
}

function isValidDoc(doc) {
  if (!isPlainRecord(doc)) return false
  if (typeof doc.id !== 'string' || !doc.id.trim()) return false
  if (typeof doc.title !== 'string' || doc.title.length > MAX_TITLE_CHARS || !doc.title.trim()) return false
  if (typeof doc.content !== 'string' || doc.content.length > MAX_DOC_CHARS || !doc.content.trim()) return false
  if (doc.tags !== undefined && (!Array.isArray(doc.tags) || doc.tags.length > MAX_TAGS ||
      !doc.tags.every(tag => typeof tag === 'string' && tag.length <= MAX_LEGACY_TAG_CHARS))) return false
  if (doc.chunks !== undefined && (!Array.isArray(doc.chunks) || !doc.chunks.every(isValidChunk))) return false
  return true
}

function safeTextEnd(text, end) {
  const bounded = Math.max(0, Math.min(end, text.length))
  if (bounded <= 0 || bounded >= text.length) return bounded
  const last = text.charCodeAt(bounded - 1)
  return last >= 0xd800 && last <= 0xdbff ? bounded - 1 : bounded
}

function truncateText(text, maxCodeUnits) {
  if (maxCodeUnits <= 0 || !text) return ''
  if (text.length <= maxCodeUnits) return text
  return text.slice(0, safeTextEnd(text, maxCodeUnits))
}

export function chunkMarkdown(title, content) {
  const clean = String(content || '').replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  const paragraphs = clean.split(/\n{2,}/)
  const chunks = []
  let currentHeading = title
  let buf = ''

  const flush = () => {
    const text = buf.trim()
    if (!text) return
    chunks.push({ heading: currentHeading, text })
    buf = ''
  }

  for (const raw of paragraphs) {
    const para = raw.trim()
    if (!para) continue
    const h = /^#{1,4}\s+(.+)$/.exec(para.split('\n')[0])
    if (h) {
      flush()
      currentHeading = h[1].trim()
    }
    if (para.length > CHUNK_TARGET * 1.5) {
      flush()
      let start = 0
      while (start < para.length) {
        let end = safeTextEnd(para, start + CHUNK_TARGET)
        if (end <= start) end = Math.min(start + CHUNK_TARGET, para.length)
        chunks.push({ heading: currentHeading, text: para.slice(start, end) })
        start = end
      }
    } else {
      if (buf.length + para.length + 2 > CHUNK_TARGET && buf.length > 100) flush()
      buf = buf ? `${buf}\n\n${para}` : para
    }
  }
  flush()
  return chunks
}

const termsOf = text => tokenizeTextTerms(text, { includeCjkUnigrams: true })

export function createDesignKnowledgeHost({ storePath } = {}) {
  const { load, persist, enqueue } = createAtomicJsonStore({
    storePath,
    emptyState: () => ({ docs: [] }),
    normalize: ({ docs }) => {
      if (!Array.isArray(docs) || docs.length > MAX_DOCS || !docs.every(isValidDoc) ||
        new Set(docs.map(doc => doc.id)).size !== docs.length) {
        throw Object.assign(new Error(INVALID_MESSAGE), { code: CORRUPT_CODE })
      }
      // Rebuild derived data for legacy stores, including before a rename or an edit.
      return { docs: docs.map(doc => ({
        ...doc,
        chunks: chunkMarkdown(doc.title, doc.content),
        charCount: doc.content.length,
      })) }
    },
    corruptCode: CORRUPT_CODE,
    corruptMessage: CORRUPT_MESSAGE,
    invalidMessage: INVALID_MESSAGE,
  })

  function statsOf(state) {
    let enabledDocs = 0
    let totalChunks = 0
    let totalChars = 0
    for (const d of state.docs) {
      if (d.enabled !== false) enabledDocs += 1
      totalChunks += Array.isArray(d.chunks) ? d.chunks.length : 0
      totalChars += Number(d.charCount || 0)
    }
    return { totalDocs: state.docs.length, enabledDocs, totalChunks, totalChars }
  }

  function parseTags(value) {
    if (value === undefined || value === null) return []
    let rawTags
    if (Array.isArray(value)) {
      if (!value.every(t => typeof t === 'string')) {
        throw Object.assign(new Error('标签必须是文本数组或逗号分隔字符串'), { code: 'KB_INVALID' })
      }
      rawTags = value.map(t => t.trim()).filter(Boolean)
    } else if (typeof value === 'string') {
      rawTags = value.split(/[,，\s]+/).map(t => t.trim()).filter(Boolean)
    } else {
      throw Object.assign(new Error('标签格式不合法'), { code: 'KB_INVALID' })
    }
    if (rawTags.length > MAX_TAGS) {
      throw Object.assign(new Error(`单篇文档最多包含 ${MAX_TAGS} 个标签`), { code: 'KB_INVALID' })
    }
    let totalChars = 0
    for (const tag of rawTags) {
      if (tag.length > MAX_TAG_CHARS) {
        throw Object.assign(new Error(`单个标签不能超过 ${MAX_TAG_CHARS} 字符`), { code: 'KB_INVALID' })
      }
      totalChars += tag.length
      if (totalChars > MAX_TOTAL_TAG_CHARS) {
        throw Object.assign(new Error(`文档标签总长度不能超过 ${MAX_TOTAL_TAG_CHARS} 字符`), { code: 'KB_INVALID' })
      }
    }
    return rawTags
  }

  function viewDoc(doc) {
    return {
      id: doc.id,
      title: doc.title,
      tags: doc.tags || [],
      enabled: doc.enabled !== false,
      chunkCount: Array.isArray(doc.chunks) ? doc.chunks.length : 0,
      charCount: doc.charCount || 0,
      preview: truncateText(String(doc.content || ''), 180),
      updatedAt: doc.updatedAt,
    }
  }

  const docAnalysisCache = new Map()
  let docAnalysisChars = 0

  function buildDocAnalysis(doc) {
    const chunks = doc.chunks || []
    const prefix = `${doc.title} ${(doc.tags || []).join(' ')} `
    const declaredChars = typeof doc.content === 'string'
      ? doc.content.length
      : Number.isSafeInteger(doc.charCount) && doc.charCount > 0 ? doc.charCount : 0
    let analyzedChars = 0
    let totalLen = 0
    const analyzedChunks = new Array(chunks.length)
    for (let i = 0; i < chunks.length; i += 1) {
      const ch = chunks[i]
      const source = `${prefix}${ch.heading} ${ch.text}`
      analyzedChars += source.length
      const textTerms = termsOf(source)
      const tf = new Map()
      for (const t of textTerms) tf.set(t, (tf.get(t) || 0) + 1)
      const len = textTerms.length || 1
      totalLen += len
      analyzedChunks[i] = { tf, len, textLower: ch.text.toLowerCase() }
    }
    return {
      titleLower: doc.title.toLowerCase(),
      chunks: analyzedChunks,
      postings: null,
      totalLen,
      sourceChars: Math.max(declaredChars, analyzedChars),
    }
  }

  // Inverted shard built lazily on the first cache hit. Documents that are
  // re-analyzed every query (oversized or beyond the strict LRU budget) never
  // pay to build postings that would be discarded immediately.
  function ensurePostings(analysis) {
    if (analysis.postings) return analysis.postings
    const postings = new Map()
    const chunks = analysis.chunks
    for (let i = 0; i < chunks.length; i += 1) {
      for (const t of chunks[i].tf.keys()) {
        let list = postings.get(t)
        if (!list) {
          list = []
          postings.set(t, list)
        }
        list.push(i)
      }
    }
    analysis.postings = postings
    return postings
  }

  function pruneDocAnalysisCache(docs) {
    if (!docAnalysisCache.size) return
    const live = new Set(docs)
    for (const [doc, entry] of docAnalysisCache) {
      if (!live.has(doc)) {
        docAnalysisCache.delete(doc)
        docAnalysisChars -= entry.sourceChars
      }
    }
  }

  function analyzeDoc(doc) {
    const cached = docAnalysisCache.get(doc)
    if (cached) {
      // Refresh LRU position.
      docAnalysisCache.delete(doc)
      docAnalysisCache.set(doc, cached)
      ensurePostings(cached)
      return cached
    }
    const analysis = buildDocAnalysis(doc)
    if (analysis.sourceChars > SEARCH_CACHE_MAX_SOURCE_CHARS) return analysis
    docAnalysisCache.set(doc, analysis)
    docAnalysisChars += analysis.sourceChars
    while (
      docAnalysisCache.size > SEARCH_CACHE_MAX_DOCS ||
      docAnalysisChars > SEARCH_CACHE_MAX_SOURCE_CHARS
    ) {
      const oldest = docAnalysisCache.keys().next().value
      const entry = docAnalysisCache.get(oldest)
      docAnalysisCache.delete(oldest)
      docAnalysisChars -= entry.sourceChars
    }
    return analysis
  }

  return {
    async list() {
      try {
        const state = await load()
        return { status: 'ok', docs: state.docs.map(viewDoc), stats: statsOf(state) }
      } catch (err) {
        return fail(err)
      }
    },

    async add(value) {
      return enqueue(async () => {
        try {
          const state = await load()
          if (state.docs.length >= MAX_DOCS) {
            return fail(new Error(`本地知识库最多保存 ${MAX_DOCS} 篇规范文档`), 'KB_LIMIT')
          }
          const title = typeof value?.title === 'string' ? truncateText(value.title.trim(), MAX_TITLE_CHARS) : ''
          const content = typeof value?.content === 'string' ? value.content.trim() : ''
          if (!title) return fail(new Error('请填写文档标题'), 'KB_INVALID')
          if (!content || content.length > MAX_DOC_CHARS) {
            return fail(new Error(`文档内容不能为空且不超过 ${MAX_DOC_CHARS} 字符`), 'KB_INVALID')
          }
          const tags = parseTags(value?.tags)
          const chunks = chunkMarkdown(title, content)
          const doc = {
            id: randomUUID(),
            title,
            tags,
            content,
            chunks,
            charCount: content.length,
            enabled: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }
          const nextState = { ...state, docs: [doc, ...state.docs] }
          await persist(nextState)
          return { status: 'ok', doc: viewDoc(doc), stats: statsOf(nextState) }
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
          const idx = state.docs.findIndex(d => d.id === id)
          if (idx < 0) return fail(new Error('未找到该知识库文档'), 'KB_NOT_FOUND')
          const updated = { ...state.docs[idx] }
          const previousTitle = updated.title
          if (value?.title !== undefined) {
            const title = typeof value.title === 'string' ? truncateText(value.title.trim(), MAX_TITLE_CHARS) : ''
            if (!title) return fail(new Error('请填写文档标题'), 'KB_INVALID')
            updated.title = title
          }
          if (value?.tags !== undefined) updated.tags = parseTags(value.tags)
          if (value?.enabled !== undefined) updated.enabled = Boolean(value.enabled)
          if (value?.content !== undefined) {
            const content = typeof value.content === 'string' ? value.content.trim() : ''
            if (!content || content.length > MAX_DOC_CHARS) return fail(new Error('文档内容不合法'), 'KB_INVALID')
            updated.content = content
            updated.charCount = content.length
          }
          if (value?.content !== undefined || updated.title !== previousTitle) {
            updated.chunks = chunkMarkdown(updated.title, updated.content)
          }
          updated.updatedAt = Date.now()
          const nextDocs = state.docs.slice()
          nextDocs[idx] = updated
          const nextState = { ...state, docs: nextDocs }
          await persist(nextState)
          pruneDocAnalysisCache(nextDocs)
          return { status: 'ok', doc: viewDoc(updated), stats: statsOf(nextState) }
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
          const docs = state.docs.filter(d => d.id !== id)
          if (docs.length === state.docs.length) return fail(new Error('未找到该知识库文档'), 'KB_NOT_FOUND')
          const nextState = { ...state, docs }
          await persist(nextState)
          pruneDocAnalysisCache(docs)
          return { status: 'ok', stats: statsOf(nextState) }
        } catch (err) {
          return fail(err)
        }
      })
    },

    async search(value) {
      try {
        const state = await load()
        pruneDocAnalysisCache(state.docs)
        const query = String(value?.query || '').trim()
        const { limit = 5 } = value ?? {}
        if (!Number.isSafeInteger(limit) || limit < 0) return fail(new Error('检索结果数量必须是非负整数'), 'KB_INVALID')
        const enabledDocs = state.docs.filter(d => d.enabled !== false)
        if (!query || limit === 0 || !enabledDocs.length) return { status: 'ok', hits: [] }
        const boundedLimit = Math.min(12, limit)

        const qTerms = [...new Set(termsOf(query))]

        const shards = []
        let totalChunks = 0
        let totalLen = 0
        for (const doc of enabledDocs) {
          const analysis = analyzeDoc(doc)
          const count = analysis.chunks.length
          if (!count) continue
          shards.push({ doc, analysis, offset: totalChunks, count })
          totalChunks += count
          totalLen += analysis.totalLen
        }
        if (!totalChunks) return { status: 'ok', hits: [] }

        const k1 = 1.5
        const b = 0.75
        const N = totalChunks
        const avgLen = totalLen / N
        const idfByTerm = new Map()
        for (const term of qTerms) {
          let n = 0
          for (const shard of shards) {
            const postings = shard.analysis.postings
            if (postings) {
              const list = postings.get(term)
              if (list) n += list.length
            } else {
              const chunks = shard.analysis.chunks
              for (let i = 0; i < chunks.length; i += 1) {
                if (chunks[i].tf.has(term)) n += 1
              }
            }
          }
          idfByTerm.set(term, Math.log(1 + (N - n + 0.5) / (n + 0.5)))
        }

        const qLower = query.toLowerCase()
        const candidates = new Uint8Array(N)
        const bonusFlags = new Uint8Array(N)
        for (const term of qTerms) {
          for (const shard of shards) {
            const postings = shard.analysis.postings
            const offset = shard.offset
            if (postings) {
              const list = postings.get(term)
              if (list) {
                for (let i = 0; i < list.length; i += 1) candidates[offset + list[i]] = 1
              }
            } else {
              const chunks = shard.analysis.chunks
              for (let i = 0; i < chunks.length; i += 1) {
                if (chunks[i].tf.has(term)) candidates[offset + i] = 1
              }
            }
          }
        }
        // Exact substring bonus candidates are not implied by token postings
        // (e.g. "sign" inside "design"), so keep the direct scan for parity.
        for (const shard of shards) {
          const { analysis, offset, count } = shard
          if (analysis.titleLower.includes(qLower)) {
            for (let i = 0; i < count; i += 1) {
              const ordinal = offset + i
              candidates[ordinal] = 1
              bonusFlags[ordinal] = 1
            }
          } else {
            const chunks = analysis.chunks
            for (let i = 0; i < count; i += 1) {
              if (chunks[i].textLower.includes(qLower)) {
                const ordinal = offset + i
                candidates[ordinal] = 1
                bonusFlags[ordinal] = 1
              }
            }
          }
        }
        const scored = []
        let shardIndex = 0
        for (let ordinal = 0; ordinal < N; ordinal += 1) {
          if (!candidates[ordinal]) continue
          while (ordinal >= shards[shardIndex].offset + shards[shardIndex].count) {
            shardIndex += 1
          }
          const shard = shards[shardIndex]
          const entry = shard.analysis.chunks[ordinal - shard.offset]
          let score = bonusFlags[ordinal] ? 3 : 0
          for (const term of qTerms) {
            const f = entry.tf.get(term) || 0
            if (!f) continue
            score += idfByTerm.get(term) *
              ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (entry.len / avgLen))))
          }
          if (score > 0) scored.push({ shard, local: ordinal - shard.offset, score })
        }
        if (!scored.length) return { status: 'ok', hits: [] }
        scored.sort((a, b2) => b2.score - a.score)
        const hits = scored.slice(0, boundedLimit).map(({ shard, local, score }) => {
          const chunk = shard.doc.chunks[local]
          return {
            docId: shard.doc.id,
            title: shard.doc.title,
            heading: chunk.heading,
            text: chunk.text,
            score: Math.round(score * 100) / 100,
          }
        })
        return { status: 'ok', hits }
      } catch (err) {
        return fail(err)
      }
    },
  }
}
