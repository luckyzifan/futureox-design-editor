import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  DRAG_BENCHMARK_USAGE, DRAG_RAF_P95_MS, RAF_SPIKE_MS, THRESHOLD_SOURCE, VARIANT_NAMES, buildDragScenario,
  collectRoundGaps, evaluateDragGates, normalizeDisplayHz, parseBenchmarkArgs, quantile, rafSummary,
  releaseSamples, renderVariantPlaybook, selectDisplayTier, STRICT_EXIT, summarizeDragRun, thresholdsExitCode, UsageError,
  variantPlaybook,
} from './drag-benchmark-gates.mjs'

const BENCHMARK = fileURLToPath(new URL('./benchmark-nested-drag.mjs', import.meta.url))

test('quantile interpolates linearly and fails closed on empty input', () => {
  assert.equal(quantile([], 0.5), null)
  assert.equal(quantile([7], 0), 7)
  assert.equal(quantile([7], 1), 7)
  assert.equal(quantile([7], 0.95), 7)
  assert.equal(quantile([0, 10], 0.5), 5)
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5)
  assert.ok(Math.abs(quantile([1, 2, 3, 4], 0.95) - 3.85) < 1e-9)
  assert.equal(quantile([1, 2, 3, 4], 0), 1)
  assert.equal(quantile([1, 2, 3, 4], 1), 4)
  assert.throws(() => quantile([1], 1.5), RangeError)
  assert.throws(() => quantile([1], -0.1), RangeError)
})

test('rafSummary reports order statistics and strict >25ms stalls', () => {
  const summary = rafSummary([16.7, 8.3, 25, 66.6, 16.8])
  assert.equal(summary.samples, 5)
  assert.equal(summary.p50Ms, 16.8)
  assert.ok(Math.abs(summary.p95Ms - 58.28) < 1e-9, `p95 interpolation: ${summary.p95Ms}`)
  assert.equal(summary.maxMs, 66.6)
  assert.equal(summary.over25ms, 1)
  // Exactly 25ms is not a stall; the spike threshold is strict.
  assert.equal(rafSummary([RAF_SPIKE_MS]).over25ms, 0)
  assert.equal(rafSummary([RAF_SPIKE_MS + 0.01]).over25ms, 1)
  const empty = rafSummary([])
  assert.equal(empty.samples, 0)
  assert.equal(empty.p50Ms, null)
  assert.equal(empty.p95Ms, null)
  assert.equal(empty.maxMs, null)
  assert.equal(empty.over25ms, null)
  assert.deepEqual(rafSummary([3, NaN, 1]), { samples: 2, p50Ms: 2, p95Ms: 2.9, maxMs: 3, over25ms: 0 })
})

test('warmup rounds are dropped and later rounds merge in order', () => {
  const rows = [
    { warmup: true, gaps: [99], releaseMs: 999 },
    { warmup: false, gaps: [16, 17], releaseMs: 120 },
    { warmup: false, gaps: [18], releaseMs: 140 },
  ]
  assert.deepEqual(collectRoundGaps(rows), [16, 17, 18])
  assert.deepEqual(releaseSamples(rows), [120, 140])
  assert.equal(Math.max(...releaseSamples(rows)), 140)
  assert.deepEqual(collectRoundGaps([]), [])
  assert.deepEqual(releaseSamples([{ warmup: true, gaps: [1], releaseMs: 5 }]), [])
})

test('normalizeDisplayHz only trusts positive finite host reports', () => {
  assert.equal(normalizeDisplayHz(60), 60)
  assert.equal(normalizeDisplayHz(119.97), 120)
  assert.equal(normalizeDisplayHz(120), 120)
  assert.equal(normalizeDisplayHz(0), null)
  assert.equal(normalizeDisplayHz(-60), null)
  assert.equal(normalizeDisplayHz(undefined), null)
  assert.equal(normalizeDisplayHz('fast'), null)
  assert.equal(normalizeDisplayHz(Number.NaN), null)
})

