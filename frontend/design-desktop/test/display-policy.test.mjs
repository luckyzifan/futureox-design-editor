import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { displayCapabilityArguments, displayFrequencyArgument, parseDisplayDither, parseHdrDisplay, selectDisplayDither, selectDisplayFrequencyHz, selectHdrDisplay } from '../src/display-policy.mjs'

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

test('main forwards the dither bit only when the host launch policy selects it', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const displayDither = !cpuOnly && selectDisplayDither\(\{\s*flag: process\.argv\.includes\('--desktop-display-dither'\),\s*env: process\.env\.CORE_DISPLAY_DITHER,\s*\}\)/)
  assert.ok(main.indexOf('const displayDither = ') < main.indexOf('.whenReady()'), 'The dither bit must be fixed before the first window')
  assert.match(main, /\.\.\.\(displayDither \? \['--desktop-display-dither'\] : \[\]\)/)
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

test('only an in-range reported refresh rate reaches the renderer preload', () => {
  assert.equal(selectDisplayFrequencyHz(undefined), undefined)
  assert.equal(selectDisplayFrequencyHz({}), undefined)
  // Electron reports 0 when a display has no refresh-rate information.
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 0 }), undefined)
  for (const invalid of [60.5, 1001, -60, '120', null])
    assert.equal(selectDisplayFrequencyHz({ displayFrequency: invalid }), undefined, String(invalid))
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 60 }), 60)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 120 }), 120)
  assert.equal(selectDisplayFrequencyHz({ displayFrequency: 1000 }), 1000)
})

test('the display frequency launch argument is forwarded only for trusted values', () => {
  assert.deepEqual(displayFrequencyArgument(undefined), [])
  assert.deepEqual(displayFrequencyArgument({}), [])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 0 }), [])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 144 }), ['--desktop-display-frequency=144'])
  assert.deepEqual(displayFrequencyArgument({ displayFrequency: 120 }), ['--desktop-display-frequency=120'])
})

test('main forwards the HDR bit and display capability before the first window', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const hdrDisplay = !cpuOnly && selectHdrDisplay\(\{\s*flag: process\.argv\.includes\('--desktop-hdr-display'\),\s*env: process\.env\.CORE_HDR_DISPLAY,\s*\}\)/)
  assert.ok(main.indexOf('const hdrDisplay = ') < main.indexOf('.whenReady()'), 'The HDR bit must be fixed before the first window')
  assert.match(main, /\.\.\.\(hdrDisplay \? \['--desktop-hdr-display'\] : \[\]\)/)
  assert.match(main, /\.\.\.displayCapabilityArguments\(screen\.getPrimaryDisplay\(\)\)/)
})

test('main forwards the launch display frequency and refresh-rate-derived budget inputs before the first window', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /\.\.\.displayFrequencyArgument\(screen\.getPrimaryDisplay\(\)\)/)
  assert.match(main, /const tileFrameBudgetMs = selectTileFrameBudgetMs\(process\.env\.CORE_TILE_FRAME_BUDGET_MS\)/)
  assert.ok(main.indexOf('const tileFrameBudgetMs = ') < main.indexOf('.whenReady()'), 'The tile frame budget must be fixed before the first window')
  assert.match(main, /\.\.\.\(tileFrameBudgetMs === undefined \? \[\] : \[`--core-tile-frame-budget-ms=\$\{tileFrameBudgetMs\}`\]\)/)
  // Cross-display moves and display metric changes re-report the frequency.
  assert.match(main, /screen\.getDisplayMatching\(ownedWindow\.getBounds\(\)\)/)
  assert.match(main, /ownedWindow\.webContents\.send\('design-desktop:display-frequency', hz\)/)
})