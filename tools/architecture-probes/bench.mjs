// Local, synthetic probes. Run one at a time from the repository root.
// See the companion architecture review for workload definitions and limits.
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return +((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2).toFixed(4)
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

const actions = { build, framing, geometry }
const kind = process.argv[2]
assert(Object.hasOwn(actions, kind), 'Use build, framing, or geometry')
await actions[kind]()
