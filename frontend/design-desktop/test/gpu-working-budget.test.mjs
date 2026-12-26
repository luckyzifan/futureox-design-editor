import test from 'node:test'
import assert from 'node:assert/strict'
import { MIN_GPU_WORKING_BUDGET_MIB, MAX_GPU_WORKING_BUDGET_MIB, maxGpuWorkingBudgetMiB, parseGpuWorkingBudgetMiB, selectGpuWorkingBudgetMiB } from '../src/gpu-working-budget.mjs'

test('unconfigured and explicit auto retain the existing admission default', () => {
  assert.equal(parseGpuWorkingBudgetMiB(undefined), undefined)
  assert.equal(parseGpuWorkingBudgetMiB('auto'), undefined)
})

test('launch budget accepts inclusive bounds and intermediate whole MiB values', () => {
  assert.equal(MIN_GPU_WORKING_BUDGET_MIB, 256)
  assert.equal(MAX_GPU_WORKING_BUDGET_MIB, 4096)
  for (const value of ['256', '512', '1024', '3072', '4096'])
    assert.equal(parseGpuWorkingBudgetMiB(value), Number(value))
})

test('explicit invalid launch budgets fail without coercion or silent clamping', () => {
  for (const value of ['', ' ', ' auto', 'AUTO', '256 ', '256\n', '4096\r\n', '0256', '+256', '-256', '256.0', '256.5', '0x100', '1e3', '255', '0', '4097', '9007199254740992', 'NaN', 'Infinity', null, 4096, {}, []])
    assert.throws(() => parseGpuWorkingBudgetMiB(value), /CORE_GPU_WORKING_BUDGET_MIB.*256.*4096/)
})

test('automatic desktop budget checks Apple unified memory and startup availability', () => {
  const GiB = 1024 ** 3
  const ample = { platform: 'darwin', arch: 'arm64', total: 16 * GiB, available: 4 * GiB }
  assert.equal(selectGpuWorkingBudgetMiB(undefined, ample), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('auto', ample), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('1024', ample), 1024)
  for (const memory of [
    { ...ample, available: 4 * GiB - 1 },
    { ...ample, constrained: 3 * GiB },
    { ...ample, total: 8 * GiB },
    { ...ample, available: undefined },
    { ...ample, platform: 'freebsd' },
    { ...ample, arch: 'x64' },
  ]) assert.equal(selectGpuWorkingBudgetMiB('auto', memory), undefined)
})

test('Windows launch budgets follow physical viewport demand within the host memory envelope', () => {
  const GiB = 1024 ** 3
  const host = { platform: 'win32', arch: 'x64', total: 32 * GiB, available: 12 * GiB,
    viewport: { width: 1920, height: 1080 }, scaleFactor: 1 }
  assert.equal(selectGpuWorkingBudgetMiB('auto', host), 512)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, scaleFactor: 2 }), 768)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, scaleFactor: 4 }), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, scaleFactor: 4, constrained: 4 * GiB }), 1024)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch: 'arm64', available: 2 * GiB }), 256)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, scaleFactor: Infinity }), 512)
  assert.equal(selectGpuWorkingBudgetMiB('256', { ...host, scaleFactor: 4 }), 256)
})

test('Linux launch budgets follow physical viewport demand within the host memory envelope', () => {
  const GiB = 1024 ** 3
  const host = { platform: 'linux', arch: 'x64', total: 32 * GiB, available: 12 * GiB,
    viewport: { width: 1920, height: 1080 }, scaleFactor: 1 }
  for (const arch of ['x64', 'arm64']) {
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch }), 512)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch, scaleFactor: 2 }), 768)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch, scaleFactor: 4 }), 2048)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch, scaleFactor: 4, constrained: 4 * GiB }), 1024)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch, constrained: 3 * GiB, scaleFactor: 4 }), 256)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch, available: 2 * GiB }), 256)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch, total: 8 * GiB }), 256)
    assert.equal(selectGpuWorkingBudgetMiB('256', { ...host, arch, scaleFactor: 4 }), 256)
    assert.equal(selectGpuWorkingBudgetMiB('1536', { ...host, arch, scaleFactor: 4 }), 1536)
    assert.throws(() => selectGpuWorkingBudgetMiB('unlimited', { ...host, arch }), TypeError)
  }
  for (const geometry of [
    { viewport: { width: 0, height: 1080 }, scaleFactor: 1 },
    { viewport: { width: 1920, height: 1.5 }, scaleFactor: 1 },
    { viewport: { width: 1920, height: 1080 }, scaleFactor: undefined },
    { viewport: { width: 1920, height: 1080 }, scaleFactor: 0 },
    { viewport: { width: 1920, height: 1080 }, scaleFactor: -1 },
    { viewport: { width: 1920, height: 1080 }, scaleFactor: Infinity },
    { viewport: { width: 1920, height: 1080 }, scaleFactor: NaN },
  ]) assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, ...geometry }), 512)
  for (const memory of [
    { ...host, available: undefined },
    { ...host, total: undefined },
    { ...host, arch: 'ia32' },
    { ...host, arch: 'riscv64' },
    { ...host, platform: 'freebsd' },
  ]) assert.equal(selectGpuWorkingBudgetMiB('auto', memory), undefined)
})

