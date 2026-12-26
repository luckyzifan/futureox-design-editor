// Compare in pairs, using raw ScreenCaptureKit times. The first change
// includes capture/control overhead. Neither metric is panel scanout.
import { checkNativeSamples } from './native-samples.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

function positive(n) { return Number.isFinite(n) && n > 0 }
function sum(rows) { return rows.reduce((a, b) => a + b, 0) }
function percentile(rows, quantile) {
  assert.ok(rows.length && rows.every(Number.isFinite), 'missing timing samples')
  const sorted = rows.slice().sort((a,b) => a - b)
  if (quantile === .5 && sorted.length % 2 === 0) {
    const middle = sorted.length / 2
    return (sorted[middle - 1] + sorted[middle]) / 2
  }
  return sorted[Math.ceil(sorted.length * quantile) - 1]
}
function summarize(runs, kind) {
  const trials = [], gaps = [], ui = [], windows = []
  for (const run of runs) {
    const measured = run.trials.filter(t => !t.warmup && t.kind === kind)
    assert.ok(measured.length >= 2, 'each gesture needs two measured trials')
    for (const trial of measured) {
      const { durationMs, changedMs, camera, captured, settleMs, begin } = trial
      assert.ok(positive(durationMs) && positive(settleMs) && Number.isInteger(captured) &&
        changedMs.length > 3 && captured >= changedMs.length && changedMs.every((t, i) =>
          Number.isFinite(t) && t >= 0 && t <= durationMs && (!i || t > changedMs[i-1])), 'invalid capture sequence')
      assert.ok(camera.intervals.length && camera.intervals.every(n => Number.isFinite(n) && n >= 0), 'invalid UI intervals')
      trials.push(trial)
      ui.push(...camera.intervals)
      for (let i=1; i<changedMs.length; i++) gaps.push(changedMs[i] - changedMs[i-1])
      // Reject partial windows overlapping idle, warmup or another gesture.
      if (run.windows?.length) windows.push(...run.windows.filter(w => !w.windowResetReason &&
        positive(w.windowMs) && w.end - w.windowMs >= begin && w.end <= begin + durationMs))
    }
  }
  const seconds = sum(trials.map(t => t.durationMs)) / 1000
  assert.ok(sum(ui) > 0, 'no measurable rAF span')
  const result = {
    trials: trials.length, seconds,
    changingFps: sum(trials.map(t => t.changedMs.length)) / seconds,
    capturedFps: sum(trials.map(t => t.captured)) / seconds,
    uiRafHz: ui.length * 1000 / sum(ui),
    firstChangeMedianMs: percentile(trials.map(t => t.changedMs[0]), .5),
    gapP95Ms: percentile(gaps, .95), gapMaxMs: percentile(gaps, 1),
    trialsOver50ms: trials.filter(t => t.changedMs.some((time, i, samples) => i && time - samples[i-1] > 50)).length,
    over50ms: gaps.filter(t => t > 50).length, over250ms: gaps.filter(t => t > 250).length,
    settleMedianMs: percentile(trials.map(t => t.settleMs), .5),
  }
  const bounds = trials.map(t => t.firstInputToChangeMs).filter(a =>
    Array.isArray(a) && a.length === 2 && a.every(Number.isFinite) && a[0] >= 0 && a[0] <= a[1])
  if (bounds.length) result.firstInputToChange = { samples: bounds.length,
    medianBoundsMs: [0,1].map(i => percentile(bounds.map(a => a[i]), .5)) }
  if (windows.length) {
    const span = sum(windows.map(w => w.windowMs)) / 1000
    const rate = key => {
      assert.ok(windows.every(w => Number.isSafeInteger(w[key]) && w[key] >= 0), 'invalid worker counters')
      return sum(windows.map(w => w[key])) / span
    }
    const stages = {}
    for (const stage of ['inputToRequest','requestToSubmit','submitToQueueDone','queueDoneToCanvas','inputToCanvas']) {
      const selected = windows.filter(w => w[stage+'Count'] > 0 && Number.isFinite(w[stage+'P95Ms']))
      if (selected.length) stages[stage] = { samples: sum(selected.map(w => w[stage+'Count'])),
        medianWindowP95Ms: percentile(selected.map(w => w[stage+'P95Ms']), .5) }
    }
    const observed = windows.filter(w => w.inputToSubmitCount > 0)
    result.worker = { ...(Object.keys(stages).length ? { stages } : {}), seconds: span, submitsPerSecond: rate('softwareSubmits'),
      sameCameraPerSecond: rate('sameCameraSubmits'), changedCameraPerSecond: rate('changedCameraSubmits'),
      stalePerSecond: rate('staleCameraSubmits'), mismatchesPerSecond: rate('transformMismatch'),
      inputSamples: sum(observed.map(w => w.inputToSubmitCount)),
      medianWindowP95Ms: observed.length ? percentile(observed.map(w => w.inputToSubmitP95Ms), .5) : null }
  }
  return result
}

