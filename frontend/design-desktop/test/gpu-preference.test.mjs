import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  DEFAULT_NATIVE_RENDER_TIMEOUT_MS, GPU_PREFERENCES, MAX_GPU_COLD_START_FALLBACK_MS, MAX_NATIVE_RENDER_TIMEOUT_MS,
  MIN_NATIVE_RENDER_TIMEOUT_MS, applyWindowsShaderCacheFeatures, gpuPreferenceSwitches, parseGpuColdStartFallbackMs, parseGpuPreference,
  parseNativeRenderTimeoutMs, selectGpuColdStartFallbackMs, selectGpuColdStartPrograms, selectGpuColdStartReference,
  selectGpuPreference, selectNativeRenderTimeoutMs,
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

test('the larger program cache is opt-in for Windows GPU launches', () => {
  const commandLine = {
    getSwitchValue() { assert.fail('Inactive configurations must leave Chromium switches untouched') },
    appendSwitch() { assert.fail('Inactive configurations must leave Chromium switches untouched') },
  }
  for (const platform of ['darwin', 'linux']) {
    applyWindowsShaderCacheFeatures(commandLine, 'on', { platform, cpuOnly: false })
  }
  applyWindowsShaderCacheFeatures(commandLine, 'on', { platform: 'win32', cpuOnly: true })
  for (const value of [undefined, 'auto', 'off']) {
    applyWindowsShaderCacheFeatures(commandLine, value, { platform: 'win32', cpuOnly: false })
  }
  assert.throws(
    () => applyWindowsShaderCacheFeatures(commandLine, 'true', { platform: 'win32', cpuOnly: false }),
    /CORE_GPU_SHADER_CACHE_LIMITS/,
  )
})

