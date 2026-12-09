import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MIN_GPU_WORKING_BUDGET_MIB, MAX_GPU_WORKING_BUDGET_MIB,
  MIN_GPU_DISPLAY_BUDGET_MIB, MAX_GPU_DISPLAY_BUDGET_MIB,
  automaticGpuWorkingBudgetMiB, parseGpuWorkingBudgetMiB,
  selectGpuDisplayBudgetMiB, selectGpuWorkingBudgetMiB,
} from '../src/gpu-working-budget.mjs'

const GiB = 1024 ** 3
const windowsHost = (totalGiB, availableGiB, width, height, scaleFactor) => ({
  platform: 'win32', arch: 'x64', total: totalGiB * GiB, available: availableGiB * GiB,
  display: { size: { width, height }, scaleFactor },
})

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
    { ...ample, platform: 'linux' },
    { ...ample, arch: 'x64' },
  ]) assert.equal(selectGpuWorkingBudgetMiB('auto', memory), undefined)
})

test('Windows derives conservative working tiers from host memory and physical display pixels', () => {
  // Host memory classes, 1080p class displays.
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(4, 2, 1920, 1080, 1)), 512)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(8, 8, 1920, 1080, 1)), 768)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(16, 8, 1920, 1080, 1)), 1024)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(32, 16, 1920, 1080, 1)), 1536)
  // DPR is applied to the reported DIP size: 1920x1080 at 2x is a 4K surface.
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(16, 8, 1920, 1080, 2)), 1536)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(32, 16, 1920, 1080, 2)), 2048)
  // 5K surfaces raise the display tier, capped by the host-memory class.
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(32, 16, 5120, 2880, 1)), 2048)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(16, 8, 5120, 2880, 1)), 1536)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(8, 8, 5120, 2880, 1)), 1024)
  // Shared/constrained memory caps the admission even on large displays.
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(32, 3, 1920, 1080, 2)), 768)
  assert.equal(automaticGpuWorkingBudgetMiB(windowsHost(32, 1, 1920, 1080, 2)), 512)
  assert.equal(automaticGpuWorkingBudgetMiB({ ...windowsHost(16, 8, 1920, 1080, 2), constrained: 3 * GiB }), 768)
})

test('Windows automatic budget stays fail-closed when host probes are missing or malformed', () => {
  const host = windowsHost(16, 8, 1920, 1080, 1)
  for (const display of [
    undefined,
    {},
    { size: { width: 1920 } },
    { size: { width: 1920, height: 1080 } },
    { size: { width: 1920.5, height: 1080 }, scaleFactor: 1 },
    { size: { width: 0, height: 1080 }, scaleFactor: 1 },
    { size: { width: 1920, height: 1080 }, scaleFactor: 0 },
    { size: { width: 1920, height: 1080 }, scaleFactor: 9 },
    { size: { width: 1920, height: 1080 }, scaleFactor: NaN },
    { size: { width: 1920, height: 1080 }, scaleFactor: '2' },
    { size: { width: 200000, height: 1080 }, scaleFactor: 1 },
  ]) assert.equal(automaticGpuWorkingBudgetMiB({ ...host, display }), undefined, JSON.stringify(display))
  for (const memory of [
    { total: undefined, available: 8 * GiB },
    { total: 16 * GiB, available: undefined },
    { total: NaN, available: 8 * GiB },
    { total: 16 * GiB, available: -1 },
    { total: 0, available: 0 },
  ]) assert.equal(automaticGpuWorkingBudgetMiB({ ...host, ...memory }), undefined, JSON.stringify(memory))
  // Non-Windows platforms keep their previous behavior: no automatic Windows tier.
  for (const platform of ['linux', 'freebsd', undefined])
    assert.equal(automaticGpuWorkingBudgetMiB({ ...host, platform }), undefined)
  assert.equal(selectGpuWorkingBudgetMiB('auto', windowsHost(16, 8, 1920, 1080, 2)), 1536)
})

test('an explicit launch override wins on every platform without probing', () => {
  for (const value of ['256', '1024', '4096'])
    assert.equal(selectGpuWorkingBudgetMiB(value, windowsHost(16, 8, 1920, 1080, 2)), Number(value))
  assert.equal(selectGpuWorkingBudgetMiB(undefined, windowsHost(16, 8, 1920, 1080, 2)), 1536)
})

test('the display-texture ledger derives from the working admission on Windows only', () => {
  assert.equal(MIN_GPU_DISPLAY_BUDGET_MIB, 256)
  assert.equal(MAX_GPU_DISPLAY_BUDGET_MIB, 2048)
  const win = { platform: 'win32' }
  for (const [working, display] of [[256, 256], [512, 256], [768, 384], [1024, 512], [1536, 768], [2048, 1024], [4096, 2048]])
    assert.equal(selectGpuDisplayBudgetMiB(working, win), display)
  for (const platform of ['darwin', 'linux', 'freebsd', undefined])
    assert.equal(selectGpuDisplayBudgetMiB(2048, { platform }), undefined)
  for (const working of [undefined, 0, -256, 1024.5, NaN, Infinity, '1024', null, true])
    assert.equal(selectGpuDisplayBudgetMiB(working, win), undefined)
})
