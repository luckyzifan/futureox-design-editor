import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import {
  GPU_PROBE_FLAG, GPU_PROBE_PREFIX, MAX_GPU_PROBE_BYTES, formatGpuProbe, gpuProbeRequested,
  hardwareAcceleration, hostGpuSwitches, sanitizeGpuDevices, sanitizeGpuFeatureStatus, summarizeGpuProbe,
  waitForGpuInfoUpdate,
} from '../src/gpu-probe.mjs'

test('only the explicit probe flag selects the diagnostic launch', () => {
  assert.equal(gpuProbeRequested([GPU_PROBE_FLAG]), true)
  assert.equal(gpuProbeRequested(['--desktop-smoke']), false)
  assert.equal(gpuProbeRequested([]), false)
  assert.equal(gpuProbeRequested(undefined), false)
  assert.equal(gpuProbeRequested({ includes: () => true }), false)
})

test('feature states are copied verbatim and driver text is dropped', () => {
  assert.deepEqual(sanitizeGpuFeatureStatus({
    gpu_compositing: 'enabled', webgl: 'enabled_on', webgl2: 'unavailable_software',
    vulkan: 'disabled_off', driver: 'ANGLE (NVIDIA, D3D11 renderer, injected detail)',
    'bad key': 'enabled', nested: { state: 'enabled' }, long: 'x'.repeat(80),
  }), { gpu_compositing: 'enabled', webgl: 'enabled_on', webgl2: 'unavailable_software', vulkan: 'disabled_off' })
  assert.deepEqual(sanitizeGpuFeatureStatus(null), {})
  assert.deepEqual(sanitizeGpuFeatureStatus(['enabled']), {})
  assert.deepEqual(sanitizeGpuFeatureStatus({ gpu_compositing: true }), {})
})

test('the verdict follows the composite, and a strict CPU launch is never reported as accelerated', () => {
  const features = sanitizeGpuFeatureStatus
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'enabled' })), 'active')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'enabled_on' })), 'active')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'enabled_force' })), 'active')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'enabled_readback' })), 'active')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'unavailable_software' })), 'software')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'disabled_software' })), 'software')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'disabled_off' })), 'unavailable')
  assert.equal(hardwareAcceleration(features({}), { cpuOnly: true }), 'disabled')
  assert.equal(hardwareAcceleration(features({ gpu_compositing: 'enabled' }), { cpuOnly: true }), 'disabled')
  assert.equal(hardwareAcceleration({}), 'unknown')
})

test('adapter facts are bounded numbers, never model or driver strings', () => {
  assert.deepEqual(sanitizeGpuDevices({
    machineModelName: 'PRIVATE-HOSTNAME', machineModelVersion: '1.0',
    gpuDevice: [
      { active: true, vendorId: 0x8086, deviceId: 0x46a6, driverVendor: 'Intel', driverVersion: '31.0' },
      { vendorId: -1, deviceId: 2 ** 40 }, { vendorId: '0x10de' }, null,
    ],
  }), [
    { active: true, vendorId: 0x8086, deviceId: 0x46a6 },
    { active: false, vendorId: 0, deviceId: 0 },
    { active: false, vendorId: 0, deviceId: 0 },
    { active: false, vendorId: 0, deviceId: 0 },
  ])
  assert.deepEqual(sanitizeGpuDevices(undefined), [])
  assert.equal(sanitizeGpuDevices({ gpuDevice: Array.from({ length: 9 }, () => ({})) }).length, 4)
})

test('reported switches are the host launch decisions, never inferred from argv', () => {
  assert.deepEqual(hostGpuSwitches({ cpuOnly: true, preference: 'discrete' }), ['disable-gpu', 'disable-software-rasterizer'])
  assert.deepEqual(hostGpuSwitches({ preference: 'discrete' }), ['force_high_performance_gpu'])
  assert.deepEqual(hostGpuSwitches({ preference: 'integrated' }), ['force_low_power_gpu'])
  assert.deepEqual(hostGpuSwitches({ preference: 'auto' }), [])
  assert.deepEqual(hostGpuSwitches({}), [])
  // Hyphenated names survive sanitizing; injected text does not.
  assert.deepEqual(summarizeGpuProbe({ switches: ['disable-gpu', '--inject=x', 'bad name', 3] }).switches,
    ['disable-gpu'])
})