test('unknown or mismatched refresh rates fail closed to the 60 Hz tier', () => {
  assert.deepEqual(selectDisplayTier({ displayHz: undefined }), { tierHz: 60, measured: null, notes: ['host refresh rate unknown; asserting the 60 Hz tier only'] })
  assert.equal(selectDisplayTier({ displayHz: 60 }).tierHz, 60)
  assert.equal(selectDisplayTier({ displayHz: 59.94 }).tierHz, 60)
  assert.equal(selectDisplayTier({ displayHz: 120 }).tierHz, 120)
  assert.equal(selectDisplayTier({ displayHz: 144 }).tierHz, 120)
  assert.equal(selectDisplayTier({ displayHz: 120, forcedHz: 120 }).tierHz, 120)
  assert.equal(selectDisplayTier({ displayHz: 60, forcedHz: 120 }).tierHz, 60)
  assert.equal(selectDisplayTier({ displayHz: 60, forcedHz: 120 }).notes[0], '--display-hz=120 requested but the host reports 60 Hz; asserting the 60 Hz tier only')
  assert.equal(selectDisplayTier({ forcedHz: 120 }).tierHz, 60)
  assert.equal(selectDisplayTier({ forcedHz: 120 }).notes[0], '--display-hz=120 requested but the host reported no refresh rate; asserting the 60 Hz tier only')
  assert.equal(selectDisplayTier({ displayHz: 120, forcedHz: 60 }).tierHz, 60)
  assert.equal(selectDisplayTier({}).notes.length, 1)
})

function gates(variant, count, tierHz, { p95Ms = 10, over25ms = 0, releases = [100, 120] } = {}) {
  return evaluateDragGates({ variant, count, tierHz, raf: rafSummary(Array(20).fill(p95Ms).concat(Array(over25ms).fill(66))), releases })
}

test('published §8 targets assert for single @3000 and stay NOT_ASSERTED elsewhere', () => {
  const passing = gates('single', 3000, 60)
  assert.deepEqual(passing.checks.map(check => check.result), ['PASS', 'PASS', 'PASS'])
  assert.equal(passing.verdict, 'PASS')
  assert.equal(passing.asserted, 3)
  assert.equal(passing.checks[0].target, DRAG_RAF_P95_MS[60])
  assert.equal(passing.checks[1].target, 0)
  assert.equal(passing.checks[2].target, 150)
  assert.equal(passing.source, THRESHOLD_SOURCE)
})

test('gate failures name the exceeded metric and dominate the verdict', () => {
  const slowP95 = gates('single', 3000, 60, { p95Ms: 20 })
  assert.equal(slowP95.checks[0].result, 'FAIL')
  assert.equal(slowP95.checks[0].metric, 'rafP95Ms')
  assert.equal(slowP95.verdict, 'FAIL')
  const stalled = gates('single', 3000, 60, { over25ms: 1 })
  assert.equal(stalled.checks[1].result, 'FAIL')
  assert.equal(stalled.checks[1].comparator, '=')
  assert.equal(stalled.verdict, 'FAIL')
  const slowRelease = gates('single', 3000, 60, { releases: [150.1] })
  assert.equal(slowRelease.checks[2].result, 'FAIL')
  assert.equal(slowRelease.verdict, 'FAIL')
})

test('the 120 Hz tier asserts only the P95 row; spike stays NOT_ASSERTED', () => {
  const fast = gates('single', 3000, 120, { p95Ms: 8.3 })
  assert.equal(fast.checks[0].target, DRAG_RAF_P95_MS[120])
  assert.equal(fast.checks[0].result, 'PASS')
  assert.equal(fast.checks[1].result, 'NOT_ASSERTED')
  assert.equal(fast.checks[1].target, null)
  assert.equal(fast.verdict, 'PASS')
  const borderline = gates('single', 3000, 120, { p95Ms: 8.4 })
  assert.equal(borderline.checks[0].result, 'FAIL')
  assert.equal(borderline.verdict, 'FAIL')
})

