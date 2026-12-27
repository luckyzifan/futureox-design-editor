import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { nativeRenderPaths, registerNativeRender } from '../src/native-render.mjs'

const opening = 'FUTUREOX_INTEL_VK_OPEN\r\n'
const closed = 'FUTUREOX_INTEL_VK_CLOSED\r\n'
const divide = -1073741676

async function trial(t, { code = divide, signal = null, marker = opening, preference = 'integrated',
  platform = 'win32', cpuOnly = false, again = false, destroy = false, concurrent = false } = {}) {
  const scratch = await createTestScratch('windows-startup-')
  t.after(() => scratch.remove())
  const { binary } = nativeRenderPaths(scratch.root)
  await mkdir(path.dirname(binary))
  await writeFile(binary, '')
  const sender = Object.assign(new EventEmitter(), { id: 1 })
  const handlers = new Map(), attempts = [], diagnostics = []
  let reserved = 0
  const stop = registerNativeRender({ handle: (key, handler) => handlers.set(key, handler) }, {
    resourcesRoot: scratch.root, platform, cpuOnly, gpuPreference: preference, gpuWorkingBudgetMiB: 512,
    env: { CORE_NATIVE_RENDER_PROTOCOL: 'json' },
    transferBudget: { reserve(bytes) { assert.equal(reserved, 0); reserved += bytes; return () => { reserved -= bytes } } },
    onDiagnostic: d => diagnostics.push(d.exitCode),
    spawnProcess(_path, args, { env }) {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null, signalCode: null,
      })
      const close = (exitCode, signal) => {
        Object.assign(child, { exitCode, signalCode: signal })
        child.emit('close', exitCode, signal)
      }
      child.kill = s => { queueMicrotask(() => close(null, s)); return true }
      child.stdin.once('data', data => {
        const request = JSON.parse(data)
        assert.equal(request.cmd, 'load')
        attempts.push({ api: args[args.indexOf('--backend') + 1], gpu: env.CORE_GPU_PREFERENCE,
          budget: env.CORE_GPU_WORKING_BUDGET_MIB, guard: env.FUTUREOX_WINDOWS_STARTUP_GUARD })
        queueMicrotask(() => {
          if (attempts.length === 1 || again) {
            child.stderr.write(marker.slice(0, 7))
            child.stderr.write(marker.slice(7))
            close(code, signal)
            if (destroy) sender.emit('destroyed')
          } else child.stdout.write('{"type":"loaded"}\n')
        })
      })
      return child
    },
  })
  try {
    const load = handlers.get('native-render:load')({ sender }, '{}')
    const pending = concurrent && handlers.get('native-render:stats')({ sender })
    const result = await load
    if (pending) assert.equal((await pending).ok, false)
    assert.equal(reserved, 0)
    return { result, attempts, diagnostics }
  } finally { await stop() }
}

test('one bounded Windows startup recovery retains GPU policy and reports the original exit', async t => {
  for (const code of [divide, 0xc0000094]) {
    const { result, attempts, diagnostics } = await trial(t, { code })
    assert.deepEqual(result, { ok: true, recovery: 'dx12-after-intel-vulkan-startup' })
    assert.deepEqual(diagnostics, [code])
    assert.deepEqual(attempts, [
      { api: 'auto', gpu: 'integrated', budget: '512', guard: '1' },
      { api: 'dx12', gpu: 'integrated', budget: '512', guard: undefined },
    ])
  }
  const repeated = await trial(t, { again: true })
  assert.equal(repeated.attempts.length, 2)
  assert.equal(repeated.result.ok, false)
})

test('never replay outside the initial device interval, after retirement or across a queue', async t => {
  for (const options of [{ marker: '' }, { marker: opening + closed }, { preference: 'discrete' },
    { marker: opening + closed + opening }, { marker: opening + opening }, { platform: 'linux' }, { cpuOnly: true }, { code: 1 }, { signal: 'SIGTERM' }, { destroy: true }, { concurrent: true }]) {
    const { result, attempts } = await trial(t, options)
    assert.equal(result.ok, false)
    assert.equal(attempts.length, 1)
  }
})