test('opted-in battery power state halves automatic GPU working budgets while AC, unknown, non-adaptive and explicit caps stay unchanged (#2218)', () => {
  const GiB = 1024 ** 3
  const mac = { platform: 'darwin', arch: 'arm64', total: 16 * GiB, available: 4 * GiB }
  const win = { platform: 'win32', arch: 'x64', total: 32 * GiB, available: 12 * GiB,
    viewport: { width: 1920, height: 1080 }, scaleFactor: 2 }
  const linux = { ...win, platform: 'linux', arch: 'arm64' }
  const batteryAdaptive = { state: 'battery', adaptive: true }
  const batteryDisabled = { state: 'battery', adaptive: false }
  const acAdaptive = { state: 'ac', adaptive: true }
  const unknownAdaptive = { state: 'unknown', adaptive: true }

  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...mac, powerSnapshot: batteryAdaptive }), 1024)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...mac, powerSnapshot: batteryDisabled }), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...mac, powerSnapshot: acAdaptive }), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...mac, powerSnapshot: unknownAdaptive }), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('1536', { ...mac, powerSnapshot: batteryAdaptive }), 1536)

  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...win, powerSnapshot: batteryAdaptive }), 256)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...win, scaleFactor: 4, powerSnapshot: batteryAdaptive }), 1024)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...win, scaleFactor: 1, powerSnapshot: batteryAdaptive }), 256)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...win, powerSnapshot: batteryDisabled }), 768)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...win, powerSnapshot: acAdaptive }), 768)
  assert.equal(selectGpuWorkingBudgetMiB('768', { ...win, powerSnapshot: batteryAdaptive }), 768)

  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...linux, powerSnapshot: batteryAdaptive }), 256)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...linux, scaleFactor: 4, powerSnapshot: batteryAdaptive }), 1024)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...linux, powerSnapshot: batteryDisabled }), 768)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...linux, powerSnapshot: acAdaptive }), 768)
  assert.equal(selectGpuWorkingBudgetMiB('768', { ...linux, powerSnapshot: batteryAdaptive }), 768)
})

test('Linux auto derives launch MiB from physical pixels, cgroup limits, host memory and power', () => {
  const GiB = 1024 ** 3
  const host = { platform: 'linux', total: 32 * GiB, available: 12 * GiB,
    viewport: { width: 1920, height: 1080 }, scaleFactor: 1 }
  for (const arch of ['x64', 'arm64']) {
    const current = { ...host, arch }
    assert.equal(selectGpuWorkingBudgetMiB(undefined, current), 512)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, scaleFactor: 2 }), 768)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, scaleFactor: 4 }), 2048)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, constrained: 2 * GiB }), 256)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, available: GiB }), 256)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, scaleFactor: 4,
      powerSnapshot: { state: 'battery', adaptive: true } }), 1024)
    assert.equal(selectGpuWorkingBudgetMiB('1536', current), 1536)
    assert.throws(() => selectGpuWorkingBudgetMiB('1536', { ...current, constrained: GiB }), /CORE_GPU_WORKING_BUDGET_MIB/)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, viewport: undefined }), undefined)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...current, scaleFactor: NaN }), 512)
  }
  assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, arch: 'unsupported' }), undefined)
})

test('Windows launch, override and battery caps stay inside the native surface limit', () => {
  const GiB = 1024 ** 3
  const big = { platform: 'win32', total: 128 * GiB, available: 64 * GiB,
    viewport: { width: 7680, height: 4320 }, scaleFactor: 2 }
  assert.equal(maxGpuWorkingBudgetMiB(big), 4096)
  assert.equal(maxGpuWorkingBudgetMiB({ ...big, available: 2 * GiB }), 1024)
  for (const arch of ['x64', 'arm64']) {
    const host = { ...big, arch }
    for (const value of [256, 4096]) assert.equal(selectGpuWorkingBudgetMiB(String(value), host), value)
    for (const value of ['255', '4097', '8192']) {
      assert.throws(() => selectGpuWorkingBudgetMiB(value, host), /CORE_GPU_WORKING_BUDGET_MIB.*4096/)
    }
    assert.equal(selectGpuWorkingBudgetMiB('auto', host), 4096)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, powerSnapshot: { state: 'battery', adaptive: true } }), 2048)
    assert.equal(selectGpuWorkingBudgetMiB('auto', { ...host, constrained: 4 * GiB }), 1024)
  }
})

test('large Linux workstation memory widens the explicit and automatic GPU budget ceiling', () => {
  const GiB = 1024 ** 3
  const big = { platform: 'linux', arch: 'x64', total: 128 * GiB, available: 64 * GiB,
    viewport: { width: 1920, height: 1080 }, scaleFactor: 4 }
  assert.equal(selectGpuWorkingBudgetMiB('8192', big), 8192)
  assert.equal(selectGpuWorkingBudgetMiB('auto', big), 3072)
})

test('configured working sets cannot exceed the host cgroup ceiling', () => {
  const gib = 1024 ** 3
  const memory = { platform: 'linux', total: 64 * gib, available: 32 * gib, constrained: gib }
  assert.throws(() => selectGpuWorkingBudgetMiB('4096', memory), /CORE_GPU_WORKING_BUDGET_MIB/)
  assert.equal(maxGpuWorkingBudgetMiB(memory), 256)
  assert.equal(selectGpuWorkingBudgetMiB('256', memory), 256)
  assert.equal(selectGpuWorkingBudgetMiB('4096', { ...memory, constrained: 0 }), 4096)
})
