import test from 'node:test'
import assert from 'node:assert/strict'
import { createGpuCrashTracker, gpuExitReasonCode } from '../src/gpu-crash-policy.mjs'

test('gpu crash tracker ignores clean exits and shutdowns', () => {
  let clock = 1000
  const tracker = createGpuCrashTracker({ windowMs: 60_000, threshold: 3, now: () => clock })
  assert.deepEqual(tracker.record('clean-exit', false), {
    reasonCode: gpuExitReasonCode('clean-exit'),
    crashCount: 0,
    gpuDisabled: false,
  })
  assert.deepEqual(tracker.record('crashed', true), {
    reasonCode: gpuExitReasonCode('crashed'),
    crashCount: 0,
    gpuDisabled: false,
  })
  assert.equal(tracker.isGpuDisabled(), false)
})

test('gpu crash tracker latches gpuDisabled monotonically after threshold within window', () => {
  let clock = 10_000
  const tracker = createGpuCrashTracker({ windowMs: 60_000, threshold: 3, now: () => clock })
  assert.equal(tracker.record('crashed', false).crashCount, 1)
  clock += 10_000
  assert.equal(tracker.record('oom', false).crashCount, 2)
  assert.equal(tracker.isGpuDisabled(), false)
  // Advance past window so first crash expires; third crash only yields count=2.
  clock += 55_000
  const afterExpire = tracker.record('killed', false)
  assert.equal(afterExpire.crashCount, 2)
  assert.equal(afterExpire.gpuDisabled, false)
  // Another crash within window hits threshold=3 and latches permanently.
  clock += 1_000
  const tripped = tracker.record('crashed', false)
  assert.equal(tripped.crashCount, 3)
  assert.equal(tripped.gpuDisabled, true)
  assert.equal(tracker.isGpuDisabled(), true)
  // Even after window passes, latch stays disabled (narrowing policy never widens).
  clock += 120_000
  assert.equal(tracker.record('clean-exit', false).gpuDisabled, true)
})
