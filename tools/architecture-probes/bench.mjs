// Local, synthetic probes. Run one at a time from the repository root.
// See the companion architecture review for workload definitions and limits.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return +((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2).toFixed(4)
}

async function pose() {
  await import('../../frontend/design-client/scripts/node-ts-local-resolver.mjs')
  const { blank, node, validateDocument } = await import('../../frontend/design-client/src/model.ts')
  const { freezeOwnedDocument } = await import('../../frontend/design-client/src/immutable-document.ts')
  const { producePoseDocument } = await import('../../frontend/design-client/src/pose-document.ts')
  const { documentPatch } = await import('../../frontend/design-client/src/document-patch.ts')
  for (const count of [300, 3000, 20000, 40000]) {
    const base = blank()
    const idFor = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0')
    base.id = idFor(count)
    base.pages[0].id = idFor(count + 1)
    const first = idFor(0), second = idFor(1)
    for (let i = 0; i < count; i++) {
      const id = idFor(i)
      base.nodes[id] = { ...node('rectangle', i % 100, Math.floor(i / 100)), id }
      base.pages[0].children.push(id)
    }
    validateDocument(base)
    assert(freezeOwnedDocument(base))
    const publish = [], patch = [], copyFreeze = [], repeat = []
    for (let i = 1; i <= 40; i++) {
      const change = { [first]: { transform: [1, 0, 0, 1, i, i] } }
      const start = performance.now()
      const next = producePoseDocument(base, change, true)
      const end = performance.now()
      const delta = documentPatch(base, next)
      const done = performance.now()
      const repeated = producePoseDocument(base, change, true, next)
      const repeatedEnd = performance.now()
      assert.equal(repeated.nodes[first].transform[4], i)
      assert.deepEqual(Object.keys(delta.nodes), [first])
      assert.equal(next.nodes[second], base.nodes[second])
      assert.equal(next.nodes[first].transform[4], i)
      // A stand-alone scale control, not an additive breakdown of publish time.
      const beginCopy = performance.now()
      const copy = Object.freeze({ ...base.nodes })
      const endCopy = performance.now()
      assert.equal(copy[first], base.nodes[first])
      if (i > 8) {
        publish.push(end - start)
        patch.push(done - end)
        repeat.push(repeatedEnd - done)
        copyFreeze.push(endCopy - beginCopy)
      }
    }
    console.log({ count, samples: publish.length, publishMs: median(publish),
      repeatMs: median(repeat), witnessedPatchMs: median(patch), copyFreezeControlMs: median(copyFreeze) })
  }
}

async function build() {
  const { buildInputs } = await import('../../frontend/design-desktop/scripts/build-inputs.mjs')
  const { goFastscanEnabled } = await import('../../scripts/fastscan.mjs')
  const timings = { node: [], go: [] }
  let baseline
  for (let round = 0; round < 6; round++) {
    for (const mode of ['node', 'go', 'go', 'node']) {
      process.env.FUTUREOX_FASTSCAN = mode === 'go' ? '1' : '0'
      assert.equal(goFastscanEnabled(), mode === 'go', 'Build fastscan and set FUTUREOX_FASTSCAN_BIN')
      const start = performance.now()
      const hashes = await buildInputs(root)
      const elapsed = performance.now() - start
      baseline ??= hashes
      assert.deepEqual(hashes, baseline)
      if (round) timings[mode].push(elapsed)
    }
  }
  const files = Object.keys(baseline)
  console.log({ files: files.length, bytes: files.reduce((sum, f) => sum + statSync(join(root, f)).size, 0),
    samplesPerMode: timings.go.length, nodeMs: median(timings.node), goMs: median(timings.go) })
}