test('an opted-in Windows launch retains existing features and respects explicit disabling', () => {
  const options = { platform: 'win32', cpuOnly: false }
  const switches = new Map([['enable-features', 'First<Trial,Second:level/2']])
  const commandLine = {
    getSwitchValue: name => switches.get(name) ?? '',
    appendSwitch: (name, value) => switches.set(name, value),
  }
  applyWindowsShaderCacheFeatures(commandLine, 'on', options)
  applyWindowsShaderCacheFeatures(commandLine, 'on', options)
  assert.equal(switches.get('enable-features'), 'First<Trial,Second:level/2,AggressiveShaderCacheLimits')
  switches.set('enable-features', 'First<Trial')
  switches.set('disable-features', 'Other,AggressiveShaderCacheLimits')
  applyWindowsShaderCacheFeatures(commandLine, 'on', options)
  assert.equal(switches.get('enable-features'), 'First<Trial')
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

test('Windows cold-start experiments ignore stale values on other platforms and strict CPU launches', () => {
  for (const select of [selectGpuColdStartReference, selectGpuColdStartPrograms]) {
    for (const options of [{ platform: 'darwin' }, { platform: 'linux' }, { platform: 'win32', cpuOnly: true }]) {
      for (const value of [undefined, 'auto', 'off', 'on', '1', 'misconfigured']) {
        assert.equal(select(value, options), false)
      }
    }
    for (const value of [undefined, 'auto', 'off']) assert.equal(select(value, { platform: 'win32' }), false)
    assert.equal(select('on', { platform: 'win32' }), true)
    assert.throws(() => select('1', { platform: 'win32' }), /must be auto, on or off/)
  }
})

test('GPU policy is selected before readiness and GPU steering stays out of the strict CPU branch', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const gpuPreference = selectGpuPreference\(process\.env\.CORE_GPU_PREFERENCE\)/)
  assert.match(main, /const gpuColdStartFallbackMs = selectGpuColdStartFallbackMs\(process\.env\.CORE_GPU_COLD_START_FALLBACK_MS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuColdStartFallbackMs = ') < main.indexOf('.whenReady()'), 'The launch budget must be known before the first window')
  assert.match(main, /if \(cpuOnly\) \{\s*app\.disableHardwareAcceleration\(\)\s*app\.commandLine\.appendSwitch\('disable-gpu'\)\s*app\.commandLine\.appendSwitch\('disable-software-rasterizer'\)\s*\} else \{\s*for \(const name of gpuPreferenceSwitches\(gpuPreference\)\) app\.commandLine\.appendSwitch\(name\)\s*\}/)
  assert.ok(main.indexOf('gpuPreferenceSwitches(gpuPreference)') < main.indexOf('.whenReady()'), 'GPU steering must precede the first window')
  assert.match(main, /applyWindowsShaderCacheFeatures\(app\.commandLine, process\.env\.CORE_GPU_SHADER_CACHE_LIMITS, \{ platform: process\.platform, cpuOnly \}\)/)
  assert.ok(main.indexOf('applyWindowsShaderCacheFeatures(app.commandLine') < main.indexOf('.whenReady()'), 'The shader cache setting must precede the first window')
  // A strict CPU launch has no GPU programs to compile and forwards no budget.
  assert.match(main, /\.\.\.\(gpuColdStartFallbackMs === undefined \|\| cpuOnly \? \[\] : \[`--core-gpu-cold-start-fallback-ms=\$\{gpuColdStartFallbackMs\}`\]\)/)
})

test('main forwards the same host adapter choice to the renderer for requestAdapter', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  // The renderer's canvas requestAdapter preference follows the one host
  // adapter choice; an unnamed host (auto) forwards nothing so Chromium's own
  // adapter selection applies there too, and a strict CPU launch never
  // requests an adapter.
  assert.match(main, /\.\.\.\(gpuPreference === undefined \|\| cpuOnly \? \[\] : \[`--core-gpu-adapter-preference=\$\{gpuPreference\}`\]\)/)
  assert.ok(
    main.indexOf('const gpuPreference = selectGpuPreference(process.env.CORE_GPU_PREFERENCE)') <
    main.indexOf('--core-gpu-adapter-preference='),
    'The adapter preference must derive from the launch-time host choice',
  )
})

test('Windows defaults to four minutes and the other platforms retain two minutes', () => {
  assert.equal(DEFAULT_NATIVE_RENDER_TIMEOUT_MS, 120_000)
  assert.equal(MIN_NATIVE_RENDER_TIMEOUT_MS, 10_000)
  assert.equal(MAX_NATIVE_RENDER_TIMEOUT_MS, 600_000)
  const windows = { platform: 'win32' }
  assert.equal(selectNativeRenderTimeoutMs(undefined, windows), 240_000)
  assert.equal(selectNativeRenderTimeoutMs('auto', windows), 240_000)
  assert.equal(selectNativeRenderTimeoutMs('300000', windows), 300_000)
  for (const platform of ['darwin', 'linux']) {
    for (const value of [undefined, 'auto', '300000', 'invalid']) {
      assert.equal(selectNativeRenderTimeoutMs(value, { platform }), 120_000)
    }
  }
  assert.equal(parseNativeRenderTimeoutMs('10000'), 10_000)
  assert.equal(parseNativeRenderTimeoutMs('600000'), 600_000)
})

test('explicit invalid native render bounds fail closed instead of falling back', () => {
  for (const value of ['', ' 300000', '300000\n', '0300000', '+300000', '-300000', '300000.0', '0x493e0',
    '9999', '600001', '9007199254740992', 'NaN', 'Infinity', '1e6', null, 300_000, {}, []])
    assert.throws(() => parseNativeRenderTimeoutMs(value), /CORE_NATIVE_RENDER_TIMEOUT_MS/)
  assert.throws(() => selectNativeRenderTimeoutMs('700000', { platform: 'win32' }), /CORE_NATIVE_RENDER_TIMEOUT_MS/)
})

test('main forwards the configured native render bound to every bridge request', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const nativeRenderTimeoutMs = selectNativeRenderTimeoutMs\(process\.env\.CORE_NATIVE_RENDER_TIMEOUT_MS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const nativeRenderTimeoutMs = ') < main.indexOf('.whenReady()'), 'The bound is fixed before the first window')
  assert.match(main, /registerNativeRender\(ipcMain, \{\s*resourcesRoot: [^\n]*\n\s*cpuOnly,\s*\n\s*timeoutMs: nativeRenderTimeoutMs,/)
})
