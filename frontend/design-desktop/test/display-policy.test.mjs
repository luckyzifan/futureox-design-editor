import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { displayCapabilityArguments, displayFrequencyArgument, displayProbeArguments, parseDisplayDither, parseHdrDisplay, parseImageAtlas, parseImageMips, selectDisplayDither, selectDisplayFrequencyHz, selectHdrDisplay, selectImageAtlas, selectImageMips, selectWindowDisplay, watchWindowDisplayFrequency } from '../src/display-policy.mjs'
import { displayProbeCapability, displayProbeReport, probeHostDisplay } from '../src/display-probe.mjs'

test('HDR display launches stay off unless the host explicitly opts in', () => {
  assert.equal(parseHdrDisplay(undefined), false)
  assert.equal(parseHdrDisplay('auto'), false)
  assert.equal(parseHdrDisplay('0'), false)
  assert.equal(parseHdrDisplay('1'), true)
  assert.equal(selectHdrDisplay(), false)
  assert.equal(selectHdrDisplay({ env: undefined }), false)
  assert.equal(selectHdrDisplay({ env: 'auto' }), false)
})

test('an explicit launch switch wins over the environment', () => {
  assert.equal(selectHdrDisplay({ flag: true, env: undefined }), true)
  assert.equal(selectHdrDisplay({ flag: true, env: '0' }), true)
  assert.equal(selectHdrDisplay({ flag: false, env: '1' }), true)
  // Only a real boolean switch counts.
  assert.equal(selectHdrDisplay({ flag: '1', env: undefined }), false)
})

test('unknown HDR launch values fail closed instead of enabling or ignoring', () => {
  for (const value of ['', 'on', 'true', 'yes', ' 1', '1\n', 1, true, {}, []])
    assert.throws(() => parseHdrDisplay(value), /CORE_HDR_DISPLAY.*0.*1.*auto/)
  assert.throws(() => selectHdrDisplay({ flag: true, env: 'nope' }), /CORE_HDR_DISPLAY/)
})

test('display dither launches stay off unless the host explicitly opts in', () => {
  assert.equal(parseDisplayDither(undefined), false)
  assert.equal(parseDisplayDither('auto'), false)
  assert.equal(parseDisplayDither('0'), false)
  assert.equal(parseDisplayDither('1'), true)
  assert.equal(selectDisplayDither(), false)
  assert.equal(selectDisplayDither({ env: undefined }), false)
  assert.equal(selectDisplayDither({ env: 'auto' }), false)
  assert.equal(selectDisplayDither({ flag: true, env: undefined }), true)
  assert.equal(selectDisplayDither({ flag: true, env: '0' }), true)
  assert.equal(selectDisplayDither({ flag: false, env: '1' }), true)
  assert.equal(selectDisplayDither({ flag: '1', env: undefined }), false)
  // Unknown values fail closed instead of enabling or silently ignoring.
  for (const value of ['', 'on', 'true', 'yes', ' 1', '1\n', 1, true, {}, []])
    assert.throws(() => parseDisplayDither(value), /CORE_DISPLAY_DITHER.*0.*1.*auto/)
  assert.throws(() => selectDisplayDither({ flag: true, env: 'nope' }), /CORE_DISPLAY_DITHER/)
})

test('image mips and atlas launch bits resolve flag/env and reject unknown values', () => {
  for (const [parse, select, env] of [
    [parseImageMips, selectImageMips, 'CORE_IMAGE_MIPS'],
    [parseImageAtlas, selectImageAtlas, 'CORE_IMAGE_ATLAS'],
  ]) {
    assert.equal(select(), false)
    assert.equal(select({ env: undefined }), false)
    assert.equal(select({ env: 'auto' }), false)
    assert.equal(select({ env: '0' }), false)
    assert.equal(select({ env: '1' }), true)
    assert.equal(select({ flag: true, env: undefined }), true)
    assert.equal(select({ flag: true, env: '0' }), true)
    assert.equal(select({ flag: '1', env: undefined }), false)
    assert.equal(parse('1'), true)
    assert.equal(parse('0'), false)
    for (const value of ['', 'on', 'true', 'yes', ' 1', '1\n', 1, true, {}, []])
      assert.throws(() => parse(value), new RegExp(`${env}.*0.*1.*auto`), String(value))
    assert.throws(() => select({ flag: true, env: 'nope' }), new RegExp(env))
  }
})

