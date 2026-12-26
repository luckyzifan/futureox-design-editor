import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

// Compare one file at a time. Each arm is one or more blocks of three fresh
// launches in edit, instance, group order. No design identifiers or pixels
// are included in the aggregate report.
const args = process.argv.slice(2), n = args.indexOf('--')
assert(n > 0 && n % 3 === 0 && args.length === 2 * n + 1 && args.lastIndexOf('--') === n,
  'Expected edit instance group [edit instance group ...] -- matching candidate files')
const files = [...args.slice(0, n), ...args.slice(n + 1)]
assert.equal(new Set(files).size, files.length, 'Duplicate result')
const rows = await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8'))))
const first = rows[0], digest = s => /^[a-f0-9]{64}$/.test(s)
const same = (a, b, label) => assert(isDeepStrictEqual(a, b), 'Mismatch in ' + label)
const kinds = ['edit', 'instance', 'group']
const edit = ['open', 'zoom-0', 'zoom-1', 'zoom-2', 'zoom-3', 'insert', 'delete', 'undo', 'redo']
const nested = ['open', 'focus', 'property', 'propertyUndo', 'delete', 'undo', 'redo']
const samples = { cold: [], edit: [], instance: [], group: [] }
assert(digest(first.input) && first.host?.dpr > 0 && first.profile && first.gpu?.fallback === false)
let matchedStates = 0, drawCalls
for (const [i, row] of rows.entries()) {
  const kind = kinds[i % 3], names = kind === 'edit' ? edit : nested
  assert(row.passed === true && row.steps?.length === names.length && digest(row.wasm))
  same(row.wasm, rows[i < n ? 0 : n].wasm, 'WASM within arm')
  for (const field of ['host', 'gpu', 'profile', 'input']) same(row[field], first[field], field)
  for (const [j, s] of row.steps.entries()) {
    const expected = rows[j === 0 ? 0 : i % 3].steps[j]
    assert(s.name === names[j] && s.presentationBackend === 'gpu' && s.fallbackPhase === 'none')
    assert(digest(s.hash) && s.density > 0 && s.view?.zoom > 0 && s.nodes > 0 && s.pages > 0)
    for (const k of ['hash', 'density', 'view', 'nodes', 'pages', 'version', 'selected', 'count', 'depth'])
      same(s[k], expected[k], kind + ' ' + s.name + ' ' + k)
    matchedStates++
  }
  const [o, focus, ...rest] = row.steps
  const t = row.openTrace
  assert(t.frames.length < 32 && t.stalls.length < 96 && t.frames.every(f => f.failed === false))
  const finished = t.frames.filter(f => f.type === 'viewport')
  assert.equal(finished.length, 1)
  const v = finished[0]
  drawCalls ??= v.drawCalls
  assert(drawCalls > 0 && drawCalls === v.drawCalls && t.importReady <= v.syncAt &&
    v.compileMs > 0 && v.graphMs > 0 && v.at <= v.syncAt && v.syncAt <= v.firstTileAt && v.firstTileAt <= v.done)
  samples.cold.push({
    shell: o.shell, importReady: t.importReady, open: o.open, syncAt: v.syncAt,
    compile: v.compileMs, graph: v.graphMs, firstTile: v.firstTileAt, postSync: v.done - v.syncAt,
    gap: o.rafMax, raf95: o.raf95, longest: Math.max(0, ...t.stalls.map(x => x.ms)),
    longTime: t.stalls.reduce((sum, x) => sum + x.ms, 0), longCount: t.stalls.length,
  })
  const steps = row.steps.slice(kind === 'edit' ? 5 : 2)
  if (kind === 'edit') {
    assert(row.steps.slice(1, 5).every(s => s.wheel === 18 && s.n > 0))
    assert(steps.every((s, j) => s.nodes === o.nodes + 1 - j % 2))
  } else {
    assert(focus.depth > 0 && focus.selected === 1 && focus.count > 1 && focus.view.zoom !== o.view.zoom)
    const [change, revert, cut, undo, redo] = rest
    assert(change.hash !== focus.hash && cut.hash !== focus.hash &&
      revert.hash === focus.hash && undo.hash === focus.hash && redo.hash === cut.hash)
    assert(steps.every((s, j) => s.nodes === o.nodes - (j === 2 || j === 4 ? focus.count : 0)))
  }
  assert(steps.every(s => s.inputMs > 0 && s.settle >= s.inputMs))
  samples[kind].push({
    ...Object.fromEntries(steps.flatMap(s => [[s.name, s.settle], [s.name + 'Input', s.inputMs]])),
    sum: steps.reduce((sum, s) => sum + s.settle, 0),
    ...(kind === 'edit' && { firstZoom: focus.settle, drag: steps[0].dragMs }),
  })
}
function compare(values) {
  const group = list => {
    assert(list.every(x => Number.isFinite(x) && x >= 0))
    const sorted = list.toSorted((a, b) => a - b), len = sorted.length
    return { n: len, median: (sorted[Math.floor((len - 1) / 2)] + sorted[Math.floor(len / 2)]) / 2,
      p95: sorted[Math.ceil(len * 0.95) - 1], max: sorted.at(-1), raw: list }
  }
  const a = group(values.slice(0, values.length / 2)), b = group(values.slice(values.length / 2))
  return { a, b, reductionPercent: a.median ? 100 * (1 - b.median / a.median) : null }
}
const timings = {}
for (const [kind, records] of Object.entries(samples)) {
  timings[kind] = Object.fromEntries(Object.keys(records[0]).map(k => [k, compare(records.map(r => r[k]))]))
}
const targets = rows.slice(1, 3).map(({ steps: [, { depth, count }] }) => ({ depth, count }))
const { pages, nodes } = first.steps[0]
console.log(JSON.stringify({ nodes, pages, drawCalls, targets, matchedStates, timings }, null, 2))