test('release gates follow node count; rAF gates without §8 basis print NOT_ASSERTED', () => {
  const large = gates('single', 20000, 60)
  assert.equal(large.checks[0].result, 'NOT_ASSERTED')
  assert.equal(large.checks[1].result, 'NOT_ASSERTED')
  assert.equal(large.checks[2].target, 400)
  assert.equal(large.checks[2].result, 'PASS')
  assert.equal(large.verdict, 'PASS')
  const overLarge = gates('hand-pan', 20000, 60, { releases: [401] })
  assert.equal(overLarge.checks[2].result, 'FAIL')
  assert.equal(overLarge.verdict, 'FAIL')
  const small = gates('single', 300, 60)
  assert.deepEqual(small.checks.map(check => check.result), ['NOT_ASSERTED', 'NOT_ASSERTED', 'NOT_ASSERTED'])
  assert.equal(small.verdict, 'NOT_ASSERTED')
  assert.equal(small.asserted, 0)
  const variant = gates('multi-500', 3000, 60)
  assert.equal(variant.checks[0].result, 'NOT_ASSERTED')
  assert.equal(variant.checks[1].result, 'NOT_ASSERTED')
  assert.equal(variant.checks[2].result, 'PASS')
  assert.equal(variant.verdict, 'PASS')
  const missing = evaluateDragGates({ variant: 'single', count: 3000, tierHz: 60, raf: rafSummary([]), releases: [] })
  assert.deepEqual(missing.checks.map(check => check.result), ['NOT_ASSERTED', 'NOT_ASSERTED', 'NOT_ASSERTED'])
  assert.equal(missing.verdict, 'NOT_ASSERTED')
})

test('the first large pan can fail even with fast warm releases', () => {
  const input = { variant: 'hand-pan', count: 20000, tierHz: 120, raf: rafSummary([8]), releases: [87, 139] }
  const slow = evaluateDragGates({ ...input, firstReleaseMs: 19976 })
  assert.equal(slow.checks[2].result, 'PASS')
  assert.equal(slow.checks[3].metric, 'firstReleaseMs')
  assert.equal(slow.checks[3].result, 'FAIL')
  assert.equal(thresholdsExitCode('strict', slow), STRICT_EXIT.FAIL)
  assert.equal(evaluateDragGates({ ...input, firstReleaseMs: 400 }).verdict, 'PASS')
  assert.equal(evaluateDragGates({ ...input, variant: 'single', firstReleaseMs: 500 }).verdict, 'PASS')
})

test('strict exits with a distinct code when nothing was asserted; report and off never fail', () => {
  const nothing = gates('single', 300, 60)
  assert.equal(nothing.verdict, 'NOT_ASSERTED')
  assert.equal(nothing.asserted, 0)
  assert.equal(thresholdsExitCode('strict', nothing), 3)
  assert.equal(thresholdsExitCode('strict', nothing), STRICT_EXIT.NOT_ASSERTED)
  assert.notEqual(STRICT_EXIT.NOT_ASSERTED, STRICT_EXIT.FAIL)
  // A run without any asserted check is not a gate pass in strict mode only.
  assert.equal(thresholdsExitCode('report', nothing), 0)
  assert.equal(thresholdsExitCode('off', null), 0)
  assert.equal(thresholdsExitCode('strict', gates('single', 3000, 60)), 0)
  assert.equal(thresholdsExitCode('strict', gates('single', 3000, 60, { p95Ms: 20 })), 1)
  assert.equal(thresholdsExitCode('report', gates('single', 3000, 60, { p95Ms: 20 })), 0)
  // One asserted check is enough to be a gate run, and an unknown verdict never passes.
  const releaseOnly = gates('multi-500', 3000, 60)
  assert.equal(releaseOnly.asserted, 1)
  assert.equal(thresholdsExitCode('strict', releaseOnly), 0)
  for (const verdict of ['UNKNOWN', 'constructor', 'toString', '__proto__', ['PASS']]) {
    assert.equal(thresholdsExitCode('strict', { verdict }), STRICT_EXIT.FAIL)
  }
  assert.equal(thresholdsExitCode('strict', null), STRICT_EXIT.NOT_ASSERTED)
})