test('main forwards the dither bit only when the host launch policy selects it', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const displayDither = !cpuOnly && selectDisplayDither\(\{\s*flag: process\.argv\.includes\('--desktop-display-dither'\),\s*env: process\.env\.CORE_DISPLAY_DITHER,\s*\}\)/)
  assert.ok(main.indexOf('const displayDither = ') < main.indexOf('.whenReady()'), 'The dither bit must be fixed before the first window')
  assert.match(main, /\.\.\.\(displayDither \? \['--desktop-display-dither'\] : \[\]\)/)
  assert.match(main, /const imageMips = !cpuOnly && selectImageMips\(\{ flag: process\.argv\.includes\('--desktop-image-mips'\), env: process\.env\.CORE_IMAGE_MIPS \}\)/)
  assert.match(main, /const imageAtlas = !cpuOnly && selectImageAtlas\(\{ flag: process\.argv\.includes\('--desktop-image-atlas'\), env: process\.env\.CORE_IMAGE_ATLAS \}\)/)
  assert.match(main, /\.\.\.\(imageMips \? \['--desktop-image-mips'\] : \[\]\)/)
  assert.match(main, /\.\.\.\(imageAtlas \? \['--desktop-image-atlas'\] : \[\]\)/)
})

test('only recognized display capability fields are forwarded to the renderer preload', () => {
  assert.deepEqual(displayCapabilityArguments(undefined), [])
  assert.deepEqual(displayCapabilityArguments({}), [])
  assert.deepEqual(displayCapabilityArguments({ colorSpace: 'rec2020', depthPerComponent: 0, colorDepth: 30.5 }), [])
  assert.deepEqual(
    displayCapabilityArguments({ colorSpace: 'display-p3', depthPerComponent: 10, colorDepth: 30 }),
    [
      '--desktop-display-color-space=display-p3',
      '--desktop-display-depth-per-component=10',
      '--desktop-display-color-depth=30',
    ],
  )
  assert.deepEqual(displayCapabilityArguments({ colorSpace: 'srgb' }), ['--desktop-display-color-space=srgb'])
})

test('window display selection uses only valid matching bounds and falls back safely', () => {
  const primary = { id: 1, displayFrequency: 60 }
  const secondary = { id: 2, displayFrequency: 120, colorSpace: 'display-p3' }
  const seen = []
  const screen = {
    getDisplayMatching(bounds) {
      seen.push(bounds)
      return bounds.x >= 1728 ? secondary : primary
    },
  }
  const bounds = { x: 1800, y: 0, width: 1280, height: 800 }
  assert.equal(selectWindowDisplay(screen, bounds, primary), secondary)
  assert.deepEqual(seen, [bounds])
  // Malformed or empty rectangles never reach the host lookup.
  seen.length = 0
  for (const invalid of [
    undefined, null, {}, { x: 0, y: 0, width: 0, height: 800 }, { x: 0, y: 0, width: 800, height: -1 },
    { x: NaN, y: 0, width: 800, height: 600 }, { x: 0, y: Infinity, width: 800, height: 600 },
    { x: 0, y: 0, width: '800', height: 600 }, [],
  ]) {
    assert.equal(selectWindowDisplay(screen, invalid, primary), primary, JSON.stringify(invalid))
  }
  assert.deepEqual(seen, [])
  // Missing, throwing or malformed host results degrade to the caller fallback.
  assert.equal(selectWindowDisplay(undefined, bounds, primary), primary)
  assert.equal(selectWindowDisplay({}, bounds, primary), primary)
  assert.equal(selectWindowDisplay({ getDisplayMatching: () => { throw new Error('unavailable') } }, bounds, primary), primary)
  assert.equal(selectWindowDisplay({ getDisplayMatching: () => null }, bounds, primary), primary)
  assert.equal(selectWindowDisplay({ getDisplayMatching: () => 'display' }, bounds, primary), primary)
  assert.equal(selectWindowDisplay({ getDisplayMatching: () => secondary }, bounds), secondary)
  assert.equal(selectWindowDisplay(screen, { x: 0, y: 0, width: 0, height: 0 }), undefined)
})

test('only an in-range reported refresh rate reaches the renderer preload', () => {
  assert.equal(selectDisplayFrequencyHz(undefined), undefined)
  assert.equal(selectDisplayFrequencyHz({}), undefined)
  // Electron reports 0 when a display has no refresh-rate information.
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 0 }), undefined)
  for (const invalid of [0.9999, 1000.0001, 1001, -60, NaN, Infinity, -Infinity, '120', null, undefined, {}, []])
    assert.equal(selectDisplayFrequencyHz({ displayFrequency: invalid }), undefined, String(invalid))
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 1 }), 1)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 60 }), 60)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 120 }), 120)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 1000 }), 1000)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 120.00000762939453 }), 120)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 119.9991 }), 120)
  // Bounded fractional rates are accepted and normalized to at most 3 decimals.
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 59.94 }), 59.94)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 119.88 }), 119.88)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 23.976 }), 23.976)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 60.5 }), 60.5)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 119.998 }), 119.998)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 119.88000000000001 }), 119.88)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 999.9999 }), 1000)
})

