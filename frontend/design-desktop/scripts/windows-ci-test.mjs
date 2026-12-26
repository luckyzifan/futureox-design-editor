// Run all desktop host suites. Keep process concurrency bounded because each
// file loads independent Electron fixtures and may allocate large documents.
import { spawnSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const suites = readdirSync(path.join(root, 'test'))
  .filter(name => name.endsWith('.test.mjs')).sort().map(name => path.join('test', name))
if (!suites.length) throw new Error('No desktop suites discovered')

// Only the build consumes the release switch. Unit fixtures exercise both
// required and optional FFmpeg policies, including deliberately empty packages.
const env = { ...process.env }
delete env.FUTUREOX_FFMPEG_REQUIRED
if (process.argv.includes('--with-native')) {
  if (process.platform !== 'win32') throw new Error('Windows native integration requires Windows')
  const output = path.join(root, 'dist')
  await assertCurrentDesktopBuild(root)
  const binary = relative => {
    const file = path.join(output, relative)
    if (!statSync(file).isFile()) throw new Error('Missing native desktop executable')
    return file
  }
  delete env.DESIGN_WASM_BINDINGS
  env.DESIGN_AGENT_BIN = binary('bin/futureox-design-agent.exe')
  env.DESIGN_PREPARE_BINARY = binary('bin/design-prepare.exe')
  env.FUTUREOX_BACKEND_TEST_BINARY = binary('sidecar/futureox-design-desktop-backend.exe')
  suites.push(path.join('test', 'runtime', 'preparation-runtime.test.mjs'))
}

console.log(`Running ${suites.length} suites on ${process.platform}/${process.arch} without suite exclusions`)
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=4', ...suites], {
  cwd: root, env, stdio: 'inherit', timeout: 45 * 60 * 1000,
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
