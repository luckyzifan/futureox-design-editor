import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  DEFAULT_NATIVE_RENDER_TIMEOUT_MS, GPU_COLD_START_PROGRAMS, GPU_COLD_START_REFERENCE, GPU_PREFERENCES,
  GPU_SHADER_CACHE_FEATURES, GPU_SHADER_CACHE_LIMITS, LINUX_GPU_PRECHECK, MAX_GPU_COLD_START_FALLBACK_MS, MAX_GPU_COLD_START_HOLD_MS,
  MAX_NATIVE_RENDER_TIMEOUT_MS, MIN_NATIVE_RENDER_TIMEOUT_MS, applyWindowsShaderCacheFeatures,
  detectLinuxHardwareGpu, gpuPreferenceSwitches, parseGpuColdStartFallbackMs, parseGpuColdStartHoldMs, parseGpuColdStartPrograms,
  parseGpuColdStartReference, parseGpuPreference, parseLinuxGpuPrecheck, parseNativeRenderTimeoutMs,
  selectGpuColdStartFallbackMs, selectGpuColdStartHoldMs, selectGpuColdStartPrograms, selectGpuColdStartReference, selectGpuPreference,
  selectLinuxNoHardwareGpuFallback, selectNativeRenderTimeoutMs,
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
  assert.deepEqual([...GPU_SHADER_CACHE_FEATURES], ['AggressiveShaderCacheLimits'])
  assert.deepEqual([...GPU_SHADER_CACHE_LIMITS], ['auto', 'on', 'off'])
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

test('Windows cold-start reference and program policies default on for Windows GPU launches and stay strictly off on non-Windows and cpuOnly', () => {
  assert.deepEqual([...GPU_COLD_START_REFERENCE], ['auto', 'on', 'off'])
  assert.deepEqual([...GPU_COLD_START_PROGRAMS], ['auto', 'on', 'off'])
  for (const parse of [parseGpuColdStartReference, parseGpuColdStartPrograms]) {
    assert.equal(parse(undefined), 'auto')
    assert.equal(parse('auto'), 'auto')
    assert.equal(parse('on'), 'on')
    assert.equal(parse('off'), 'off')
    for (const value of ['', 'AUTO', 'On', 'OFF', ' on', 'off\n', 'true', 'false', '0', '1', 'yes', null, true, 0, {}, []])
      assert.throws(() => parse(value), /must be auto, on or off/)
  }
  for (const select of [selectGpuColdStartReference, selectGpuColdStartPrograms]) {
    // Non-Windows platforms (macOS Metal, Linux Vulkan) and strict CPU launches
    // stay disabled for every valid setting. Malformed values fail validation on all hosts.
    for (const options of [{ platform: 'darwin' }, { platform: 'linux' }, { platform: 'win32', cpuOnly: true }]) {
      for (const value of ['1', 'misconfigured']) assert.throws(() => select(value, options), /must be auto, on or off/)
      for (const value of [undefined, 'auto', 'off', 'on']) {
        assert.equal(select(value, options), false)
      }
    }
    // Windows GPU launches enable both by default (`auto`/unset) and honor explicit `off` negative control.
    assert.equal(select(undefined, { platform: 'win32' }), true)
    assert.equal(select('auto', { platform: 'win32' }), true)
    assert.equal(select('on', { platform: 'win32' }), true)
    assert.equal(select('off', { platform: 'win32' }), false)
    assert.throws(() => select('1', { platform: 'win32' }), /must be auto, on or off/)
  }
})

