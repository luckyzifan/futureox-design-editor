// Compare the actual wasm-bindgen outputs of two checkouts in separate module instances.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [before, after] = process.argv.slice(2)
assert(before && after && resolve(before) !== resolve(after), 'Use two distinct generated kernel directories')
const hash = data => createHash('sha256').update(data).digest('hex')
async function load(dir) {
  const [api, bytes] = await Promise.all([
    import(pathToFileURL(resolve(dir, 'design_kernel.js')).href),
    readFile(resolve(dir, 'design_kernel_bg.wasm')),
  ])
  api.initSync({ module: bytes })
  return { Engine: api.VectorEngine, hash: hash(bytes) }
}
const builds = await Promise.all([load(before), load(after)])
const page = { id: 'p', name: 'Page', children: ['base', 'overlay'], background: '#101820' }
const shape = (id, kind, color) => ({ id, kind, width: 47.75, height: 33.5,
  transform: [1, 0, 0, 1, 1.125, 2.5], fills: [{ kind: 'solid', color }] })
const art = { schemaVersion: 2, id: 'd', name: 'Geometry', pages: [page], nodes: {
  base: { ...shape('base', 'rectangle', '#7651dd'), radii: [4, 5, 3, 1],
    fills: [{ kind: 'linear', angle: 37, color: '#7651dd', stops: [
      { offset: 0, color: '#7651dd' }, { offset: 1, color: '#fedd99' }] }] },
  overlay: { ...shape('overlay', 'ellipse', '#2ed989'), transform: [0.8, 0.6, -0.6, 0.8, 22, 0.375], opacity: 0.63 },
} }
const hdr = { schemaVersion: 3, id: 'h', name: 'Linear', pages: [page],
  colorManagement: { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 },
  nodes: { base: shape('base', 'rectangle', 'color(srgb-linear 4 0 0)'),
    overlay: { ...shape('overlay', 'rectangle', 'color(srgb-linear 0 0 2)'), opacity: 0.5 } } }
function render(Engine) {
  const results = []
  const engine = new Engine()
  try {
    for (const doc of [art, hdr]) {
      engine.load_document(JSON.stringify(doc))
      const profiles = doc === hdr ? ['analytic', 'figma'] : ['analytic', 'figma', 'figmaSoftware']
      for (const rasterProfile of profiles) for (const zoom of [1, 1.375, 3.25]) {
        const options = JSON.stringify({ pageId: 'p', width: 96, height: 64, rasterProfile,
          view: { x: 0.125, y: -0.25, zoom }, transparent: false, grid: false })
        if (doc === hdr) {
          const linear = engine.render_linear(options)
          assert.equal(linear.length, 96 * 64 * 4)
          assert(linear.every(Number.isFinite))
          assert(linear.some(c => c > 1), 'HDR range was lost')
          results.push(Buffer.from(linear.buffer, linear.byteOffset, linear.byteLength))
          for (const space of ['display-p3', 'rec2100-pq'])
            results.push(engine.render_color_png(options, JSON.stringify({ space, toneMap: 'none' })))
        } else {
          const rgba = engine.render_rgba(options)
          assert.equal(rgba.length, 96 * 64 * 4)
          assert(new Set(rgba).size > 32, 'Empty geometry control')
          results.push(rgba, engine.render_png(options))
        }
      }
    }
  } finally { engine.free() }
  return results
}
const [control, candidate] = builds.map(b => render(b.Engine))
assert.equal(control.length, 36)
assert.equal(candidate.length, control.length)
for (let i = 0; i < control.length; i++) {
  assert(control[i].byteLength > 0)
  assert(Buffer.from(control[i]).equals(candidate[i]), 'Byte mismatch at output ' + i)
}
console.log({ wasm: builds.map(b => b.hash), outputs: control.length,
  bytes: Buffer.concat(control).length, outputSha256: hash(Buffer.concat(control)) })