test('the probe waits for the GPU info publication instead of reading the pre-collection default', async () => {
  const emitter = new EventEmitter()
  const pending = waitForGpuInfoUpdate(emitter, 1_000)
  emitter.emit('gpu-info-update')
  assert.equal(await pending, true)
  assert.equal(emitter.listenerCount('gpu-info-update'), 0)
  // A publication that never arrives is bounded and leaves no listener behind.
  const silent = new EventEmitter()
  assert.equal(await waitForGpuInfoUpdate(silent, 20), false)
  assert.equal(silent.listenerCount('gpu-info-update'), 0)
})

test('the report is content-free and bounded', () => {
  const report = summarizeGpuProbe({
    featureStatus: { gpu_compositing: 'enabled', webgl: 'enabled', webgl2: 'enabled', webgpu: 'enabled' },
    info: { machineModelName: 'PRIVATE-HOSTNAME', gpuDevice: [{ active: true, vendorId: 0x10de, deviceId: 0x2204 }] },
    platform: 'win32', cpuOnly: false, switches: ['force_low_power_gpu', '/private/path', 7],
  })
  assert.deepEqual(Object.keys(report), ['platform', 'cpuOnly', 'hardwareAcceleration', 'features', 'devices', 'switches'])
  assert.equal(report.hardwareAcceleration, 'active')
  assert.deepEqual(report.switches, ['force_low_power_gpu'])
  const text = JSON.stringify(report)
  assert.ok(!text.includes('PRIVATE-HOSTNAME') && !text.includes('Intel') && !text.includes('/private'))
  const [line, summary] = formatGpuProbe(report)
  assert.ok(line.startsWith(GPU_PROBE_PREFIX))
  assert.ok(Buffer.byteLength(line) <= MAX_GPU_PROBE_BYTES)
  assert.match(summary, /^DESKTOP_GPU active gpu_compositing=enabled webgl=enabled webgl2=enabled devices=1$/)
  assert.throws(() => formatGpuProbe({ features: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`state_${i}`, 'e'.repeat(40)])) }), /budget/)
})

test('the host launches the probe before the lock and never creates a window for it', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const gpuProbe = gpuProbeRequested\(process\.argv\)/)
  assert.ok(main.indexOf('if (gpuProbe) {') > 0, 'The probe branch must exist')
  assert.ok(main.indexOf('if (gpuProbe) {') < main.indexOf('app.requestSingleInstanceLock()'),
    'A diagnostic must not take the editor single-instance lock')
  assert.ok(main.indexOf('if (gpuProbe) {') < main.indexOf('async function runGpuProbe()'),
    'The branch precedes its implementation')
  assert.match(main, /app\.getGPUInfo\('complete'\)/)
  // Feature state is only read after Chromium publishes collected GPU info;
  // an earlier read reports the pre-collection default and would mislabel a
  // working GPU as software.
  assert.match(main, /const gpuInfoReady = gpuProbe \? waitForGpuInfoUpdate\(app, GPU_PROBE_TIMEOUT_MS\) : undefined/)
  assert.match(main, /app\.once\('gpu-info-update'/)
  assert.match(main, /featureStatus: updated \? app\.getGPUFeatureStatus\(\) : undefined/)
  // Render-check acceptance carries the same verdict instead of claiming
  // hardware acceleration for a software fallback — or software for an
  // unpublished status.
  assert.match(main, /const gpuFeatureStatus = gpuInfoPublished \? app\.getGPUFeatureStatus\(\) : null/)
  assert.match(main, /hardwareAcceleration: hardwareAcceleration\(sanitizeGpuFeatureStatus\(gpuFeatureStatus\), \{ cpuOnly \}\)/)
})