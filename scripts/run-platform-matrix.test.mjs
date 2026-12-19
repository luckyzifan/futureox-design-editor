import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildPlatformMatrix, kernelBindingProblems, MAX_MATRIX_CONCURRENCY, parseConcurrency, REQUIRED_SHARED_COVERAGE, SUPPORTED_PLATFORMS } from './run-platform-matrix.mjs'
import { createTestScratch, stopTestTree, windowsTaskkillArgs } from './lib/test-scratch.mjs'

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

const windowsOnly = process.platform === 'win32' ? {} : { skip: 'the taskkill tree walk is Windows-only' }
const alive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(predicate, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; !predicate(); await new Promise(resolve => setTimeout(resolve, 50))) {
    if (Date.now() > deadline) return false
  }
  return true
}
const taskkill = pid => new Promise(resolve => {
  execFile('taskkill', windowsTaskkillArgs(pid), { windowsHide: true }, () => resolve())
})

// A launcher that owns one long-lived grandchild: the shape of the test runner,
// Electron and a sidecar. Resolves once the grandchild pid is known. The
// grandchild is detached because Electron and its sidecars are not in the
// launcher's job: a signalled launcher must not take the grandchild with it.
async function windowsTree(t) {
  const script = [
    "const { spawn } = require('node:child_process')",
    "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, detached: true })",
    "grandchild.once('spawn', () => process.stdout.write(String(grandchild.pid) + '\\n'))",
    "setInterval(() => {}, 1000)",
  ].join(';')
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  const grandchild = Number(await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error(`The launcher reported no grandchild: ${output}`)), 20_000)
    const settle = (error, pid) => {
      clearTimeout(timer)
      error ? reject(error) : resolve(pid)
    }
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.includes('\n')) settle(undefined, output.trim())
    })
    child.once('error', error => settle(error))
    child.once('exit', code => settle(new Error(`The launcher exited early (${code}): ${output}`)))
  }))
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    if (alive(grandchild)) await taskkill(grandchild)
  })
  return { child, grandchild }
}

test('stopTestTree ends the Windows launcher and the grandchild it owns', windowsOnly, async t => {
  const { child, grandchild } = await windowsTree(t)
  assert.ok(alive(child.pid) && alive(grandchild))
  await stopTestTree(child)
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'the launcher stopped')
  assert.ok(await until(() => !alive(grandchild), 5000), 'the grandchild stopped with the tree')
})

test('negative control: a signal before the tree command leaves the Windows grandchild running', windowsOnly, async t => {
  const { child, grandchild } = await windowsTree(t)
  // The order stopTestTree used: signal the launcher, then walk its tree. The
  // walk needs the launcher alive to find the grandchild.
  child.kill('SIGTERM')
  await once(child, 'exit')
  await taskkill(child.pid)
  await new Promise(resolve => setTimeout(resolve, 1000))
  assert.ok(!alive(child.pid), 'the launcher stopped')
  assert.ok(alive(grandchild), 'the grandchild outlives a signal sent first')
  await taskkill(grandchild)
  assert.ok(await until(() => !alive(grandchild), 5000))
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
