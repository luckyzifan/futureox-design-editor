import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { withMatrixPage } from './render-matrix-browser.mjs'

const prepare = process.argv.slice(2).find(arg => !arg.startsWith('--')) || fileURLToPath(new URL('../../design-desktop/dist/bin/design-prepare', import.meta.url))
const font = fileURLToPath(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
const baseColor = 'color(srgb 0.9215686321258545 0.9372549057006836 0.9607843160629272 / 1)'
const document = { schemaVersion: 20, id: 'doc', name: 'Frost', pages: [{ id: 'p', name: 'P',
  background: 'color(srgb 0.13725490868091583 0.10588235408067703 0.2235294133424759 / 1)', children: ['board'] }], nodes: {
  board: { id: 'board', kind: 'frame', width: 7300, height: 2160, clip: true, blend: 'normal',
    fills: [{ kind: 'solid', color: baseColor }], children: ['frost'] },
  frost: { id: 'frost', kind: 'rectangle', width: 38, height: 33, transform: [1, 0, 0, 1, 3672.375, 1019.875],
    fills: [{ kind: 'solid', color: 'color(srgb 0.14509804546833038 0.5098039507865906 0.6509804129600525 / 1)', opacity: 0.4699999988079071 }],
    effects: [{ kind: 'shadow', x: 1.25, y: 2.125, radius: 4, color: 'color(srgb 0.45490196347236633 0.09803921729326248 0.20392157137393951 / 1)', opacity: 0.7200000286102295 },
      { kind: 'background-blur', radius: 16, color: '#000000' }, { kind: 'blur', radius: 8, color: '#000000' }] },
} }
const reference = structuredClone(document)
// Force the ordinary six-pass capture with a preceding painter 230k device
// pixels away from the complete source footprint. Its pixels never enter it.
reference.nodes.corner = { id: 'corner', kind: 'rectangle', width: 1, height: 1, fills: [{ kind: 'solid', color: '#ff0000' }] }
reference.nodes.board.children.unshift('corner')

function compile(doc, x, y) {
  const options = { pageId: 'p', width: 65, height: 65, view: { x: -232855, y: -68337.99999999999, zoom: 64 },
    rasterProfile: 'analytic', gpuAnalyticRegions: true, gpuViewport: { x, y, w: 65, h: 65 }, prepareViewport: { x: -408, y: -243, w: 2050, h: 2050 } }
  const input = [['load_document', doc], ['compile_gpu_packet', options]].map(([method, arg], i) =>
    JSON.stringify({ id: i + 1, lane: 'canvas', method, args: [JSON.stringify(arg)] }) + '\n').join('')
  const run = spawnSync(prepare, ['--font', font], { input })
  if (run.error) throw run.error
  assert.equal(run.status, 0, run.stderr.toString())
  let offset = 0, packet
  for (const id of [1, 2]) {
    assert.equal(run.stdout.toString('ascii', offset, offset + 4), 'FPR1')
    const metadata = run.stdout.readUInt32LE(offset + 4), length = run.stdout.readUInt32LE(offset + 8)
    offset += 12
    const response = JSON.parse(run.stdout.toString('utf8', offset, offset + metadata))
    assert.equal(response.id, id)
    assert.equal(response.error, undefined)
    offset += metadata
    packet = run.stdout.subarray(offset, offset + length)
    offset += length
  }
  assert.equal(offset, run.stdout.length)
  assert.ok(packet.length)
  return packet.toString('base64')
}

const jobs = [[1650, -3540], [1950, -3540], [2180, -3666]].flatMap(([x, y]) =>
  [reference, document].map((doc, i) => ({ x, y, axes: i ? 0 : 6, packet: compile(doc, x, y) })))
const rows = await withMatrixPage(async page => page.evaluate(async jobs => {
  const { decodeScenePacket } = await import('/src/kernel/gpu/scene-packet.ts')
  const { createGpu } = await import('/src/kernel/gpu/factory.ts')
  const { initializeKernelModule } = await import('/src/kernel/module.ts')
  await initializeKernelModule()
  const rows = []
  for (const job of jobs) {
    const scene = decodeScenePacket(Uint8Array.from(atob(job.packet), c => c.charCodeAt(0)))
    const plan = scene.nodes.frost.analyticRegion
    if (plan?.backdrop?.axes.length !== job.axes || plan.effects.length !== 2) throw Error('Unexpected analytic backdrop plan')
    const gpu = await createGpu('webgpu', true, false, undefined, undefined, false, true, false, false, false, 2048)
    try {
      const frame = await gpu.render(scene, true, false), linear = frame.linear
      if (!(linear instanceof Float32Array) || linear.length !== 65 * 65 * 4 || new Set(linear).size < 100) throw Error('Missing detailed linear frame')
      const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(linear.buffer, linear.byteOffset, linear.byteLength))
      rows.push({ x: job.x, y: job.y, axes: job.axes, sha256: Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join(''),
        draws: frame.drawCalls, passPixels: frame.passPixels, peakTextureBytes: frame.peakTextureBytes })
    } finally { gpu.dispose() }
  }
  return rows
}, jobs), { channel: 'chrome' })
for (let i = 0; i < rows.length; i += 2) {
  assert.equal(rows[i + 1].sha256, rows[i].sha256)
  assert.ok(rows[i + 1].passPixels < rows[i].passPixels)
}
console.log(JSON.stringify(rows, null, 2))

if (process.argv.includes('--painted-patch')) {
  const { checkPaintedBackdrop } = await import('./analytic-backdrop-patch-check.mjs')
  const painted = structuredClone(document)
  painted.nodes.ink = { id: 'ink', kind: 'rectangle', width: 6, height: 4, transform: [1, 0, 0, 1, 3674.375, 1021.875],
    fills: [{ kind: 'solid', color: '#e51428' }] }
  painted.nodes.board.children.unshift('ink')
  console.log(JSON.stringify(await checkPaintedBackdrop(compile(painted, 1950, -3540)), null, 2))
}