export function compare(pairs) {
  assert.ok(pairs.length, 'provide BASE CANDIDATE file pairs for one fixture')
  const reference = pairs[0][0], diagnostics = Boolean(reference.windows?.length)
  assert.match(reference.fixtureSha256, /^[a-f0-9]{64}$/)
  assert.match(reference.open.hash, /^[a-f0-9]{64}$/)
  assert.ok(positive(reference.open.width) && positive(reference.open.height) && positive(reference.open.ink) &&
    positive(reference.open.edges) && reference.gpu?.vendor && reference.screen?.webgpu === 'enabled', 'missing artwork or GPU')
  for (const pair of pairs) {
    for (const [side,run] of pair.entries()) {
      assert.equal(run.quietMs ?? 0, reference.quietMs ?? 0, 'different pre-gesture quiet intervals')
      assert.equal(!!run.nativeMotion, !!pairs[0][side].nativeMotion, 'mixed presentation paths')
      if (run.nativeMotion) checkNativeSamples(run)
    }
  }
  for (const run of pairs.flat()) {
    for (const key of ['fixtureSha256', 'gpu', 'screen', 'open']) assert.deepEqual(run[key], reference[key], key + ' mismatch')
    assert.equal(Boolean(run.windows?.length), diagnostics, 'mixed diagnostics and timing')
    assert.ok(run.idle.changedMs.length <= 2 && positive(run.openMs), 'invalid opening or idle control')
    assert.deepEqual(run.trials.map(t => [t.kind, t.warmup, t.sampleCount, Math.round(t.durationMs / 1000)]),
      reference.trials.map(t => [t.kind, t.warmup, t.sampleCount, Math.round(t.durationMs / 1000)]), 'different gesture profiles')
    for (const t of run.trials) assert.deepEqual(t.frame, reference.open, 'round-trip pixels changed')
  }
  const report = { pairs: pairs.length, diagnostics, regressions: [] }
  for (const kind of ['pan','zoom']) {
    const [base, candidate] = [0,1].map(i => summarize(pairs.map(pair => pair[i]), kind))
    if (diagnostics) assert.ok(base.worker && candidate.worker, 'no complete submission windows')
    report[kind] = { base, candidate, fpsChangePercent: (candidate.changingFps / base.changingFps - 1) * 100 }
    if (candidate.changingFps < base.changingFps * .97) report.regressions.push(kind + ' changing FPS')
    if (candidate.gapP95Ms > base.gapP95Ms + 2) report.regressions.push(kind + ' p95')
    // Two independent gestures stalling can hide behind a stable p95. A
    // single long interruption is counted once for this recurrence check.
    if (candidate.over250ms > base.over250ms ||
        (candidate.trialsOver50ms >= 2 && candidate.trialsOver50ms > base.trialsOver50ms &&
          candidate.over50ms > base.over50ms)) report.regressions.push(kind + ' stalls')
    if (candidate.firstChangeMedianMs > base.firstChangeMedianMs + 16.67 ||
        candidate.settleMedianMs > base.settleMedianMs + 16.67) report.regressions.push(kind + ' latency')
  }
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), pairs = []
  assert.ok(args.length <= 32 && args.length % 2 === 0, 'expected up to 16 pairs')
  for (let i = 0; i < args.length; i += 2) {
    pairs.push(await Promise.all(args.slice(i, i+2).map(async f => JSON.parse(await readFile(f, 'utf8')))))
  }
  const result = compare(pairs)
  console.log(JSON.stringify(result, null, 2))
  if (result.regressions.length) process.exitCode = 1
}
