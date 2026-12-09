import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { displayCapabilityArguments, parseHdrDisplay, selectHdrDisplay } from '../src/display-policy.mjs'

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

test('main forwards the HDR bit and display capability before the first window', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const hdrDisplay = !cpuOnly && selectHdrDisplay\(\{\s*flag: process\.argv\.includes\('--desktop-hdr-display'\),\s*env: process\.env\.CORE_HDR_DISPLAY,\s*\}\)/)
  assert.ok(main.indexOf('const hdrDisplay = ') < main.indexOf('.whenReady()'), 'The HDR bit must be fixed before the first window')
  assert.match(main, /\.\.\.\(hdrDisplay \? \['--desktop-hdr-display'\] : \[\]\)/)
  assert.match(main, /\.\.\.displayCapabilityArguments\(screen\.getPrimaryDisplay\(\)\)/)
})