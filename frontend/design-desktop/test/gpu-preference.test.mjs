import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  GPU_PREFERENCES, MAX_GPU_COLD_START_FALLBACK_MS, gpuPreferenceSwitches, parseGpuColdStartFallbackMs,
  parseGpuPreference, selectGpuColdStartFallbackMs, selectGpuPreference,
} from '../src/gpu-preference.mjs'

test('automatic Windows startup asks for high performance and other platforms keep Chromium selection', () => {
  assert.equal(parseGpuPreference(undefined), undefined)
  assert.equal(parseGpuPreference('auto'), undefined)
  assert.equal(selectGpuPreference(undefined, { platform: 'win32' }), 'discrete')
  assert.equal(selectGpuPreference('auto', { platform: 'win32' }), 'discrete')
  for (const platform of ['darwin', 'linux']) {
    assert.equal(selectGpuPreference(undefined, { platform }), undefined)
    assert.equal(selectGpuPreference('auto', { platform }), undefined)
  }
})

test('an explicit host setting overrides the automatic preference', () => {
  assert.equal(selectGpuPreference('discrete', { platform: 'win32' }), 'discrete')
  assert.equal(selectGpuPreference('integrated', { platform: 'win32' }), 'integrated')
  assert.equal(selectGpuPreference('integrated', { platform: 'darwin' }), 'integrated')
  assert.equal(selectGpuPreference('discrete'), 'discrete')
})

test('explicit invalid preferences fail without coercion or silent fallback', () => {
  for (const value of ['', 'AUTO', 'Discrete', ' discrete', 'discrete\n', 'high', 'high-performance', 'low-power', 'none', '0', '1', null, 1, true, {}, []])
    assert.throws(() => parseGpuPreference(value), /CORE_GPU_PREFERENCE.*auto.*integrated.*discrete/)
})

test('only the named preference reaches the Chromium command line', () => {
  assert.deepEqual(GPU_PREFERENCES, ['auto', 'integrated', 'discrete'])
  assert.deepEqual(gpuPreferenceSwitches('discrete'), ['force_high_performance_gpu'])
  assert.deepEqual(gpuPreferenceSwitches('integrated'), ['force_low_power_gpu'])
  assert.deepEqual(gpuPreferenceSwitches('auto'), [])
  assert.deepEqual(gpuPreferenceSwitches(undefined), [])
})

test('the cold-start budget applies to Windows and stays an integer below the silence bound', () => {
  assert.equal(selectGpuColdStartFallbackMs(undefined, { platform: 'win32' }), 8000)
  for (const platform of ['darwin', 'linux']) assert.equal(selectGpuColdStartFallbackMs(undefined, { platform }), undefined)
  assert.equal(selectGpuColdStartFallbackMs('auto', { platform: 'win32' }), 8000)
  assert.equal(selectGpuColdStartFallbackMs('auto', { platform: 'darwin' }), undefined)
  assert.equal(selectGpuColdStartFallbackMs('off', { platform: 'win32' }), undefined)
  assert.equal(selectGpuColdStartFallbackMs('2500', { platform: 'darwin' }), 2500)
  assert.equal(MAX_GPU_COLD_START_FALLBACK_MS, 29000)
  assert.equal(parseGpuColdStartFallbackMs('1000'), 1000)
  assert.equal(parseGpuColdStartFallbackMs('29000'), 29000)
})

test('explicit invalid cold-start budgets fail without coercion or silent clamping', () => {
  for (const value of ['', 'OFF', ' off', 'off\n', '02500', '+2500', '-2500', '2500.0', '2500.5', '0x1000', '999', '0', '29001', '9007199254740992', 'NaN', 'Infinity', null, 2500, {}, []])
    assert.throws(() => parseGpuColdStartFallbackMs(value), /CORE_GPU_COLD_START_FALLBACK_MS/)
})

test('GPU policy is selected before readiness and GPU steering stays out of the strict CPU branch', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const gpuPreference = selectGpuPreference\(process\.env\.CORE_GPU_PREFERENCE, \{ platform: process\.platform \}\)/)
  assert.match(main, /const gpuColdStartFallbackMs = selectGpuColdStartFallbackMs\(process\.env\.CORE_GPU_COLD_START_FALLBACK_MS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuColdStartFallbackMs = ') < main.indexOf('.whenReady()'), 'The launch budget must be known before the first window')
  assert.match(main, /if \(cpuOnly\) \{\s*app\.disableHardwareAcceleration\(\)\s*app\.commandLine\.appendSwitch\('disable-gpu'\)\s*app\.commandLine\.appendSwitch\('disable-software-rasterizer'\)\s*\} else \{\s*for \(const name of gpuPreferenceSwitches\(gpuPreference\)\) app\.commandLine\.appendSwitch\(name\)\s*\}/)
  assert.ok(main.indexOf('gpuPreferenceSwitches(gpuPreference)') < main.indexOf('.whenReady()'), 'GPU steering must precede the first window')
  // A strict CPU launch has no GPU programs to compile and forwards no budget.
  assert.match(main, /\.\.\.\(gpuColdStartFallbackMs === undefined \|\| cpuOnly \? \[\] : \[`--core-gpu-cold-start-fallback-ms=\$\{gpuColdStartFallbackMs\}`\]\)/)
})
