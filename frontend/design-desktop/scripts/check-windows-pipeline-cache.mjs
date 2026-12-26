// Manual, real-adapter acceptance. Every phase starts a separate renderer.
// Only damage opaque artifacts created inside this test's private scratch.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { electronAppDirectory } from './lib/electron-app-path.mjs'
import { byteGlass } from './lib/windows-byte-glass.mjs'
import { backends, nativeEnvironment, verifyFrame, verifyProcess } from './lib/windows-native-gpu.mjs'

const desktop = electronAppDirectory(import.meta.url)
const preference = process.env.FUTUREOX_TEST_GPU_PREFERENCE
assert.equal(process.platform, 'win32')
assert.ok(['integrated', 'discrete'].includes(preference), 'Set FUTUREOX_TEST_GPU_PREFERENCE')
await assertCurrentDesktopBuild(desktop)
const kits = path.join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin')
const dll = (await readdir(kits)).filter(v => /^10\.0\.\d+\.\d+$/.test(v))
  .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  .map(v => path.join(kits, v, 'x64/dxcompiler.dll')).find(file => existsSync(file))
assert.ok(dll, 'An x64 Windows SDK with DXC is required')
const byte = process.argv.includes('--byte-glass')
const document = byte ? byteGlass :
  JSON.parse(await readFile(path.resolve(desktop, '../../testing/fixtures/design/material-api-document.json')))
if (!byte) {
  document.schemaVersion = 5
  document.rasterProfile = 'figma'
  document.colorManagement = { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
}
const options = { pageId: document.pages[0].id, rasterProfile: 'figma', ...(byte
  ? { width: 48, height: 48, transparent: true, view: { x: 0, y: 0, zoom: 1 } }
  : { width: 263, height: 129, view: { x: 13.5, y: 12.25, zoom: 2.75 } }) }
const scratch = await createTestScratch('win-pipeline-cache-')

async function render(target, phase, reference, cache) {
  const cwd = path.join(scratch.root, target.label + '-' + phase)
  await mkdir(cwd)
  await writeFile(path.join(cwd, 'request.json'), JSON.stringify({ document, options }))
  const env = scratch.environment(nativeEnvironment(process.env))
  if (target.api !== 'cpu') env.CORE_GPU_PREFERENCE = preference
  if (target.label === 'dxc') env.FUTUREOX_DX12_COMPILER = 'dxc:' + dll
  if (target.api === 'vulkan' && phase !== 'default') {
    env.FUTUREOX_VULKAN_PIPELINE_CACHE = '1'
  }
  if (cache) env.FUTUREOX_PIPELINE_CACHE_DIR = cache
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-File', path.join(desktop, 'scripts/lib/windows-render-process.ps1'),
      '-Renderer', path.join(desktop, 'dist/bin/design-render.exe'), '-Backend', target.api,
      '-LimitSeconds', '210', '-LimitMiB', '1536', ...(byte ? [] : ['-Linear'])],
    { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 220000 })
  assert.equal(result.status, 0, 'Monitor failed')
  const stats = JSON.parse(result.stdout)
  verifyProcess(stats, 210, 1536)
  const report = JSON.parse(await readFile(path.join(cwd, 'report.json')))
  const frame = { rgba: await readFile(path.join(cwd, 'frame.rgba')), png: await readFile(path.join(cwd, 'frame.png')),
    linear: byte ? undefined : await readFile(path.join(cwd, 'frame.f32')) }
  verifyFrame(target, stats, report, frame, reference || frame, options)
  if (!byte) assert.equal(frame.linear.length, options.width * options.height * 16)
  if (reference) {
    assert.equal(report.backend.device_type.toLowerCase(), preference + 'gpu')
    assert.equal(report.tileCache.fallbacks, 0)
    if (!byte) assert.ok(frame.linear.equals(reference.linear), 'Linear channels differ from CPU')
  }
  console.log(JSON.stringify({ adapter: preference, api: target.label, byte, phase, ...stats }))
  return frame
}

try {
  const reference = await render(backends.find(b => b.api === 'cpu'), 'reference')
  const labels = byte ? ['fxc', 'dxc'] : ['vulkan', 'dxc', 'fxc']
  for (const target of backends.filter(b => labels.includes(b.label))) {
    const dir = path.join(scratch.root, 'cache-' + target.label)
    await mkdir(dir)
    if (target.api === 'vulkan') {
      await render(target, 'default', reference, dir)
      assert.ok(!(await readdir(dir)).some(file => file.endsWith('.pso')), 'Unexpected default Vulkan artifact')
    }
    await render(target, 'cold', reference, dir)
    const files = (await readdir(dir)).filter(file => /^[a-f0-9]{64}\.pso$/.test(file))
    assert.ok(files.length > 0 && files.length <= 128, 'Expected bounded binary artifacts')
    if (byte) {
      const logs = (await readdir(dir)).filter(name => /^pipeline-cache-[a-f0-9]+\.json$/.test(name))
      assert.equal(logs.length, 1)
      const journal = JSON.parse(await readFile(path.join(dir, logs[0])))
      const modes = Object.keys(journal).filter(name => /^byte_(paint|over)_\d+$/.test(name))
      // A float filter or area artifact alone cannot prove byte coverage.
      const unique = new Set(modes.map(name => name.split('_').at(-1)))
      assert.ok(unique.size >= 2 && files.length >= unique.size, 'Missing single-target byte programs')
    }
    const entries = await Promise.all(files.map(file => readFile(path.join(dir, file))))
    await render(target, 'warm', reference, dir)
    for (const [i, file] of files.entries()) {
      const full = path.join(dir, file)
      if (target.api === 'dx12') {
        // A fresh DPAPI seal would change these bytes even on identical input.
        assert.ok((await readFile(full)).equals(entries[i]), 'DX12 recompiled unchanged shader')
      }
      await writeFile(full, Buffer.from([0, 1, 2]))
    }
    await render(target, 'damaged', reference, dir)
    for (const file of files) {
      const restored = await readFile(path.join(dir, file))
      assert.ok(restored.length > 3 && restored.length <= 8 * 1024 * 1024)
    }
  }
} finally {
  await scratch.remove()
}
