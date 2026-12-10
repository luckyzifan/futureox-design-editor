import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_PERF_CEILINGS, evaluatePerfGate } from './capture-perf-report.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('evaluatePerfGate passes healthy metrics and rejects ceiling violations and baseline regressions', () => {
  const healthy = {
    metrics: {
      typecheckIncremental: { ok: true, durationMs: 700 },
      repoContracts: { ok: true, durationMs: 260 },
      sqliteWorkerCodec: { ok: true, medianMs: 1.2 },
      electronMemoryCleanup: { ok: true, medianMs: 0.3 },
      highZoomClipping: { ok: true, durationMs: 1.5, visibleDashesPerEdge: 132 },
    },
  }
  assert.deepEqual(evaluatePerfGate(healthy), { passed: true, failures: [] })
  assert.deepEqual(evaluatePerfGate(healthy, { baseline: healthy }), { passed: true, failures: [] })

  // Ceiling violation on highZoomClipping dash explosion (e.g. unclipped loop regression)
  const dashExplosion = {
    metrics: {
      ...healthy.metrics,
      highZoomClipping: { ok: true, durationMs: 2, visibleDashesPerEdge: 51_200 },
    },
  }
  const ceilingResult = evaluatePerfGate(dashExplosion)
  assert.equal(ceilingResult.passed, false)
  assert.ok(ceilingResult.failures.some(f => f.code === 'PERF_CEILING_EXCEEDED' && f.metric === 'highZoomClipping.visibleDashesPerEdge'))

  // Baseline regression detection fails closed with PERFORMANCE_REGRESSION
  const regressed = {
    metrics: {
      ...healthy.metrics,
      typecheckIncremental: { ok: true, durationMs: 2500 },
    },
  }
  const regResult = evaluatePerfGate(regressed, { baseline: healthy, maxRatio: 1.6, slackMs: 25 })
  assert.equal(regResult.passed, false)
  assert.ok(regResult.failures.some(f => f.code === 'PERFORMANCE_REGRESSION' && f.metric === 'typecheckIncremental.durationMs'))
  assert.ok(DEFAULT_PERF_CEILINGS.highZoomClipMaxVisibleDashes <= 256)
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