test('the benchmark driver takes its gate exit status from thresholdsExitCode only', () => {
  const driver = readFileSync(BENCHMARK, 'utf8')
  assert.match(driver, /const exitCode = thresholdsExitCode\(thresholdsMode, gates\)/)
  assert.deepEqual([...driver.matchAll(/process\.exitCode\s*=\s*(\S+)/g)].map(match => match[1]), ['exitCode'])
  assert.doesNotMatch(driver, /NOT_ASSERTED is not a failure/)
  assert.match(driver, /DRAG_GATE_STRICT NOT_ASSERTED/)
  assert.match(DRAG_BENCHMARK_USAGE, /code 3 when nothing was asserted/)
})

test('argument parsing keeps the legacy positional form and validates every flag', () => {
  assert.deepEqual(
    { ...parseBenchmarkArgs(['/repo', '3000']), checkout: '/repo' },
    { checkout: '/repo', count: 3000, variant: 'single', thresholdsMode: 'report', forcedHz: undefined, jsonOut: undefined, observation: false, help: false })
  const full = parseBenchmarkArgs(['/repo', '20000', '--trace-json', '--variant=cross-parent', '--thresholds=strict', '--display-hz=120', '--json-out=/tmp/report.json'])
  assert.equal(full.observation, true)
  assert.equal(full.variant, 'cross-parent')
  assert.equal(full.thresholdsMode, 'strict')
  assert.equal(full.forcedHz, 120)
  assert.equal(full.jsonOut, '/tmp/report.json')
  assert.equal(parseBenchmarkArgs(['--help']).help, true)
  const bad = [
    [],
    ['/repo'],
    ['/repo', '500'],
    ['/repo', '3000', 'extra'],
    ['/repo', '3000', '--variant=bogus'],
    ['/repo', '3000', '--variant=multi-500', '--variant=single'],
    ['/repo', '3000', '--thresholds=yolo'],
    ['/repo', '3000', '--thresholds=strict', '--thresholds=off'],
    ['/repo', '3000', '--display-hz=90'],
    ['/repo', '3000', '--json-out=relative.json'],
    ['/repo', '3000', '--run-gpu'],
  ]
  for (const argv of bad) assert.throws(() => parseBenchmarkArgs(argv), UsageError, argv.join(' '))
  assert.throws(() => buildDragScenario({ variant: 'bogus', count: 3000 }), /unknown variant/)
  assert.throws(() => buildDragScenario({ variant: 'single', count: 500 }), /300, 3000 or 20000/)
})

