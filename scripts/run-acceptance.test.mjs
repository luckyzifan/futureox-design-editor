import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { ACCEPTANCE_STAGES, buildAcceptancePlan } from './run-acceptance.mjs'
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
