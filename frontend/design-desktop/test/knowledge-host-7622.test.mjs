import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { chunkMarkdown, createDesignKnowledgeHost } from '../src/knowledge-host.mjs'

async function createStore(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-kb-7622-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'kb.json')
  return { file, host: createDesignKnowledgeHost({ storePath: file }) }
}

test('a long Markdown paragraph keeps the short introduction and following heading in order', () => {
  const body = 'B'.repeat(900)
  assert.deepEqual(chunkMarkdown('Spacing', `Intro\r\n\r\n${body}\r\n\r\n## Tail\r\n\r\nEnd`), [
    { heading: 'Spacing', text: 'Intro' },
    { heading: 'Spacing', text: body.slice(0, 560) },
    { heading: 'Spacing', text: body.slice(560) },
    { heading: 'Tail', text: '## Tail\n\nEnd' },
  ])
})

test('knowledge edits preserve explicit headings and rejected mutations never persist', async t => {
  const { file, host } = await createStore(t)
  const content = 'Introduction\n\n## Spacing\n\nUse an 8px grid.'
  assert.equal((await host.add({ title: ['Spacing'], content })).code, 'KB_INVALID')
  assert.equal((await host.add({ title: 'Spacing', content: {} })).code, 'KB_INVALID')
  const added = await host.add({ title: 'Spacing', content })
  assert.equal(added.status, 'ok')
  const { id } = added.doc

  // A rewrite would remove this whitespace, even if the parsed data were identical.
  const before = `\n${await readFile(file, 'utf8')}\n`
  await writeFile(file, before)
  for (const changes of [{ title: '   ' }, { title: ['Name'] }, { content: {} }, { content: null }]) {
    assert.equal((await host.update({ id, ...changes })).code, 'KB_INVALID')
  }
  assert.equal((await host.remove({ id: 'missing' })).code, 'KB_NOT_FOUND')
  assert.equal(await readFile(file, 'utf8'), before)
  assert.deepEqual((await host.list()).docs, [added.doc])

  assert.equal((await host.update({ id, title: 'Layout System' })).status, 'ok')
  const saved = JSON.parse(await readFile(file, 'utf8')).docs[0]
  assert.equal(saved.content, content)
  assert.deepEqual(saved.chunks.map(chunk => chunk.heading), ['Layout System', 'Spacing'])
})

test('knowledge search finds single characters and punctuation and respects zero and invalid limits', async () => {
  const host = createDesignKnowledgeHost()
  assert.equal((await host.add({ title: 'Grid Spec X', content: 'Grid uses 8 for the base unit and + to increment.' })).status, 'ok')
  for (const query of ['8', 'x', '+']) {
    assert.equal((await host.search({ query })).hits.length, 1, query)
    assert.equal((await host.search({ query })).hits.length, 1, `${query} with cached analysis`)
  }
  assert.deepEqual(await host.search({ query: 'grid', limit: 0 }), { status: 'ok', hits: [] })
  assert.deepEqual(await host.search({ query: 'grid', limit: -3 }), { status: 'ok', hits: [] })
  for (const limit of [NaN, Infinity, '1']) {
    assert.equal((await host.search({ query: 'grid', limit })).code, 'KB_INVALID')
  }
})

test('knowledge load rebuilds legacy chunks from content without writing on read', async t => {
  const { file, host } = await createStore(t)
  const docs = [
    { id: 'missing', title: 'Legacy', content: 'Needle content' },
    { id: 'stale', title: 'Existing', content: 'Actual content', chunks: [{ heading: 'Stale', text: 'Obsolete content' }] },
  ]
  const raw = JSON.stringify({ docs })
  await writeFile(file, raw)
  assert.deepEqual((await host.list()).stats, { totalDocs: 2, enabledDocs: 2, totalChunks: 2, totalChars: 28 })
  assert.equal((await host.search({ query: 'Needle' })).hits[0].docId, 'missing')
  assert.equal((await host.search({ query: 'Actual' })).hits[0].docId, 'stale')
  assert.deepEqual(await host.search({ query: 'Obsolete' }), { status: 'ok', hits: [] })
  assert.equal(await readFile(file, 'utf8'), raw)
})

test('knowledge load rejects empty IDs, duplicates, and over-limit stores without overwriting', async t => {
  const { file, host } = await createStore(t)
  const doc = { id: 'doc', title: 'Spacing', content: '8px grid' }
  for (const docs of [
    [{ ...doc, id: ' ' }],
    [doc, doc],
    [{ ...doc, content: 'X'.repeat(200_001) }],
    Array.from({ length: 81 }, (_, id) => ({ ...doc, id: String(id) })),
  ]) {
    const raw = JSON.stringify({ docs })
    await writeFile(file, raw)
    assert.equal((await host.list()).code, 'KNOWLEDGE_STORE_CORRUPT')
    assert.equal((await host.add({ title: 'Title', content: 'Content' })).code, 'KNOWLEDGE_STORE_CORRUPT')
    assert.equal(await readFile(file, 'utf8'), raw)
  }
})
