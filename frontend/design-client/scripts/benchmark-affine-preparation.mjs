// Run with Bun from the candidate repository root after rebuilding both kernels.
// node scripts/run-test.mjs -- bun frontend/design-client/scripts/benchmark-affine-preparation.mjs /path/to/baseline
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { decodeScenePacket } from '../src/kernel/gpu/scene-packet.ts'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const candidate = fileURLToPath(new URL('../../..', import.meta.url))
const [baseline] = process.argv.slice(2)
assert.ok(baseline, 'Supply a baseline checkout with its own rebuilt portable WASM')
const documentMemoryBytes = 512 * 1024 * 1024
const warmup = 4
const samples = 16

async function load(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const path = resolve(root, 'frontend/design-client')
  const glue = resolve(path, 'src/generated/design-kernel/design_kernel.js')
  const wasm = await readFile(resolve(path, 'public/kernel/design_kernel_bg.wasm'))
  const binding = await import(pathToFileURL(glue).href)
  await binding.default({ module_or_path: wasm })
  binding.configure_document_capacity(documentMemoryBytes)
  return { Engine: binding.VectorEngine, identity: {
    revision: git('rev-parse', 'HEAD'), dirty: Boolean(git('status', '--porcelain')),
    wasmSha256: hash(wasm), jsSha256: hash(await readFile(glue)),
  } }
}

// Ten adjacent clipped frames, each with stacked groups of 5-column grids.
// Count includes frames and groups. The last backdrop forces the original
// global sampling predicate to visit distant objects even in a close crop.
function fixture(count, effects) {
  const roots = [], nodes = {}
  const perBoard = count / 10
  for (let b = 0; b < 10; b++) {
    const id = 'frame-' + b
    roots.push(id)
    const frame = nodes[id] = { id, kind: 'frame', clip: true, children: [],
      transform: [1, 0, 0, 1, 176 * b, 0], width: 160, height: Math.ceil((perBoard - 1) / 30) * 152 }
    let group
    for (let i = 0; i < perBoard - 1; i++) {
      const id = b + '-' + i, slot = i % 30
      if (!slot) {
        group = nodes[id] = { id, kind: 'group', children: [], width: 150, height: 144,
          transform: [1, 0, 0, 1, 4, 4 + (i / 30) * 152] }
        frame.children.push(id)
        continue
      }
      group.children.push(id)
      const shape = nodes[id] = {
        id, kind: slot % 3 ? 'rectangle' : 'ellipse', width: 18 + slot % 3, height: 16 + slot % 5,
        transform: [1, 0, 0, 1, 2 + ((slot - 1) % 5) * 30, 2 + Math.floor((slot - 1) / 5) * 24],
        fills: [{ kind: 'solid', color: slot % 2 ? '#4358a7' : '#db654c' }],
      }
      if (!effects) continue
      if (slot % 5 === 1) shape.effects = [{ kind: 'shadow', radius: 1.5, x: 1.25, y: -0.5, color: '#122545' }]
      if (slot === 7) shape.effects = [{ kind: 'blur', radius: 1.125, color: '#000000' }]
      if (slot === 13) shape.blend = 'multiply'
      if (b === 9 && i === perBoard - 2) {
        shape.fills[0].opacity = 0.3
        shape.effects = [{ kind: 'background-blur', radius: 1.75, color: '#000000' }]
      }
    }
  }
  assert.equal(Object.keys(nodes).length, count)
  return JSON.stringify({ schemaVersion: 38, id: 'doc', name: 'boards', nodes,
    pages: [{ id: 'p', name: 'p', background: '#ffffff', children: roots }] })
}

function request(phase, i) {
  const viewport = { x: 0, y: 0, w: 384, h: 128 }
  const zoom = phase === 'zoomPan' ? [1, 2, 8, 32, 8, 16, 4, 1][i % 8] : 1.25
  const s = (i % 2 ? -1 : 1) * (i + 1) / 128
  const pose = {
    drag: { '0-1': [1, 0, 0, 1, 2 + 6 * s, 2 - s] },
    rotateGroup: { '0-0': [Math.cos(s), Math.sin(s), -Math.sin(s), Math.cos(s), 4, 4] },
    scaleLeaf: { '0-1': [1 + s, 0, 0, 1 - s, 2, 2] },
  }[phase]
  const options = JSON.stringify({ pageId: 'p', width: viewport.w, height: viewport.h, gpuViewport: viewport,
    rasterProfile: 'figmaSubpixel', view: { zoom, x: 16 - zoom * 14 + (pose ? 0 : s), y: 16 - zoom * 14 } })
  return { pose: pose && JSON.stringify(pose), options }
}

function measure(engine, { pose, options }) {
  const start = performance.now()
  if (pose && !engine.apply_interaction_transforms(pose)) throw Error('Interaction pose declined')
  const applied = performance.now()
  const packet = engine.compile_gpu_packet(options)
  const end = performance.now()
  return { packet, timings: { pose: applied - start, packet: end - applied, total: end - start } }
}

function summarize(rows) {
  const total = rows.map(row => row.total).sort((a, b) => a - b)
  return { p50: total[Math.ceil(total.length * 0.50) - 1], p95: total[Math.ceil(total.length * 0.95) - 1], rows }
}

const builds = [await load(baseline), await load(candidate)]
assert.notEqual(builds[0].identity.wasmSha256, builds[1].identity.wasmSha256, 'Expected two distinct builds')
console.log(JSON.stringify({ scope: 'CPU isolated WASM pose + packet wall ms, synthetic boards, no GPU or GUI',
  order: 'AB, BA alternating by input', warmup, samples, documentMemoryBytes,
  runtime: Bun.version, platform: process.platform, arch: process.arch, builds: builds.map(x => x.identity) }))

for (const count of [300, 3000, 20000]) for (const effects of [false, true]) {
  const source = fixture(count, effects)
  const engines = builds.map(b => new b.Engine())
  try {
    for (const engine of engines) engine.load_document(source)
    for (const phase of ['cold', 'zoomPan', 'drag', 'rotateGroup', 'scaleLeaf']) {
      const rows = [[], []], hashes = [], emitted = []
      for (let i = 0; i < (phase === 'cold' ? 1 : warmup + samples); i++) {
        const input = request(phase, i), pair = []
        for (const arm of (i % 2 ? [1, 0] : [0, 1])) pair[arm] = measure(engines[arm], input)
        const packet = pair[0].packet
        assert.equal(Buffer.compare(packet, pair[1].packet), 0, `Different packets: ${count}/${effects}/${phase}/${i}`)
        const scene = decodeScenePacket(packet)
        assert.ok(scene.nodes['0-1'], 'Missing edited leaf')
        assert.equal(Boolean(scene.backdropSamples), effects)
        if (phase !== 'cold' && i < warmup) continue
        hashes.push(hash(packet))
        emitted.push(Object.keys(scene.nodes).length)
        for (const arm of [0, 1]) rows[arm].push(pair[arm].timings)
      }
      assert.equal(new Set(hashes).size, hashes.length, 'An action repeated an old packet')
      console.log(JSON.stringify({ count, effects, phase, fixture: hash(source), packets: hash(hashes.join('')),
        verified: phase === 'cold' ? 1 : warmup + samples, emitted,
        arms: rows.map(summarize), peakRSSKiB: process.resourceUsage().maxRSS }))
    }
  } finally {
    for (const engine of engines) engine.free()
  }
}
