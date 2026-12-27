import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { backends, nativeEnvironment, verifyFrame, verifyProcess } from '../scripts/lib/windows-native-gpu.mjs'
import { withContinuousGpu } from '../scripts/lib/windows-gpu-continuity.mjs'

test('GPU continuity rejects replacement, PID reuse and missing process data without publishing identifiers', async () => {
  const original = { type: 'GPU', pid: 12, creationTime: 10 }
  for (const next of [[original], [], [original, original], [{ ...original, pid: 13 }],
    [{ ...original, creationTime: 20 }], [{ ...original, creationTime: undefined }], [{ ...original, pid: undefined }]]) {
    let metrics = [original], disposed = false
    const app = { evaluateHandle(factory) {
      const check = factory({ app: Object.assign(new EventEmitter(), {
        getAppMetrics: () => [...metrics, { type: 'Browser' }],
      }) })
      return { evaluate: fn => fn(check), dispose: () => { disposed = true } }
    } }
    const result = withContinuousGpu(app, () => { metrics = next; return { ok: true } })
    if (next.length === 1 && next[0] === original)
      assert.deepEqual(await result, { ok: true, sameGpuProcess: true })
    else await assert.rejects(result, /lost its original GPU process/)
    assert.ok(disposed)
  }
})

test('GPU exits during a Windows check are classified even with unchanged metrics and cleanup on failure', async () => {
  const host = Object.assign(new EventEmitter(), {
    getAppMetrics: () => [{ type: 'GPU', pid: 14, creationTime: 10 }],
  })
  const app = { evaluateHandle(factory) {
    const check = factory({ app: host })
    return { evaluate: fn => fn(check), dispose() {} }
  } }
  for (const [reason, expected] of [['crashed', 'crashed'], ['oom', 'oom'], ['private detail', 'unknown']]) {
    await assert.rejects(withContinuousGpu(app, () => {
      host.emit('child-process-gone', {}, { type: 'GPU', reason })
      host.emit('child-process-gone', {}, { type: 'GPU', reason: 'killed' })
    }), { message: `Windows GPU process exited (${expected})` })
    assert.equal(host.listenerCount('child-process-gone'), 0)
  }
  await assert.rejects(withContinuousGpu(app, () => {
    host.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed' })
    throw Error('check failed')
  }), /check failed/)
  assert.equal(host.listenerCount('child-process-gone'), 0)
})

const [cpu, fxc, vulkan, dxc, auto] = backends
const stats = { status: 'ok', elapsedMs: 2000, peakBytes: 268435456, dxcLoaded: true }
const options = { width: 1, height: 1 }
const frame = { rgba: Buffer.alloc(4), png: Buffer.from('89504e470d0a1a0a00', 'hex') }
const report = {
  cpu: false, tileCache: { enabled: false, fallbacks: 0 },
  backend: { backend: 'Dx12', device_type: 'DiscreteGpu', shader_compiler: 'fxc' },
  frame: { ...options, draw_calls: 1, submissions: 1 },
}

test('Windows GPU acceptance uses fresh host defaults even with inherited compiler overrides', () => {
  assert.deepEqual(nativeEnvironment({
    SystemRoot: 'Windows', Path: 'tools', WGPU_BACKEND: 'vulkan', CORE_CPU_ONLY: '1',
    FUTUREOX_NATIVE_PER_MODE_COMPOSE: '1', futureox_native_generic_compose: '1', DESIGN_GPU_PLANE_FUSION: '1',
    FUTUREOX_DX12_COMPILER: 'static', VK_DRIVER_FILES: 'test',
  }), { SystemRoot: 'Windows', Path: 'tools' })
})

test('auto keeps the hardware class, checks exact output and can require Vulkan on a matched host', () => {
  const check = (result, requireVulkan = false, output = frame) =>
    verifyFrame(auto, stats, result, output, frame, options, { deviceType: 'DiscreteGpu', requireVulkan })
  const selected = { ...report, backend: { backend: 'Vulkan', device_type: 'DiscreteGpu' } }
  check(selected, true)
  check(report)
  assert.throws(() => check(report, true))
  assert.throws(() => check({ ...report, cpu: true, backend: null }))
  assert.throws(() => check({ ...report, backend: { ...report.backend, backend: 'Gl' } }))
  assert.throws(() => check({ ...report, backend: { ...report.backend, device_type: 'IntegratedGpu' } }))
  assert.throws(() => check(selected, true, { ...frame, rgba: Buffer.alloc(4, 1) }))
})

test('renderer monitor rejects timeout, missing measurements and memory overruns', () => {
  verifyProcess(stats, 60, 1536)
  for (const fault of [{ status: 'memory' }, { status: 'timeout' }, { elapsedMs: 60001 }, { peakBytes: 0 },
    { peakBytes: 1536 * 1024 ** 2 + 1 }, { elapsedMs: undefined }]) {
    assert.throws(() => verifyProcess({ ...stats, ...fault }, 60, 1536))
  }
})

test('a fallback adapter, wrong backend or unobserved DXC cannot satisfy hardware acceptance', () => {
  const check = (target, result, measured = stats) => verifyFrame(target, measured, result, frame, frame, options)
  const software = { ...report, cpu: true, backend: null }
  check(cpu, software)
  check(fxc, report)
  check(vulkan, { ...report, backend: { backend: 'Vulkan', device_type: 'IntegratedGpu' } })
  const dynamic = { ...report, backend: { ...report.backend, shader_compiler: 'dynamic-dxc' } }
  check(dxc, dynamic)
  assert.throws(() => check(vulkan, report))
  assert.throws(() => check(fxc, software))
  assert.throws(() => check(fxc, { ...report, backend: { ...report.backend, device_type: 'Cpu' } }))
  assert.throws(() => check(dxc, report))
  assert.throws(() => check(dxc, dynamic, { ...stats, dxcLoaded: false }))
  assert.throws(() => check(fxc, { ...report, tileCache: { enabled: false, fallbacks: 1 } }))
  assert.throws(() => check(fxc, { ...report, frame: { ...report.frame, submissions: 0 } }))
})

test('a short readback or one different RGBA or PNG byte fails acceptance', () => {
  for (const delta of [{ rgba: Buffer.alloc(3) }, { rgba: Buffer.from([0, 0, 0, 1]) },
    { png: Buffer.from('89504e470d0a1a0a01', 'hex') }]) {
    assert.throws(() => verifyFrame(fxc, stats, report, { ...frame, ...delta }, frame, options))
  }
})
