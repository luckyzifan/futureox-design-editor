// Compare two checked-out revisions under the same Node process and fixture.
// Use node tools/architecture-probes/paired.mjs /absolute/path/to/baseline [pose|transport]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [source, mode] = process.argv.slice(2)
const root = fileURLToPath(new URL('../../', import.meta.url))
assert(source && resolve(source) !== resolve(root) && ['pose', 'transport'].includes(mode))
const builds = [resolve(source), root].map(dir => path => import(pathToFileURL(resolve(dir, path)).href))
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return +((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2).toFixed(4)
}
async function compare(rounds, measure) {
  const samples = [[], []]
  for (let n = 0; n <= rounds; n++) {
    for (const [step, index] of [0, 1, 1, 0].entries()) {
      const counts = await measure(index, 2 * n + (step >= 2 ? 2 : 1))
      if (n) samples[index].push(counts)
    }
  }
  return samples.map(rows => Object.fromEntries(Object.keys(rows[0]).map(k => [k, median(rows.map(row => row[k]))])))
}

async function pose() {
  await import('../../frontend/design-client/scripts/node-ts-local-resolver.mjs')
  const { blank, node, validateDocument } = await import('../../frontend/design-client/src/model.ts')
  const variants = await Promise.all(builds.map(async load => {
    const [freeze, pose, patch] = await Promise.all(['immutable-document', 'pose-document', 'document-patch']
      .map(name => load('frontend/design-client/src/' + name + '.ts')))
    return { freeze: freeze.freezeOwnedDocument, move: pose.producePoseDocument, diff: patch.documentPatch }
  }))
  for (const count of [3000, 20000, 40000]) {
    const doc = blank()
    for (let i = 0; i < count; i++) {
      const item = node('rectangle', i % 100, Math.floor(i / 100))
      doc.nodes[item.id] = item
      doc.pages[0].children.push(item.id)
    }
    validateDocument(doc)
    for (const v of variants) assert(v.freeze(doc))
    const first = doc.pages[0].children[0]
    const measurements = await compare(8, (index, n) => {
      const { move, diff } = variants[index]
      const change = { [first]: { transform: [1, 0, 0, 1, n, n] } }
      const start = performance.now()
      const next = move(doc, change, true)
      const published = performance.now()
      const repeated = move(doc, change, true, next)
      const end = performance.now()
      assert.deepEqual(Object.keys(diff(doc, next).nodes), [first])
      assert.deepEqual(next.nodes[first].transform, change[first].transform)
      assert.deepEqual(repeated.nodes[first].transform, next.nodes[first].transform)
      assert.equal(Object.isFrozen(next.nodes), true)
      return { publishMs: published - start, repeatMs: end - published }
    })
    console.log(JSON.stringify({ count, samples: 16, measurements }))
  }
}

async function transport() {
  const variants = await Promise.all(builds.map(async load => {
    const [bridge, worker, publish, limits, capacity, codec] = await Promise.all([
      'sidecar', 'workspace-sqlite-worker-host', 'document-json', 'security', 'document-capacity', 'document-transport',
    ].map(name => load('frontend/design-desktop/src/' + name + '.mjs')))
    assert(capacity.DOCUMENT_BYTE_LIMIT > limits.MAX_FRAME_BYTES)
    return { Sidecar: bridge.Sidecar, worker: worker.createWorkspaceSqliteCodec(),
      toJson: publish.publishedDocumentJson, cap: limits.MAX_FRAME_BYTES, frames: codec.documentFrames }
  }))
  const fake = () => Object.assign(new EventEmitter(), {
    stdin: new EventEmitter(), stdout: new EventEmitter(), stderr: new EventEmitter(),
  })
  try {
    for (const over of [0, 1]) {
      const head = '{"id":"x","result":{"document":', tail = '}}'
      const size = variants[0].cap + over
      const body = Buffer.alloc(size - head.length - tail.length, 97)
      body.write('{"data":"')
      body.write('"}', body.length - 2)
      const sha = value => createHash('sha256').update(value).digest('hex')
      const expected = sha(body)
      const bytes = Buffer.concat([Buffer.from(head), body, Buffer.from(tail)])
      const measurements = await compare(3, async index => {
        const v = variants[index]
        const sidecar = new v.Sidecar('stub', 'stub', { spawnProcess: fake, sqliteCodec: v.worker })
        let result, finalMs, last, usage
        sidecar.applyResponse = r => { result = r.result }
        sidecar.fail = () => { throw Error('Decoding failed') }
        for (const data of v.frames(bytes, 'probe', v.cap)) {
          // Sidecar.consume creates an independently owned line excluding LF.
          const line = Buffer.from(data.subarray(0, -1))
          usage = process.cpuUsage()
          last = performance.now()
          sidecar.enqueueLine(line)
          finalMs = performance.now() - last
        }
        const synchronous = !!result
        await sidecar.decoding
        const start = performance.now()
        const text = v.toJson(result)
        const end = performance.now()
        const { user, system } = process.cpuUsage(usage)
        assert.equal(sha(text), expected)
        assert.equal(synchronous, typeof result.documentJson !== 'string')
        return { finalMs, cpuMs: (user + system) / 1000, publishMs: end - start, finalToPublishedMs: end - last, synchronous: +synchronous }
      })
      console.log(JSON.stringify({ size, samples: 6, measurements }))
    }
  } finally {
    await Promise.all(variants.map(v => v.worker.close()))
  }
}
await (mode === 'pose' ? pose : transport)()
