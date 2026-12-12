import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { capturePerformanceMetrics } from './capture-perf-metrics.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('capturePerformanceMetrics reports content-free artifact, GPU, and process metrics with verified cleanup', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-perf-metrics-root-'))
  try {
    const wasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
    await mkdir(path.join(root, 'frontend/design-client/public/kernel'), { recursive: true })
    await writeFile(path.join(root, 'frontend/design-client/public/kernel/design_kernel_bg.wasm'), wasm)
    await mkdir(path.join(root, 'frontend/design-desktop/dist/renderer/assets'), { recursive: true })
    await writeFile(path.join(root, 'frontend/design-desktop/dist/renderer/assets/index.js'), 'console.log(1)\n')
    await writeFile(path.join(root, 'frontend/design-desktop/dist/renderer/assets/index.css'), 'body{}\n')
    const report = await capturePerformanceMetrics({ root, runStartup: false })
    assert.equal(report.schemaVersion, 1)
    assert.equal(report.artifacts.wasmKernel.present, true)
    assert.equal(report.artifacts.wasmKernel.bytes, wasm.length)
    assert.match(report.artifacts.wasmKernel.sha256, /^[0-9a-f]{64}$/)
    assert.equal(report.artifacts.rendererBundle.present, true)
    assert.equal(report.artifacts.rendererBundle.jsBytes > 0, true)
    assert.equal(report.artifacts.rendererBundle.cssBytes > 0, true)
    assert.equal(report.startup.status, 'not_run')
    assert.equal(typeof report.processMemory.rssBytes, 'number')
    assert.equal(report.cleanupVerified, true)
    assert.equal(JSON.stringify(report).includes(root), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('capture-perf-metrics CLI writes bounded JSON and exits cleanly without a build', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'fx-perf-metrics-cli-'))
  try {
    const output = path.join(directory, 'metrics.json')
    const { stdout } = await execFileAsync(process.execPath, [
      'scripts/capture-perf-metrics.mjs',
      '--skip-startup',
      `--output=${output}`,
    ], {
      cwd: REPO_ROOT, timeout: 60_000,
      env: { ...process.env, CORE_GPU_WORKING_BUDGET_MIB: directory },
    })
    const report = JSON.parse(stdout)
    assert.equal(report.cleanupVerified, true)
    assert.equal(report.startup.status, 'not_run')
    assert.ok(report.gpuPolicy.autoWorkingBudgetMiB === null || typeof report.gpuPolicy.autoWorkingBudgetMiB === 'number')
    assert.equal(report.gpuPolicy.configuredEnvMiB, 'invalid')
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), report)
    assert.equal(stdout.includes(REPO_ROOT), false)
    assert.equal(stdout.includes(directory), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
