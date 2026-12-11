import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_PERF_CEILINGS, DEFAULT_PERF_SLACK_MS, evaluatePerfGate } from './capture-perf-report.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('evaluatePerfGate passes healthy metrics and rejects tightened ceiling violations and microbenchmark regressions', () => {
  const healthy = {
    metrics: {
      typecheckIncremental: { ok: true, durationMs: 700 },
      repoContracts: { ok: true, durationMs: 260 },
      sqliteWorkerCodec: { ok: true, medianMs: 1.2, p95Ms: 1.8 },
      electronMemoryCleanup: { ok: true, medianMs: 0.05, maxMs: 0.4 },
      highZoomClipping: { ok: true, durationMs: 1.1, visibleDashesPerEdge: 132 },
    },
  }
  assert.deepEqual(evaluatePerfGate(healthy), { passed: true, failures: [] })
  assert.deepEqual(evaluatePerfGate(healthy, { baseline: healthy }), { passed: true, failures: [] })

  // Deterministic algorithmic bound (140, tightened from 256) rejects dash over-emission.
  const dashDrift = {
    metrics: {
      ...healthy.metrics,
      highZoomClipping: { ok: true, durationMs: 1.1, visibleDashesPerEdge: 180 },
    },
  }
  const ceilingResult = evaluatePerfGate(dashDrift)
  assert.equal(ceilingResult.passed, false)
  assert.ok(ceilingResult.failures.some(f => f.code === 'PERF_CEILING_EXCEEDED' && f.metric === 'highZoomClipping.visibleDashesPerEdge'))

  // Per-metric baseline slack catches sub-frame p95/max tail drift that the old flat
  // slackMs=25 let pass (codec p95 1.8->10ms, cleanup max 0.4->5ms).
  const tailDrift = {
    metrics: {
      ...healthy.metrics,
      sqliteWorkerCodec: { ok: true, medianMs: 1.2, p95Ms: 10 },
      electronMemoryCleanup: { ok: true, medianMs: 0.05, maxMs: 5 },
    },
  }
  const tailResult = evaluatePerfGate(tailDrift, { baseline: healthy })
  assert.equal(tailResult.passed, false)
  assert.ok(tailResult.failures.some(f => f.code === 'PERFORMANCE_REGRESSION' && f.metric === 'sqliteWorkerCodec.p95Ms'))
  assert.ok(tailResult.failures.some(f => f.code === 'PERFORMANCE_REGRESSION' && f.metric === 'electronMemoryCleanup.maxMs'))

  // Per-metric baseline slack catches a 4.5ms microbenchmark regression that previously slipped under flat slackMs=25
  const microRegressed = {
    metrics: {
      ...healthy.metrics,
      sqliteWorkerCodec: { ok: true, medianMs: 4.5, p95Ms: 5.0 },
      highZoomClipping: { ok: true, durationMs: 3.8, visibleDashesPerEdge: 132 },
    },
  }
  const microRegResult = evaluatePerfGate(microRegressed, { baseline: healthy })
  assert.equal(microRegResult.passed, false)
  assert.ok(microRegResult.failures.some(f => f.code === 'PERFORMANCE_REGRESSION' && f.metric === 'sqliteWorkerCodec.medianMs'))
  assert.ok(microRegResult.failures.some(f => f.code === 'PERFORMANCE_REGRESSION' && f.metric === 'highZoomClipping.durationMs'))

  // Subprocess baseline regression fails closed at >25% + 250ms
  const regressed = {
    metrics: {
      ...healthy.metrics,
      typecheckIncremental: { ok: true, durationMs: 1300 },
    },
  }
  const regResult = evaluatePerfGate(regressed, { baseline: healthy })
  assert.equal(regResult.passed, false)
  assert.ok(regResult.failures.some(f => f.code === 'PERFORMANCE_REGRESSION' && f.metric === 'typecheckIncremental.durationMs'))
  assert.ok(DEFAULT_PERF_CEILINGS.highZoomClipMaxVisibleDashes <= 140)
  assert.ok(DEFAULT_PERF_SLACK_MS['sqliteWorkerCodec.medianMs'] <= 2)
})

test('capture-perf-report CLI runs with --skip-build --check and verifies scratch cleanup', async () => {
  const { stdout } = await execFileAsync(
    process.execPath,
    ['scripts/capture-perf-report.mjs', '--skip-build', '--check'],
    { cwd: REPO_ROOT, timeout: 60_000 },
  )
  const report = JSON.parse(stdout)
  assert.equal(report.cleanupVerified, true)
  assert.equal(report.gate.passed, true)
  assert.equal(report.metrics.sqliteWorkerCodec.ok, true)
  assert.equal(report.metrics.electronMemoryCleanup.ok, true)
  assert.equal(report.metrics.highZoomClipping.ok, true)
})
