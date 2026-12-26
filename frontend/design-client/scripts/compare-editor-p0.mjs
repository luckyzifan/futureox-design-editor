import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

// node compare-editor-p0.mjs A1.json A2.json -- B1.json B2.json
// One original file per invocation. No filenames, content, coordinates or
// fingerprints are copied to the report. Use only independent complete runs.
const args = process.argv.slice(2)
const split = args.indexOf('--')
assert(split > 0 && args.length === split * 2 + 1 && args.lastIndexOf('--') === split,
  'Expected equal groups of edit-mode measurements separated by --')
const inputs = [...args.slice(0, split), ...args.slice(split + 1)]
assert(new Set(inputs).size === inputs.length, 'A result file was supplied twice')
const rows = await Promise.all(inputs.map(async file => JSON.parse(await readFile(file, 'utf8'))))
const first = rows[0], names = ['open', 'zoom-0', 'zoom-1', 'zoom-2', 'zoom-3', 'insert', 'delete', 'undo', 'redo']
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
assert(digest(first.input) && first.host?.dpr > 0 && first.profile && first.gpu?.fallback === false,
  'Expected a hardware run with a known profile and input')
assert(digest(first.wasm) && digest(rows[split].wasm), 'Missing WASM build information')
for (const [index, run] of rows.entries()) {
  assert(run.passed === true && run.steps.length === names.length, 'Incomplete edit run')
  assert(run.wasm === rows[index < split ? 0 : split].wasm, 'Mixed WASM builds in one group')
  assert(run.input === first.input && run.profile === first.profile && isDeepStrictEqual(run.host, first.host) &&
    isDeepStrictEqual(run.gpu, first.gpu), 'Input, profile, display, power or GPU changed')
  for (const [i, step] of run.steps.entries()) {
    const expected = first.steps[i]
    assert(step.name === names[i] && step.presentationBackend === 'gpu' && step.fallbackPhase === 'none' &&
      step.density > 0 && step.view?.zoom > 0 && step.nodes > 0 && step.pages > 0, 'Unexpected state or backend')
    for (const key of ['nodes', 'pages', 'selected', 'version', 'view', 'density'])
      assert(isDeepStrictEqual(step[key], expected[key]), `Unequal ${key} at ${names[i]}`)
    assert(digest(step.hash) && step.hash === expected.hash, `Composite pixel mismatch at ${names[i]}`)
    if (i > 0 && i < 5) assert(step.wheel === 18 && step.n > 0, 'Incomplete wheel trace')
  }
}
// Older result files only contain action-to-ready timings. If any new
// sample is present the whole group must contain the same complete trace.
const hasDispatch = rows.some(run => run.steps.some(s => 'inputMs' in s || 'dragMs' in s))
function metrics(row) {
  const [open, cold, ...rest] = row.steps
  const warm = rest.slice(0, 3), edits = rest.slice(3)
  const dispatch = {}
  if (hasDispatch) {
    dispatch.drawDrag = [edits[0].dragMs]
    for (const step of edits) {
      assert(step.inputMs > 0 && step.inputMs <= step.settle, 'Invalid action dispatch interval')
      dispatch[step.name + 'Input'] = [step.inputMs]
    }
    dispatch.editWithDrag = [edits[0].dragMs + edits.reduce((sum, step) => sum + step.settle, 0)]
  }
  return {
    ...dispatch,
    shell: [open.shell], open: [open.open], firstZoom: [cold.settle],
    warmZoom: warm.map(s => s.settle), wheelRafP95: [cold, ...warm].map(s => s.raf95),
    ...Object.fromEntries(edits.map(step => [step.name, [step.settle]])),
    editTotal: [edits.reduce((sum, step) => sum + step.settle, 0)],
  }
}
function summarize(values) {
  assert(values.length && values.every(x => Number.isFinite(x) && x > 0), 'Missing or invalid timing')
  const sorted = values.toSorted((a, b) => a - b), n = sorted.length
  return { n, median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1], max: sorted[n - 1] }
}
const samples = rows.map(metrics), timings = {}
for (const key of Object.keys(samples[0])) {
  const a = summarize(samples.slice(0, split).flatMap(m => m[key]))
  const b = summarize(samples.slice(split).flatMap(m => m[key]))
  timings[key] = { a, b, reductionPercent: 100 * (1 - b.median / a.median) }
}
console.log(JSON.stringify({
  runs: rows.length, matchedStates: rows.length * names.length, nodes: first.steps[0].nodes,
  pages: first.steps[0].pages, timingsMs: timings,
}, null, 2))
