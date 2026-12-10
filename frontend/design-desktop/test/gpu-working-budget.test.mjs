import test from 'node:test'
import assert from 'node:assert/strict'
import { MIN_GPU_WORKING_BUDGET_MIB, MAX_GPU_WORKING_BUDGET_MIB, UNLIMITED_GPU_WORKING_BUDGET_MIB, parseGpuWorkingBudgetMiB, selectGpuWorkingBudgetMiB } from '../src/gpu-working-budget.mjs'

test('unconfigured and explicit auto leave GPU working budget uncapped by default', () => {
  assert.equal(parseGpuWorkingBudgetMiB(undefined), undefined)
  assert.equal(parseGpuWorkingBudgetMiB('auto'), undefined)
  assert.equal(parseGpuWorkingBudgetMiB('unlimited'), UNLIMITED_GPU_WORKING_BUDGET_MIB)
  assert.equal(parseGpuWorkingBudgetMiB('0'), UNLIMITED_GPU_WORKING_BUDGET_MIB)
})

test('launch budget accepts >= 256 MiB with no artificial 4096 MiB ceiling', () => {
  assert.equal(MIN_GPU_WORKING_BUDGET_MIB, 256)
  assert.equal(UNLIMITED_GPU_WORKING_BUDGET_MIB, 0)
  assert.ok(MAX_GPU_WORKING_BUDGET_MIB > 4096)
  for (const value of ['256', '512', '1024', '3072', '4096', '8192', '16384', '65536'])
    assert.equal(parseGpuWorkingBudgetMiB(value), Number(value))
})

test('explicit invalid launch budgets fail closed without coercion or silent clamping', () => {
  for (const value of ['', ' ', ' auto', 'AUTO', 'UNLIMITED', '256 ', '256\n', '4096\r\n', '0256', '+256', '-256', '256.0', '256.5', '0x100', '1e3', '255', '9007199254740992', 'NaN', 'Infinity', null, 4096, {}, []])
    assert.throws(() => parseGpuWorkingBudgetMiB(value), /CORE_GPU_WORKING_BUDGET_MIB.*256/)
})

test('automatic desktop budget does not apply artificial 512/2048 MiB platform clamps', () => {
  const GiB = 1024 ** 3
  const macAmple = { platform: 'darwin', arch: 'arm64', total: 16 * GiB, available: 4 * GiB }
  const winAmple = { platform: 'win32', arch: 'x64', total: 16 * GiB, available: 6 * GiB }
  assert.equal(selectGpuWorkingBudgetMiB(undefined, macAmple), undefined)
  assert.equal(selectGpuWorkingBudgetMiB('auto', macAmple), undefined)
  assert.equal(selectGpuWorkingBudgetMiB('auto', winAmple), undefined)
  assert.equal(selectGpuWorkingBudgetMiB('unlimited', winAmple), 0)
  assert.equal(selectGpuWorkingBudgetMiB('16384', macAmple), 16384)
  assert.equal(selectGpuWorkingBudgetMiB('1024', macAmple), 1024)
})
