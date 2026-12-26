import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'

const repository = dirname(dirname(fileURLToPath(import.meta.url)))
const scripts = ['test-high-zoom.sh', 'test-new-features.sh']
// The selection is constant for each copied script. Share only the listing,
// obtained before the first fixture installs anything, never its workspace.
const listings = new Map()
// Each test uses an isolated copied runner with a fake local Vitest. These test
// the shell contract only; they do not claim to execute the selected unit suites.
async function fixture(t, script, { ready = true, exit = 0 } = {}) {
  // Shell cwd is physical on macOS (/var is a link to /private/var). Keep the
  // exact cwd assertion without mistaking two spellings of our owned fixture.
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'futureox-runner-contract-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, 'project with spaces')
  const client = join(root, 'frontend/design-client')
  const logParent = join(directory, 'logs with spaces')
  await mkdir(client, { recursive: true })
  await copyFile(join(repository, script), join(root, script))
  const windows = process.platform === 'win32'
  const wrapper = script.replace(/\.sh$/, '.ps1')
  if (windows) await copyFile(join(repository, wrapper), join(root, wrapper))
  const command = windows ? 'powershell.exe' : 'bash'
  const prefix = windows
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, wrapper)]
    : [join(root, script)]
  if (!listings.has(script)) listings.set(script, invoke('--list'))
  const listed = await listings.get(script)
  assert.equal(listed.status, 0, listed.stderr)
  const targets = listed.stdout.trim().split(/\r?\n/).slice(1)
  assert.ok(targets.length > 0)
  if (ready) {
    const paths = [...targets, 'public/kernel/design_kernel_bg.wasm', 'src/generated/design-kernel/design_kernel.js', 'public/fonts/NotoSansSC.ttf']
    for (const path of paths) {
      const file = join(client, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, '')
    }
    const runner = join(client, 'node_modules/vitest/vitest.mjs')
    await mkdir(dirname(runner), { recursive: true })
    await writeFile(runner, `import assert from 'node:assert/strict';\nassert.equal(process.cwd(), ${JSON.stringify(client)});\nassert.deepEqual(process.argv.slice(2), ${JSON.stringify(['run', ...targets])});\nconsole.log('fake runner stdout; 999 passed is not an exit status');\nconsole.error('fake runner stderr');\nprocess.exit(${exit});\n`)
  }
  function invoke(...args) {
    return new Promise((resolve, reject) => {
      execFile(command, [...prefix, ...args], {
        cwd: tmpdir(), env: { ...process.env, TMPDIR: directory }, encoding: 'utf8', timeout: 10000,
      }, (error, stdout, stderr) => {
        if (error && (error.killed || !Number.isInteger(error.code))) return reject(error)
        resolve({ status: error?.code ?? 0, stdout, stderr })
      })
    })
  }
  async function log() {
    const dirs = await readdir(logParent)
    assert.equal(dirs.length, 1)
    return readFile(join(logParent, dirs[0], 'result.log'), 'utf8')
  }
  return { root, client, directory, invoke, run: (...args) => invoke('--log-dir', logParent, ...args), log, targets }
}

test('Windows PowerShell entry points forward to the shell runners and fail closed without bash', async () => {
  for (const [ps1, sh] of [['test-high-zoom.ps1', 'test-high-zoom.sh'], ['test-new-features.ps1', 'test-new-features.sh']]) {
    const text = await readFile(join(repository, ps1), 'utf8')
    assert.match(text, new RegExp(sh.replace('.', '\.')), `${ps1} must forward to ${sh}`)
    assert.match(text, /@args/, `${ps1} must forward its arguments unchanged`)
    assert.match(text, /exit 2/, `${ps1} must fail closed when bash is missing`)
    assert.doesNotMatch(text, /exit 0/, `${ps1} must not report success without running the suite`)
  }
})

// Overlap PowerShell and Git Bash startup only across independent fixtures.
// Keep the per-process timeout and the fast suite's shared deadline intact.
for (const script of scripts) describe(script, { concurrency: process.platform === 'win32' ? 4 : 1 }, () => {
  test(`default runs stream the result without creating a log directory`, async t => {
    const f = await fixture(t, script, { exit: 37 })
    const before = await readdir(f.directory)
    const result = await f.invoke()
    assert.equal(result.status, 37, result.stdout + result.stderr)
    assert.match(result.stdout, /fake runner stdout/)
    assert.match(result.stderr, /fake runner stderr/)
    assert.deepEqual(await readdir(f.directory), before)
  })
  test(`works from another cwd and preserves both output streams`, async t => {
    const f = await fixture(t, script)
    const result = await f.run()
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const log = await f.log()
    assert.match(log, /fake runner stdout/)
    assert.match(log, /fake runner stderr/)
    assert.match(log, /PASSED: selected .* unit suite only/)
    assert.doesNotMatch(log, /All checks passed|43个测试通过|1433 passed/)
  })
  test(`preserves runner failure despite misleading success text`, async t => {
    const f = await fixture(t, script, { exit: 37 })
    const result = await f.run()
    assert.equal(result.status, 37, result.stdout + result.stderr)
    const log = await f.log()
    assert.match(log, /999 passed/)
    assert.match(log, /FAILED:.*runner exit 37/)
    assert.doesNotMatch(log, /PASSED: selected/)
  })
  test(`missing prerequisites are not a passing test run`, async t => {
    const f = await fixture(t, script, { ready: false })
    const result = await f.run()
    assert.equal(result.status, 2)
    const log = await f.log()
    assert.match(log, /ERROR: missing prerequisite/)
    assert.match(log, /NOT RUN:/)
    assert.doesNotMatch(log, /PASSED: selected|fake runner/)
  })
  test(`checks generated bindings even when WASM exists`, async t => {
    const f = await fixture(t, script)
    await rm(join(f.client, 'src/generated/design-kernel/design_kernel.js'))
    const result = await f.run()
    assert.equal(result.status, 2)
    assert.match(await f.log(), /missing prerequisite: .*design_kernel\.js/)
  })
  test(`rejects unknown options without running tests`, async t => {
    const f = await fixture(t, script)
    const result = await f.run('--run-gpu')
    assert.equal(result.status, 2)
    assert.match(result.stderr, /unknown argument/)
    assert.doesNotMatch(result.stdout, /fake runner/)
  })
  test(`help and list require no installed dependencies`, async t => {
    const f = await fixture(t, script, { ready: false })
    const result = await f.run('--help')
    assert.equal(result.status, 0)
    assert.match(result.stdout, /Does not install/)
    assert.ok(f.targets.every(path => path.endsWith('.test.ts')))
  })
})