test('scenario plans keep the legacy fixture geometry and per-variant invariants', () => {
  const single = buildDragScenario({ variant: 'single', count: 3000 })
  assert.equal(single.leavesPerFrame, 300)
  assert.equal(single.frames, 10)
  assert.equal(single.frameStride, 1500)
  assert.deepEqual([single.frame.width, single.frame.height], [1450, 1800])
  assert.deepEqual([single.group.x, single.group.y, single.group.width, single.group.height], [40, 40, 1400, 1750])
  assert.deepEqual([single.mark.x, single.mark.y, single.mark.width, single.mark.height], [100, 100, 160, 128])
  assert.equal(single.mark.fill, '#157fbd')
  assert.equal(single.selectionCount, 1)
  assert.equal(single.nodesTotal, 20 + 3000)
  assert.deepEqual(single.rounds.map(round => round.dxScreen), [40, -40, 40])
  assert.equal(single.postcondition, 'move-delta')
  assert.equal(single.steps, 24)
  for (const name of ['multi-10', 'multi-100', 'multi-500']) {
    const plan = buildDragScenario({ variant: name, count: 20000 })
    assert.equal(plan.selectionCount, Number(name.slice(6)))
    assert.equal(plan.selectionCount <= plan.leavesPerFrame, true)
    assert.equal(plan.postcondition, 'move-delta')
  }
  assert.throws(() => buildDragScenario({ variant: 'multi-500', count: 300 }), /needs 500 leaves/)
  assert.throws(() => buildDragScenario({ variant: 'multi-100', count: 300 }), /needs 100 leaves/)
  assert.equal(buildDragScenario({ variant: 'multi-10', count: 300 }).selectionCount, 10)
  const flow = buildDragScenario({ variant: 'flow-dragout', count: 3000 })
  assert.ok(flow.layout.x + flow.layout.width <= 0, 'layout frame stays clear of frame 0')
  assert.equal(flow.layout.children, 4)
  assert.equal(flow.nodesTotal, 20 + 3000 + flow.layout.children + 1)
  assert.ok(flow.rounds.every(round => round.dxDoc !== 0 && round.dxScreen === 0))
  assert.ok(flow.rounds[0].dxDoc < 0 && flow.rounds[1].dxDoc > 0 && flow.rounds[2].dxDoc < 0, 'exit, re-enter, exit again')
  assert.equal(flow.fit, 'layout-frame', 'drag-out must fit the layout frame or the child drags off-screen')
  assert.equal(flow.fitAll, false)
  const cross = buildDragScenario({ variant: 'cross-parent', count: 3000 })
  assert.equal(cross.rounds[0].dxDoc, 2005)
  assert.deepEqual(cross.rounds.map(round => Math.sign(round.dxDoc)), [1, -1, 1])
  assert.equal(cross.fitAll, false)
  assert.equal(cross.fit, 'frame-pair')
  const resize = buildDragScenario({ variant: 'resize', count: 300 })
  assert.deepEqual(resize.rounds.map(round => [round.dxScreen, round.dyScreen]), [[40, 40], [-40, -40], [40, 40]])
  assert.equal(resize.fit, 'first-frame')
  assert.ok(resize.minGrabPx < 10)
  const pan = buildDragScenario({ variant: 'hand-pan', count: 20000 })
  assert.equal(pan.selectionCount, 0)
  assert.equal(pan.focusCanvas, true)
  assert.equal(pan.holdKey, 'Space')
  assert.equal(pan.fitAll, true)
  assert.equal(pan.fit, 'all')
  assert.deepEqual(pan.rounds.map(round => round.dxScreen), [64, -64, 64])
  const copy = buildDragScenario({ variant: 'alt-copy', count: 3000 })
  assert.equal(copy.modifierKey, 'Alt')
  assert.equal(copy.postcondition, 'duplicate-count')
})

test('the playbook documents every variant with selection, interaction and postcondition', () => {
  for (const name of VARIANT_NAMES) {
    const entry = variantPlaybook(name)
    for (const field of ['document', 'selection', 'interaction', 'postcondition']) {
      assert.equal(typeof entry[field], 'string')
      assert.ok(entry[field].length > 10, `${name}.${field}`)
    }
  }
  const text = renderVariantPlaybook()
  for (const name of VARIANT_NAMES) assert.ok(text.includes(`- ${name}:`), name)
  assert.throws(() => variantPlaybook('bogus'), UsageError)
})

