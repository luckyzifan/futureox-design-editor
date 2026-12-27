import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { ensureLinuxFdMimeRegistered, resolveLinuxMimeDataHome } from '../src/linux-mime.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { createOpenFileDialogHandler } from '../src/open-file-dialog.mjs'
import { createHostPoster, releaseTransfers } from '../src/preparation-post.mjs'
import { admitSketchDisplay } from '../src/sketch-display-contract.mjs'
import { readBitmapSamples } from '../src/source-bitmap-samples.mjs'
import { createWorkspaceSqliteCodec } from '../src/workspace-sqlite-worker-host.mjs'

async function withTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'issues-8045-r79-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('open-file-dialog handles BCP-47 locale fallback, preserves non-ok .fd results without kind pollution, guards missing filePaths, and isolates grant rollback errors', async () => {
  const seenTitles = []
  const filePathA = path.resolve('design-a.fd')
  const filePathB = path.resolve('design-b.png')

  // 1. Non-exact BCP-47 locale ('en-US') must resolve without throwing TypeError,
  //    and non-ok .fd results must not receive kind: 'fd'.
  const openTooLarge = createOpenFileDialogHandler({
    fileDialog: {
      showOpenDialog: async (_win, opts) => {
        seenTitles.push(opts.title)
        return { canceled: false, filePaths: [filePathA] }
      },
    },
    getWindow: () => ({}),
    desktopText,
    getLocale: () => 'en-US',
    cancelled: () => ({ status: 'cancelled' }),
    readPortableDesign: async () => ({ status: 'error', code: 'TOO_LARGE', message: 'too large' }),
    readNativeImport: async () => { throw new Error('unexpected') },
    noteRecent: () => {},
    openFileFilters: () => [],
    releaseGrant: async () => {},
  })
  const tooLargeRes = await openTooLarge()
  assert.equal(seenTitles[0], desktopText.en.openDesign)
  assert.deepEqual(tooLargeRes, { status: 'error', code: 'TOO_LARGE', message: 'too large' })
  assert.equal('kind' in tooLargeRes, false)

  // 2. Missing selection.filePaths must return cancelled() rather than throwing TypeError.
  const openMissingPaths = createOpenFileDialogHandler({
    fileDialog: { showOpenDialog: async () => ({ canceled: false }) },
    getWindow: () => ({}),
    desktopText,
    getLocale: () => 'zh-Hans-CN',
    cancelled: () => ({ status: 'cancelled' }),
    readPortableDesign: async () => ({ status: 'ok' }),
    readNativeImport: async () => ({ status: 'ok' }),
    noteRecent: () => {},
    openFileFilters: () => [],
    releaseGrant: async () => {},
  })
  assert.deepEqual(await openMissingPaths(), { status: 'cancelled' })

  // 3. Failing releaseGrant during rollback must not mask structured non-ok result or abort sibling releases.
  const released = []
  const openRollback = createOpenFileDialogHandler({
    fileDialog: {
      showOpenDialog: async () => ({
        canceled: false,
        filePaths: [filePathB, path.resolve('design-c.png'), path.resolve('design-d.fd')],
      }),
    },
    getWindow: () => ({}),
    desktopText,
    getLocale: () => 'en',
    cancelled: () => ({ status: 'cancelled' }),
    readPortableDesign: async () => ({ status: 'error', code: 'CORRUPT' }),
    readNativeImport: async file => ({
      status: 'ok',
      kind: 'import',
      handle: file.endsWith('design-b.png') ? 'h1' : 'h2',
    }),
    noteRecent: () => {},
    openFileFilters: () => [],
    releaseGrant: async handle => {
      released.push(handle)
      if (handle === 'h1') throw new Error('grant release boom')
    },
  })
  const rollbackRes = await openRollback()
  assert.deepEqual(rollbackRes, { status: 'error', code: 'CORRUPT' })
  assert.deepEqual(released.sort(), ['h1', 'h2'])
})

