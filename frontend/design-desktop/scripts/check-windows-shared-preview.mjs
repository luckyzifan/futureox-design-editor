// Windows hardware check. Requires a desktop build with --native-addon.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { electronAppDirectory } from './lib/electron-app-path.mjs'
import { nativeEnvironment } from './lib/windows-native-gpu.mjs'

assert.equal(process.platform, 'win32')
const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const electron = createRequire(path.join(desktop, 'package.json'))('electron')
const kits = path.join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin')
const compiler = readdirSync(kits).filter(v => /^10\.0\.\d+\.\d+$/.test(v))
  .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  .map(v => path.join(kits, v, 'x64/dxcompiler.dll')).find(file => existsSync(file))
assert.ok(compiler, 'A Windows SDK DXC installation is required')
for (const preference of ['integrated', 'discrete']) {
  const scratch = await createTestScratch('win-shared-preview-')
  try {
    const env = scratch.environment({ ...nativeEnvironment(process.env), CORE_GPU_PREFERENCE: preference,
      CORE_NATIVE_ADDON: '1', CORE_FRAME_TRANSPORT: 'shared-texture', DESIGN_GPU_DIRECT_SURFACE: '1',
      FUTUREOX_DX12_COMPILER: 'dxc:' + compiler, FUTUREOX_PIPELINE_CACHE_DIR: scratch.root })
    for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS)$/i.test(key)) delete env[key]
    const probe = spawnSync(electron, ['--user-data-dir=' + path.join(scratch.root, 'profile'),
      path.join(desktop, 'scripts/lib/windows-shared-preview.cjs')], {
      cwd: scratch.root, windowsHide: true, env, timeout: 180000, encoding: 'utf8', maxBuffer: 1048576,
    })
    assert.ifError(probe.error)
    assert.equal(probe.status, 0, 'Windows DX12 preview failed on ' + preference)
    assert.ok(probe.stdout.includes('verified ' + preference))
    console.log('verified ' + preference + ' DX12 to Electron, four exact RGBA frames')
  } finally {
    await scratch.remove()
  }
}