async function transport() {
  const { Sidecar } = await import('../../frontend/design-desktop/src/sidecar.mjs')
  const { createWorkspaceSqliteCodec } = await import('../../frontend/design-desktop/src/workspace-sqlite-worker-host.mjs')
  const { publishedDocumentJson } = await import('../../frontend/design-desktop/src/document-json.mjs')
  const { documentFrames } = await import('../../frontend/design-desktop/src/document-transport.mjs')
  const { DOCUMENT_BYTE_LIMIT } = await import('../../frontend/design-desktop/src/document-capacity.mjs')
  const { MAX_FRAME_BYTES } = await import('../../frontend/design-desktop/src/security.mjs')
  assert(DOCUMENT_BYTE_LIMIT > MAX_FRAME_BYTES, 'Insufficient host document allowance')
  const codec = createWorkspaceSqliteCodec()
  const sha = bytes => createHash('sha256').update(bytes).digest('hex')
  // Start at enqueueLine, after stdout framing. No actual child, database, or Electron.
  const fake = () => Object.assign(new EventEmitter(), {
    stdin: new EventEmitter(), stdout: new EventEmitter(), stderr: new EventEmitter(),
  })
  try {
    const results = [[], []]
    for (let round = 0; round < 4; round++) {
      for (const over of [0, 1, 1, 0]) {
        const size = MAX_FRAME_BYTES + over
        const head = '{"id":"a","result":{"document":', tail = '}}'
        const body = Buffer.alloc(size - head.length - tail.length, 97)
        body.write('{"data":"')
        body.write('"}', body.length - 2)
        const bytes = Buffer.concat([Buffer.from(head), body, Buffer.from(tail)])
        const expected = sha(body)
        const sidecar = new Sidecar('stub', 'stub', { spawnProcess: fake, sqliteCodec: codec })
        let reply, wire = 0, frames = 0, finalCallMs
        sidecar.applyResponse = message => { reply = message.result }
        sidecar.fail = () => { throw Error('Decode failed') }
        for (const data of documentFrames(bytes, 'probe', MAX_FRAME_BYTES)) {
          wire += data.length
          frames++
          const line = data.subarray(0, -1)
          const start = performance.now()
          sidecar.enqueueLine(line)
          finalCallMs = performance.now() - start
        }
        const synchronous = !!reply
        await sidecar.decoding
        assert(reply)
        const onWorker = typeof reply.documentJson === 'string'
        const start = performance.now()
        const text = publishedDocumentJson(reply)
        const publishMs = performance.now() - start
        assert(sha(text) === expected, 'Output digest mismatch')
        if (round) results[over].push({ frames, wire, synchronous, onWorker, finalCallMs, publishMs })
      }
    }
    for (const rows of results) {
      const { frames, wire, synchronous, onWorker } = rows[0]
      assert(rows.every(r => r.frames === frames && r.wire === wire &&
        r.synchronous === synchronous && r.onWorker === onWorker))
      console.log({ frames, wire, synchronous, onWorker, samples: rows.length,
        finalCallMs: median(rows.map(r => r.finalCallMs)), publishMs: median(rows.map(r => r.publishMs)) })
    }
  } finally { await codec.close() }
}

async function geometry() {
  const { ResidentGeometry } = await import('../../frontend/design-client/src/kernel/gpu/resident-geometry.ts')
  for (const sparse of [false, true]) {
    const mirror = new ResidentGeometry()
    const vertices = new Float32Array(2 ** 20)
    const device = new Uint32Array(vertices.length)
    const bits = new Uint32Array(vertices.buffer)
    for (const indices of [[], [], [0], [0, 1], [0, vertices.length - 1]]) {
      for (const index of indices) vertices[index] += 1
      let calls = 0
      const uploadBytes = mirror.upload(vertices, sparse, (offset, data) => {
        device.set(data, offset / 4)
        calls++
      })
      assert(device.every((word, index) => word === bits[index]))
      console.log({ sparse, changedWords: indices.length, calls, uploadBytes })
    }
  }
}

async function framing() {
  const { preparationWrites } = await import('../../frontend/design-desktop/src/document-transport.mjs')
  const { assertDocumentSerialization, DOCUMENT_TRANSFER_BYTES } = await import('../../frontend/design-desktop/src/document-capacity.mjs')
  // Independently mirror the native read_until cap. Only the JS writer runs here.
  const limit = 68 * 1024 * 1024
  for (const size of [limit - 1, limit, limit + 1]) {
    const request = { id: 1, lane: 'canvas', method: 'load_document', args: [''] }
    request.args[0] = 'x'.repeat(size - JSON.stringify(request).length)
    assert.equal(assertDocumentSerialization(request, DOCUMENT_TRANSFER_BYTES), size)
    const bytes = Buffer.from(JSON.stringify(request))
    let line = 0, longest = 0, frames = 0
    for (const part of preparationWrites(bytes, '1')) {
      line += part.length
      if (part.at(-1) === 10) {
        longest = Math.max(longest, line)
        frames++
        line = 0
      }
    }
    assert.equal(line, 0)
    console.log({ size, frames, longestWithLF: longest, fitsReader: longest <= limit })
  }
}

const actions = { pose, build, transport, framing, geometry }
const kind = process.argv[2]
assert(Object.hasOwn(actions, kind), 'Use pose, build, transport, framing, or geometry')
await actions[kind]()
