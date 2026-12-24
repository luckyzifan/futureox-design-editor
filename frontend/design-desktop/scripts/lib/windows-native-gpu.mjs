import assert from 'node:assert/strict'

export const backends = [
  { label: 'cpu', api: 'cpu' },
  { label: 'fxc', api: 'dx12', compiler: 'fxc' },
  { label: 'vulkan', api: 'vulkan' },
  { label: 'dxc', api: 'dx12', compiler: 'dynamic-dxc' },
]

export function nativeEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(CORE_|FUTUREOX_|DESIGN_GPU_|WGPU_|RUST_LOG$|VK_ICD_|VK_DRIVER_|VK_LAYER_)/i.test(key)))
}

export function verifyProcess(stats, seconds, mib) {
  assert.equal(stats.status, 'ok', `Native renderer failed (${stats.status})`)
  assert.ok(Number.isSafeInteger(stats.elapsedMs) && stats.elapsedMs > 0 && stats.elapsedMs <= seconds * 1000,
    'First frame exceeded wall-clock limit or was not measured')
  assert.ok(Number.isSafeInteger(stats.peakBytes) && stats.peakBytes > 0 && stats.peakBytes <= mib * 1024 ** 2,
    'Peak working set exceeded limit or was not measured')
}

export function verifyFrame(target, stats, report, frame, reference, { width, height }) {
  assert.equal(report.tileCache?.enabled, false)
  assert.equal(report.tileCache?.fallbacks, 0)
  assert.equal(frame.rgba.length, width * height * 4)
  assert.ok(frame.png.length > 8 && frame.png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
  if (target.api === 'cpu') {
    assert.equal(report.cpu, true)
    assert.equal(report.backend, null)
    return
  }
  assert.equal(report.cpu, false, 'Unexpected CPU fallback')
  assert.equal(report.backend?.backend, target.api === 'vulkan' ? 'Vulkan' : 'Dx12')
  assert.ok(['DiscreteGpu', 'IntegratedGpu'].includes(report.backend.device_type), 'Physical GPU required')
  if (target.compiler) assert.equal(report.backend.shader_compiler, target.compiler)
  if (target.label === 'dxc') assert.equal(stats.dxcLoaded, true, 'SDK DXC was not observed in the renderer')
  assert.equal(report.frame?.width, width)
  assert.equal(report.frame.height, height)
  assert.ok(report.frame.draw_calls > 0 && report.frame.submissions > 0)
  assert.ok(frame.rgba.equals(reference.rgba), 'RGBA differs from CPU')
  assert.ok(frame.png.equals(reference.png), 'PNG differs from CPU')
}
