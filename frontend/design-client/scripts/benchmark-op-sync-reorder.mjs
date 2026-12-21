// node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-op-sync-reorder.mjs
// Warm CPU timings of one committed reorder edit compiled to graph ops: this
// revision against the pinned revision that preceded the indexed
// decomposition. The pinned module is read from Git, and both must compile
// the same ops before anything is timed. Each cell alternates warm batches
// and reports the minimum and the median of the per-call batch means; at
// tens of microseconds a single call is too noisy to compare. 511 children
// still take the splice scan on both revisions and serve as the control.
// SIZES=256,20000 changes the lists. This is neither Electron, WASM, a frame
// time nor an input latency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as candidate from '../src/kernel/op-sync.ts'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'

const base = '6d1d42dc687c787402933abfafc6264e878cbb08'
/** Warm-up calls per side before a batch is counted. */
const WARMUP_CALLS = 12
/** Counted batches per side; the first two are dropped as well. */
const BATCHES = 9
/** Calls per batch, chosen so one batch costs a fraction of a millisecond. */
const BATCH_MS = 0.4

function documents(current, final) {
  const make = (id, children = []) => ({ id, name: id, kind: 'frame', transform: [1, 0, 0, 1, 0, 0], width: 100, height: 80,
    children, visible: true, locked: false, opacity: 1, blend: 'normal', fills: [], strokes: [], effects: [], radii: [0, 0, 0, 0],
    smoothing: 0, clip: false, mask: false, points: 0, innerRadius: 0, text: '', fontSize: 28 })
  const nodes = {}
  const parent = make('frame', current)
  nodes.frame = parent
  for (const id of current) nodes[id] = make(id)
  const before = { id: 'imported', name: 'Imported document', schemaVersion: 1,
    pages: [{ id: 'page', name: 'Imported page', children: ['frame'], background: '#fff' }], nodes, fonts: {},
    colorManagement: { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 203 }, prototype: {}, animations: [] }
  const after = { ...before, nodes: { ...nodes, frame: { ...parent, children: final } } }
  return { before, after }
}
let seed = 0x2545f491
function random() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296 }
/** One seeded shuffle of each length, so every run compiles the same ops. */
function shuffled(a) { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]] } return b }
const shapes = {
  same: c => c.slice(),
  'move-last-to-top': c => { const f = c.slice(); f.unshift(f.pop()); return f },
  'move-top-to-last': c => { const f = c.slice(); f.push(f.shift()); return f },
  'move-one-short': c => { const f = c.slice(); const at = Math.max(1, c.length - 2); const [m] = f.splice(at, 1); f.splice(at - 1, 0, m); return f },
  'swap-two': c => { const f = c.slice(); const a = Math.floor(c.length / 3), b = Math.floor(2 * c.length / 3); [f[a], f[b]] = [f[b], f[a]]; return f },
  'adjacent-swaps': c => { const f = c.slice(); for (let i = 0; i + 1 < f.length; i += 2) [f[i], f[i + 1]] = [f[i + 1], f[i]]; return f },
  'block-move': c => { const f = c.slice(); const at = Math.floor(c.length / 3), len = Math.max(1, c.length >> 3); const block = f.splice(at, len); f.splice(Math.max(0, at - (c.length >> 2)), 0, ...block); return f },
  reverse: c => c.slice().reverse(),
  'reverse-first-half': c => { const f = c.slice(), m = f.length >> 1; for (let i = 0; i < m; i++) f[i] = c[m - 1 - i]; return f },
  'rotate-half': c => c.slice(c.length >> 1).concat(c.slice(0, c.length >> 1)),
  shuffle: c => shuffled(c),
}
const compileKey = (api, before, after) => {
  const result = api.compileEditOps(before, after)
  return result.mode === 'ops' ? 'ops:' + JSON.stringify(result.ops) : 'replace:' + result.reason
}

async function control() {
  const cwd = fileURLToPath(new URL('../../..', import.meta.url))
  const here = pathToFileURL(fileURLToPath(new URL('../src/kernel/', import.meta.url)))
  const source = execFileSync('git', ['show', base + ':frontend/design-client/src/kernel/op-sync.ts'], { cwd, encoding: 'utf8' })
  // The pinned module keeps its relative imports; they resolve against this checkout.
  const rooted = source.replace(/from '(\.\.?\/[^']+)'/g, (_, specifier) => `from '${new URL(specifier + '.ts', here).href}'`)
  assert.equal((rooted.match(/from 'file:/g) ?? []).length, 7, 'the pinned module imports seven siblings')
  return import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(rooted)).toString('base64'))
}

/** Warm one side up, then time BATCHES batches of `calls` calls each. */
function timeBatches(api, before, after, calls) {
  for (let i = 0; i < WARMUP_CALLS; i++) api.compileEditOps(before, after)
  const means = []
  for (let batch = 0; batch < BATCHES; batch++) {
    const start = performance.now()
    for (let i = 0; i < calls; i++) api.compileEditOps(before, after)
    means.push((performance.now() - start) / calls)
  }
  return means.slice(2)
}
const middle = xs => xs.slice().sort((a, b) => a - b)[xs.length >> 1]

if (isMainScript(import.meta.url)) {
  const pinned = await control()
  const sizes = (process.env.SIZES ?? '511,512,1000,2000,8000').split(',').map(Number)
  const rows = []
  for (const count of sizes) {
    const ids = Array.from({ length: count }, (_, i) => 'layer-' + String(i).padStart(6, '0'))
    for (const [shape, permute] of Object.entries(shapes)) {
      const { before, after } = documents(ids, permute(ids))
      const expected = compileKey(pinned, before, after)
      assert.equal(compileKey(candidate, before, after), expected, `${shape} of ${count} compiles differently`)
      const calls = Math.min(40, Math.max(1, Math.round(BATCH_MS / Math.max(1e-5, middle(timeBatches(candidate, before, after, 1))))))
      const samples = { pinned: [], candidate: [] }
      // Alternate the sides so drift favours neither.
      for (let round = 0; round < 2; round++) {
        for (const [label, api] of round ? [['candidate', candidate], ['pinned', pinned]] : [['pinned', pinned], ['candidate', candidate]]) {
          samples[label].push(...timeBatches(api, before, after, calls))
        }
      }
      const stats = label => ({ min: Math.min(...samples[label]), p50: middle(samples[label]) })
      rows.push({ children: count, shape, ops: (expected.match(/reorderChild/g) ?? []).length, callsPerBatch: calls,
        pinned: stats('pinned'), candidate: stats('candidate') })
    }
  }
  console.log(JSON.stringify({ node: process.version, base, units: 'ms per compileEditOps call, warm, min and median of batch means', rows }))
}
