// node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-concentric-parent.mjs
// Warm cost of the parent radius that concentric (Auto) corner guides follow,
// for the layers selected in one render: the first-match scan the handle layer
// ran at origin/main 50df0c585 against concentricParentRadius reading a parent
// index built once per snapshot. Editor cannot be loaded under Node (its import
// graph holds .tsx), so the index timed here is a plain Map built as allParents
// builds one; in the product it is editor.parentMap, which pickContext keeps
// with the published snapshot. Both sides must agree on a spread sample of ids
// before a cell is timed, and on the whole selection while it is timed. Each
// cell runs both sides once per round for ROUNDS rounds, two
// uncounted rounds first, alternating which side goes first, and reports the
// minimum and the median of the per-call batch means. One scan render costs
// the per-call figure times the selected count; whole index renders are timed
// as such. SIZES=5000,20000,100000 SELECTED=1,50,500 ROUNDS=20 change the cells.
// This is neither Electron, WASM, a frame time nor an input latency, and the
// machine is shared.
import assert from 'node:assert/strict'
import { arch, cpus, loadavg } from 'node:os'
import { concentricParentRadius } from '../src/concentric-parent.ts'
import { blank, node } from '../src/model.ts'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'

const base = '50df0c5858726f0874ee99f36ed41edca607704d'
/** Counted rounds per cell; the two rounds before them are warm-up. */
const ROUNDS = Number(process.env.ROUNDS ?? 20)
/** Work per timed batch in ms, so no single batch dominates a loaded machine.
 * A cell times whole renders while they fit, then as many calls as do. */
const BATCH_MS = 500

/** The scan concentricParentRadius replaced, verbatim from the handle layer at
 * `base` apart from the TypeScript casts: the first page that lists the id,
 * else the first node in the node table that does. */
function scan(doc, id) {
  const node = doc.nodes[id]
  if (!node) return undefined
  let parent = doc.pages.find(page => page.children.includes(id))
  if (!parent) {
    for (const candidate of Object.values(doc.nodes)) {
      if (candidate.children.includes(id)) { parent = candidate; break }
    }
  }
  if (!parent || typeof parent.kind !== 'string') return 0
  if (parent.kind === 'section' || parent.instance) return 0
  return Math.max(0, parent.radii?.[0] ?? parent.cornerRadius ?? 0)
}
/** Built as allParents builds it: pages first, then nodes, one container per child. */
function parentIndex(doc) {
  const map = new Map()
  for (const page of doc.pages) for (const child of page.children) map.set(child, page.id)
  const nodes = doc.nodes
  for (const id in nodes) {
    if (!Object.hasOwn(nodes, id)) continue
    for (const child of nodes[id].children) map.set(child, id)
  }
  return map
}
/** `count` layers from the model factories: one rounded frame per 50 layers on
 * the page, each holding up to 49 Auto-corner rectangles. Every lookup is for a
 * nested layer whose frame can sit anywhere in the node table. */
function document(count) {
  const doc = blank('concentric parent')
  const nested = []
  for (let made = 0; made < count; made += 50) {
    const frame = node('frame', 0, 0, 400, 300)
    frame.radii = [16, 16, 16, 16]
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
    for (let i = 0; i < 49 && made + i + 1 < count; i++) {
      const child = node('rectangle', 4, 4, 80, 60)
      child.autoCorners = true
      doc.nodes[child.id] = child
      frame.children.push(child.id)
      nested.push(child.id)
    }
  }
  return { doc, nested }
}
/** `count` nested layers spread over the whole table, the middle one first. */
function selection(nested, count) {
  return Array.from({ length: count }, (_, i) => nested[Math.floor((i + 0.5) * nested.length / count)])
}
/** One timed side: `calls` lookups that start `offset` places into the selection. */
const sides = {
  scan: (doc, ids, map, calls, offset) => { let sink = 0; for (let i = 0; i < calls; i++) sink += scan(doc, ids[(i + offset) % ids.length]) ?? 0; return sink },
  index: (doc, ids, map, calls, offset) => { let sink = 0; for (let i = 0; i < calls; i++) sink += concentricParentRadius(doc, ids[(i + offset) % ids.length], map) ?? 0; return sink },
}
/** One timed batch of `calls` lookups that starts `offset` places into the selection. */
function batch(side, doc, ids, map, calls, offset) {
  const start = performance.now()
  const sink = sides[side](doc, ids, map, calls, offset)
  return [(performance.now() - start) / calls, sink]
}
const middle = xs => { const s = xs.slice().sort((a, b) => a - b), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2 }
const stats = xs => ({ min: Math.min(...xs), p50: middle(xs) })

