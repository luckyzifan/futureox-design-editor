import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesignKnowledgeHost, chunkMarkdown } from '../src/knowledge-host.mjs'
import { createDesignMemoryHost } from '../src/memory-host.mjs'

test('chunkMarkdown keeps UTF-16 surrogate pairs intact across chunk boundaries', () => {
  const content = `${'a'.repeat(559)}🎨${'b'.repeat(400)}`
  const chunks = chunkMarkdown('Unicode', content)
  assert.equal(chunks.length, 2)
  assert.equal(chunks.every(chunk => chunk.text.isWellFormed()), true)
  assert.equal(chunks.map(chunk => chunk.text).join(''), content)
  assert.equal(chunks[0].text, 'a'.repeat(559))
  assert.equal(chunks[1].text, `🎨${'b'.repeat(400)}`)

  const multi = `${'😀'.repeat(300)}${'x'.repeat(900)}`
  const multiChunks = chunkMarkdown('Multi', multi)
  assert.ok(multiChunks.length > 1)
  assert.equal(multiChunks.every(chunk => chunk.text.isWellFormed()), true)
  assert.equal(multiChunks.every(chunk => chunk.text.length <= 560), true)
  assert.equal(multiChunks.map(chunk => chunk.text).join(''), multi)
})

test('knowledge-host fails closed on corrupt entries without throwing TypeError or overwriting the file', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kb-corrupt-entry-6181-'))
  try {
    const file = path.join(dir, 'design-knowledge.json')
    const validDoc = {
      id: 'good',
      title: 'Good doc',
      tags: ['design'],
      content: 'needle content',
      chunks: [{ heading: 'Good doc', text: 'needle content' }],
      charCount: 14,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    }
    const corruptCases = [
      { label: 'non-string title', docs: [{ id: 'bad', title: 42, content: 'x', tags: [], chunks: [] }] },
      { label: 'missing content', docs: [{ id: 'bad', title: 'Bad', tags: [], chunks: [] }] },
      { label: 'null entry', docs: [null] },
      { label: 'non-array tags', docs: [{ id: 'bad', title: 'Bad', content: 'x', tags: 'oops', chunks: [] }] },
      { label: 'malformed chunk', docs: [{ id: 'bad', title: 'Bad', content: 'x', tags: [], chunks: [{ heading: 'h', text: 7 }] }] },
      { label: 'valid entry alongside corrupt entry', docs: [validDoc, { id: 'bad', title: 'Bad', content: 99, tags: [], chunks: [] }] },
    ]
    for (const { label, docs } of corruptCases) {
      const raw = JSON.stringify({ docs })
      await writeFile(file, raw, 'utf8')
      const host = createDesignKnowledgeHost({ storePath: file })
      for (const [operation, result] of [
        ['search', await host.search({ query: 'needle' })],
        ['list', await host.list()],
        ['add', await host.add({ title: 'New', content: 'Safe content' })],
      ]) {
        assert.equal(result.status, 'error', `${label} ${operation}`)
        assert.equal(result.code, 'KNOWLEDGE_STORE_CORRUPT', `${label} ${operation}`)
      }
      assert.equal(await readFile(file, 'utf8'), raw, label)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('memory-host fails closed on corrupt entries without throwing TypeError or overwriting the file', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'memory-corrupt-entry-6181-'))
  try {
    const file = path.join(dir, 'design-memory.json')
    const validItem = {
      id: 'good',
      content: 'Use a spacing grid',
      category: 'layout',
      pinned: false,
      enabled: true,
      source: 'user',
      createdAt: 1,
      updatedAt: 1,
    }
    const corruptCases = [
      { label: 'non-string content', items: [{ ...validItem, id: 'bad', content: 42 }] },
      { label: 'missing content', items: [{ id: 'bad', category: 'brand' }] },
      { label: 'non-string category', items: [{ ...validItem, id: 'bad', category: 7 }] },
      { label: 'null entry', items: [null] },
      { label: 'valid entry alongside corrupt entry', items: [validItem, { ...validItem, id: 'bad', content: null }] },
    ]
    for (const { label, items } of corruptCases) {
      const raw = JSON.stringify({ enabled: true, items })
      await writeFile(file, raw, 'utf8')
      const host = createDesignMemoryHost({ storePath: file })
      for (const [operation, result] of [
        ['search', await host.search({ query: 'spacing' })],
        ['list', await host.list()],
        ['add', await host.add({ content: 'Safe memory', category: 'brand' })],
      ]) {
        assert.equal(result.status, 'error', `${label} ${operation}`)
        assert.equal(result.code, 'MEMORY_STORE_CORRUPT', `${label} ${operation}`)
      }
      assert.equal(await readFile(file, 'utf8'), raw, label)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
