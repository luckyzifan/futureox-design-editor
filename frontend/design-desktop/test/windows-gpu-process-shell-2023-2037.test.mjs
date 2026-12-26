import { spawnScript } from './fixtures/agent-process.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import {
  DARK_WINDOW_BACKGROUND,
  HIGH_CONTRAST_DARK_BACKGROUND,
  HIGH_CONTRAST_LIGHT_BACKGROUND,
  LIGHT_WINDOW_BACKGROUND,
  jumpListCommandFromArgv,
  windowBackgroundColor,
  windowsJumpListTasks,
} from '../src/windows-shell.mjs'
import { selectGpuWorkingBudgetMiB } from '../src/gpu-working-budget.mjs'
import { NativeRenderProcess } from '../src/native-render.mjs'
import { createDesignAgentHost } from '../src/design-agent-host.mjs'

function mockRenderChild() {
  const child = new EventEmitter()
  child.pid = 7777
  child.exitCode = null
  child.signalCode = null
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = signal => {
    child.signalCode = signal || 'SIGTERM'
    child.emit('close', 0, child.signalCode)
  }
  return child
}

test('issue #2023: nativeTheme background colors, Windows Jump List tasks, and forced-colors CSS', async () => {
  assert.equal(windowBackgroundColor({ shouldUseDarkColors: false, shouldUseHighContrastColors: false }), LIGHT_WINDOW_BACKGROUND)
  assert.equal(windowBackgroundColor({ shouldUseDarkColors: true, shouldUseHighContrastColors: false }), DARK_WINDOW_BACKGROUND)
  assert.equal(windowBackgroundColor({ shouldUseDarkColors: false, shouldUseHighContrastColors: true }), HIGH_CONTRAST_LIGHT_BACKGROUND)
  assert.equal(windowBackgroundColor({ shouldUseDarkColors: true, shouldUseHighContrastColors: true }), HIGH_CONTRAST_DARK_BACKGROUND)

  const zhTasks = windowsJumpListTasks({ execPath: 'C:\\Program Files\\Futureox\\Futureox.exe', locale: 'zh-CN' })
  assert.equal(zhTasks.length, 2)
  assert.equal(zhTasks[0].arguments, '--jump-new')
  assert.equal(zhTasks[1].arguments, '--jump-open')
  assert.equal(zhTasks[0].title, '新建设计')

  const enTasks = windowsJumpListTasks({ execPath: 'C:\\Program Files\\Futureox\\Futureox.exe', locale: 'en' })
  assert.equal(enTasks[0].title, 'New Design')
  assert.equal(enTasks[1].title, 'Open Design File…')

  assert.equal(jumpListCommandFromArgv(['app.exe', '--jump-new']), 'new')
  assert.equal(jumpListCommandFromArgv(['app.exe', '--jump-open']), 'open')
  assert.equal(jumpListCommandFromArgv(['app.exe', 'file.fd']), undefined)

  const css = await readFile(new URL('../../design-client/src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /@media \(forced-colors: active\)/)
  assert.match(css, /canvas\s*\{\s*forced-color-adjust:\s*none;\s*\}/)
})

test('issue #2026: shader compile progress heartbeats extend idle wait up to bounded maxTimeoutMs', async () => {
  let spawnedChild
  const bridge = new NativeRenderProcess('/fake/design-render', undefined, 'dx12', {
    protocol: 'json',
    timeoutMs: 220,
    maxTimeoutMs: 700,
    platform: 'linux',
    spawnProcess: () => {
      spawnedChild = mockRenderChild()
      return spawnedChild
    },
  })
  try {
    const loading = bridge.load('{"id":"doc"}')
    // Emit progress heartbeats every 90ms across 360ms (> idle timeoutMs 220ms, < maxTimeoutMs 700ms).
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setTimeout(resolve, 90))
      spawnedChild.stderr.write('FUTUREOX_NATIVE_PROGRESS compiling\n')
    }
    spawnedChild.stdout.write(JSON.stringify({ type: 'loaded' }) + '\n')
    await loading
    assert.equal(bridge.available, true)

    // Without completion before maxTimeoutMs, continuous progress still fails closed cleanly.
    const hanging = bridge.frame({ pageId: 'p' })
    const interval = setInterval(() => {
      if (!bridge.closed) spawnedChild.stderr.write('FUTUREOX_NATIVE_PROGRESS compiling\n')
    }, 80)
    try {
      await assert.rejects(hanging, /Native render timed out/)
    } finally {
      clearInterval(interval)
    }
  } finally {
    await bridge.stop()
  }
})

test('issue #2028: host GPU preference, working budget, and pipeline cache dir reach native sidecar', async () => {
  const GiB = 1024 ** 3
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'win32', arch: 'x64', total: 16 * GiB, available: 6 * GiB }), 512)
  assert.throws(() => selectGpuWorkingBudgetMiB('unlimited', { platform: 'win32', arch: 'x64' }), TypeError)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'win32', arch: 'x64', total: 8 * GiB, available: 4 * GiB }), 256)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'win32', arch: 'x64', total: 16 * GiB, available: 2 * GiB }), 256)

  for (const platform of ['win32', 'darwin']) {
    let capturedOptions
    let child
    const bridge = new NativeRenderProcess('/fake/design-render', undefined, 'auto', {
      platform,
      protocol: 'json',
      gpuPreference: 'integrated',
      gpuWorkingBudgetMiB: 512,
      pipelineCacheDir: '/tmp/futureox-cache',
      killTree: async () => { child?.kill('SIGKILL') },
      spawnProcess: (_bin, _args, options) => {
        capturedOptions = options
        child = mockRenderChild()
        return child
      },
    })
    try {
      const loading = bridge.load('{"id":"doc"}')
      child.stdout.write(JSON.stringify({ type: 'loaded' }) + '\n')
      await loading
      assert.equal(capturedOptions.env.CORE_GPU_PREFERENCE, 'integrated')
      assert.equal(capturedOptions.env.CORE_GPU_WORKING_BUDGET_MIB, '512')
      assert.equal(capturedOptions.env.FUTUREOX_PIPELINE_CACHE_DIR, '/tmp/futureox-cache')
    } finally {
      await bridge.stop()
    }
  }
})