test('the display frequency launch argument is forwarded only for trusted values', () => {
  assert.deepEqual(displayFrequencyArgument(undefined), [])
  assert.deepEqual(displayFrequencyArgument({}), [])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 0 }), [])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 144 }), ['--desktop-display-frequency=144'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 120 }), ['--desktop-display-frequency=120'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 120.00000762939453 }), ['--desktop-display-frequency=120'])
  // Fractional values use plain decimal text with at most 3 decimal places.
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 59.94 }), ['--desktop-display-frequency=59.94'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 119.88 }), ['--desktop-display-frequency=119.88'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 119.88000000000001 }), ['--desktop-display-frequency=119.88'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 23.976 }), ['--desktop-display-frequency=23.976'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 60.5 }), ['--desktop-display-frequency=60.5'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 1000.0001 }), [])
  for (const hz of [59.94, 119.88, 23.976, 60.5, 1.002])
    assert.match(displayFrequencyArgument({ displayFrequency: hz })[0], /^--desktop-display-frequency=[0-9]+(?:\.[0-9]{1,3})?$/, String(hz))
})

test('main forwards the HDR bit and display capability before the first window', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const hdrDisplay = !cpuOnly && selectHdrDisplay\(\{\s*flag: process\.argv\.includes\('--desktop-hdr-display'\),\s*env: process\.env\.CORE_HDR_DISPLAY,\s*\}\)/)
  assert.ok(main.indexOf('const hdrDisplay = ') < main.indexOf('.whenReady()'), 'The HDR bit must be fixed before the first window')
  assert.match(main, /\.\.\.\(hdrDisplay \? \['--desktop-hdr-display'\] : \[\]\)/)
  assert.match(main, /const windowDisplay = selectWindowDisplay\(screen, placement\.bounds, screen\.getPrimaryDisplay\(\)\)/)
  assert.match(main, /\.\.\.displayCapabilityArguments\(windowDisplay\)/)
  assert.match(main, /\.\.\.displayProbeArguments\(displayProbe\)/)
  assert.ok(main.indexOf('const displayProbe = ') < main.indexOf('async function createWindow()'),
    'The display probe must be fixed before the first window')
})

test('main forwards the launch display frequency and refresh-rate-derived budget inputs before the first window', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /\.\.\.displayFrequencyArgument\(windowDisplay\)/)
  assert.match(main, /const tileFrameBudgetMs = selectTileFrameBudgetMs\(process\.env\.CORE_TILE_FRAME_BUDGET_MS\)/)
  assert.ok(main.indexOf('const tileFrameBudgetMs = ') < main.indexOf('.whenReady()'), 'The tile frame budget must be fixed before the first window')
  assert.match(main, /\.\.\.\(tileFrameBudgetMs === undefined \? \[\] : \[`--core-tile-frame-budget-ms=\$\{tileFrameBudgetMs\}`\]\)/)
  // Cross-display moves, display topology/metric changes and wake re-report the frequency.
  assert.match(main, /watchWindowDisplayFrequency\(ownedWindow, screen, powerMonitor, windowDisplay, \{ onWake: getPowerHost\(\).refresh \}\)/)
  const policy = await readFile(new URL('../src/display-policy.mjs', import.meta.url), 'utf8')
  assert.match(policy, /const bounds = window\.getBounds\?\.\(\)/)
  assert.match(policy, /selectWindowDisplay\(screen, bounds\)/)
  assert.match(policy, /'maximize', 'unmaximize', 'restore', 'focus'/)
  assert.match(policy, /for \(const event of topology\) screen\.on\(event, publish\)/)
  assert.match(policy, /const topology = \['display-added', 'display-removed', 'display-metrics-changed'\]/)
  assert.match(policy, /powerMonitor\.on\('resume', wake\)/)
  assert.match(policy, /contents\.send\('design-desktop:display-frequency', hz\)/)
  assert.match(policy, /contents\.removeListener\('did-finish-load', reload\)/)
  assert.match(main, /refresh\.detach\(\)/)
})

