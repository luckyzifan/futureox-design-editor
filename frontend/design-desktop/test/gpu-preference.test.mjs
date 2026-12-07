import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  GPU_COLD_START_PROGRAMS, GPU_COLD_START_REFERENCE, GPU_PREFERENCES, GPU_SHADER_CACHE_FEATURES, GPU_SHADER_CACHE_LIMITS, MAX_GPU_COLD_START_FALLBACK_MS, gpuPreferenceSwitches,
  mergedChromiumFeatures, parseGpuColdStartFallbackMs, parseGpuColdStartPrograms, parseGpuColdStartReference, parseGpuPreference, parseGpuShaderCacheLimits,
  selectGpuColdStartFallbackMs, selectGpuColdStartPrograms, selectGpuColdStartReference, selectGpuPreference, selectGpuShaderCacheFeatures,
} from '../src/gpu-preference.mjs'

test('unconfigured and explicit auto keep the Chromium adapter choice on every platform', () => {
  assert.equal(parseGpuPreference(undefined), undefined)
  assert.equal(parseGpuPreference('auto'), undefined)
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.equal(selectGpuPreference(undefined, { platform }), undefined)
    assert.equal(selectGpuPreference('auto', { platform }), undefined)
  }
})

test('only an explicit host value selects an adapter', () => {
  assert.equal(selectGpuPreference('discrete', { platform: 'win32' }), 'discrete')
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

test('the CPU picture first applies to Windows until the host names a value', () => {
  assert.equal(parseGpuColdStartReference(undefined), 'auto')
  assert.equal(parseGpuColdStartReference('auto'), 'auto')
  assert.deepEqual([...GPU_COLD_START_REFERENCE], ['auto', 'on', 'off'])
  assert.equal(selectGpuColdStartReference(undefined, { platform: 'win32' }), true)
  assert.equal(selectGpuColdStartReference('auto', { platform: 'win32' }), true)
  for (const platform of ['darwin', 'linux']) {
    assert.equal(selectGpuColdStartReference(undefined, { platform }), false)
    assert.equal(selectGpuColdStartReference('auto', { platform }), false)
  }
  // An explicit value, including off, wins on every platform.
  assert.equal(selectGpuColdStartReference('off', { platform: 'win32' }), false)
  assert.equal(selectGpuColdStartReference('on', { platform: 'darwin' }), true)
  assert.equal(selectGpuColdStartReference('on'), true)
})

test('explicit invalid CPU-picture-first settings fail without coercion or silent fallback', () => {
  for (const value of ['', 'AUTO', 'On', 'OFF', ' on', 'off\n', 'true', 'false', '0', '1', 'yes', null, true, 0, {}, []])
    assert.throws(() => parseGpuColdStartReference(value), /CORE_GPU_COLD_START_REFERENCE/)
})

test('Windows cold-start program specialization/deferral stays off on macOS and Linux unless explicitly requested', () => {
  assert.equal(parseGpuColdStartPrograms(undefined), 'auto')
  assert.equal(parseGpuColdStartPrograms('auto'), 'auto')
  assert.deepEqual([...GPU_COLD_START_PROGRAMS], ['auto', 'on', 'off'])
  assert.equal(selectGpuColdStartPrograms(undefined, { platform: 'win32' }), true)
  assert.equal(selectGpuColdStartPrograms('auto', { platform: 'win32' }), true)
  for (const platform of ['darwin', 'linux']) {
    assert.equal(selectGpuColdStartPrograms(undefined, { platform }), false)
    assert.equal(selectGpuColdStartPrograms('auto', { platform }), false)
  }
  assert.equal(selectGpuColdStartPrograms('off', { platform: 'win32' }), false)
  assert.equal(selectGpuColdStartPrograms('on', { platform: 'darwin' }), true)
  for (const value of ['', 'AUTO', 'On', 'OFF', ' on', 'off\n', 'true', 'false', '0', '1', 'yes', null, true, 0, {}, []])
    assert.throws(() => parseGpuColdStartPrograms(value), /CORE_GPU_COLD_START_PROGRAMS/)
})

test('the larger program cache is enabled where it was measured until the host names a value', () => {
  assert.deepEqual([...GPU_SHADER_CACHE_FEATURES], ['AggressiveShaderCacheLimits'])
  assert.deepEqual([...GPU_SHADER_CACHE_LIMITS], ['auto', 'on', 'off'])
  assert.equal(parseGpuShaderCacheLimits(undefined), 'auto')
  assert.equal(parseGpuShaderCacheLimits('auto'), 'auto')
  assert.deepEqual(selectGpuShaderCacheFeatures(undefined, { platform: 'win32' }), ['AggressiveShaderCacheLimits'])
  assert.deepEqual(selectGpuShaderCacheFeatures('auto', { platform: 'win32' }), ['AggressiveShaderCacheLimits'])
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(selectGpuShaderCacheFeatures(undefined, { platform }), [])
    assert.deepEqual(selectGpuShaderCacheFeatures('auto', { platform }), [])
  }
  // An explicit value, including off, wins on every platform.
  assert.deepEqual(selectGpuShaderCacheFeatures('off', { platform: 'win32' }), [])
  assert.deepEqual(selectGpuShaderCacheFeatures('on', { platform: 'darwin' }), ['AggressiveShaderCacheLimits'])
  assert.deepEqual(selectGpuShaderCacheFeatures('on'), ['AggressiveShaderCacheLimits'])
})

test('explicit invalid program cache limits fail without coercion or silent fallback', () => {
  for (const value of ['', 'AUTO', 'On', 'OFF', ' off', 'off\n', 'true', 'false', '0', '1', 'yes', null, true, 0, {}, []])
    assert.throws(() => parseGpuShaderCacheLimits(value), /CORE_GPU_SHADER_CACHE_LIMITS/)
})

test('the added features join the ones already on the command line, each named once', () => {
  assert.equal(mergedChromiumFeatures(undefined, ['A']), 'A')
  assert.equal(mergedChromiumFeatures('', ['A']), 'A')
  assert.equal(mergedChromiumFeatures('X,Y', ['A']), 'X,Y,A')
  assert.equal(mergedChromiumFeatures(' X , Y ,,', ['Y', 'A', 'A']), 'X,Y,A')
  assert.equal(mergedChromiumFeatures('X', []), 'X')
})

test('GPU policy is selected before readiness and GPU steering stays out of the strict CPU branch', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const gpuPreference = selectGpuPreference\(process\.env\.CORE_GPU_PREFERENCE\)/)
  assert.match(main, /const gpuColdStartFallbackMs = selectGpuColdStartFallbackMs\(process\.env\.CORE_GPU_COLD_START_FALLBACK_MS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuColdStartFallbackMs = ') < main.indexOf('.whenReady()'), 'The launch budget must be known before the first window')
  assert.match(main, /if \(cpuOnly\) \{\s*app\.disableHardwareAcceleration\(\)\s*app\.commandLine\.appendSwitch\('disable-gpu'\)\s*app\.commandLine\.appendSwitch\('disable-software-rasterizer'\)\s*\} else \{\s*for \(const name of gpuPreferenceSwitches\(gpuPreference\)\) app\.commandLine\.appendSwitch\(name\)\s*if \(gpuShaderCacheFeatures\.length\)\s*app\.commandLine\.appendSwitch\('enable-features', mergedChromiumFeatures\(app\.commandLine\.getSwitchValue\('enable-features'\), gpuShaderCacheFeatures\)\)\s*\}/)
  assert.match(main, /const gpuShaderCacheFeatures = selectGpuShaderCacheFeatures\(process\.env\.CORE_GPU_SHADER_CACHE_LIMITS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuShaderCacheFeatures = ') < main.indexOf('.whenReady()'), 'The program cache size must be known before the first window')
  assert.ok(main.indexOf('gpuPreferenceSwitches(gpuPreference)') < main.indexOf('.whenReady()'), 'GPU steering must precede the first window')
  // A strict CPU launch has no GPU programs to compile and forwards no budget.
  assert.match(main, /\.\.\.\(gpuColdStartFallbackMs === undefined \|\| cpuOnly \? \[\] : \[`--core-gpu-cold-start-fallback-ms=\$\{gpuColdStartFallbackMs\}`\]\)/)
  assert.match(main, /const gpuColdStartReference = selectGpuColdStartReference\(process\.env\.CORE_GPU_COLD_START_REFERENCE, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuColdStartReference = ') < main.indexOf('.whenReady()'), 'The launch policy must be known before the first window')
  // A strict CPU launch displays its CPU picture anyway and forwards no flag.
  assert.match(main, /\.\.\.\(gpuColdStartReference && !cpuOnly \? \['--core-gpu-cold-start-reference'\] : \[\]\)/)
  assert.match(main, /const gpuColdStartPrograms = selectGpuColdStartPrograms\(process\.env\.CORE_GPU_COLD_START_PROGRAMS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuColdStartPrograms = ') < main.indexOf('.whenReady()'), 'The cold-start program policy must be known before the first window')
  assert.match(main, /\.\.\.\(gpuColdStartPrograms && !cpuOnly \? \['--core-gpu-cold-start-programs'\] : \[\]\)/)
})
