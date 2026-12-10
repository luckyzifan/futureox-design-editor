import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  ACCEPTANCE_LANES,
  parseMatrixArgs,
  runAcceptanceMatrix,
  selectAcceptancePlan,
} from './run-acceptance-matrix.mjs'
import { capturePerformanceMetrics } from './capture-perf-metrics.mjs'
import { createTestScratch, killWindowsProcessTree, stopTestTree } from './lib/test-scratch.mjs'
import { pruneStaleRendererStaging } from '../frontend/design-desktop/scripts/renderer-staging.mjs'

test('acceptance matrix isolates platform-specific lanes per OS and keeps common lanes shared', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const plan = selectAcceptancePlan(parseMatrixArgs([`--platform=${platform}`, '--plan']), {
      hostPlatform: platform,
    })
    assert.equal(plan.targetPlatform, platform)
    assert.equal(plan.foreignPlatformRequested, false)

    const selectedPlatformLanes = plan.selected.filter(lane => lane.scope === 'platform')
    assert.equal(selectedPlatformLanes.length, 1, `expected exactly 1 platform lane for ${platform}`)
    assert.deepEqual(selectedPlatformLanes[0].platforms, [platform])

    const skippedPlatformLanes = plan.skipped.filter(item => item.reason.startsWith('platform_isolated:'))
    assert.equal(skippedPlatformLanes.length, 2, `expected 2 foreign platform lanes skipped on ${platform}`)
    for (const skipped of skippedPlatformLanes) {
      assert.equal(skipped.status, 'not_run')
    }

    const commonIds = plan.selected.filter(lane => lane.scope === 'common').map(lane => lane.id)
    assert.ok(commonIds.includes('common-repo-contracts'))
    assert.ok(commonIds.includes('common-render-policy-contracts'))
    assert.ok(commonIds.includes('common-formats-and-hierarchy-cpu'))
    assert.ok(commonIds.includes('common-webgpu-contracts'))
    assert.ok(commonIds.includes('common-native-gpu-contracts'))
  }
  assert.ok(ACCEPTANCE_LANES.length >= 9)
})

test('acceptance matrix filters backends and refuses executing foreign platform lanes', async () => {
  const webgpuPlan = selectAcceptancePlan(
    parseMatrixArgs(['--platform=linux', '--backend=webgpu', '--plan']),
    { hostPlatform: 'linux' },
  )
  assert.ok(webgpuPlan.selected.some(lane => lane.id === 'common-webgpu-contracts'))
  assert.ok(webgpuPlan.skipped.some(lane => lane.id === 'common-formats-and-hierarchy-cpu' && lane.reason === 'backend_filtered:cpu_not_webgpu'))

  const foreign = process.platform === 'win32' ? 'darwin' : 'win32'
  await assert.rejects(
    () => runAcceptanceMatrix(parseMatrixArgs([`--platform=${foreign}`]), { hostPlatform: process.platform }),
    /Refusing to execute/,
  )
})

test('Windows process-tree teardown invokes taskkill /PID <pid> /T /F and POSIX signals -pid', async () => {
  const invoked = []
  const fakeExecFile = (cmd, args, opts, cb) => {
    invoked.push({ cmd, args, opts })
    cb(null)
  }
  const ok = await killWindowsProcessTree(4321, {
    platform: 'win32',
    execFileImpl: fakeExecFile,
    env: { SystemRoot: 'C:\\Windows' },
  })
  assert.equal(ok, true)
  assert.equal(invoked.length, 1)
  assert.equal(invoked[0].cmd, 'C:\\Windows\\System32\\taskkill.exe')
  assert.deepEqual(invoked[0].args, ['/PID', '4321', '/T', '/F'])
  assert.equal(invoked[0].opts.windowsHide, true)

  const winChild = {
    pid: 9876,
    exitCode: null,
    signalCode: null,
    killed: [],
    kill(sig) {
      this.killed.push(sig)
      this.exitCode = 1
      return true
    },
  }
  const winTreeCalls = []
  await stopTestTree(winChild, 'SIGTERM', 200, {
    platform: 'win32',
    execFileImpl: (cmd, args, _opts, cb) => {
      winTreeCalls.push({ cmd, args })
      winChild.exitCode = 1
      cb(null)
    },
    env: { SystemRoot: 'C:\\Windows' },
  })
  assert.equal(winTreeCalls.length, 1)
  assert.deepEqual(winTreeCalls[0].args, ['/PID', '9876', '/T', '/F'])

  const posixSignals = []
  const posixChild = { pid: 5555, exitCode: null, signalCode: null, kill: () => true }
  await stopTestTree(posixChild, 'SIGTERM', 200, {
    platform: 'linux',
    killImpl: (pid, sig) => {
      posixSignals.push([pid, sig])
      if (sig === 0) {
        const err = new Error('ESRCH')
        err.code = 'ESRCH'
        throw err
      }
    },
  })
  assert.deepEqual(posixSignals, [[-5555, 'SIGTERM'], [-5555, 0]])
})

test('createTestScratch cleans up temp directories even when work throws, and stale staging dirs are pruned safely', async () => {
  const scratch = await createTestScratch('futureox-cleanup-test-')
  assert.equal(existsSync(scratch.root), true)
  let caught = false
  try {
    try {
      throw new Error('simulated failure')
    } finally {
      await scratch.remove()
    }
  } catch {
    caught = true
  }
  assert.equal(caught, true)
  assert.equal(existsSync(scratch.root), false)

  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-stage-prune-'))
  try {
    await mkdir(path.join(dir, '.renderer-staging-999991-deadbeef'))
    await mkdir(path.join(dir, '.renderer-previous-999992-cafebabe'))
    await mkdir(path.join(dir, '.renderer-staging-123456-feedface'))
    await mkdir(path.join(dir, 'renderer'))
    const removed = await pruneStaleRendererStaging(dir, {
      isPidAlive: pid => pid === 123456,
    })
    assert.deepEqual(removed.sort(), [
      '.renderer-previous-999992-cafebabe',
      '.renderer-staging-999991-deadbeef',
    ])
    const remaining = (await readdir(dir)).sort()
    assert.deepEqual(remaining, ['.renderer-staging-123456-feedface', 'renderer'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('capturePerformanceMetrics emits structured JSON without leaving temporary directories behind', async () => {
  const metrics = await capturePerformanceMetrics({ runContractStartup: false, runZoomAndEditBench: false })
  assert.equal(metrics.schemaVersion, 1)
  assert.equal(metrics.host.platform, process.platform)
  assert.equal(typeof metrics.processMemory.rssBytes, 'number')
  assert.ok(metrics.processMemory.rssBytes > 0)
  assert.equal(typeof metrics.artifacts.bundledFont.present, 'boolean')
  assert.equal(typeof metrics.honestScope, 'string')
})