test('the probe capability is forwarded as canonical, bounded arguments only', () => {
  assert.deepEqual(displayProbeArguments(undefined), [])
  assert.deepEqual(displayProbeArguments({}), [])
  const digest = 'a'.repeat(64)
  assert.deepEqual(
    displayProbeArguments({
      hdrSupported: true,
      hdrEnabled: false,
      bitsPerChannel: 10,
      sdrWhiteNits: 203,
      iccSha256: digest,
    }),
    [
      '--desktop-display-hdr-supported=1',
      '--desktop-display-hdr-enabled=0',
      '--desktop-display-bits-per-channel=10',
      '--desktop-display-sdr-white-nits=203',
      `--desktop-display-icc-sha256=${digest}`,
    ],
  )
  // Out-of-range and mis-typed values are dropped instead of clamped.
  assert.deepEqual(displayProbeArguments({ hdrSupported: '1', hdrEnabled: 0 }), [])
  assert.deepEqual(displayProbeArguments({ bitsPerChannel: 0 }), [])
  assert.deepEqual(displayProbeArguments({ bitsPerChannel: 65 }), [])
  assert.deepEqual(displayProbeArguments({ sdrWhiteNits: 0 }), [])
  assert.deepEqual(displayProbeArguments({ sdrWhiteNits: 100001 }), [])
  assert.deepEqual(displayProbeArguments({ iccSha256: 'A'.repeat(64) }), [])
  assert.deepEqual(displayProbeArguments({ iccSha256: 'a'.repeat(63) }), [])
})

const validProbeReport = {
  schema: 1,
  platform: 'windows',
  supported: true,
  hdrSupported: true,
  hdrEnabled: false,
  bitsPerChannel: 10,
  sdrWhiteNits: 203,
  iccSha256: 'b'.repeat(64),
  iccBytes: 4336,
  diagnostics: [],
}

test('probe output keeps only known, bounded, content-free fields', () => {
  assert.deepEqual(displayProbeReport(validProbeReport), {
    hdrSupported: true,
    hdrEnabled: false,
    bitsPerChannel: 10,
    sdrWhiteNits: 203,
    iccSha256: 'b'.repeat(64),
  })
  assert.equal(Object.isFrozen(displayProbeReport(validProbeReport)), true)
  // Unsupported platforms and unknown schemas are a completed, empty statement.
  assert.equal(displayProbeReport({ schema: 1, platform: 'linux', supported: false }), undefined)
  assert.equal(displayProbeReport({ ...validProbeReport, schema: 2 }), undefined)
  assert.equal(displayProbeReport({ ...validProbeReport, supported: 'yes' }), undefined)
  assert.equal(displayProbeReport(null), undefined)
  assert.equal(displayProbeReport([]), undefined)
  // A report with no recognized field is empty, not a fabricated capability.
  assert.equal(displayProbeReport({ schema: 1, supported: true, platform: 'windows' }), undefined)
  // Unknown, contradictory, or out-of-range fields fail closed (#7864).
  assert.equal(displayProbeReport({ ...validProbeReport, monitorPath: '\\\\?\\DISPLAY#ABC', extra: 1 }), undefined)
  assert.equal(
    displayProbeReport({ schema: 1, supported: true, bitsPerChannel: 65, sdrWhiteNits: 0, hdrEnabled: true }),
    undefined,
  )
  assert.equal(
    displayProbeReport({ schema: 1, supported: true, hdrSupported: false, hdrEnabled: true }),
    undefined,
  )
})

test('probe stdout parsing enforces the single-line JSON and byte bounds', () => {
  assert.deepEqual(displayProbeCapability(JSON.stringify(validProbeReport)), {
    hdrSupported: true,
    hdrEnabled: false,
    bitsPerChannel: 10,
    sdrWhiteNits: 203,
    iccSha256: 'b'.repeat(64),
  })
  assert.equal(displayProbeCapability(''), undefined)
  assert.equal(displayProbeCapability('not json'), undefined)
  assert.equal(displayProbeCapability(`${JSON.stringify(validProbeReport)}\n{}`), undefined)
  assert.equal(displayProbeCapability('x'.repeat(64 * 1024 + 1)), undefined)
  assert.equal(displayProbeCapability(undefined), undefined)
})

