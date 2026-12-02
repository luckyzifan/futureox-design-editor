import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importFig } from '../src/import-fig'
import { decodeScenePacket } from '../src/kernel/gpu/scene-packet'
import type { BoxRegion, Rect } from '../src/kernel/gpu/types'
import { initializePicking } from '../src/kernel/picking'

const [prepare, file3000, file20000] = process.argv.slice(2)
assert.ok(prepare && file3000 && file20000, 'Usage: bun check-large-backdrop-regions.ts DESIGN_PREPARE E3000.fig E20000.fig')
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

for (const [file, count] of [[file3000, 3000], [file20000, 20000]] as const) {
  const bytes = readFileSync(file), doc = importFig(bytes).document, page = doc.pages[0], board = doc.nodes[page.children[0]]
  assert.equal(Object.keys(doc.nodes).length, count, 'Wrong mixed-effects fixture')
  // The old E3000 window supplied the fractional camera directly. The taller
  // grid repeats around the same viewport centre at 3200% and DPR 2.
  const view = { x: 745 - 32 * board.width, y: count === 3000 ? -68337.99999999999 : 782 - 32 * board.height, zoom: 64 }
  const queries = [...matrix, lastPixel]
  const methods: [string, unknown][] = [['load_document', doc], ...queries.map((crop): [string, unknown] => ['compile_gpu_packet', {
    pageId: page.id, view, width: crop.w, height: crop.h, rasterProfile: 'analytic', gpuAnalyticRegions: true,
    gpuViewport: crop, prepareViewport: { x: -408, y: -243, w: 2050, h: 2050 },
  }])]
  const input = methods.map(([method, arg], index) => JSON.stringify({ id: index + 1, method, lane: 'canvas', args: [JSON.stringify(arg)] }) + '\n').join('')
  const run = spawnSync(resolve(prepare), ['--font', font], { input, maxBuffer: 64 * 1024 * 1024 })
  if (run.error) throw run.error
  assert.equal(run.status, 0, run.stderr.toString())
  const results = []
  let offset = 0
  for (let index = 0; index < methods.length; index++) {
    assert.equal(run.stdout.toString('ascii', offset, offset + 4), 'FPR1')
    const metadata = run.stdout.readUInt32LE(offset + 4), length = run.stdout.readUInt32LE(offset + 8)
    offset += 12
    const response = JSON.parse(run.stdout.toString('utf8', offset, offset + metadata))
    assert.equal(response.id, index + 1)
    assert.equal(response.error, undefined, `${file} ${JSON.stringify(queries[index - 1])}: ${response.error}`)
    offset += metadata
    const packet = run.stdout.subarray(offset, offset + length)
    offset += length
    if (!index) continue
    const crop = queries[index - 1], scene = decodeScenePacket(new Uint8Array(packet))
    assert.deepEqual(scene.output, crop)
    for (const node of Object.values(scene.nodes)) {
      bounded(node.rect)
      for (const fx of node.analyticRegion?.effects ?? []) filterSurfaces(fx.filter)
      const capture = node.analyticRegion?.backdrop
      if (capture) { filterSurfaces(capture); for (const tile of capture.tiles ?? []) filterSurfaces(tile) }
    }
    results.push({ crop, bytes: length, records: Object.keys(scene.nodes).length })
  }
  assert.equal(offset, run.stdout.length)
  console.log(JSON.stringify({ nodes: count, sha256: createHash('sha256').update(bytes).digest('hex'), matrix: results.slice(0, matrix.length), onePixel: results.at(-1) }))
}
