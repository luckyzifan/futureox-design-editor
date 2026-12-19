// Node 24+, with both referenced commits available locally. Synthetic CPU
// work only. Compare results before timing, with no pass/fail speed threshold.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { cpus, loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'
import { isMainScript } from './lib/invoked.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = 'frontend/design-client/src/'
const main = 'edafa9229745fb0abe806c97d5e1db8a9bfa84fb'
const previous = '561230db0b82d65f834c44b854dac4b6faf33a5d'
const show = (revision, file) => execFileSync('git', ['show', revision + ':' + dir + file], { cwd: root, encoding: 'utf8' })

async function implementations() {
  const geometry = show(main, 'geometry.ts')
  // Before #4157 the grid was the last declaration in geometry.ts. Isolate
  // exactly that code and its intersection predicate, without WASM or DOM.
  const start = geometry.indexOf('export const intersects =')
  const end = geometry.indexOf('export function intersectBounds')
  const grid = geometry.indexOf('/** Exact cell range of')
  assert.ok(start >= 0 && start < end && end < grid)
  const sources = [
    geometry.slice(start, end) + geometry.slice(grid),
    show(previous, 'spatial-index.ts'),
    readFileSync(root + dir + 'spatial-index.ts', 'utf8'),
  ]
  const classes = []
  for (const source of sources) {
    const js = stripTypeScriptTypes(source, { mode: 'transform' })
    classes.push((await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))).SpatialIndex)
  }
  return { classes, sha256: createHash('sha256').update(sources[2]).digest('hex') }
}

const cases = [
  ['cold', 40, 1], ['point', 80000, 0], ['pointer', 80000, 1], ['small', 60000, 10],
  ['boundary', 10000, 10], ['marquee', 6000, 384], ['wide', 350, 20000],
  ['overlay', 800, 1], ['dense', 512, 1],
]

function workload(classes, kind, count, width) {
  const dense = kind === 'dense'
  const rows = Array.from({ length: dense ? 32768 : 8192 }, (_, i) => ({
    id: 'node_' + i,
    bounds: dense
      ? { x: i % 256, y: Math.floor(i / 256) * 2, width: .75, height: 1.5 }
      : { x: 32 * (i % 128), y: 32 * Math.floor(i / 128), width: 20, height: 20 },
  }))
  const query = i => ({
    x: dense ? i * 143 % 256 : kind === 'boundary' ? (1 + i % 15) * 256 - 5 : i * 143 % 4096,
    y: dense ? i * 23 % 256 : kind === 'boundary' ? (1 + i % 7) * 256 - 5 : i * 23 % 2048,
    width, height: width,
  })
  // The canvas has already constructed these paint ranks for scene lookups.
  const ranks = new Map(rows.map((row, i) => [row.id, i]))
  const indexes = classes.map(C => new C(rows, undefined, undefined, ranks))
  const move = (entries, t) => {
    const old = entries[12], next = { id: old.id, bounds: { ...old.bounds, x: 12 * 32 + t % 80 } }
    const changed = entries.slice()
    changed[12] = next
    return { changed, delta: { removed: [old], added: [next] } }
  }
  const validation = classes.map(C => new C(rows, undefined, undefined, ranks))
  let entries = rows
  // All the static queries cycle within 4096 steps. Compare identity and
  // paint order, including every incremental snapshot, outside the timer.
  for (let t = 0; t < Math.min(count, 4096); t++) {
    if (kind === 'overlay') {
      const { changed, delta } = move(entries, t)
      entries = changed
      for (let k = 0; k < classes.length; k++) validation[k] = new classes[k](entries, validation[k], delta)
    }
    const b = query(t), expected = validation[0].query(b)
    for (const index of validation.slice(1)) {
      const actual = index.query(b)
      assert.equal(actual.length, expected.length)
      for (let j = 0; j < expected.length; j++) assert.equal(actual[j], expected[j])
    }
  }

  return k => {
    const C = classes[k]
    let index = indexes[k], current = rows, hits = 0
    const cpuStart = process.threadCpuUsage()
    const start = performance.now()
    for (let t = 0; t < count; t++) {
      if (kind === 'cold') index = new C(rows, undefined, undefined, ranks)
      else if (kind === 'overlay') {
        const { changed, delta } = move(current, t)
        current = changed
        index = new C(current, index, delta)
      }
      hits += index.query(query(t)).length
    }
    const ms = performance.now() - start, used = process.threadCpuUsage(cpuStart)
    return { ms, thread: (used.user + used.system) / 1000, hits }
  }
}

function summarize(samples) {
  const sorted = samples.slice().sort((a, b) => a - b)
  const mid = sorted.length / 2
  return { median: (sorted[mid - 1] + sorted[mid]) / 2, min: sorted[0], max: sorted.at(-1), samples }
}

async function compare() {
  if (!process.threadCpuUsage) throw Error('This comparison needs Node 24 or later with process.threadCpuUsage')
  const { classes, sha256 } = await implementations()
  const results = []
  for (const [name, count, width] of cases) {
    const run = workload(classes, name, count, width)
    const hits = run(0).hits
    for (const k of [1, 2]) assert.equal(run(k).hits, hits)
    const samples = classes.map(() => []), cpu = classes.map(() => [])
    const load = loadavg()[0]
    // Each implementation occupies all positions over these four paired
    // blocks. Keep the baseline/previous pair to expose machine drift too.
    for (let pass = 0; pass < 4; pass++) {
      const pairs = pass % 2 ? [[0, 2], [2, 1], [1, 0]] : [[0, 1], [1, 2], [2, 0]]
      for (const [a, b] of pairs) for (const k of [a, b, b, a]) {
        const sample = run(k)
        assert.equal(sample.hits, hits)
        samples[k].push(sample.ms)
        cpu[k].push(sample.thread)
      }
    }
    const [base, soa, candidate] = samples.map(summarize)
    const [baselineCpu, soaCpu, candidateCpu] = cpu.map(summarize)
    results.push({ name, count, width, hits, load, base, soa, candidate, baselineCpu, soaCpu, candidateCpu })
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    model: cpus()[0].model, main, previous, sha256, units: 'ms per batch', results }, null, 2))
}

if (isMainScript(import.meta.url)) await compare()