test('the probe never spawns on macOS/Linux and fails closed on every error', () => {
  let spawns = 0
  const never = () => {
    spawns++
    return { status: 0, stdout: JSON.stringify(validProbeReport) }
  }
  assert.equal(probeHostDisplay({ platform: 'darwin', resourcesRoot: '/nonexistent', spawn: never }), undefined)
  assert.equal(probeHostDisplay({ platform: 'linux', resourcesRoot: '/nonexistent', spawn: never }), undefined)
  assert.equal(spawns, 0)
  assert.equal(probeHostDisplay({ platform: 'win32', cache: false, spawn: never }), undefined, 'no binary or root')
  // A successful run is parsed; every failure mode is unsupported.
  const ok = (platform = 'win32') => ({
    platform,
    binary: 'probe.exe',
    cache: false,
    spawn: () => ({ status: 0, stdout: `${JSON.stringify(validProbeReport)}\n` }),
  })
  assert.deepEqual(probeHostDisplay(ok()).hdrEnabled, false)
  assert.equal(probeHostDisplay({ ...ok(), spawn: () => ({ status: 1, stdout: JSON.stringify(validProbeReport) }) }), undefined)
  assert.equal(probeHostDisplay({ ...ok(), spawn: () => ({ error: new Error('missing'), status: null }) }), undefined)
  assert.equal(probeHostDisplay({ ...ok(), spawn: () => { throw new Error('boom') } }), undefined)
  assert.equal(probeHostDisplay({ ...ok(), spawn: () => ({ status: 0, stdout: '{"schema":2}' }) }), undefined)
})

test('Windows rechecks a temporarily missing display once and cancels stale checks', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = [], power = new EventEmitter()
  const webContents = Object.assign(new EventEmitter(), { send: (_, hz) => sent.push(hz) })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents,
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }) })
  let hz, matches = 0
  const screen = Object.assign(new EventEmitter(), { getDisplayMatching() {
    matches++
    return { displayFrequency: hz }
  } })
  const launch = { displayFrequency: 240 }
  const onWake = t.mock.fn()
  const { detach } = watchWindowDisplayFrequency(window, screen, power, launch, { platform: 'win32', onWake })
  power.emit('resume')
  power.emit('resume')
  hz = 240
  t.mock.timers.tick(2000)
  assert.deepEqual(sent, [undefined, 240])
  hz = 120
  power.emit('unlock-screen')
  assert.deepEqual(sent, [undefined, 240, 120])
  assert.equal(onWake.mock.callCount(), 3)
  hz = undefined
  power.emit('resume')
  hz = 144
  screen.emit('display-metrics-changed')
  const stable = matches
  t.mock.timers.tick(2000)
  assert.equal(matches, stable)
  hz = undefined
  power.emit('resume')
  t.mock.timers.tick(2000)
  assert.equal(matches, stable + 2)
  t.mock.timers.tick(10000)
  assert.equal(matches, stable + 2, 'no polling while disconnected')
  hz = 240
  power.emit('unlock-screen')
  hz = undefined
  power.emit('resume')
  detach()
  const end = matches
  t.mock.timers.tick(2000)
  assert.equal(matches, end)
  assert.equal(power.listenerCount('unlock-screen'), 0)
  const other = watchWindowDisplayFrequency(window, screen, power, launch, { platform: 'darwin', onWake: () => assert.fail() })
  power.emit('resume')
  t.mock.timers.tick(2000)
  assert.equal(matches, end + 1)
  other.detach()
})

test('coalesces identical bounds only, rematching after wake, reload and failed probes', () => {
  const bounds = { x: 0, y: 0, width: 1280, height: 820 }
  const sent = []
  const webContents = Object.assign(new EventEmitter(), { send: (_, hz) => sent.push(hz) })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, getBounds: () => bounds, webContents })
  const power = new EventEmitter()
  let matches = 0, hz = 120
  const screen = Object.assign(new EventEmitter(), { getDisplayMatching() {
    matches++
    if (hz === null) throw Error('temporary display failure')
    return { displayFrequency: hz }
  } })
  const { detach } = watchWindowDisplayFrequency(window, screen, power)
  webContents.emit('did-finish-load')
  for (let i = 0; i < 100; i++) { window.emit('move'); window.emit('resize') }
  assert.equal(matches, 1)
  bounds.x++
  window.emit('move')
  assert.equal(matches, 2)
  hz = 144
  screen.emit('display-metrics-changed')
  hz = null
  power.emit('resume')
  hz = 60
  window.emit('resize')
  webContents.emit('did-finish-load')
  assert.deepEqual(sent, [120, 144, undefined, 60, 60])
  detach()
  assert.equal(window.listenerCount('move'), 0)
  assert.equal(window.listenerCount('resize'), 0)
})

test('no unknown initial refresh is published and closed windows relinquish display listeners', () => {
  const webContents = Object.assign(new EventEmitter(), { send: () => assert.fail('no display available') })
  const win = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false })
  const screen = new EventEmitter(), power = new EventEmitter()
  const { detach } = watchWindowDisplayFrequency(win, screen, power)
  webContents.emit('did-finish-load')
  win.emit('closed')
  assert.equal(screen.listenerCount('display-metrics-changed'), 0)
  assert.equal(power.listenerCount('resume'), 0)
  assert.equal(webContents.listenerCount('did-finish-load'), 0)
  detach()
})