test('the run summary carries node count, refresh rate, percentiles and gate verdict', () => {
  const rows = [
    { warmup: true, gaps: [99], releaseMs: 999, pixels: 'warm' },
    { warmup: false, gaps: [16.7, 8.3, 25, 66.6], releaseMs: 149, pixels: 'abc' },
    { warmup: false, gaps: [16.7, 16.8], releaseMs: 151, pixels: 'abc' },
  ]
  const raf = rafSummary(collectRoundGaps(rows))
  const releases = releaseSamples(rows)
  const gates = evaluateDragGates({ variant: 'single', count: 3000, tierHz: 60, raf, releases })
  const summary = summarizeDragRun({
    variant: 'single', count: 3000, nodesTotal: 3020, displayHz: 60, tierHz: 60, thresholdsMode: 'report',
    rows, raf, releases, gates, notes: ['host refresh rate unknown; asserting the 60 Hz tier only'],
  })
  assert.equal(summary.variant, 'single')
  assert.equal(summary.count, 3000)
  assert.equal(summary.nodesTotal, 3020)
  assert.equal(summary.displayHz, 60)
  assert.equal(summary.tierHz, 60)
  assert.equal(summary.sampling.warmupRoundsDropped, 1)
  assert.equal(summary.sampling.gapsSampled, 6)
  assert.equal(summary.raf.over25ms, 1)
  assert.equal(summary.firstReleaseMs, 999)
  assert.equal(summary.releaseMs.maxMs, 151)
  assert.equal(summary.pixels, 'abc')
  assert.equal(summary.gates.checks[2].result, 'FAIL')
  assert.equal(summary.gates.verdict, 'FAIL')
  assert.ok(summary.notes.length === 1)
  const off = summarizeDragRun({ variant: 'single', count: 300, nodesTotal: 320, displayHz: null, tierHz: 60, thresholdsMode: 'off', rows: [], raf: rafSummary([]), releases: [], gates: null })
  assert.equal(off.gates, null)
  assert.equal(off.pixels, null)
})

test('the benchmark entry point prints usage and exits non-zero without running Electron', () => {
  const none = spawnSync(process.execPath, [BENCHMARK], { encoding: 'utf8', timeout: 30000 })
  assert.equal(none.status, 2)
  assert.match(none.stderr, /ERROR: a checkout directory is required/)
  assert.match(none.stderr, /Usage: bun frontend\/design-client\/scripts\/benchmark-nested-drag\.mjs/)
  assert.match(none.stderr, /multi-500/)
  assert.ok(!/Cannot find module|ERR_MODULE_NOT_FOUND/.test(none.stderr), 'usage path must not need desktop dependencies')
  const bogus = spawnSync(process.execPath, [BENCHMARK, '/repo', '3000', '--variant=bogus'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(bogus.status, 2)
  assert.match(bogus.stderr, /unknown variant "bogus"/)
  const help = spawnSync(process.execPath, [BENCHMARK, '--help'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--thresholds=off\|report\|strict/)
  assert.match(help.stdout, /NOT_ASSERTED/)
  assert.equal(DRAG_BENCHMARK_USAGE.includes('thresholds'), true)
})

test('the 25% pan uses new camera positions and gates both cold and warm release', () => {
  const scenario = buildDragScenario({ variant: 'hand-pan-25', count: 20000 })
  assert.equal(scenario.startZoom, .25)
  assert.equal(scenario.selectionCount, 0)
  assert.deepEqual(scenario.rounds.map(round => round.dxScreen), [64, 64, 64])
  const compare = (firstReleaseMs, releases) =>
    evaluateDragGates({ variant: 'hand-pan-25', count: 20000, tierHz: 120, raf: rafSummary([]), firstReleaseMs, releases })
  assert.equal(compare(400, [400, 399]).verdict, 'PASS')
  assert.equal(compare(401, [100, 110]).verdict, 'FAIL')
  assert.equal(compare(100, [390, 401]).verdict, 'FAIL')
})

test('the 3,000-leaf multi-100 gesture gates the cold and warm releases independently', () => {
  const check = (firstReleaseMs, releases) =>
    evaluateDragGates({ variant: 'multi-100', count: 3000, tierHz: 120, raf: rafSummary([]), releases, firstReleaseMs })
  assert.equal(check(150, [149, 150]).verdict, 'PASS')
  assert.equal(check(151, [90, 90]).verdict, 'FAIL')
  assert.equal(check(100, [149, 151]).verdict, 'FAIL')
})
