import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NativePreparation } from '../../design-desktop/src/preparation.mjs'
import { FrameResources } from '../src/kernel/gpu/frame-resources'
import { sceneIndex } from '../src/kernel/gpu/scene-index'
import { decodeScenePacket } from '../src/kernel/gpu/scene-packet'

const [binary, documentPath, optionsPath, outputDirectory] = process.argv.slice(2)
assert.ok(binary && documentPath && optionsPath, 'Supply design-prepare, a JSON design document, and GPU tile options')
const text = readFileSync(documentPath, 'utf8'), options = JSON.parse(readFileSync(optionsPath, 'utf8'))
const viewport = options.gpuViewport
assert.ok(viewport && options.gpuAnalyticRegions === true && options.prepareViewport)
const font = fileURLToPath(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
const readers = [false, true].map(childLists => ({
  childLists, host: new NativePreparation(resolve(binary), font), store: new FrameResources(),
}))
const rows = []
try {
  for (const reader of readers) {
    const loaded = await reader.host.request({ lane: 'canvas', method: 'load_document', args: [text] })
    assert.equal(loaded.error, undefined)
  }
  for (const [index, [dx, dy]] of [[0, 0], [0, 0], [3, 0], [0, 1], [153, 99], [603, -91], [0, 0]].entries()) {
    const tile = { ...viewport, x: viewport.x + dx, y: viewport.y + dy }
    const results = []
    // Alternate which native worker sees each tile first.
    for (const reader of index % 2 ? [...readers].reverse() : readers) {
      const lease = reader.store.capture()
      try {
        const request = JSON.stringify({ ...options, gpuViewport: tile, frameResources: {
          ...lease.acknowledgement, ...(reader.childLists && { childLists: true }),
        } })
        const started = performance.now()
        const reply = await reader.host.request({ lane: 'canvas', method: 'compile_gpu_packet', args: [request] })
        const received = performance.now()
        assert.equal(reply.error, undefined)
        assert.ok(reply.value instanceof Uint8Array)
        const scene = decodeScenePacket(reply.value, reader.store, lease)
        const decoded = performance.now()
        if (outputDirectory && index === 0)
          writeFileSync(join(outputDirectory, reader.childLists ? 'shared.fgsc' : 'inline.fgsc'), reply.value)
        const stats = { bytes: reply.value.byteLength, cachedBytes: reader.store.bytes,
          hostMs: received - started, decodeMs: decoded - received }
        results[Number(reader.childLists)] = { scene, stats }
      } finally { lease.release() }
    }
    const [a, b] = results
    assert.deepEqual(b.scene, a.scene)
    for (const field of ['vertices', 'curves'] as const) {
      const bytes = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
      assert.deepEqual(bytes(b.scene[field] as Float32Array), bytes(a.scene[field] as Float32Array))
    }
    const before = sceneIndex(a.scene), after = sceneIndex(b.scene)
    assert.deepEqual([...after.parents], [...before.parents])
    assert.deepEqual([...after.rootFor], [...before.rootFor])
    rows.push({ tile, nodes: Object.keys(a.scene.nodes).length, inline: a.stats, shared: b.stats })
  }
  assert.ok(rows.some(r => r.shared.bytes < r.inline.bytes), 'No sparse child list was reused')
  console.log(JSON.stringify(rows))
} finally {
  for (const reader of readers) reader.host.close()
  await Promise.all(readers.map(r => r.host.done))
}
