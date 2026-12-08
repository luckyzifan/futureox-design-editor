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
import { buildProfile, buildTarget, cargoArtifactDirectory, targetDetails } from '../scripts/build-inputs.mjs'
import { installSidecar, peFileArchitecture, peMachineArchitecture } from '../scripts/install-sidecar.mjs'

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

test('the native build target is the host unless --target or CARGO_BUILD_TARGET names one', () => {
  // No triple: every path and artifact stays exactly the host build.
  assert.equal(buildTarget([], {}), null)
  assert.deepEqual(targetDetails(null, 'win32', 'x64'), { platform: 'win32', arch: 'x64', windows: true })
  assert.equal(cargoArtifactDirectory('C:\\design\\target', null, 'release'), path.join('C:\\design\\target', 'release'))
  assert.equal(buildProfile(['--release']), 'release')

  assert.equal(buildTarget(['--target', 'aarch64-pc-windows-msvc'], {}), 'aarch64-pc-windows-msvc')
  assert.equal(buildTarget(['--target=x86_64-pc-windows-msvc'], {}), 'x86_64-pc-windows-msvc')
  assert.equal(buildTarget([], { CARGO_BUILD_TARGET: 'aarch64-pc-windows-msvc' }), 'aarch64-pc-windows-msvc')
  assert.deepEqual(targetDetails('aarch64-pc-windows-msvc', 'win32', 'x64'), { platform: 'win32', arch: 'arm64', windows: true })
  assert.deepEqual(targetDetails('x86_64-pc-windows-msvc', 'win32', 'x64'), { platform: 'win32', arch: 'x64', windows: true })
  assert.deepEqual(targetDetails('aarch64-apple-darwin', 'win32', 'x64'), { platform: 'darwin', arch: 'arm64', windows: false })
  // Cargo writes the triple into the artifact path for a cross build only.
  assert.equal(cargoArtifactDirectory('C:\\design\\target', 'aarch64-pc-windows-msvc', 'release'),
    path.join('C:\\design\\target', 'aarch64-pc-windows-msvc', 'release'))

  assert.throws(() => buildTarget(['--target'], {}), /requires a Rust target triple/)
  assert.throws(() => buildTarget(['--target='], {}), /requires a Rust target triple/)
  assert.throws(() => buildTarget(['--target', '--release'], {}), /requires a Rust target triple/)
  assert.throws(() => buildTarget(['--target=a', '--target=b'], {}), /Choose one --target/)
  assert.throws(() => buildTarget(['--target=aarch64-pc-windows-msvc'], { CARGO_BUILD_TARGET: 'x86_64-pc-windows-msvc' }), /not both/)
  assert.throws(() => buildTarget(['--target=../../etc'], {}), /Unsupported Rust target triple/)
  assert.throws(() => targetDetails('x86_64-unknown-freebsd', 'win32', 'x64'), /Unsupported Rust target platform/)
  assert.throws(() => targetDetails('riscv64-pc-windows-msvc', 'win32', 'x64'), /Unsupported Rust target architecture/)
})

/** A minimal but structurally valid PE32+ header: MZ, e_lfanew, PE signature, Machine. */
function peHeader(machine, { lfanew = 0x80 } = {}) {
  const buffer = Buffer.alloc(4096)
  buffer.writeUInt16LE(0x5a4d, 0) // "MZ"
  buffer.writeUInt32LE(lfanew, 60) // e_lfanew
  buffer.writeUInt32LE(0x4550, lfanew) // "PE\0\0"
  buffer.writeUInt16LE(machine, lfanew + 4)
  buffer.writeUInt16LE(0x20b, lfanew + 24) // PE32+ optional header magic
  return buffer
}

test('a staged sidecar must carry the architecture the build targets', async t => {
  assert.equal(peMachineArchitecture(peHeader(0x8664)), 'x64')
  assert.equal(peMachineArchitecture(peHeader(0xaa64)), 'arm64')
  assert.equal(peMachineArchitecture(peHeader(0x14c)), 'x86')
  // A script or Mach-O sidecar has no PE header to compare and is not rejected.
  assert.equal(peMachineArchitecture(Buffer.from('#!/bin/sh\nexit 0\n')), null)
  assert.equal(peMachineArchitecture(Buffer.from('')), null)
  assert.throws(() => peMachineArchitecture(peHeader(0x1c0)), /Unsupported PE machine/)
  const noSignature = peHeader(0x8664)
  noSignature.writeUInt32LE(0, 0x80)
  assert.throws(() => peMachineArchitecture(noSignature), /Missing PE signature/)

  const root = await mkdtemp(path.join(tmpdir(), 'fx-sidecar-pe-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const arm = path.join(root, 'backend-arm64.exe')
  await writeFile(arm, peHeader(0xaa64))
  assert.equal(await peFileArchitecture(arm), 'arm64')

  const destination = path.join(root, 'backend.exe')
  await assert.rejects(installSidecar(arm, destination, { expectedArch: 'x64' }), /is a arm64 image, expected x64/)
  await assert.rejects(readFile(destination), /ENOENT/)
  await installSidecar(arm, destination, { expectedArch: 'arm64' })
  assert.equal((await readFile(destination)).readUInt16LE(0x84), 0xaa64)

  // A JavaScript sidecar is staged unexamined under any expected architecture.
  const script = path.join(root, 'tool.mjs')
  await writeFile(script, 'console.log(1)\n')
  await assert.rejects(installSidecar(script, destination, { expectedArch: 'x64' }), /not a valid PE image/)
  assert.equal((await readFile(destination)).readUInt16LE(0x84), 0xaa64)
  const staged = path.join(root, 'staged.mjs')
  await installSidecar(script, staged, { expectedArch: 'x64' })
  assert.equal(await readFile(staged, 'utf8'), 'console.log(1)\n')
})
