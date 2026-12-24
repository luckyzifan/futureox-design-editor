import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesignKnowledgeHost, chunkMarkdown } from '../src/knowledge-host.mjs'
import { tokenizeTextTerms } from '../src/text-tokenize.mjs'

const termsOf = text => tokenizeTextTerms(text, { includeCjkUnigrams: true })

// Frozen oracle matching the pre-index BM25 implementation (wrappers, DF scan,
// substring bonus and stable score sort).
function referenceSearch(docs, query, limit) {
  const clean = String(query || '').trim()
  const boundedLimit = Math.min(12, Math.max(1, Number(limit) || 5))
  const enabled = docs.filter(d => d.enabled !== false)
  if (!clean || !enabled.length) return []
  const qTerms = [...new Set(termsOf(clean))]
  if (!qTerms.length) return []
  const all = []
  for (const doc of enabled) {
    const prefix = `${doc.title} ${(doc.tags || []).join(' ')} `
    for (let i = 0; i < doc.chunks.length; i += 1) {
      const ch = doc.chunks[i]
      const source = `${prefix}${ch.heading} ${ch.text}`
      const ts = termsOf(source)
      const tf = new Map()
      for (const t of ts) tf.set(t, (tf.get(t) || 0) + 1)
      all.push({ doc, chunk: ch, tf, len: ts.length || 1, textLower: ch.text.toLowerCase(), titleLower: doc.title.toLowerCase() })
    }
  }
  if (!all.length) return []
  const avgLen = all.reduce((s, c) => s + c.len, 0) / all.length
  const df = new Map()
  for (const term of qTerms) df.set(term, all.filter(c => c.tf.has(term)).length)
  const k1 = 1.5, b = 0.75, N = all.length, qLower = clean.toLowerCase()
  return all
    .map(entry => {
      let score = 0
      for (const term of qTerms) {
        const f = entry.tf.get(term) || 0
        if (!f) continue
        const n = df.get(term) || 0
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (entry.len / avgLen))))
      }
      if (entry.textLower.includes(qLower) || entry.titleLower.includes(qLower)) score += 3
      return { entry, score }
    })
    .filter(x => x.score > 0)
    .sort((a, b2) => b2.score - a.score)
    .slice(0, boundedLimit)
    .map(({ entry, score }) => ({
      docId: entry.doc.id,
      title: entry.doc.title,
      heading: entry.chunk.heading,
      text: entry.chunk.text,
      score: Math.round(score * 100) / 100,
    }))
}

function fixtureDocs() {
  const docs = []
  const alpha = 'design system color token spacing radius layout button shadow blur opacity stroke'
  for (let d = 0; d < 12; d += 1) {
    const title = `Spec ${d} 设计规范 ${d % 3 === 0 ? '卡片按钮阴影' : '排版栅格'}`
    let content = ''
    for (let p = 0; p < 18; p += 1) {
      const words = []
      for (let w = 0; w < 30; w += 1) {
        const seed = (d * 131 + p * 17 + w * 29) % 97
        if (seed < 10) words.push(`rareterm${seed % 5}`)
        else if (seed < 24) words.push('卡片内边距')
        else if (seed < 38) words.push('button')
        else words.push(alpha.split(' ')[(d + p + w) % 11])
      }
      content += `## Section ${p}\n\n${words.join(' ')} 44px #C45425 design spacing sign。\n\n`
    }
    docs.push({
      id: `doc-${d}`, title, tags: ['design-system', `tag-${d % 4}`], content,
      chunks: chunkMarkdown(title, content), charCount: content.length,
      enabled: d !== 4, createdAt: d, updatedAt: d,
    })
  }
  return docs
}

test('knowledge-host postings preserve exact BM25 hits across substring-only, CJK, tie and update cases', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kb-postings-r12-'))
  try {
    const file = path.join(dir, 'kb.json')
    let docs = fixtureDocs()
    await writeFile(file, JSON.stringify({ docs }))
    const host = createDesignKnowledgeHost({ storePath: file })
    const queries = [
      'rareterm1', '卡片内边距 button', '44px shadow blur', 'nonexistenttokenxyz',
      'design system spacing', '卡片', 'C45425', 'sign', 'rar', '44px', 'layout radius',
      'button button', 'tag-2', 'a', '  ', '排版 栅格',
    ]
    for (let round = 0; round < 3; round += 1) {
      for (const query of queries) {
        for (const limit of [1, 5, 12, 99, 0]) {
          const actual = await host.search({ query, limit })
          assert.deepEqual(actual, { status: 'ok', hits: referenceSearch(docs, query, limit) }, `query=${query} limit=${limit} round=${round}`)
        }
      }
    }
    // Update content, disable, re-enable and remove: every transition must invalidate analysis.
    const target = docs[0]
    const updated = await host.update({ id: target.id, content: '## Fresh\n\nsign layout design token onlyreplace' })
    assert.equal(updated.status, 'ok')
    docs = await (async () => {
      const next = docs.map(doc => doc.id === target.id
        ? { ...doc, content: '## Fresh\n\nsign layout design token onlyreplace', chunks: chunkMarkdown(doc.title, '## Fresh\n\nsign layout design token onlyreplace'), charCount: 44 }
        : doc)
      return next
    })()
    for (const query of ['sign', 'design token', 'onlyreplace', 'rareterm1', '卡片内边距']) {
      assert.deepEqual(await host.search({ query, limit: 5 }), { status: 'ok', hits: referenceSearch(docs, query, 5) }, `after update query=${query}`)
    }
    await host.update({ id: target.id, enabled: false })
    docs[0] = { ...docs[0], enabled: false }
    for (const query of ['sign', 'design token', 'rareterm1']) {
      assert.deepEqual(await host.search({ query, limit: 5 }), { status: 'ok', hits: referenceSearch(docs, query, 5) }, `disabled query=${query}`)
    }
    await host.update({ id: target.id, enabled: true })
    docs[0] = { ...docs[0], enabled: true }
    assert.deepEqual(await host.search({ query: 'onlyreplace', limit: 5 }), { status: 'ok', hits: referenceSearch(docs, 'onlyreplace', 5) })
    await host.remove({ id: target.id })
    docs = docs.filter((_, index) => index !== 0)
    for (const query of ['sign', 'design token', 'rareterm1', '卡片内边距']) {
      assert.deepEqual(await host.search({ query, limit: 5 }), { status: 'ok', hits: referenceSearch(docs, query, 5) }, `removed query=${query}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
