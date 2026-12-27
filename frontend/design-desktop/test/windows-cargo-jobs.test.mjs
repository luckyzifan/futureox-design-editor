import assert from 'node:assert/strict'
import test from 'node:test'
import { windowsCargoJobs, windowsNativeJobs } from '../scripts/lib/windows-cargo-jobs.mjs'
import { activeWindows, refreshGaps } from '../scripts/lib/windows-zoom-samples.mjs'

test('a completed WASM job alone can return its allocation to native Cargo', async () => {
  const jobs = windowsCargoJobs('7', 20, 64 * 1024 ** 3)
  assert.equal(await windowsNativeJobs(jobs, Promise.resolve()), '7')
  assert.equal(await windowsNativeJobs(jobs, new Promise(() => {}), 1), '4')
  assert.equal(await windowsNativeJobs({ parallel:false, native:'1' }), '1')
  await assert.rejects(windowsNativeJobs(jobs, Promise.reject(Error('failed'))), /failed/)
})

test('active cadence excludes idle windows and counts coalesced input', () => {
  const first = Array.from({ length:9 }, (_,i) => 10 + i * 5000)
  const result = activeWindows([1000, 7000, 41000, 201000, 205000], [...first, 200001, 204000], [0, 200000], [50000, 210000])
  assert.deepEqual(result, { gaps:[6,34,4], feedback:[0.99,1], firstFeedback:[0.99,0.999], dense:1, delivered:11 })
  assert.throws(() => activeWindows([1,2], [3], [0], [4]), /Insufficient/)
})

test('Windows parallel Cargo honors the combined worker budget', () => {
  const gib = 1024 ** 3
  const split = (configured, free = 64) => windowsCargoJobs(configured, 20, free * gib)
  assert.deepEqual(split('7'), { parallel: true, native: '4', wasm: '3' })
  assert.deepEqual(split('2'), { parallel: true, native: '1', wasm: '1' })
  assert.deepEqual(split('-2'), { parallel: true, native: '9', wasm: '9' })
  assert.deepEqual(split(undefined, 12), { parallel: true, native: '3', wasm: '3' })
  assert.deepEqual(split('default'), { parallel: true, native: '10', wasm: '10' })
  const single = { parallel: false, native: '1', wasm: '1' }
  for (const j of ['1','-20']) assert.deepEqual(split(j), single)
  assert.deepEqual(split(undefined, 3), single)
  for (const j of ['0','bad','2.5']) assert.equal(split(j), undefined)
})

test('long presentation intervals use measured refresh and exclude exact period boundaries', () => {
  const dt = 1000 / 240
  const samples = [dt, 2 * dt, 2 * dt + 0.01, 4 * dt, 4 * dt + 0.01]
  assert.deepEqual(refreshGaps(samples, 240), { periodMs: dt, overTwoPeriods: 3, overFourPeriods: 1 })
  assert.equal(refreshGaps(samples, 60).overTwoPeriods, 0)
  for (const hz of [undefined, 0, NaN, 1001]) assert.equal(refreshGaps(samples, hz), undefined)
  assert.throws(() => refreshGaps([0], 240))
})
