import assert from 'node:assert/strict'
import test from 'node:test'
import { windowsCargoJobs } from '../scripts/lib/windows-cargo-jobs.mjs'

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
