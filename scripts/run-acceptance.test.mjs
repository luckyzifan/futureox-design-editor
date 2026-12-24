import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { ACCEPTANCE_STAGES, buildAcceptancePlan, runAcceptanceStages } from './run-acceptance.mjs'
import { SUPPORTED_PLATFORMS } from './run-platform-matrix.mjs'

test('standardized acceptance plan includes all 7 stages in deterministic order and separates parallel vs serial stages', () => {
  const plan = buildAcceptancePlan({ platform: 'darwin', concurrency: 3 })
  assert.deepEqual(plan.stages.map(s => s.id), [...ACCEPTANCE_STAGES])
  assert.equal(plan.stages.find(s => s.id === 'contracts').parallelizable, true)
  assert.equal(plan.stages.find(s => s.id === 'concurrency').parallelizable, true)
  assert.equal(plan.stages.find(s => s.id === 'boundaries').parallelizable, true)
  // Perf gate and human-ops stay serialized so timings and DOM focus are never polluted
  assert.equal(plan.stages.find(s => s.id === 'perf-gate').parallelizable, false)
  assert.equal(plan.stages.find(s => s.id === 'human-ops').parallelizable, false)
})

test('every test and script file referenced across all acceptance stages exists on disk', async () => {
  for (const platform of SUPPORTED_PLATFORMS) {
    const plan = buildAcceptancePlan({ platform, includeCargo: true })
    for (const stage of plan.stages) {
      for (const step of stage.steps) {
        const cwdIdx = step.args.indexOf('--cwd')
        const baseDir = cwdIdx >= 0 ? path.resolve(step.cwd, step.args[cwdIdx + 1]) : step.cwd
        for (const arg of step.args) {
          if (/\.(?:test\.(?:mjs|ts|tsx)|mjs)$/.test(arg) && !arg.startsWith('--')) {
            const full = path.resolve(baseDir, arg)
            const st = await lstat(full)
            assert.equal(st.isFile(), true, `Missing acceptance step file in ${platform}/${stage.id}/${step.id}: ${full}`)
          }
        }
      }
    }
  }
})

test('acceptance plan fails closed on unknown stages, platforms, or backends', () => {
  assert.throws(() => buildAcceptancePlan({ stages: ['bogus'] }), /Unknown acceptance stage/)
  assert.throws(() => buildAcceptancePlan({ platform: 'solaris' }), /Unsupported platform/)
  assert.throws(() => buildAcceptancePlan({ backends: ['directx9'] }), /Unsupported backend/)
})

const ok = step => ({ id: step.id, ok: true, exitCode: 0, timedOut: false })
const testHost = { bindingProblems: () => [], log() {} }

test('matrix accounts for every suite and reuses only identical, successful contracts in this run', async () => {
  for (const platform of SUPPORTED_PLATFORMS) {
    const plan = buildAcceptancePlan({ platform, stages: ['contracts', 'platform-matrix'] })
    const standalone = buildAcceptancePlan({ platform, stages: ['platform-matrix'] }).stages[0]
    const matrix = plan.stages[1]
    assert.deepEqual(matrix.steps.map(s => s.id), standalone.steps.map(s => s.id))
    assert.deepEqual(matrix.requiredCoverage, standalone.requiredCoverage)
    assert.ok(standalone.steps.every(s => !s.reuseFrom))
    for (let attempt = 0; attempt < 2; attempt++) {
      const calls = []
      const reports = await runAcceptanceStages(plan, step => {
        calls.push(step.id)
        return ok(step)
      }, testHost)
      assert.equal(reports[0].ok, true)
      assert.equal(reports[1].steps.length, standalone.steps.length)
      assert.deepEqual(reports[1].steps.filter(s => s.reusedFrom).map(s => s.id),
        ['repo-contracts', 'ratchets', 'repo-contract-tests', 'render-contracts'])
      assert.equal(calls.length, plan.stages[0].steps.length + standalone.steps.length - 4)
      assert.equal(calls.filter(id => id === 'repo-contracts').length, 1)
    }
  }
})

test('rejected contracts abort or rerun without masking the original failure', async () => {
  const plan = buildAcceptancePlan({ stages: ['contracts', 'platform-matrix'] })
  let attempts = 0
  const execute = step => step.id === 'ratchets' && !attempts++
    ? { ...ok(step), ok: false, exitCode: 13 }
    : ok(step)
  const aborted = await runAcceptanceStages(plan, execute, testHost)
  assert.equal(aborted[1].status, 'NOT_RUN')
  attempts = 0
  plan.stages[1].steps.find(s => s.id === 'repo-contract-tests').args.push('extra.test.mjs')
  const reports = await runAcceptanceStages(plan, execute, { ...testHost, continueOnError: true })
  assert.equal(reports[0].status, 'FAILED')
  assert.equal(attempts, 2)
  assert.deepEqual(reports[1].steps.filter(s => s.reusedFrom).map(s => s.id), ['repo-contracts', 'render-contracts'])
})

test('matrix fails before running suites without bindings and never accepts an empty selector', async () => {
  assert.throws(() => buildAcceptancePlan({ stages: [] }), /at least one/)
  assert.throws(() => buildAcceptancePlan({ backends: [] }), /at least one/)
  const plan = buildAcceptancePlan({ stages: ['platform-matrix', 'human-ops'] })
  const results = await runAcceptanceStages(plan, () => assert.fail('unexpected command'), {
    ...testHost, bindingProblems: () => ['kernel.wasm'],
  })
  assert.deepEqual(results.map(r => r.status), ['FAILED', 'NOT_RUN'])
  assert.equal(results[0].reason, 'missing_kernel_bindings')
})

test('acceptance limits nested workers, serializes Vitest and preserves suite order', async () => {
  const plan = buildAcceptancePlan({ concurrency: 1 })
  const steps = plan.stages.flatMap(stage => stage.steps)
  for (const step of steps) {
    if (step.args.includes('vitest')) assert.ok(step.args.includes('--maxWorkers=1'))
    if (step.args[0] === '--test') assert.ok(step.args.includes('--test-concurrency=1'))
  }
  const matrix = buildAcceptancePlan({ stages: ['platform-matrix'], concurrency: 3 })
  let active = 0, vitest = 0, peak = 0
  const [report] = await runAcceptanceStages(matrix, async step => {
    const usesVitest = step.args.includes('vitest')
    peak = Math.max(peak, ++active)
    if (usesVitest) assert.equal(++vitest, 1)
    await new Promise(resolve => setImmediate(resolve))
    if (usesVitest) vitest--
    active--
    return ok(step)
  }, testHost)
  assert.equal(peak, 3)
  assert.deepEqual(report.steps.map(s => s.id), matrix.stages[0].steps.map(s => s.id))
})
