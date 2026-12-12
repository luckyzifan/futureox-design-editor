import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { finishReviewWindow } from '../frontend/design-desktop/test/desktop-review/window.mjs'
import { enterImageBoard } from '../frontend/design-desktop/test/desktop-review/views.mjs'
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

test('desktop review distinguishes close failure from the product outcome and preserves the first error', async () => {
  const close = async () => { throw new Error('Owned Electron close timed out') }
  const success = {}
  await finishReviewWindow(success, async () => {})
  assert.deepEqual(success, { assertions: 'PASSED', cleanup: 'PASSED' })
  const crash = { renderer: 'NO_EXIT_OBSERVED' }
  await assert.rejects(finishReviewWindow(crash, async () => { crash.renderer = 'CRASH_DURING_CLEANUP' }),
    { message: 'RENDERER_CRASH_DURING_CLEANUP' })
  assert.equal(crash.assertions, 'PASSED')
  assert.equal(crash.cleanup, 'PASSED')
  const late = {}
  await assert.rejects(finishReviewWindow(late, close), { message: 'ELECTRON_CLOSE_TIMEOUT' })
  assert.deepEqual(late, { assertions: 'PASSED', cleanup: 'ELECTRON_CLOSE_TIMEOUT' })
  const failure = {}, first = new Error('OPENING_OVERLAY_REMOUNTED')
  await assert.rejects(finishReviewWindow(failure, close, first), error =>
    error === first && error.cause.message === 'ELECTRON_CLOSE_TIMEOUT')
  assert.deepEqual(failure, { assertions: 'FAILED', cleanup: 'ELECTRON_CLOSE_TIMEOUT' })
})

test('source board navigation waits for the directory, active page and material in that order', async () => {
  for (const alreadyActive of [true, false]) {
    let ready = false, active = alreadyActive, materialReady = false, clicks = 0
    const material = {
      waitFor: async () => { assert.ok(ready && active); materialReady = true },
      dblclick: async () => { assert.ok(materialReady); clicks++ },
    }
    const target = {
      count: async () => { assert.ok(ready); return 1 },
      getAttribute: async () => active ? 'page' : null,
      click: async () => { assert.equal(active, false); active = true; clicks++ },
    }
    const current = {
      waitFor: async () => { await Promise.resolve(); ready = true },
      filter: () => ({ waitFor: async () => { assert.ok(active) } }),
    }
    const page = {
      getByText: () => ({ and: () => ({}) }),
      locator: selector => selector.includes('aria-current') ? current :
        { filter: () => selector.includes('page-item') ? target : material },
    }
    await enterImageBoard(page, 'Frame')
    assert.equal(clicks, alreadyActive ? 1 : 2)
    target.count = async () => 0
    await assert.rejects(enterImageBoard(page, 'Frame'), /SOURCE_TARGET_PAGE_NOT_UNIQUE_OR_MISSING/)
    current.waitFor = async () => { throw Object.assign(new Error(), { name: 'TimeoutError' }) }
    await assert.rejects(enterImageBoard(page, 'Frame'), /SOURCE_DIRECTORY_NOT_READY/)
  }
})