test('preparation-post validates ports upfront, handles DOMException DataCloneError during probe without dropping frame 1, and isolates detached buffers in releaseTransfers', () => {
  // 1. Upfront port validation.
  assert.throws(() => createHostPoster(null, null), TypeError)
  assert.throws(() => createHostPoster(undefined, undefined), TypeError)
  assert.throws(() => createHostPoster({}, null), TypeError)

  // 2. Utility port throwing DOMException(DataCloneError) on transfer probe must fall back cleanly on frame 1 and release b1.
  const delivered = []
  const dataClonePort = {
    postMessage(message, transfers) {
      if (Array.isArray(transfers) && transfers.length > 0) {
        throw new DOMException('ArrayBuffer transfer unsupported', 'DataCloneError')
      }
      delivered.push(message)
    },
  }
  const post = createHostPoster(null, dataClonePort)
  const b1 = new Uint8Array(1024).buffer
  const b2 = new Uint8Array(1024).buffer
  post({ frame: 1 }, [b1])
  post({ frame: 2 }, [b2])
  assert.deepEqual(delivered, [{ frame: 1 }, { frame: 2 }])
  assert.equal(b1.byteLength, 0)
  assert.equal(b2.byteLength, 0)

  // 3. Transient unexpected probe error must not permanently latch probed = true.
  let probeAttempts = 0
  const flakyPort = {
    postMessage(message, transfers) {
      if (message?.transferProbe) {
        probeAttempts++
        if (probeAttempts === 1) throw new Error('transient port failure')
        for (const buf of transfers) buf.transfer(0)
        return
      }
      if (Array.isArray(transfers)) for (const buf of transfers) buf.transfer(0)
    },
  }
  const flakyPost = createHostPoster(null, flakyPort)
  const firstBuf = new Uint8Array(16).buffer
  assert.throws(() => flakyPost({ id: 1 }, [firstBuf]), /transient port failure/)
  assert.equal(firstBuf.byteLength, 16)
  flakyPost({ id: 2 }, [firstBuf])
  assert.equal(probeAttempts, 2)
  assert.equal(firstBuf.byteLength, 0)

  // 4. releaseTransfers with a detached buffer ahead of a live buffer must still detach the live buffer,
  //    even when ArrayBuffer.prototype.transfer is unavailable (forcing the MessageChannel sink fallback).
  const detached = new Uint8Array(64).buffer
  detached.transfer(0)
  const live = new Uint8Array(4096).buffer
  const origTransfer = ArrayBuffer.prototype.transfer
  try {
    Object.defineProperty(ArrayBuffer.prototype, 'transfer', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    releaseTransfers([detached, live, live])
  } finally {
    Object.defineProperty(ArrayBuffer.prototype, 'transfer', {
      value: origTransfer,
      configurable: true,
      writable: true,
    })
  }
  assert.equal(live.byteLength, 0)
})

test('sketch-display-contract rejects sparse arrays, null pages, asset path traversal/NUL, and isolates returned snapshot from post-admission mutation', () => {
  const owner = { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'doc-1', session_epoch: 1 }
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const makeValid = () => ({
    owner: { ...owner },
    revision: 0,
    pageId: 'p1',
    artboards: ['f1'],
    sourceFonts: ['Inter'],
    warnings: ['ok'],
    assets: { 'sketch-asset:images/a.png': png },
    document: {
      id: 'doc-1',
      schemaVersion: 11,
      pages: [{ id: 'p1', children: ['f1'] }],
      nodes: {
        f1: { id: 'f1', kind: 'frame', children: ['r1'], fills: [], strokes: [] },
        r1: { id: 'r1', kind: 'rectangle', children: [], fills: [{ kind: 'image', image: 'sketch-asset:images/a.png' }], strokes: [] },
      },
    },
  })

  // Sparse warnings, sourceFonts, artboards, roots, and node children must all throw the contract error (never pass or throw TypeError).
  const sparseWarnings = makeValid()
  sparseWarnings.warnings = new Array(3)
  assert.throws(() => admitSketchDisplay(sparseWarnings, owner, 0), /Sketch display snapshot/)

  const sparseFonts = makeValid()
  sparseFonts.sourceFonts = new Array(2)
  assert.throws(() => admitSketchDisplay(sparseFonts, owner, 0), /Sketch display snapshot/)

  const sparseArtboards = makeValid()
  sparseArtboards.artboards = new Array(1)
  assert.throws(() => admitSketchDisplay(sparseArtboards, owner, 0), /Sketch display snapshot/)

  const sparseRoots = makeValid()
  sparseRoots.document.pages[0].children = new Array(1)
  assert.throws(() => admitSketchDisplay(sparseRoots, owner, 0), /Sketch display snapshot/)

  const sparseChildren = makeValid()
  sparseChildren.document.nodes.f1.children = new Array(1)
  assert.throws(() => admitSketchDisplay(sparseChildren, owner, 0), /Sketch display snapshot/)

  // Null page entry must throw contract error, not raw TypeError.
  const nullPage = makeValid()
  nullPage.document.pages = [null]
  assert.throws(() => admitSketchDisplay(nullPage, owner, 0), /Sketch display snapshot/)

  // Asset key path traversal and NUL bytes must be rejected.
  for (const badKey of [
    'sketch-asset:images/../../etc/passwd\0.png',
    'sketch-asset:images/../secret.png',
    'sketch-asset:images/dir/..\\secret.png',
    'sketch-asset:images/./a.png',
    'sketch-asset:images/',
    'sketch-asset:images/a//b.png',
  ]) {
    const badAsset = makeValid()
    badAsset.assets = { [badKey]: png }
    badAsset.document.nodes.r1.fills = [{ kind: 'solid' }]
    assert.throws(() => admitSketchDisplay(badAsset, owner, 0), /Sketch display snapshot/, `expected rejection for ${badKey}`)
  }

  // Returned document and assets must be deep copies isolated from caller mutation.
  const source = makeValid()
  const admitted = admitSketchDisplay(source, owner, 0)
  source.document.nodes.r1.injected = 'tampered'
  source.assets['sketch-asset:images/evil.png'] = png
  assert.equal('injected' in admitted.document.nodes.r1, false)
  assert.equal('sketch-asset:images/evil.png' in admitted.assets, false)
})

test('source-bitmap-samples rejects non-integer and non-positive image dimensions in both span and grid paths', async t => {
  const dir = await withTempDir(t)
  const file = path.join(dir, 'sample.rgba')
  await writeFile(file, Buffer.alloc(20, 0xab))

  const spanBody = new Uint8Array(new Uint32Array([0, 0, 1, 1]).buffer)
  const gridBody = new Uint8Array(new Uint32Array([1, 1, 0, 0]).buffer)

  for (const [iw, ih] of [[2.5, 2], [2, 2.5], [-2, -2], [0, 4], [NaN, 2], [Infinity, 1]]) {
    assert.throws(() => readBitmapSamples(file, iw, ih, spanBody, false, true), /Invalid sample extent/)
    assert.throws(() => readBitmapSamples(file, iw, ih, gridBody, false, false), /Invalid sample extent/)
  }
})

test('workspace-sqlite-worker-host validates timeoutMs eagerly, preserves caller buffers & deduplicates decodeResponse transfers, and isolates throwing onWorkerFailure hooks', async t => {
  // 1. Eager validation on invalid timeoutMs.
  for (const badTimeout of [0, -1, NaN, 1.5, Infinity]) {
    assert.throws(() => createWorkspaceSqliteCodec({ timeoutMs: badTimeout }), TypeError)
  }

  // 2. decodeResponse must preserve caller buffer and accept duplicate buffer references ([shared, shared]).
  const codec = createWorkspaceSqliteCodec()
  try {
    const first = new Uint8Array(Buffer.from('{"id":"dup","result":{"ok":true}}'))
    const decoded = await codec.decodeResponse(first)
    assert.deepEqual(decoded.response, { id: 'dup', result: { ok: true } })
    assert.equal(first.byteLength, 33)

    // Duplicate buffer reference in frame array: e.g. two chunks pointing to same ArrayBuffer.
    const shared = new Uint8Array(Buffer.from('{"a":1}'))
    // Construct valid JSON from two halves sharing a backing buffer:
    const full = new Uint8Array(Buffer.from('{"k":"v"}'))
    const p1 = new Uint8Array(full.buffer, 0, 4)
    const p2 = new Uint8Array(full.buffer, 4, full.byteLength - 4)
    const splitDecoded = await codec.decodeResponse([p1, p2])
    assert.deepEqual(splitDecoded.response, { k: 'v' })
    assert.equal(full.byteLength, 9)

    // Exact same Uint8Array instance repeated twice (invalid JSON, but must fail with JSON error, NOT DataCloneError!).
    await assert.rejects(
      codec.decodeResponse([shared, shared]),
      error => {
        assert.notEqual(error?.name, 'DataCloneError')
        return true
      },
    )
    assert.equal(shared.byteLength, 7)
  } finally {
    await codec.close()
  }

  // 3. Throwing onWorkerFailure on error/exit must still reject pending requests without leaking them.
  const dir = await withTempDir(t)
  const crashingWorker = path.join(dir, 'crash-worker.mjs')
  await writeFile(
    crashingWorker,
    `import { parentPort } from 'node:worker_threads'\nparentPort.on('message', () => { process.exit(7) })\n`,
  )
  let failureCallbacks = 0
  const crashingCodec = createWorkspaceSqliteCodec({
    workerUrl: pathToFileURL(crashingWorker),
    onWorkerFailure: () => {
      failureCallbacks++
      throw new Error('diagnostic sink exploded')
    },
  })
  try {
    await assert.rejects(
      crashingCodec.encodeRequest('r1', 'workspace.open', {}),
      /SQLite worker exited \(7\)/,
    )
    assert.equal(failureCallbacks, 1)
  } finally {
    await crashingCodec.close()
  }
})

test('linux-mime rejects NUL bytes in data home and returns bounded path-free errors on filesystem failures', async t => {
  const dir = await withTempDir(t)

  // 1. NUL byte in XDG_DATA_HOME falls back to valid homeDir, and NUL in both returns null.
  assert.equal(
    resolveLinuxMimeDataHome({ XDG_DATA_HOME: '/tmp/bad\0dir' }, '/home/valid'),
    path.join('/home/valid', '.local', 'share'),
  )
  assert.equal(resolveLinuxMimeDataHome({ XDG_DATA_HOME: '/tmp/bad\0dir' }, '/home/bad\0user'), null)

  // 2. Missing xmlSourcePath returns structured result without leaking host path or throwing ENOENT.
  const missingXmlPath = path.join(dir, 'nonexistent-secret-mime.xml')
  const missingXmlRes = await ensureLinuxFdMimeRegistered({
    platform: 'linux',
    env: { XDG_DATA_HOME: dir },
    xmlSourcePath: missingXmlPath,
  })
  assert.deepEqual(missingXmlRes, {
    registered: false,
    updatedDatabase: false,
    reason: 'xml_source_unavailable',
  })
  assert.equal(JSON.stringify(missingXmlRes).includes(missingXmlPath), false)

  // 3. Unwritable target (file where mime directory must be created) returns structured write_failed without path leak.
  const blockingFile = path.join(dir, 'mime')
  await writeFile(blockingFile, 'not-a-directory')
  const writeFailRes = await ensureLinuxFdMimeRegistered({
    platform: 'linux',
    env: { XDG_DATA_HOME: dir },
  })
  assert.deepEqual(writeFailRes, {
    registered: false,
    updatedDatabase: false,
    reason: 'write_failed',
  })
  assert.equal(JSON.stringify(writeFailRes).includes(dir), false)
})
