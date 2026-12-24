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
    // Entries follow the platform the store is told it serves, not the test host.
    const a = '/designs/alpha.fd'
    const b = '/designs/beta.fig'
    const c = '/designs/gamma.sketch'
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

test('macOS keeps recent documents in memory/system only and never persists the unused JSON mirror', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-recents-macos-'))
  try {
    const file = path.join(root, 'recent-documents-v1.json')
    // Entries follow the platform the store is told it serves, not the test host.
    const a = '/Designs/alpha.fd'
    const store = new RecentDocumentsStore({ filePath: undefined, platform: 'darwin', getSystemRecent: () => [a] })
    assert.deepEqual(await store.load(), [a])
    assert.equal(store.add('/Designs/beta.fd'), true)
    store.clear()
    store.add(a)
    await store.flush()
    await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' })
    assert.deepEqual(store.list(), [a])
    const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
    assert.match(main, /filePath: process\.platform === 'darwin' \? undefined : path\.join\(app\.getPath\('userData'\), 'recent-documents-v1\.json'\)/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
