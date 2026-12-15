import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Sidecar } from '../src/sidecar.mjs'
import { admitSketchSession } from '../src/sketch-session-contract.mjs'
import { makeZip } from './product-export-fixtures.mjs'

function archive(duplicates = false) {
  const layers = Array.from({ length: 20_017 }, (_, i) => ({
    _class: 'rectangle', do_objectID: 'item-' + (duplicates && i === 20_016 ? 0 : i),
    ...(i === 20_016 ? {} : { name: 'Layer ' + i }),
    frame: { _class: 'rect', x: i, y: 0, width: 2, height: 2 },
  }))
  const page = { _class: 'page', do_objectID: 'p', name: 'Page', userInfo: { name: 'Do not index' }, layers }
  return makeZip([
    ['document.json', JSON.stringify({ _class: 'document', pages: [{ _ref: 'pages/p' }] })],
    ['meta.json', '{}'], ['pages/p.json', JSON.stringify(page)], ['images/original', Buffer.from([0, 2, 4, 6])],
  ])
}

test('native Sketch pages all rows and saves only a selected name beyond the tree budget', {
  skip: !process.env.FUTUREOX_BACKEND_TEST_BINARY, timeout: 120_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'sketch-native-'))
  const recovery = join(root, 'recovery')
  const side = new Sidecar(process.env.FUTUREOX_BACKEND_TEST_BINARY, recovery, { timeoutMs: 90_000 })
  side.on('unavailable', () => {})
  const call = (method, params) => side.request('sketch.session.' + method, params)
  const source = join(root, 'input.sketch'), dest = join(root, 'saved.sketch')
  const open = (path, sessionEpoch) => call('open', { path, sessionEpoch, documentId: 'retained' })
  try {
    await writeFile(source, archive(true))
    await assert.rejects(open(source, 1))
    const original = archive()
    await writeFile(source, original)
    const first = await open(source, 2)
    const { owner } = first
    assert.equal(first.sourceBacked, true)
    assert.equal(first.layerCount, 20_018)
    assert.equal(first.layers.length, 512)
    assert.equal(first.layers[1].depth, 1)
    assert.equal(first.layers[1].id, 'item-0')
    await assert.rejects(call('status', { owner, layerOffset: first.layerCount }))
    const layerOffset = Math.floor((first.layerCount - 1) / 512) * 512
    const last = admitSketchSession(await call('status', { owner, layerOffset }), owner)
    const layerId = last.layers.at(-1).id
    assert.equal(layerId, 'item-20016')
    const rename = { owner, layerId, expectedRevision: 0, requestId: 'rename', name: 'Last layer 末尾' }
    const changed = await call('rename', rename)
    assert.equal(changed.layers.at(-1).name, rename.name)
    await assert.rejects(call('rename', rename))
    await assert.rejects(call('close', { owner, expectedRevision: 1, discard: false }))
    const undone = await call('undo', { owner, expectedRevision: 1, requestId: 'undo' })
    assert.equal(undone.layers.at(-1).name, '')
    const redone = await call('redo', { owner, expectedRevision: 2, requestId: 'redo' })
    assert.equal(redone.layers.at(-1).name, rename.name)
    await assert.rejects(call('saveAs', { owner, expectedRevision: 3, path: source }))
    const saved = await call('saveAs', { owner, expectedRevision: 3, path: dest })
    assert.equal(saved.dirty, false)
    await call('close', { owner, expectedRevision: 3, discard: false })
    const reopened = await open(dest, 3)
    const tail = await call('status', { owner: reopened.owner, layerOffset })
    assert.equal(tail.layers.at(-1).name, rename.name)
    await call('close', { owner: reopened.owner, expectedRevision: 0, discard: false })
    assert.deepEqual(await readFile(source), original)
    assert.deepEqual((await readdir(recovery)).filter(name => name.startsWith('native-sketch-')), [])
  } finally {
    await side.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test('the Sketch bridge rejects inconsistent layer windows', () => {
  const owner = { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'test', session_epoch: 1 }
  const status = { owner, active: true, revision: 0, savedRevision: 0, dirty: false, undoCount: 0, redoCount: 0,
    layers: [{ id: 'last', pageId: 'p', name: 'Layer', depth: 1 }],
    sourceBacked: true, layerOffset: 1024, layerCount: 1025, layersTruncated: true,
    persistence: 'memory-only-unsaved', saveUncertain: false }
  assert.deepEqual(admitSketchSession(status, owner), status)
  for (const input of [{ layerOffset: -1 }, { layerCount: 1024 }, { layerOffset: 0 }, { sourceBacked: 'true' }]) {
    assert.throws(() => admitSketchSession({ ...status, ...input }, owner))
  }
})

const FIXTURE_DIR = fileURLToPath(new URL('../../../testing/fixtures/user-regression-20261109/', import.meta.url))
async function fileDigest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

test('native Sketch repository fixtures open, rename, undo, save and cold-open with the originals untouched', {
  skip: !process.env.FUTUREOX_BACKEND_TEST_BINARY || !existsSync(join(FIXTURE_DIR, 'manifest.json')), timeout: 300_000,
}, async t => {
  const manifest = JSON.parse(await readFile(join(FIXTURE_DIR, 'manifest.json'), 'utf8'))
  const fixtures = manifest.files.filter(entry => entry.format === 'sketch')
  assert.ok(fixtures.length >= 4, 'the fixture manifest lists the Sketch acceptance sizes')
  // Unmaterialized Git LFS pointers are skipped instead of treated as archives.
  const materialized = []
  for (const entry of fixtures) {
    const source = join(FIXTURE_DIR, entry.file)
    if (!existsSync(source)) continue
    const size = (await stat(source)).size
    if (size !== entry.bytes) {
      const head = Buffer.from((await readFile(source)).subarray(0, 40)).toString('latin1')
      if (head.startsWith('version https://git-lfs.github.com/spec/')) continue
    }
    materialized.push({ ...entry, source })
  }
  if (!materialized.length) return t.skip('repository Sketch fixtures are not materialized')
  const root = await mkdtemp(join(tmpdir(), 'sketch-fixtures-'))
  const recovery = join(root, 'recovery')
  const side = new Sidecar(process.env.FUTUREOX_BACKEND_TEST_BINARY, recovery, { timeoutMs: 240_000 })
  side.on('unavailable', () => {})
  const call = (method, params) => side.request('sketch.session.' + method, params)
  let epoch = 0
  try {
    for (const entry of materialized) {
      const source = entry.source
      assert.equal((await stat(source)).size, entry.bytes, `${entry.file} matches the manifest size`)
      const before = await fileDigest(source)
      assert.equal(before, entry.sha256, `${entry.file} matches the manifest SHA-256`)
      const dest = join(root, `saved-${epoch + 1}.sketch`)
      const opened = await call('open', { path: source, sessionEpoch: ++epoch, documentId: 'fixture' })
      assert.equal(opened.sourceBacked, entry.bytes > 64 * 1024 * 1024, `${entry.file} is routed by size`)
      const first = admitSketchSession(await call('status', { owner: opened.owner, layerOffset: 0 }), opened.owner)
      const head = first.layers.find(layer => layer.depth > 0) ?? first.layers[0]
      assert.ok(head, `${entry.file} exposes editable layers`)
      const name = head.name ?? ''
      const renamed = await call('rename', { owner: opened.owner, layerId: head.id, expectedRevision: 0, requestId: 'rename', name: 'Fixture 改名' })
      assert.equal(renamed.layers.find(layer => layer.id === head.id).name, 'Fixture 改名')
      const undone = await call('undo', { owner: opened.owner, expectedRevision: 1, requestId: 'undo' })
      assert.equal(undone.layers.find(layer => layer.id === head.id).name, name)
      const redone = await call('redo', { owner: opened.owner, expectedRevision: 2, requestId: 'redo' })
      assert.equal(redone.layers.find(layer => layer.id === head.id).name, 'Fixture 改名')
      const saved = await call('saveAs', { owner: opened.owner, expectedRevision: 3, path: dest })
      assert.equal(saved.dirty, false)
      await call('close', { owner: opened.owner, expectedRevision: 3, discard: false })
      const cold = await call('open', { path: dest, sessionEpoch: ++epoch, documentId: 'fixture' })
      const tail = admitSketchSession(await call('status', { owner: cold.owner, layerOffset: 0 }), cold.owner)
      assert.equal(tail.layers.find(layer => layer.id === head.id).name, 'Fixture 改名')
      await call('close', { owner: cold.owner, expectedRevision: 0, discard: false })
      assert.equal(await fileDigest(source), before, `${entry.file} original bytes unchanged`)
      assert.deepEqual((await readdir(recovery)).filter(name => name.startsWith('native-sketch-')), [])
      await rm(dest, { force: true })
    }
  } finally {
    await side.stop()
    await rm(root, { recursive: true, force: true })
  }
})
