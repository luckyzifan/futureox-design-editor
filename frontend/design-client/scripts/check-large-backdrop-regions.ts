import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importFig } from '../src/import-fig'
import { decodeScenePacket } from '../src/kernel/gpu/scene-packet'
import { decodeFrameValue } from '../src/kernel/gpu/frame-wire'
import type { BoxRegion, Rect } from '../src/kernel/gpu/types'
import { initializePicking } from '../src/kernel/picking'

const [prepare, file3000, file20000] = process.argv.slice(2)
assert.ok(prepare && file3000 && file20000, 'Usage: bun check-large-backdrop-regions.ts DESIGN_PREPARE E3000.fig E20000.fig [--rotated-curves]')
const font = fileURLToPath(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
await initializePicking({ wasm: readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)), font: readFileSync(font) })
const matrix = [{ x: 1097, y: 781, w: 33, h: 64 }, ...[0, 512, 1024].flatMap(y =>
  [0, 512, 1024, 1536].map(x => ({ x, y, w: 514, h: 514 })))]
const lastPixel = { x: 2049, y: 1537, w: 1, h: 1 }

function bounded(rect: Rect) {
  assert.ok(rect.w * rect.h <= 16_777_216 && Math.max(rect.w, rect.h) <= 16_384, JSON.stringify(rect))
}
function filterSurfaces(filter: BoxRegion) {
  bounded(filter.input)
  bounded(filter.output)
  for (const axis of filter.axes) bounded(axis.output)
}

function compilePackets(doc: unknown, options: unknown[]) {
  const methods: [string, unknown][] = [['load_document', doc], ...options.map((option): [string, unknown] => ['compile_gpu_packet', option])]
  const input = methods.map(([method, arg], index) => JSON.stringify({ id: index + 1, method, lane: 'canvas', args: [JSON.stringify(arg)] }) + '\n').join('')
  const run = spawnSync(resolve(prepare), ['--font', font], { input, maxBuffer: 96 * 1024 * 1024 })
  if (run.error) throw run.error
  assert.equal(run.status, 0, run.stderr.toString())
  const results: Buffer[] = []
  let offset = 0
  for (let index = 0; index < methods.length; index++) {
    assert.equal(run.stdout.toString('ascii', offset, offset + 4), 'FPR1')
    const metadata = run.stdout.readUInt32LE(offset + 4), length = run.stdout.readUInt32LE(offset + 8)
    offset += 12
    const response = JSON.parse(run.stdout.toString('utf8', offset, offset + metadata))
    assert.equal(response.id, index + 1)
    assert.equal(response.error, undefined, `Native request ${index}: ${response.error}`)
    offset += metadata
    const packet = run.stdout.subarray(offset, offset + length)
    offset += length
    if (index) results.push(packet)
  }
  assert.equal(offset, run.stdout.length)
  return results
}

for (const [file, count] of [[file3000, 3000], [file20000, 20000]] as const) {
  const bytes = readFileSync(file), doc = importFig(bytes).document, page = doc.pages[0], board = doc.nodes[page.children[0]]
  assert.equal(Object.keys(doc.nodes).length, count, 'Wrong mixed-effects fixture')
  // The old E3000 window supplied the fractional camera directly. The taller
  // grid repeats around the same viewport centre at 3200% and DPR 2.
  const view = { x: 745 - 32 * board.width, y: count === 3000 ? -68337.99999999999 : 782 - 32 * board.height, zoom: 64 }
  const queries = [...matrix, lastPixel]
  const packets = compilePackets(doc, queries.map(crop => ({ pageId: page.id, view, width: crop.w, height: crop.h,
    rasterProfile: 'analytic', gpuAnalyticRegions: true, gpuViewport: crop, prepareViewport: { x: -408, y: -243, w: 2050, h: 2050 },
  })))
  const results = []
  for (const [index, packet] of packets.entries()) {
    const crop = queries[index], scene = decodeScenePacket(new Uint8Array(packet))
    assert.deepEqual(scene.output, crop)
    for (const node of Object.values(scene.nodes)) {
      bounded(node.rect)
      for (const fx of node.analyticRegion?.effects ?? []) filterSurfaces(fx.filter)
      const capture = node.analyticRegion?.backdrop
      if (capture) { filterSurfaces(capture); for (const tile of capture.tiles ?? []) filterSurfaces(tile) }
    }
    results.push({ crop, bytes: packet.length, records: Object.keys(scene.nodes).length })
  }

  console.log(JSON.stringify({ nodes: count, sha256: createHash('sha256').update(bytes).digest('hex'), matrix: results.slice(0, matrix.length), onePixel: results.at(-1) }))
  if (process.argv.includes('--rotated-curves')) {
    const sin = Math.sin(0.16), cos = Math.cos(0.16), w = board.width / 2, h = board.height / 2
    const rotated = { ...doc, nodes: { ...doc.nodes, [board.id]: { ...board,
      transform: [cos, sin, -sin, cos, 800 + w - cos * w + sin * h, 475 + h - sin * w - cos * h],
    } } }
    const options = { pageId: page.id, width: 514, height: 514, view: { x: 453, y: 233.2, zoom: 0.08 },
      rasterProfile: 'analytic', gpuViewport: { x: 512, y: count === 3000 ? 256 : 512, w: 514, h: 514 },
      prepareViewport: { x: 0, y: 0, w: 2050, h: 2050 } }
    const [requested, inline, desktop] = compilePackets(rotated, [
      { curvePrograms: true }, { curvePrograms: false }, { curvePrograms: true, sceneLz4: true, curveU16: true },
    ].map(capabilities => ({ ...options, frameResources: { scope: '', ranges: [], ...capabilities } })))
    const metadata = decodeFrameValue(requested.subarray(24, 24 + requested.readUInt32LE(8)))
    if (count === 3000) assert.ok(metadata.curveResources?.ids.length > 0 && metadata.curveResources.ids.length <= 8192)
    else assert.ok(!metadata.curveResources, 'Oversized curve partitions must stay inline')
    const expected = decodeScenePacket(new Uint8Array(inline))
    for (const packet of [requested, desktop]) {
      const actual = decodeScenePacket(new Uint8Array(packet))
      for (const field of ['curves', 'vertices'] as const) {
        const a = actual[field], b = expected[field]
        assert.ok(a instanceof Float32Array && b instanceof Float32Array)
        assert.ok(Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength)), field)
      }
    }
    console.log(JSON.stringify({ nodes: count, rotation: 0.16, resources: metadata.curveResources?.ids.length ?? 0,
      inlineWords: requested.readUInt32LE(16), packetBytes: requested.length, desktopTransportBytes: desktop.length }))
  }

}
