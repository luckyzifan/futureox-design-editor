import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildPlatformMatrix, kernelBindingProblems, MAX_MATRIX_CONCURRENCY, parseConcurrency, REQUIRED_SHARED_COVERAGE, SUPPORTED_PLATFORMS } from './run-platform-matrix.mjs'
import { createTestScratch, windowsTaskkillArgs } from './lib/test-scratch.mjs'

test('parseConcurrency accepts auto and bounded integers and fails closed on invalid inputs', () => {
  assert.equal(parseConcurrency(undefined, 1), 1)
  assert.equal(parseConcurrency('1'), 1)
  assert.equal(parseConcurrency('4'), 4)
  assert.equal(parseConcurrency(String(MAX_MATRIX_CONCURRENCY)), MAX_MATRIX_CONCURRENCY)
  const autoVal = parseConcurrency('auto')
  assert.ok(Number.isInteger(autoVal) && autoVal >= 1 && autoVal <= 4)
  for (const bad of ['0', '-1', '99', '1.5', '02', '', 'fast']) {
    assert.throws(() => parseConcurrency(bad), TypeError)
  }
})

test('every test file referenced across all platform matrices exists on disk', async () => {
  for (const platform of SUPPORTED_PLATFORMS) {
    const plan = buildPlatformMatrix({ platform, includeCargo: true })
    for (const suite of plan.suites) {
      const cwdIdx = suite.args.indexOf('--cwd')
      const baseDir = cwdIdx >= 0 ? path.resolve(suite.cwd, suite.args[cwdIdx + 1]) : suite.cwd
      for (const arg of suite.args) {
        if (/\.(?:test\.(?:mjs|ts|tsx)|mjs)$/.test(arg)) {
          const full = path.resolve(baseDir, arg)
          const st = await lstat(full)
          assert.equal(st.isFile(), true, `Missing referenced file in ${platform}/${suite.id}: ${full}`)
        }
      }
    }
  }
})

test('platform matrix strictly isolates macOS, Windows, and Linux suites (#2323)', () => {
  const mac = buildPlatformMatrix({ platform: 'darwin' })
  assert.ok(mac.suites.some(s => s.scope === 'darwin'))
  assert.equal(mac.suites.some(s => s.scope === 'win32' || s.scope === 'linux'), false)

  const win = buildPlatformMatrix({ platform: 'win32' })
  assert.ok(win.suites.some(s => s.scope === 'win32'))
  assert.equal(win.suites.some(s => s.scope === 'darwin' || s.scope === 'linux'), false)

  const linux = buildPlatformMatrix({ platform: 'linux' })
  assert.ok(linux.suites.some(s => s.scope === 'linux'))
  assert.equal(linux.suites.some(s => s.scope === 'darwin' || s.scope === 'win32'), false)
})

test('platform matrix partitions WebGPU, CPU, and Native backend suites independently', () => {
  const cpuOnly = buildPlatformMatrix({ platform: 'darwin', backends: ['cpu'] })
  assert.ok(cpuOnly.suites.some(s => s.id === 'backend-cpu-policy-and-tiles'))
  assert.equal(cpuOnly.suites.some(s => s.backend === 'webgpu'), false)
  assert.equal(cpuOnly.suites.some(s => s.backend === 'native'), false)

  const webgpuOnly = buildPlatformMatrix({ platform: 'win32', backends: ['webgpu'] })
  assert.ok(webgpuOnly.suites.some(s => s.id === 'backend-webgpu-overlay-and-budgets'))
  assert.equal(webgpuOnly.suites.some(s => s.backend === 'native'), false)

  const nativeWithCargo = buildPlatformMatrix({ platform: 'darwin', backends: ['native'], includeCargo: true })
  assert.ok(nativeWithCargo.suites.some(s => s.id === 'backend-native-rust-gpu-tests'))
})

test('platform matrix rejects unknown platforms and unknown backends fail-closed', () => {
  assert.throws(() => buildPlatformMatrix({ platform: 'freebsd' }), /Unsupported target platform/)
  assert.throws(() => buildPlatformMatrix({ platform: 'darwin', backends: ['vulkan'] }), /Unsupported backend/)
})

test('every platform plan carries the common full-format and layer-conversion coverage', () => {
  for (const platform of SUPPORTED_PLATFORMS) {
    const plan = buildPlatformMatrix({ platform })
    assert.deepEqual(plan.requiredCoverage, [...REQUIRED_SHARED_COVERAGE])
    for (const tag of REQUIRED_SHARED_COVERAGE) assert.ok(plan.coverage.includes(tag), `${platform}: ${tag}`)
    const comprehensive = plan.suites.find(suite => suite.id === 'client-hierarchy-formats-concurrency-and-boundaries')
    assert.ok(comprehensive.coverage.includes('full-format'))
    assert.ok(comprehensive.coverage.includes('layer-conversion'))
    assert.ok(comprehensive.args.some(arg => arg.endsWith('src/file-formats-comprehensive.test.ts')))
    assert.ok(comprehensive.args.some(arg => arg.endsWith('src/hierarchy-conversions-comprehensive.test.ts')))
  }
})

test('requested backends have an executable suite and their own coverage tags', () => {
  const plan = buildPlatformMatrix({ platform: 'darwin', backends: ['cpu', 'webgpu', 'native'], includeCargo: true })
  for (const backend of ['cpu', 'webgpu', 'native']) {
    assert.ok(plan.suites.some(suite => suite.backend === backend), backend)
    assert.ok(plan.coverage.includes(backend), backend)
  }
  assert.ok(plan.coverage.includes('rust-gpu'))
})

test('kernel binding preflight names both generated files and accepts a complete build', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-matrix-bindings-'))
  try {
    assert.deepEqual(kernelBindingProblems(root), [
      'frontend/design-client/src/generated/design-kernel/design_kernel.js',
      'frontend/design-client/public/kernel/design_kernel_bg.wasm',
    ])
    for (const relative of ['frontend/design-client/src/generated/design-kernel/design_kernel.js', 'frontend/design-client/public/kernel/design_kernel_bg.wasm']) {
      await mkdir(path.dirname(path.join(root, relative)), { recursive: true })
      await writeFile(path.join(root, relative), '')
    }
    assert.deepEqual(kernelBindingProblems(root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Windows process-tree cleanup always uses taskkill /T /F and rejects an invalid pid', () => {
  assert.deepEqual(windowsTaskkillArgs(1234), ['/PID', '1234', '/T', '/F'])
  for (const pid of [undefined, 0, -1, 1.5, '1234']) assert.throws(() => windowsTaskkillArgs(pid), TypeError)
})

test('createTestScratch creates isolated temp tree and removes it completely on cleanup', async () => {
  const scratch = await createTestScratch('futureox-matrix-check-')
  assert.equal(await scratch.assertOwned(), true)
  const env = scratch.environment({})
  assert.equal(env.TMPDIR, scratch.tmp)
  assert.equal(env.TEMP, scratch.tmp)
  assert.equal(env.FUTUREOX_TEST_RUN_DIR, scratch.root)
  await scratch.remove()
  const exists = await lstat(scratch.root).then(() => true, () => false)
  assert.equal(exists, false)
})