test('GPU policy is selected before readiness and GPU steering stays out of the strict CPU branch', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const gpuPreference = selectGpuPreference\(process\.env\.CORE_GPU_PREFERENCE\)/)
  assert.match(main, /const gpuColdStartFallbackMs = selectGpuColdStartFallbackMs\(process\.env\.CORE_GPU_COLD_START_FALLBACK_MS, \{ platform: process\.platform \}\)/)
  assert.ok(main.indexOf('const gpuColdStartFallbackMs = ') < main.indexOf('.whenReady()'), 'The launch budget must be known before the first window')
  assert.match(main, /const gpuColdStartReference = selectGpuColdStartReference\(process\.env\.CORE_GPU_COLD_START_REFERENCE, \{ platform: process\.platform, cpuOnly \}\)/)
  assert.ok(main.indexOf('const gpuColdStartReference = ') < main.indexOf('.whenReady()'), 'The cold-start reference policy must be known before the first window')
  assert.match(main, /const gpuColdStartPrograms = selectGpuColdStartPrograms\(process\.env\.CORE_GPU_COLD_START_PROGRAMS, \{ platform: process\.platform, cpuOnly \}\)/)
  assert.ok(main.indexOf('const gpuColdStartPrograms = ') < main.indexOf('.whenReady()'), 'The cold-start program policy must be known before the first window')
  assert.match(main, /if \(cpuOnly\) \{\s*app\.disableHardwareAcceleration\(\)\s*app\.commandLine\.appendSwitch\('disable-gpu'\)\s*app\.commandLine\.appendSwitch\('disable-software-rasterizer'\)\s*\} else \{\s*for \(const name of gpuPreferenceSwitches\(gpuPreference\)\) app\.commandLine\.appendSwitch\(name\)\s*\}/)
  assert.ok(main.indexOf('gpuPreferenceSwitches(gpuPreference)') < main.indexOf('.whenReady()'), 'GPU steering must precede the first window')
  assert.match(main, /applyWindowsShaderCacheFeatures\(app\.commandLine, process\.env\.CORE_GPU_SHADER_CACHE_LIMITS, \{ platform: process\.platform, cpuOnly \}\)/)
  assert.ok(main.indexOf('applyWindowsShaderCacheFeatures(app.commandLine') < main.indexOf('.whenReady()'), 'The shader cache setting must precede the first window')
  // A strict CPU launch has no GPU programs to compile and forwards no cold-start launch flags.
  assert.match(main, /\.\.\.\(gpuColdStartFallbackMs === undefined \|\| cpuOnly \? \[\] : \[`--core-gpu-cold-start-fallback-ms=\$\{gpuColdStartFallbackMs\}`\]\)/)
  assert.match(main, /\.\.\.\(gpuColdStartReference && !cpuOnly \? \['--core-gpu-cold-start-reference'\] : \[\]\)/)
  assert.match(main, /\.\.\.\(gpuColdStartPrograms && !cpuOnly \? \['--core-gpu-cold-start-programs'\] : \[\]\)/)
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
    assert.throws(() => selectNativeRenderTimeoutMs('invalid', { platform }), /CORE_NATIVE_RENDER_TIMEOUT_MS/)
    for (const value of [undefined, 'auto', '300000']) {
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
  assert.match(main, /registerNativeRender\(ipcMain, \{\s*transferBudget,\s*resourcesRoot: [^\n]*\n\s*cpuOnly,\s*\n\s*timeoutMs: nativeRenderTimeoutMs,/)
})

test('Linux hardware GPU precheck fast-routes headless no-GPU Electron hosts to CPU without stalling on SwiftShader', () => {
  assert.deepEqual([...LINUX_GPU_PRECHECK], ['auto', 'on', 'off'])
  assert.equal(parseLinuxGpuPrecheck(undefined), 'auto')
  assert.equal(parseLinuxGpuPrecheck('auto'), 'auto')
  assert.equal(parseLinuxGpuPrecheck('on'), 'on')
  assert.equal(parseLinuxGpuPrecheck('off'), 'off')
  assert.throws(() => parseLinuxGpuPrecheck('1'), /CORE_LINUX_GPU_PRECHECK/)

  assert.equal(detectLinuxHardwareGpu({
    readdirSync: () => ['renderD128', 'card0'],
    existsSync: () => false,
  }), true)
  assert.equal(detectLinuxHardwareGpu({
    readdirSync: () => { throw new Error('ENOENT') },
    existsSync: candidate => candidate === '/dev/dxg',
  }), true)
  assert.equal(detectLinuxHardwareGpu({
    readdirSync: () => { throw new Error('ENOENT') },
    existsSync: () => false,
  }), false)

  // Real Electron on Linux with no GPU nodes falls back immediately.
  assert.equal(selectLinuxNoHardwareGpuFallback(undefined, {
    platform: 'linux',
    electronVersion: '35.0.0',
    detectGpu: () => false,
  }), true)
  // Real Electron on Linux with DRI / WSLg / NVIDIA nodes keeps hardware GPU enabled.
  assert.equal(selectLinuxNoHardwareGpuFallback(undefined, {
    platform: 'linux',
    electronVersion: '35.0.0',
    detectGpu: () => true,
  }), false)
  // Explicit CORE_GPU_PREFERENCE or non-Linux platforms or CORE_LINUX_GPU_PRECHECK=off never force CPU fallback.
  assert.equal(selectLinuxNoHardwareGpuFallback(undefined, {
    platform: 'linux',
    electronVersion: '35.0.0',
    gpuPreference: 'discrete',
    detectGpu: () => false,
  }), false)
  assert.equal(selectLinuxNoHardwareGpuFallback('off', {
    platform: 'linux',
    electronVersion: '35.0.0',
    detectGpu: () => false,
  }), false)
  assert.equal(selectLinuxNoHardwareGpuFallback('on', {
    platform: 'darwin',
    electronVersion: '35.0.0',
    detectGpu: () => false,
  }), false)
})

test('Windows shader retention never overrides a configured experiment or changes existing feature flags twice', () => {
  const options = { platform: 'win32', cpuOnly: false }
  for (const source of ['enable-features', 'disable-features']) {
    for (const suffix of ['', '<Trial', ':level/2']) {
      const original = `Other, AggressiveShaderCacheLimits${suffix}`
      const commandLine = {
        getSwitchValue: name => name === source ? original : 'Unrelated',
        appendSwitch: () => assert.fail('An explicit browser feature policy must not be overwritten'),
      }
      for (const setting of [undefined, 'auto', 'off', 'on'])
        applyWindowsShaderCacheFeatures(commandLine, setting, options)
    }
  }
  const switches = new Map([['enable-features', 'First<Trial,Second:level/2']])
  let writes = 0
  const commandLine = {
    getSwitchValue: name => switches.get(name) ?? '',
    appendSwitch(name, value) { writes++; switches.set(name, value) },
  }
  for (const setting of [undefined, 'auto', 'off', 'on', 'on'])
    applyWindowsShaderCacheFeatures(commandLine, setting, options)
  assert.equal(writes, 1)
  assert.equal(switches.get('enable-features'), 'First<Trial,Second:level/2,AggressiveShaderCacheLimits')
})

test('the cold-start build hold applies to Windows, stays an integer within its bounds and honors an explicit off', () => {
  assert.equal(selectGpuColdStartHoldMs(undefined, { platform: 'win32', reference: true }), 120000)
  assert.equal(selectGpuColdStartHoldMs(undefined, { platform: 'win32', reference: false }), undefined)
  for (const platform of ['darwin', 'linux']) assert.equal(selectGpuColdStartHoldMs(undefined, { platform }), undefined)
  assert.equal(selectGpuColdStartHoldMs('auto', { platform: 'win32', reference: true }), 120000)
  assert.equal(selectGpuColdStartHoldMs('auto', { platform: 'darwin' }), undefined)
  assert.equal(selectGpuColdStartHoldMs('off', { platform: 'win32', reference: true }), undefined)
  assert.equal(selectGpuColdStartHoldMs('30000', { platform: 'darwin' }), 30000)
  assert.equal(MAX_GPU_COLD_START_HOLD_MS, 180000)
  assert.equal(parseGpuColdStartHoldMs('1000'), 1000)
  assert.equal(parseGpuColdStartHoldMs('180000'), 180000)
})

test('explicit invalid cold-start build holds fail without coercion or silent clamping', () => {
  for (const value of ['', 'OFF', ' off', 'off\n', '030000', '+30000', '-30000', '30000.0', '30000.5', '0x10000', '999', '0', '180001', '9007199254740992', 'NaN', 'Infinity', null, 30000, {}, []])
    assert.throws(() => parseGpuColdStartHoldMs(value), /CORE_GPU_COLD_START_HOLD_MS/)
})

test('the host selects the cold-start build hold before readiness and forwards it only next to a launch budget', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const gpuColdStartHoldMs = selectGpuColdStartHoldMs\(process\.env\.CORE_GPU_COLD_START_HOLD_MS, \{ platform: process\.platform, reference: gpuColdStartReference \}\)/)
  assert.ok(main.indexOf('const gpuColdStartHoldMs = ') < main.indexOf('.whenReady()'), 'The launch hold must be known before the first window')
  // The hold extends a launch budget, so a strict CPU launch or a host without
  // a budget never forwards it.
  assert.match(main, /\.\.\.\(gpuColdStartHoldMs === undefined \|\| gpuColdStartFallbackMs === undefined \|\| cpuOnly \? \[\] : \[`--core-gpu-cold-start-hold-ms=\$\{gpuColdStartHoldMs\}`\]\),/)
})

test('invalid preferences cannot be converted into Chromium switches', () => {
  for (const value of ['toString', 'bogus', null]) assert.throws(() => gpuPreferenceSwitches(value), TypeError)
})