if (isMainScript(import.meta.url)) {
  const sizes = (process.env.SIZES ?? '5000,20000,100000').split(',').map(Number)
  const selections = (process.env.SELECTED ?? '1,50,500').split(',').map(Number)
  const rows = []
  for (const count of sizes) {
    const { doc, nested } = document(count)
    assert.equal(Object.keys(doc.nodes).length, count)
    const start = performance.now()
    const map = parentIndex(doc)
    const indexBuiltMs = performance.now() - start
    // Agreement on an evenly spread sample: the scan costs O(nodes) per id, so
    // checking every id would be quadratic. Each cell then compares the radii
    // the two sides return for the whole selection while it is timed.
    const every = Object.keys(doc.nodes), stride = Math.ceil(every.length / 64)
    for (const id of [...every.filter((_, i) => i % stride === 0), 'missing-id']) {
      const expected = scan(doc, id)
      assert.ok(Object.is(expected, concentricParentRadius(doc, id, map)), `the two lookups disagree on ${id}`)
    }
    for (const selected of selections) {
      const ids = selection(nested, selected)
      // Enough calls for one render, or as many as fit the batch budget.
      const calls = Math.min(selected, Math.max(1, Math.round(BATCH_MS / Math.max(1e-6, middle(Array.from({ length: ROUNDS }, (_, round) =>
        batch('scan', doc, ids, map, 1, round)[0]))))))
      const samples = { scan: [], index: [], render: [] }, sinks = { scan: 0, index: 0 }
      // Both sides once per round; which goes first alternates, so drift favours
      // neither. The index side also times whole renders of `selected` lookups.
      for (let round = -2; round < ROUNDS; round++) {
        const offset = (round + 2) * calls
        for (const side of round & 1 ? ['index', 'scan'] : ['scan', 'index']) {
          const [mean, sink] = batch(side, doc, ids, map, calls, offset)
          if (round >= 0) samples[side].push(mean)
          sinks[side] += sink
        }
        if (round >= 0) samples.render.push(batch('index', doc, ids, map, selected, 0)[0] * selected)
      }
      assert.equal(sinks.index, sinks.scan, `${count} nodes x ${selected}: the sides returned different radii`)
      rows.push({ nodes: count, selected, callsPerBatch: calls, scan: stats(samples.scan), index: stats(samples.index),
        indexRender: stats(samples.render), indexBuiltMs })
    }
  }
  const report = { node: process.version, base, cpu: `${arch()} ${cpus()[0]?.model} x${cpus().length}`, loadavg: loadavg().map(v => +v.toFixed(2)),
    units: 'ms per lookup, warm, min and median of batch means over ROUNDS rounds; indexRender is ms for one render of `selected` index lookups; a scan render is scan x selected', rounds: ROUNDS, rows }
  console.log(JSON.stringify(report))
  console.error(`node ${report.node}, ${report.cpu}, loadavg at end ${report.loadavg.join('/')}, rounds ${ROUNDS}`)
  console.error('nodes    selected  calls  scan min → index min (ms)   scan p50 → index p50 (ms)   p50 speed-up   index render min (ms)   index build (ms)')
  for (const row of rows) console.error(`${String(row.nodes).padEnd(8)} ${String(row.selected).padEnd(9)} ${String(row.callsPerBatch).padEnd(5)} ` +
    `${row.scan.min.toFixed(5).padStart(9)} → ${row.index.min.toFixed(6).padEnd(9)} ${row.scan.p50.toFixed(5).padStart(13)} → ${row.index.p50.toFixed(6).padEnd(10)}` +
    ` ${(row.scan.p50 / row.index.p50).toFixed(0).padStart(6)}×        ${row.indexRender.min.toFixed(3).padStart(14)}        ${row.indexBuiltMs.toFixed(2)}`)
}
