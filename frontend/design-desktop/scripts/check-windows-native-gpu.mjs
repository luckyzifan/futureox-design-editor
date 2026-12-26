// Hardware acceptance only. Each render starts a fresh process with the
// production defaults and a private scratch directory. Driver caches may persist.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { electronAppDirectory } from './lib/electron-app-path.mjs'
import { backends, nativeEnvironment, verifyFrame, verifyProcess } from './lib/windows-native-gpu.mjs'

const desktop = electronAppDirectory(import.meta.url)
const renderer = path.join(desktop, 'dist/bin/design-render.exe')
const runner = path.join(desktop, 'scripts/lib/windows-render-process.ps1')
const sdk = path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Windows Kits/10/bin')
const mib = 1536
const preference = process.env.FUTUREOX_TEST_GPU_PREFERENCE
if (preference !== undefined && !['integrated', 'discrete'].includes(preference)) {
  throw new Error('FUTUREOX_TEST_GPU_PREFERENCE must be integrated or discrete')
}

function checkBudgetRejection(scratch) {
  for (const value of ['255', '4097', '8192']) {
    const env = scratch.environment(nativeEnvironment(process.env))
    env.CORE_GPU_WORKING_BUDGET_MIB = value
    const result = spawnSync(renderer, ['--serve', '--backend', 'auto', '--serve-protocol', 'frb1'],
      { cwd: scratch.root, env, input: '', encoding: 'utf8', windowsHide: true, timeout: 30000 })
    if (result.status !== 1 ||
        result.stderr.trim() !== 'CORE_GPU_WORKING_BUDGET_MIB must be auto or an integer from 256 to 4096') {
      throw new Error('Invalid Windows budget must fail before automatic CPU recovery')
    }
  }
}

async function findDxc() {
  const versions = (await readdir(sdk).catch(() => []))
    .filter(name => /^10\.0\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  const dll = versions.map(v => path.join(sdk, v, 'x64/dxcompiler.dll')).find(file => existsSync(file))
  if (!dll) throw new Error('Windows SDK x64 DXC is required for native GPU acceptance')
  return dll
}

async function check(scratch, dxc, name, document, width, height, seconds, byteGlass = false) {
  const options = { width, height, pageId: document.pages[0].id, ...(byteGlass
    ? { rasterProfile: 'figma', transparent: true, view: { x: 0, y: 0, zoom: 1 } }
    : { rasterProfile: 'analytic', view: { x: 13.5, y: 12.25, zoom: 2.75 } }) }
  const auto = { requireVulkan: process.env.FUTUREOX_TEST_REQUIRE_AUTO_VULKAN === '1' }
  let reference
  for (const target of backends) {
    const cwd = path.join(scratch.root, name + '-' + target.label)
    await mkdir(cwd)
    await writeFile(path.join(cwd, 'request.json'), JSON.stringify({ document, options }))
    const env = scratch.environment(nativeEnvironment(process.env))
    if (preference && target.api !== 'cpu') env.CORE_GPU_PREFERENCE = preference
    if (target.label === 'dxc') env.FUTUREOX_DX12_COMPILER = 'dxc:' + dxc
    const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-File', runner, '-Renderer', renderer, '-Backend', target.api,
        '-LimitSeconds', String(seconds), '-LimitMiB', String(mib)],
      { cwd, env, windowsHide: true, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`${name}/${target.label} Windows process monitor failed`)
    const stats = JSON.parse(result.stdout)
    if (stats.status !== 'ok') console.log(JSON.stringify({ name, backend: target.label, ...stats }))
    verifyProcess(stats, seconds, mib)
    const report = JSON.parse(await readFile(path.join(cwd, 'report.json'), 'utf8'))
    const frame = { rgba: await readFile(path.join(cwd, 'frame.rgba')), png: await readFile(path.join(cwd, 'frame.png')) }
    console.log(JSON.stringify({ name, backend: target.label, selected: report.backend?.backend ?? 'cpu',
      device: report.backend?.device_type, ...stats }))
    verifyFrame(target, stats, report, frame, reference, options, auto)
    if (preference && target.api !== 'cpu' && report.backend.device_type.toLowerCase() !== preference + 'gpu') {
      throw new Error('Windows GPU acceptance did not use the requested hardware class')
    }
    if (target.label === 'fxc') auto.deviceType = report.backend.device_type
    if (target.api === 'cpu') reference = frame
  }
}

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Run on Windows x64 with a physical GPU')
await assertCurrentDesktopBuild(desktop)
const dxc = await findDxc()
const fixture = path.resolve(desktop, '../../testing/fixtures/design/material-api-document.json')
const material = JSON.parse(await readFile(fixture, 'utf8'))
const plain = structuredClone(material)
Object.values(plain.nodes)[0].effects = []
const gradient = structuredClone(plain)
Object.values(gradient.nodes)[0].fills[0].kind = 'linear'
const scratch = await createTestScratch('windows-native-gpu-')
try {
  checkBudgetRejection(scratch)
  await check(scratch, dxc, 'plain', plain, 129, 99, 60)
  await check(scratch, dxc, 'gradient', gradient, 129, 99, 60)
  await check(scratch, dxc, 'glass-texture', material, 263, 129, 180)
  if (process.argv.includes('--byte-glass')) {
    // Analytic materials never exercise the four-plane byte resolve. Keep
    // the fractional origin, partially covered corners and three color stops.
    const document = {
      schemaVersion: 38, id: 'byte-glass', name: 'Byte glass',
      pages: [{ id: 'p', name: 'p', children: ['bg', 'lens'], background: '#ffffff' }],
      nodes: {
        bg: { id: 'bg', kind: 'rectangle', width: 48, height: 48,
          fills: [{ kind: 'linear', color: '#ffffff', angle: 27, stops: [
            { offset: 0, color: '#e63946' }, { offset: 0.5, color: '#457b9d' }, { offset: 1, color: '#f4a261' },
          ] }] },
        lens: { id: 'lens', kind: 'rectangle', width: 36, height: 30,
          transform: [1, 0, 0, 1, 6.25, 8.5], radii: [8, 3, 11, 5],
          effects: [{ kind: 'glass', color: '#000000', radius: 0, glass: {
            depth: 8, bevelSize: 3, refraction: 0.85, dispersion: 0.8,
            lightAngle: 37, lightIntensity: 0.7, splay: 0.25,
          } }] },
      },
    }
    await check(scratch, dxc, 'byte-glass', document, 48, 48, 180, true)
  }
} finally {
  await scratch.remove()
}
