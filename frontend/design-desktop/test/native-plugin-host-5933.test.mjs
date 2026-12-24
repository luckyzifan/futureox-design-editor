import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { NATIVE_PLUGIN_SCHEMA, nativePlatformKey } from '../src/native-plugin-host.mjs'
import { nativeChildSpawnOptions, terminateNativeProcessTree } from '../src/native-plugin-process.mjs'
import { createPluginDirectoryHost } from '../src/plugin-package.mjs'

const platformKey = nativePlatformKey()
const posix = { skip: process.platform === 'win32' || !platformKey ? 'POSIX process-group test' : false }

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function writeTreeFixture(root, { timeoutMs = 30_000 } = {}) {
  const directory = path.join(root, 'Tree.nativeplugin')
  mkdirSync(path.join(directory, 'bin'), { recursive: true })
  const manifest = {
    schema: NATIVE_PLUGIN_SCHEMA,
    id: 'com.example.native.tree5933',
    name: 'Native Tree',
    version: '1.0.0',
    executables: { [platformKey]: 'bin/native' },
    permissions: ['notify'],
  }
  const script = `#!/usr/bin/env node
const { spawn } = require('node:child_process')
const fs = require('node:fs')
let input = ''
process.stdin.on('data', chunk => { input += chunk })
process.stdin.on('end', () => {
  const request = JSON.parse(input)
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  fs.writeFileSync(request.input.pidFile, JSON.stringify({ parent: process.pid, child: child.pid }))
  setInterval(() => {}, 1000)
})
`
  writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
  const executable = path.join(directory, 'bin', 'native')
  writeFileSync(executable, script)
  chmodSync(executable, 0o755)
  const bytes = readFileSync(executable)
  const policyPath = path.join(root, 'native-plugin-policy.json')
  writeFileSync(policyPath, JSON.stringify({
    version: 1,
    plugins: {
      [manifest.id]: {
        enabled: true,
        platforms: { [platformKey]: { sha256: sha256(bytes), permissions: ['notify'], timeoutMs } },
      },
    },
  }))
  return { directory, policyPath }
}

function readPids(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'))
    if (Number.isInteger(value?.parent) && value.parent > 1 && Number.isInteger(value?.child) && value.child > 1) return value
  } catch {}
  return null
}

async function waitForPids(file, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const pids = readPids(file)
    if (pids) return pids
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('native plugin process tree did not report its pids')
}

async function waitForProcessExit(pid, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { process.kill(pid, 0) } catch (error) {
      if (error?.code === 'ESRCH') return true
      throw error
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return false
}

function killTreeForCleanup(pids) {
  if (!pids) return
  for (const pid of [pids.parent, pids.child]) {
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
  try { process.kill(-pids.parent, 'SIGKILL') } catch {}
}

test('#5933 native plugin process tree is killed on timeout on POSIX', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-tree-timeout-'))
  let host = null
  const pidFile = path.join(root, 'pids.json')
  let pids = null
  try {
    const fixture = writeTreeFixture(root, { timeoutMs: 3500 })
    host = createPluginDirectoryHost({ nativePolicyPath: fixture.policyPath })
    const opened = await host.take(fixture.directory)
    const pending = host.runNative(opened.grant, { pidFile })
    pids = await waitForPids(pidFile)
    await assert.rejects(() => pending, error => error.code === 'NATIVE_TIMEOUT')
    assert.equal(await waitForProcessExit(pids.parent), true, 'plugin parent process stayed alive')
    assert.equal(await waitForProcessExit(pids.child), true, 'plugin child process stayed alive')
  } finally {
    killTreeForCleanup(pids)
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5933 native plugin process tree is killed on cancellation on POSIX', posix, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'futureox-native-tree-cancel-'))
  const pidFile = path.join(root, 'pids.json')
  let pids = null
  try {
    const fixture = writeTreeFixture(root, { timeoutMs: 30_000 })
    const host = createPluginDirectoryHost({ nativePolicyPath: fixture.policyPath })
    const opened = await host.take(fixture.directory)
    const controller = new AbortController()
    const pending = host.runNative(opened.grant, { pidFile }, { signal: controller.signal })
    pids = await waitForPids(pidFile)
    controller.abort()
    await assert.rejects(() => pending, error => error.code === 'NATIVE_CANCELLED')
    assert.equal(await waitForProcessExit(pids.parent), true, 'plugin parent process stayed alive')
    assert.equal(await waitForProcessExit(pids.child), true, 'plugin child process stayed alive')
  } finally {
    killTreeForCleanup(pids)
    rmSync(root, { recursive: true, force: true })
  }
})

test('#5933 process termination uses detached POSIX process groups and Windows taskkill tree kill', () => {
  assert.equal(nativeChildSpawnOptions('linux').detached, true)
  assert.equal(nativeChildSpawnOptions('darwin').detached, true)
  assert.equal(nativeChildSpawnOptions('win32').detached, false)

  const commands = []
  const killed = []
  let errorHandler = null
  const fakeSpawnKill = (command, args, options) => {
    commands.push({ command, args, options })
    return {
      on(event, handler) { if (event === 'error') errorHandler = handler },
      unref() {},
    }
  }
  terminateNativeProcessTree({ pid: 4321, kill: signal => { killed.push(signal); return true } }, {
    platform: 'win32',
    spawnKill: fakeSpawnKill,
  })
  assert.equal(commands.length, 1)
  assert.equal(commands[0].command, 'taskkill')
  assert.deepEqual(commands[0].args, ['/PID', '4321', '/T', '/F'])
  assert.equal(commands[0].options.windowsHide, true)
  assert.equal(typeof errorHandler, 'function')
  errorHandler(new Error('taskkill unavailable'))
  assert.deepEqual(killed, ['SIGKILL'])
})
