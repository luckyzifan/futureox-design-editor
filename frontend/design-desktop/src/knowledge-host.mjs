// Local-first Design Knowledge Base (`design-knowledge.json`) with offline
// chunking and BM25-inspired keyword/CJK-bigram retrieval (zero cloud deps).
// Adapted from Cookieboty/nomi-ai KnowledgePanel & KnowledgeService (MIT License,
// Copyright (c) 2026 Cookieboty and contributors).
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const MAX_DOCS = 80
const MAX_DOC_CHARS = 200_000
const CHUNK_TARGET = 560

const fail = (error, code = error?.code || 'DESIGN_KB') => ({
  status: 'error',
  code: typeof code === 'string' && code ? code : 'DESIGN_KB',
  message: String(error?.message || '知识库操作失败').slice(0, 500),
})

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
    if (buf.length + para.length + 2 > CHUNK_TARGET && buf.length > 100) {
      flush()
    }
    if (para.length > CHUNK_TARGET * 1.5) {
      for (let i = 0; i < para.length; i += CHUNK_TARGET) {
        chunks.push({ heading: currentHeading, text: para.slice(i, i + CHUNK_TARGET) })
      }
    } else {
      buf = buf ? `${buf}\n\n${para}` : para
    }
  }
  flush()
  return chunks
}

function termsOf(text) {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const cjk = lower.match(/[\u4e00-\u9fff]/g) || []
  const out = [...latin]
  for (let i = 0; i + 1 < cjk.length; i += 1) out.push(cjk[i] + cjk[i + 1])
  if (cjk.length === 1) out.push(cjk[0])
  return out
}

export function createDesignKnowledgeHost({ storePath } = {}) {
  const filePath = () => (typeof storePath === 'function' ? storePath() : storePath)
  let cache = null

  async function load() {
    if (cache) return cache
    const file = filePath()
    if (!file) {
      cache = { docs: [] }
      return cache
    }
    const raw = await readFile(file, 'utf8').catch(err => (err?.code === 'ENOENT' ? '' : Promise.reject(err)))
    if (!raw.trim()) {
      cache = { docs: [] }
      return cache
    }
    try {
      const parsed = JSON.parse(raw)
      cache = { docs: Array.isArray(parsed?.docs) ? parsed.docs : [] }
    } catch {
      cache = { docs: [] }
    }
    return cache
  }

  async function persist(state) {
    const file = filePath()
    if (!file) return
    await mkdir(path.dirname(file), { recursive: true })
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
    await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
    try {
      await rename(tmp, file)
      await chmod(file, 0o600).catch(() => {})
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }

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

  function viewDoc(doc) {
    return {
      id: doc.id,
      title: doc.title,
      tags: doc.tags || [],
      enabled: doc.enabled !== false,
      chunkCount: Array.isArray(doc.chunks) ? doc.chunks.length : 0,
      charCount: doc.charCount || 0,
      preview: String(doc.content || '').slice(0, 180),
      updatedAt: doc.updatedAt,
    }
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
      try {
        const state = await load()
        if (state.docs.length >= MAX_DOCS) {
          return fail(new Error(`本地知识库最多保存 ${MAX_DOCS} 篇规范文档`), 'KB_LIMIT')
        }
        const title = String(value?.title || '').trim().slice(0, 120)
        const content = String(value?.content || '').trim()
        if (!title) return fail(new Error('请填写文档标题'), 'KB_INVALID')
        if (!content || content.length > MAX_DOC_CHARS) {
          return fail(new Error(`文档内容不能为空且不超过 ${MAX_DOC_CHARS} 字符`), 'KB_INVALID')
        }
        const tags = Array.isArray(value?.tags)
          ? value.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12)
          : String(value?.tags || '').split(/[,，\s]+/).map(t => t.trim()).filter(Boolean).slice(0, 12)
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
        state.docs.unshift(doc)
        await persist(state)
        return { status: 'ok', doc: viewDoc(doc), stats: statsOf(state) }
      } catch (err) {
        return fail(err)
      }
    },

    async update(value) {
      try {
        const state = await load()
        const id = String(value?.id || '')
        const doc = state.docs.find(d => d.id === id)
        if (!doc) return fail(new Error('未找到该知识库文档'), 'KB_NOT_FOUND')
        if (value?.title !== undefined) {
          const title = String(value.title).trim().slice(0, 120)
          if (title) doc.title = title
        }
        if (value?.enabled !== undefined) doc.enabled = Boolean(value.enabled)
        if (value?.content !== undefined) {
          const content = String(value.content).trim()
          if (!content || content.length > MAX_DOC_CHARS) return fail(new Error('文档内容不合法'), 'KB_INVALID')
          doc.content = content
          doc.charCount = content.length
          doc.chunks = chunkMarkdown(doc.title, content)
        }
        doc.updatedAt = Date.now()
        await persist(state)
        return { status: 'ok', doc: viewDoc(doc), stats: statsOf(state) }
      } catch (err) {
        return fail(err)
      }
    },

    async remove(value) {
      try {
        const state = await load()
        const id = String(value?.id || '')
        state.docs = state.docs.filter(d => d.id !== id)
        await persist(state)
        return { status: 'ok', stats: statsOf(state) }
      } catch (err) {
        return fail(err)
      }
    },

    async search(value) {
      try {
        const state = await load()
        const query = String(value?.query || '').trim()
        const limit = Math.min(12, Math.max(1, Number(value?.limit) || 5))
        const enabledDocs = state.docs.filter(d => d.enabled !== false)
        if (!query || !enabledDocs.length) return { status: 'ok', hits: [] }

        const qTerms = [...new Set(termsOf(query))]
        if (!qTerms.length) return { status: 'ok', hits: [] }

        const allChunks = []
        for (const doc of enabledDocs) {
          for (let i = 0; i < (doc.chunks || []).length; i += 1) {
            const ch = doc.chunks[i]
            const textTerms = termsOf(`${doc.title} ${(doc.tags || []).join(' ')} ${ch.heading} ${ch.text}`)
            const tf = new Map()
            for (const t of textTerms) tf.set(t, (tf.get(t) || 0) + 1)
            allChunks.push({ doc, chunk: ch, index: i, tf, len: textTerms.length || 1 })
          }
        }
        if (!allChunks.length) return { status: 'ok', hits: [] }

        const avgLen = allChunks.reduce((s, c) => s + c.len, 0) / allChunks.length
        const df = new Map()
        for (const term of qTerms) {
          let count = 0
          for (const c of allChunks) if (c.tf.has(term)) count += 1
          df.set(term, count)
        }

        const k1 = 1.5
        const b = 0.75
        const N = allChunks.length
        const qLower = query.toLowerCase()
        const scored = allChunks
          .map(entry => {
            let score = 0
            for (const term of qTerms) {
              const f = entry.tf.get(term) || 0
              if (!f) continue
              const n = df.get(term) || 0
              const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
              score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (entry.len / avgLen))))
            }
            if (entry.chunk.text.toLowerCase().includes(qLower) || entry.doc.title.toLowerCase().includes(qLower)) {
              score += 3
            }
            return { entry, score }
          })
          .filter(x => x.score > 0)
          .sort((a, b2) => b2.score - a.score)
          .slice(0, limit)
          .map(({ entry, score }) => ({
            docId: entry.doc.id,
            title: entry.doc.title,
            heading: entry.chunk.heading,
            text: entry.chunk.text,
            score: Math.round(score * 100) / 100,
          }))
        return { status: 'ok', hits: scored }
      } catch (err) {
        return fail(err)
      }
    },
  }
}