test('host forwards FUTUREOX_DX12_COMPILER to the native sidecar only when set', async () => {
  const previous = process.env.FUTUREOX_DX12_COMPILER
  const spawnWithCapturedEnv = async () => {
    let capturedOptions
    let child
    const bridge = new NativeRenderProcess('/fake/design-render', undefined, 'auto', {
      platform: 'win32',
      protocol: 'json',
      killTree: async () => { child?.kill('SIGKILL') },
      spawnProcess: (_bin, _args, options) => {
        capturedOptions = options
        child = mockRenderChild()
        return child
      },
    })
    try {
      const loading = bridge.load('{"id":"doc"}')
      child.stdout.write(JSON.stringify({ type: 'loaded' }) + '\n')
      await loading
      return capturedOptions.env
    } finally {
      await bridge.stop()
    }
  }
  try {
    delete process.env.FUTUREOX_DX12_COMPILER
    const unset = await spawnWithCapturedEnv()
    assert.equal(Object.hasOwn(unset, 'FUTUREOX_DX12_COMPILER'), false)

    process.env.FUTUREOX_DX12_COMPILER = ' dxc:C:\\Tools\\DXC\\dxcompiler.dll '
    const set = await spawnWithCapturedEnv()
    assert.equal(set.FUTUREOX_DX12_COMPILER, ' dxc:C:\\Tools\\DXC\\dxcompiler.dll ')
  } finally {
    if (previous === undefined) delete process.env.FUTUREOX_DX12_COMPILER
    else process.env.FUTUREOX_DX12_COMPILER = previous
  }
})

test('issue #2037: design-agent host keeps stdin pipe open and reaps a provably orphaned stale agent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'design-agent-orphan-'))
  const storePath = path.join(dir, 'providers.json')
  const pidPath = path.join(dir, 'design-agent-pid.json')
  // Launch a real detached orphan HTTP stub mimicking a crashed Electron's leftover agent.
  const orphanScript = path.join(dir, 'orphan-agent.mjs')
  await writeFile(orphanScript, `#!${process.execPath}
import http from 'node:http'
const port = Number(process.argv[2])
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
    return
  }
  res.writeHead(404); res.end()
})
server.listen(port, '127.0.0.1', () => { process.stdout.write('READY\\n') })
`)
  await chmod(orphanScript, 0o755)

  // Pick a free ephemeral port cleanly.
  const probe = createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))

  const { spawn } = await import('node:child_process')
  const orphan = spawn(process.execPath, [orphanScript, String(port)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  await new Promise((resolve, reject) => {
    orphan.stdout.once('data', resolve)
    orphan.once('error', reject)
    orphan.once('exit', code => reject(new Error(`orphan exited early (${code})`)))
  })

  // Record the orphan under a guaranteed-dead parentPid so the host can prove it is orphaned.
  await writeFile(pidPath, JSON.stringify({ pid: orphan.pid, parentPid: 999999, port }))

  // Create a replacement stub that verifies DESIGN_AGENT_WATCH_STDIN=1 and live stdin pipe.
  const freshBin = path.join(dir, 'fresh-agent.mjs')
  const markerPath = path.join(dir, 'spawn-check.json')
  await writeFile(freshBin, `#!${process.execPath}
import http from 'node:http'
import fs from 'node:fs'
const bind = process.argv.find((arg, index, all) => all[index - 1] === '--bind')
const port = Number(String(bind).split(':').pop())
fs.writeFileSync(${JSON.stringify(markerPath)}, JSON.stringify({
  watchStdin: process.env.DESIGN_AGENT_WATCH_STDIN,
  stdinReadable: Boolean(process.stdin && !process.stdin.destroyed),
}))
process.stdin.resume()
process.stdin.on('end', () => process.exit(0))
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'futureox-design-agent', pid: process.pid }))
    return
  }
  if (req.url === '/v1/providers') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ providers: [{ id: 'local', kind: 'local', active: true }] }))
    return
  }
  if (req.url === '/v1/ccswitch') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ present: false, providers: [] }))
    return
  }
  res.writeHead(404); res.end()
})
server.listen(port, '127.0.0.1')
`)
  await chmod(freshBin, 0o755)

  const host = createDesignAgentHost({ spawnProcess: spawnScript, bin: freshBin, port, storePath, readyTimeoutMs: 8000, pollMs: 25 })
  try {
    const status = await host.status()
    assert.equal(status.status, 'ok', JSON.stringify(status))
    const marker = JSON.parse(await readFile(markerPath, 'utf8'))
    assert.equal(marker.watchStdin, '1')
    assert.equal(marker.stdinReadable, true)
    assert.notEqual(orphan.exitCode === null && orphan.signalCode === null, true, 'orphan should be terminated')
  } finally {
    host.dispose()
    if (orphan.exitCode === null && orphan.signalCode === null) orphan.kill('SIGKILL')
    await rm(dir, { recursive: true, force: true })
  }
})
