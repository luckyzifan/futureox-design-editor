// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest'
import { AI_STORE_CHANGED, searchDesignKnowledge, searchDesignMemories } from './local-ai-store'
import type { DesktopBridge } from '../desktop'

const MEMORY_KEY = 'futureox.design-memory.v1'
const KB_KEY = 'futureox.design-kb.v1'
const memoryOnly = {} as DesktopBridge

function tokenizeCjk(text: string): string[] {
  const lower = String(text || '').toLowerCase()
  const latin = lower.match(/[a-z0-9_#.-]{2,}/g) || []
  const cjk = lower.match(/[\u4e00-\u9fff]/g) || []
  const out = [...latin]
  for (let i = 0; i + 1 < cjk.length; i += 1) out.push(cjk[i] + cjk[i + 1])
  if (cjk.length === 1) out.push(cjk[0])
  return out
}

function referenceMemories(query: string, limit: number) {
  const state = JSON.parse(localStorage.getItem(MEMORY_KEY) || '{"enabled":true,"items":[]}')
  if (state.enabled === false) return []
  const active = (state.items || []).filter((i: { enabled?: boolean }) => i.enabled !== false)
  const clean = query.trim()
  if (!clean) {
    return [...active]
      .sort((a: { pinned?: boolean; updatedAt: number }, b: { pinned?: boolean; updatedAt: number }) =>
        Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
      .slice(0, limit)
  }
  const qSet = new Set(tokenizeCjk(clean))
  return active
    .map((item: { category: string; content: string; pinned?: boolean }) => {
      const hay = new Set(tokenizeCjk(`${item.category} ${item.content}`))
      let score = 0
      if (item.content.toLowerCase().includes(clean.toLowerCase())) score += 4
      for (const t of qSet) if (hay.has(t)) score += 1
      if (score > 0 && item.pinned) score += 1.5
      return { item, score }
    })
    .filter((x: { score: number }) => x.score > 0)
    .sort((a: { score: number }, b: { score: number }) => b.score - a.score)
    .slice(0, limit)
    .map((x: { item: unknown }) => x.item)
}

function referenceKnowledge(query: string, limit: number) {
  const clean = query.trim()
  const docs = (JSON.parse(localStorage.getItem(KB_KEY) || '[]') as Array<{
    id: string; title: string; tags: string[]; content: string; enabled?: boolean
    chunks: Array<{ heading: string; text: string }>
  }>).filter(d => d.enabled !== false)
  if (!clean || !docs.length) return []
  const qTerms = [...new Set(tokenizeCjk(clean))]
  if (!qTerms.length) return []
  const entries: Array<{ doc: (typeof docs)[number]; heading: string; text: string; tf: Map<string, number>; len: number }> = []
  for (const doc of docs) {
    for (const ch of doc.chunks) {
      const terms = tokenizeCjk(`${doc.title} ${doc.tags.join(' ')} ${ch.heading} ${ch.text}`)
      const tf = new Map<string, number>()
      for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1)
      entries.push({ doc, heading: ch.heading, text: ch.text, tf, len: terms.length || 1 })
    }
  }
  if (!entries.length) return []
  const avgLen = entries.reduce((s, e) => s + e.len, 0) / entries.length
  const df = new Map<string, number>()
  for (const t of qTerms) df.set(t, entries.filter(e => e.tf.has(t)).length)
  const k1 = 1.5
  const b = 0.75
  const N = entries.length
  const qLower = clean.toLowerCase()
  return entries
    .map(e => {
      let score = 0
      for (const t of qTerms) {
        const f = e.tf.get(t) || 0
        if (!f) continue
        const n = df.get(t) || 0
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (e.len / avgLen))))
      }
      if (e.text.toLowerCase().includes(qLower) || e.doc.title.toLowerCase().includes(qLower)) score += 3
      return { e, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b2) => b2.score - a.score)
    .slice(0, limit)
    .map(({ e, score }) => ({
      docId: e.doc.id,
      title: e.doc.title,
      heading: e.heading,
      text: e.text,
      score: Math.round(score * 100) / 100,
    }))
}

