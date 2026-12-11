import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { reviewOptions } from './run-desktop-review.mjs'
import { compareRuns } from '../frontend/design-desktop/test/desktop-review/compare.mjs'

const cli = fileURLToPath(new URL('./run-desktop-review.mjs', import.meta.url))
const root = fileURLToPath(new URL('..', import.meta.url))
const shell = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: tmpdir(), encoding: 'utf8', timeout: 8000 })
const run = (release, moving, hash = 'same') => ({
  host: { window: [1440, 940], gpuBudgetMiB: 1024 },
  frames: { moved: { hash, width: 1804, height: 1820, dpr: 2, camera: [24, 100, 2] } },
  metrics: { release: { kind: 'latency', samples: release }, moves: { kind: 'frames', samples: moving } },
})

test('list and options are usable before any desktop artifact or test fixture exists', () => {
  const list = shell('--list')
  assert.equal(list.status, 0, list.stderr)
  for (const id of ['drag-117', 'quick-undo-117', 'cold-111-reverse', 'image-pressure-256', 'dense-topology', 'native-fig-assets'])
    assert.ok(list.stdout.includes(id))
  assert.ok(reviewOptions(['--tier=quick', '--candidate=' + root]).cases.some(x => x.id === 'drag-117'))
  assert.throws(() => reviewOptions(['--tier=quick', '--case=drag-117']))
  assert.throws(() => reviewOptions(['--case=unknown']))
  assert.throws(() => reviewOptions(['--rounds=0']))
  assert.throws(() => reviewOptions(['--baseline=relative']))
})

test('missing desktop artifacts produce NOT_RUN and never enter a compile path', async t => {
  const temp = await mkdtemp(path.join(tmpdir(), 'desktop-review-preflight-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const report = path.join(temp, 'review.json')
  const result = shell('--candidate=' + temp, '--case=siblings-figma', '--json-out=' + report)
  assert.equal(result.status, 2, result.stdout + result.stderr)
  const receipt = JSON.parse(await readFile(report))
  assert.equal(receipt.status, 'NOT_RUN')
  assert.equal(receipt.cases[0].status, 'NOT_RUN')
  assert.match(receipt.reason, /CANDIDATE_PREBUILT_DESKTOP_REQUIRED|MACOS_DESKTOP_REQUIRED/)
})

test('performance gain cannot pass with changed pixels or a mismatched camera', () => {
  const base = run([30, 32, 33], [10, 11, 12])
  const faster = run([10, 11, 12], [11, 12, 13])
  assert.deepEqual(compareRuns([base], [faster]).failures, [])
  faster.frames.moved.hash = 'different'
  assert.equal(compareRuns([base], [faster]).failures[0].code, 'PIXEL_MISMATCH')
  faster.frames.moved.camera = [24, 101, 2]
  assert.equal(compareRuns([base], [faster]).failures[0].code, 'FRAME_GEOMETRY_MISMATCH')
})

test('tail stalls and absent moving frames fail even when release medians match', () => {
  const base = run([32, 35, 39], [10, 11, 12])
  const candidate = run([31, 35, 1242], [10, 11, 0])
  assert.deepEqual(compareRuns([base], [candidate]).failures, [
    { code: 'PERFORMANCE_REGRESSION', name: 'release' },
    { code: 'PERFORMANCE_REGRESSION', name: 'moves' },
  ])
})

test('tightened latency and frame-count budgets catch single-frame drift and 2-frame drops', () => {
  const base = run([5, 5, 6], [11, 11, 12])
  // +11ms release latency (blowing a 16.7ms frame) and -2 moving frames must fail
  const regressed = run([15, 16, 16], [9, 9, 10])
  assert.deepEqual(compareRuns([base], [regressed]).failures, [
    { code: 'PERFORMANCE_REGRESSION', name: 'release' },
    { code: 'PERFORMANCE_REGRESSION', name: 'moves' },
  ])
  // Minor jitter within 6ms / 1 frame passes cleanly
  const withinNoise = run([8, 9, 10], [10, 10, 11])
  assert.deepEqual(compareRuns([base], [withinNoise]).failures, [])
})

test('same-build calibration records timing variance while retaining the pixel gate', () => {
  const base = run([30], [10])
  const noisy = run([300], [0], 'different')
  const result = compareRuns([base], [noisy], { calibration: true })
  assert.deepEqual(result.timingVariance, ['release', 'moves'])
  assert.deepEqual(result.failures.map(x => x.code), ['PIXEL_MISMATCH'])
})
