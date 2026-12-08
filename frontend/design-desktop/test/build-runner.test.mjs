import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { quoteForCmd, resolveCommand, runBuildCommand, spawnPlan } from '../scripts/lib/run-command.mjs'
import { runBoundedCommand } from '../../../scripts/lib/bounded-command.mjs'

const execFile = promisify(execFileCallback)
const testRunner = fileURLToPath(new URL('../../../scripts/run-test.mjs', import.meta.url))

async function toolDirectory(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-run-command-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const shims = path.join(root, 'npm shims & tools')
  await mkdir(shims, { recursive: true })
  return { root, shims }
}

test('a Windows lookup prefers the real executable over the .cmd shim', async t => {
  const { shims } = await toolDirectory(t)
  await writeFile(path.join(shims, 'bun.exe'), 'binary')
  await writeFile(path.join(shims, 'bun.cmd'), 'shim')
  const resolved = resolveCommand('bun', { platform: 'win32', env: { PATH: shims, PATHEXT: '.COM;.EXE;.BAT;.CMD' } })
  assert.equal(path.basename(resolved), 'bun.exe')
  // A path that contains spaces and shell metacharacters stays one argv entry.
  const plan = spawnPlan('bun', ['run', 'build:kernel'], { platform: 'win32', env: { PATH: shims } })
  assert.deepEqual(plan, { command: resolved, args: ['run', 'build:kernel'], shell: false })
})

test('a .cmd-only tool is invoked through cmd.exe with quoted argv, never with raw metacharacters', async t => {
  const { shims } = await toolDirectory(t)
  await writeFile(path.join(shims, 'legacy.cmd'), '@echo off\r\n')
  const env = { Path: shims, PATHEXT: '.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const plan = spawnPlan('legacy', ['--out=C:\\a b\\c&d'], { platform: 'win32', env })
  assert.equal(plan.command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(plan.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.equal(plan.windowsVerbatimArguments, true)
  assert.ok(plan.args[3].startsWith('""') && plan.args[3].endsWith('""'))
  assert.ok(plan.args[3].includes('"--out=C:\\a b\\c&d"'))
  assert.throws(() => quoteForCmd('100%done'), /percent signs/)
  assert.throws(() => quoteForCmd('line\nbreak'), /percent signs|newlines/)
  assert.throws(() => spawnPlan('legacy', ['100%'], { platform: 'win32', env }), /percent signs/)
})

test('a real Windows .cmd shim runs verbatim through build, bounded, and isolated test runners', { skip: process.platform !== 'win32' }, async t => {
  const { root, shims } = await toolDirectory(t)
  const dumpScript = path.join(root, 'dump-argv.mjs')
  const buildOut = path.join(root, 'build-argv.json')
  const boundedOut = path.join(root, 'bounded-argv.json')
  const testOut = path.join(root, 'test-argv.json')
  await writeFile(dumpScript, 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)))\n')
  await writeFile(path.join(shims, 'legacy.cmd'), `@echo off\r\n"${process.execPath}" "${dumpScript}" %*\r\n`)
  const env = { ...process.env, PATH: `${shims};${process.env.PATH ?? ''}`, PATHEXT: '.CMD;.EXE' }
  runBuildCommand('legacy', [buildOut, '--out=C:\\a b\\c&d', 'plain'], root, { env })
  assert.deepEqual(JSON.parse(await readFile(buildOut, 'utf8')), ['--out=C:\\a b\\c&d', 'plain'])
  const bounded = await runBoundedCommand('legacy', [boundedOut, '--out=C:\\a b\\c&d', 'plain'], { cwd: root, env, timeoutMs: 10_000 })
  assert.equal(bounded.status, 0)
  assert.deepEqual(JSON.parse(await readFile(boundedOut, 'utf8')), ['--out=C:\\a b\\c&d', 'plain'])
  await execFile(process.execPath, [testRunner, '--', 'legacy', testOut, '--out=C:\\a b\\c&d', 'plain'], { cwd: root, env })
  assert.deepEqual(JSON.parse(await readFile(testOut, 'utf8')), ['--out=C:\\a b\\c&d', 'plain'])
})

test('a missing tool, an empty PATH, and a failing command fail loudly', async t => {
  const { shims } = await toolDirectory(t)
  const env = { PATH: '', PATHEXT: '.EXE' }
  assert.equal(resolveCommand('cargo', { platform: 'win32', env }), 'cargo')
  assert.throws(() => runBuildCommand('cargo', ['build'], process.cwd(), {
    platform: 'win32',
    spawn: () => ({ status: 3, signal: null }),
  }), /cargo failed \(3\)/)
  assert.throws(() => runBuildCommand('cargo', ['build'], process.cwd(), {
    platform: 'win32',
    spawn: () => ({ error: new Error('ENOENT') }),
  }), /ENOENT/)
  const plan = spawnPlan('bash', ['--list'], { platform: 'linux', env: { PATH: shims } })
  assert.deepEqual(plan, { command: 'bash', args: ['--list'], shell: false })
})
