import test from 'node:test'
import assert from 'node:assert/strict'
import { MIN_GPU_WORKING_BUDGET_MIB, MAX_GPU_WORKING_BUDGET_MIB, parseGpuWorkingBudgetMiB, selectGpuWorkingBudgetMiB } from '../src/gpu-working-budget.mjs'

test('unconfigured and explicit auto retain the existing admission default', () => {
  assert.equal(parseGpuWorkingBudgetMiB(undefined), undefined)
  assert.equal(parseGpuWorkingBudgetMiB('auto'), undefined)
})

test('launch budget accepts inclusive bounds and intermediate whole MiB values', () => {
  assert.equal(MIN_GPU_WORKING_BUDGET_MIB, 256)
  assert.equal(MAX_GPU_WORKING_BUDGET_MIB, 16384)
  for (const value of ['256', '512', '1024', '3072', '4096', '8192', '16384'])
    assert.equal(parseGpuWorkingBudgetMiB(value), Number(value))
})

test('explicit invalid launch budgets fail without coercion or silent clamping', () => {
  for (const value of ['', ' ', ' auto', 'AUTO', '256 ', '256\n', '4096\r\n', '0256', '+256', '-256', '256.0', '256.5', '0x100', '1e3', '255', '0', '16385', '9007199254740992', 'NaN', 'Infinity', null, 4096, {}, []])
    assert.throws(() => parseGpuWorkingBudgetMiB(value), /CORE_GPU_WORKING_BUDGET_MIB.*256.*16384/)
})

test('automatic desktop budget scales with host memory across platforms while remaining strictly bounded', () => {
  const GiB = 1024 ** 3
  const ample16 = { platform: 'darwin', arch: 'arm64', total: 16 * GiB, available: 4 * GiB }
  assert.equal(selectGpuWorkingBudgetMiB(undefined, ample16), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('auto', ample16), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('1024', ample16), 1024)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'darwin', arch: 'arm64', total: 32 * GiB, available: 8 * GiB }), 4096)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'darwin', arch: 'arm64', total: 64 * GiB, available: 16 * GiB }), 8192)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'win32', arch: 'x64', total: 16 * GiB, available: 6 * GiB }), 1024)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'win32', arch: 'x64', total: 32 * GiB, available: 10 * GiB }), 2048)
  assert.equal(selectGpuWorkingBudgetMiB('auto', { platform: 'linux', arch: 'x64', total: 16 * GiB, available: 4 * GiB }), 1024)
  for (const memory of [
    { ...ample16, available: 4 * GiB - 1 },
    { ...ample16, constrained: 3 * GiB },
    { ...ample16, total: 8 * GiB },
    { ...ample16, available: undefined },
    { ...ample16, platform: 'freebsd' },
    { ...ample16, arch: 'ia32' },
  ]) assert.equal(selectGpuWorkingBudgetMiB('auto', memory), undefined)
})