beforeEach(() => {
  localStorage.clear()
  const memories = []
  for (let i = 0; i < 120; i += 1) {
    memories.push({
      id: `memory-${i}`,
      category: i % 3 === 0 ? '布局' : i % 3 === 1 ? 'color' : 'design',
      content: i % 5 === 0
        ? `Use card spacing and 卡片内边距 in layout ${i}`
        : i % 5 === 1 ? `design system token accent-${i}` : `shadow blur radius variation ${i}`,
      enabled: i % 17 !== 0,
      pinned: i % 11 === 0,
      updatedAt: 1_700_000_000 - i,
      createdAt: i,
    })
  }
  localStorage.setItem(MEMORY_KEY, JSON.stringify({ enabled: true, items: memories }))
  const docs = [
    {
      id: 'doc-a',
      title: 'Design System 设计规范',
      tags: ['token', 'layout'],
      content: 'layout spacing token layout',
      charCount: 100,
      enabled: true,
      updatedAt: 3,
      chunks: [
        { heading: 'Spacing', text: 'Use 44px sign system spacing for design token cards.' },
        { heading: '卡片', text: '卡片内边距 button shadow blur #C45425' },
      ],
    },
    {
      id: 'doc-b',
      title: '排版栅格',
      tags: ['栅格'],
      content: '排版 栅格',
      charCount: 80,
      enabled: true,
      updatedAt: 2,
      chunks: [
        { heading: '栅格', text: '排版栅格 44px 卡片内边距 button button' },
        { heading: '忽略', text: 'design spacing layout radius' },
      ],
    },
    {
      id: 'doc-c',
      title: 'Disabled design note',
      tags: [],
      content: 'design spacing',
      charCount: 50,
      enabled: false,
      updatedAt: 1,
      chunks: [{ heading: 'Hidden', text: 'design spacing layout should never appear' }],
    },
  ]
  localStorage.setItem(KB_KEY, JSON.stringify(docs))
})

afterEach(() => {
  localStorage.clear()
})

test('fallback knowledge BM25 postings keep exact scores, ties, substring bonuses and invalidation', async () => {
  const queries = ['design spacing', '卡片内边距 button', 'sign', '44px', '卡片', 'token layout', 'missing', 'button button', '排版 栅格', '', 'a']
  for (const query of queries) {
    for (const limit of [3, 5, 12]) {
      expect(await searchDesignKnowledge(query, limit, memoryOnly)).toEqual(referenceKnowledge(query, limit))
    }
  }
  const original = await searchDesignKnowledge('token layout', 5, memoryOnly)
  expect(original.length).toBeGreaterThan(0)
  // Writes change the raw stored string, invalidating both parsed and analysis caches.
  const docs = JSON.parse(localStorage.getItem(KB_KEY)!)
  docs[0].title = 'Renamed 设计系统'
  docs[0].chunks[0].text = 'Replacement copy 44px sign accent'
  localStorage.setItem(KB_KEY, JSON.stringify(docs))
  for (const query of queries) {
    expect(await searchDesignKnowledge(query, 5, memoryOnly)).toEqual(referenceKnowledge(query, 5))
  }
  // A dispatched external change event does not hide unrelated writes.
  window.dispatchEvent(new Event(AI_STORE_CHANGED))
  expect(await searchDesignKnowledge('token layout', 5, memoryOnly)).toEqual(referenceKnowledge('token layout', 5))
})

test('fallback memory search caches parsed items and per-item token analysis with exact ordering', async () => {
  const queries = ['', '卡片内边距', 'layout', 'design system', 'accent-5', 'shadow', 'missing', 'card spacing']
  for (const query of queries) {
    for (const limit of [4, 10, 25]) {
      expect(await searchDesignMemories(query, limit, memoryOnly)).toEqual(referenceMemories(query, limit))
    }
  }
  const state = JSON.parse(localStorage.getItem(MEMORY_KEY)!)
  state.items[3].content = '卡片内边距 refreshed row'
  state.items[3].pinned = true
  state.items[3].updatedAt = 1_800_000_000
  localStorage.setItem(MEMORY_KEY, JSON.stringify(state))
  for (const query of queries) {
    expect(await searchDesignMemories(query, 10, memoryOnly)).toEqual(referenceMemories(query, 10))
  }
})
