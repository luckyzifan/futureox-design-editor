import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readRecentDocuments, RecentDocumentsStore } from '../src/recent-documents.mjs'

test('recent documents coalesce rapid updates and report unreadable or unwritable stores', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-recents-'))
  try {
    const file = path.join(root, 'recent-documents-v1.json')
    const a = path.join(root, 'alpha.fd')
    const b = path.join(root, 'beta.fig')
    const c = path.join(root, 'gamma.sketch')
    const store = new RecentDocumentsStore({ filePath: file, platform: 'linux' })
    await store.load()
    assert.equal(store.add(a), true)
    assert.equal(store.add(b), true)
    assert.equal(store.add(c), true)
    await store.flush()
    const persisted = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(persisted.paths, [c, b, a])
    assert.deepEqual(await new RecentDocumentsStore({ filePath: file, platform: 'linux' }).load(), [c, b, a])

    const reported = []
    const badFile = path.join(root, 'bad-recents.json')
    await writeFile(badFile, '{not-json')
    assert.deepEqual(await readRecentDocuments(badFile, 'linux', op => reported.push(op)), [])
    assert.deepEqual(reported, ['recent-documents-read'])
    const missingReported = []
    assert.deepEqual(await readRecentDocuments(path.join(root, 'missing.json'), 'linux', op => missingReported.push(op)), [])
    assert.deepEqual(missingReported, [])

    const failed = []
    const broken = new RecentDocumentsStore({ filePath: root, platform: 'linux', reportError: op => failed.push(op) })
    broken.add(a)
    await broken.flush()
    assert.deepEqual(failed, ['recent-documents-persist'])
  } finally { await rm(root, { recursive: true, force: true }) }
})
