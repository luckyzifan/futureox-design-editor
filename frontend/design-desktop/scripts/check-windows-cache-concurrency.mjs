// Opt-in Windows pressure check. Only damage private test artifacts. Always
// join the other arm on failure before disposing the isolated working tree.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { electronAppDirectory } from './lib/electron-app-path.mjs'
import { byteGlass } from './lib/windows-byte-glass.mjs'
import { backends, nativeEnvironment, verifyFrame, verifyProcess } from './lib/windows-native-gpu.mjs'

assert.equal(process.platform, 'win32')
const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const intelBursts = process.argv.includes('--intel-bursts')
const kits = path.join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin')
const dxc = (await readdir(kits)).filter(v => /^10\.0\.\d+\.\d+$/.test(v))
  .sort((a,b) => b.localeCompare(a, 'en', { numeric: true }))
  .map(v => path.join(kits, v, 'x64/dxcompiler.dll')).find(file => existsSync(file))
assert.ok(dxc, 'Windows SDK DXC is required')
const gradient = JSON.parse(await readFile(path.resolve(desktop, '../../testing/fixtures/design/material-api-document.json')))
const first = Object.values(gradient.nodes)[0]
first.effects = []
first.fills[0].kind = 'linear'
const scratch = await createTestScratch('win-cache-pressure-')
const dir = path.join(scratch.root, 'cache')
const run = promisify(execFile)
async function render(label, phase, reference) {
  const target = backends.find(t => t.label === label)
  const byte = phase.startsWith('glass')
  const document = byte ? byteGlass : gradient
  const options = { pageId: document.pages[0].id, ...(byte
    ? { rasterProfile: 'figma', width: 48, height: 48, transparent: true, view: { x: 0, y: 0, zoom: 1 } }
    : { rasterProfile: 'analytic', width: 129, height: 99, view: { x: 13.5, y: 12.25, zoom: 2.75 } }) }
  const cwd = path.join(scratch.root, phase)
  await mkdir(cwd)
  await writeFile(path.join(cwd, 'request.json'), JSON.stringify({ document, options }))
  const env = scratch.environment(nativeEnvironment(process.env))
  if (label !== 'cpu') env.CORE_GPU_PREFERENCE = 'integrated'
  if (intelBursts && label === 'auto') env.FUTUREOX_WINDOWS_STARTUP_GUARD = '1'
  if (label === 'fxc') env.FUTUREOX_PIPELINE_CACHE_DIR = dir
  if (label === 'dxc') env.FUTUREOX_DX12_COMPILER = 'dxc:' + dxc
  const seconds = byte ? 180 : 60
  const { stdout } = await run(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-File', path.join(desktop, 'scripts/lib/windows-render-process.ps1'),
      '-Renderer', path.join(desktop, 'dist/bin/design-render.exe'), '-Backend', target.api,
      '-LimitSeconds', String(seconds), '-LimitMiB', '1536'],
    { cwd, env, windowsHide: true, timeout: (seconds + 20) * 1000, maxBuffer: 65536 })
  const stats = JSON.parse(stdout)
  console.log(JSON.stringify({ phase, ...stats }))
  verifyProcess(stats, seconds, 1536)
  if (intelBursts && label === 'auto') assert.equal(stats.intelStartup, true)
  const report = JSON.parse(await readFile(path.join(cwd, 'report.json')))
  const frame = { rgba: await readFile(path.join(cwd, 'frame.rgba')), png: await readFile(path.join(cwd, 'frame.png')) }
  verifyFrame(target, stats, report, frame, reference, options,
    { deviceType: 'IntegratedGpu', requireVulkan: true })
  if (label !== 'cpu') assert.equal(report.backend.device_type, 'IntegratedGpu')
  return frame
}

try {
  await mkdir(dir)
  const glassRef = await render('cpu', 'glass-reference')
  const gradientRef = await render('cpu', 'gradient-reference')
  await render('fxc', 'glass-cold', glassRef)
  await render('fxc', 'glass-warm', glassRef)
  const files = (await readdir(dir)).filter(file => /^[0-9a-f]{64}\.pso$/.test(file))
  assert.ok(files.length >= 2 && files.length <= 128)
  for (const file of files) await writeFile(path.join(dir, file), new Uint8Array([1,2,3,4,5]))
  const results = await Promise.allSettled([
    render('fxc', 'glass-recovery', glassRef),
    (async () => {
      for (let i = 0; i < 6; i++) await render('dxc', 'gradient-' + i, gradientRef)
    })(),
  ])
  for (const result of results) if (result.status === 'rejected') throw result.reason
  for (const file of files) assert.ok((await readFile(path.join(dir, file))).length > 5)
  // Both explicit Vulkan and automatic matching can enter the same ICD.
  // Keep the frame work concurrent and join every child before disposal.
  for (let i = 0; i < 4; i++) {
    const batch = await Promise.allSettled([
      render('vulkan', 'gradient-vk-' + i, gradientRef),
      render('auto', 'gradient-auto-' + i, gradientRef),
      ...(intelBursts ? [
        render('dxc', 'gradient-dxc-' + i, gradientRef),
        render('auto', 'gradient-extra-' + i, gradientRef),
      ] : []),
    ])
    for (const result of batch) if (result.status === 'rejected') throw result.reason
  }
} finally {
  await scratch.remove()
}
