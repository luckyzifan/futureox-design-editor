import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, readdir, symlink } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fitWindowState, readWindowState, writeWindowState, writeWindowStateSync } from '../src/window-state.mjs'

const primary = { workArea: { x: 0, y: 25, width: 1440, height: 875 } }
test('disconnected screens and small displays retain a visible usable window', () => {
  const old = { version: 1, bounds: { x: -7000, y: -4000, width: 2200, height: 1400 }, maximized: true, fullscreen: false }
  const fitted = fitWindowState(old, [primary], primary)
  assert.deepEqual(fitted.bounds, { x: 0, y: 25, width: 1440, height: 875 })
  assert.equal(fitted.maximized, true)
  const small = { workArea: { x: -800, y: 0, width: 800, height: 600 } }
  const result = fitWindowState(old, [small], small)
  assert.deepEqual(result.bounds, { x: -800, y: 0, width: 800, height: 600 })
  assert.equal(result.minWidth, 800); assert.equal(result.minHeight, 600)
})
test('connected negative-coordinate screen and valid normal/maximized bounds are preserved', () => {
  const secondary = { workArea: { x: -1920, y: -50, width: 1920, height: 1080 } }
  const saved = { version: 1, bounds: { x: -1800, y: 40, width: 1200, height: 800 }, maximized: false, fullscreen: true }
  const fitted = fitWindowState(saved, [primary, secondary], primary)
  assert.deepEqual(fitted.bounds, saved.bounds)
  assert.equal(fitted.fullscreen, true)
  const bad = fitWindowState({ version: 1, bounds: { x: Infinity, y: 0, width: -1, height: 0 } }, [primary], primary)
  assert.ok(Number.isFinite(bad.bounds.x) && bad.bounds.width > 0 && bad.bounds.height > 0)
})
test('window preferences use bounded reads and atomic replacement without temporary leftovers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'forma-window-state-'))
  const file = path.join(root, 'window.json')
  try {
    assert.equal(await readWindowState(file), null)
    const state = { version: 1, bounds: { x: 20, y: 30, width: 1200, height: 800 }, maximized: true, fullscreen: false }
    await writeWindowState(file, state)
    assert.deepEqual(await readWindowState(file), state)
    await writeWindowState(file, { ...state, bounds: { ...state.bounds, x: 100 } })
    assert.equal((await readWindowState(file)).bounds.x, 100)
    await writeWindowState(file, { ...state, layout: 'sketch', layoutWidths: { sketch: 840, figma: 1120 } })
    assert.deepEqual(await readWindowState(file), { ...state, layout: 'sketch', layoutWidths: { sketch: 840, figma: 1120 } })
    await writeFile(file, JSON.stringify({ ...state, layout: 'figma', layoutWidths: { figma: 'wide', sketch: 800, unrelated: 222 } }))
    assert.deepEqual((await readWindowState(file)).layoutWidths, { sketch: 800 })
    assert.deepEqual(await readdir(root), ['window.json'])
    await writeFile(file, '{bad preferences')
    await assert.rejects(readWindowState(file))
    assert.equal(await readFile(file, 'utf8'), '{bad preferences')
    await writeFile(file, ' '.repeat(4097))
    await assert.rejects(readWindowState(file), /size/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('display changes synchronize minimum before bounds and defer bounds until restored', async () => {
  const { constrainWindowToDisplays } = await import('../src/window-state.mjs')
  const calls = [], small = { workArea: { x: 0, y: 0, width: 800, height: 600 } }
  let maximized = false, fullscreen = false, bounds = { x: 0, y: 0, width: 1440, height: 940 }, minimum = [1000, 640]
  const window = { isDestroyed: () => false, isMaximized: () => maximized, isFullScreen: () => fullscreen,
    getNormalBounds: () => bounds, getMinimumSize: () => minimum,
    setMinimumSize: (w, h) => { minimum = [w, h]; calls.push(['minimum', w, h]) },
    setBounds: value => { bounds = value; calls.push(['bounds', value]) } }
  constrainWindowToDisplays(window, [small], small)
  assert.deepEqual(calls.map(x => x[0]), ['minimum', 'bounds']); assert.deepEqual(minimum, [800, 600])
  assert.deepEqual(bounds, { x: 0, y: 0, width: 800, height: 600 })
  for (const state of ['maximized', 'fullscreen']) {
    maximized = state === 'maximized'; fullscreen = state === 'fullscreen'; bounds = { x: 1500, y: 0, width: 1400, height: 900 }; minimum = [1000, 640]; calls.length = 0
    constrainWindowToDisplays(window, [small], small); assert.deepEqual(calls.map(x => x[0]), ['minimum'])
    maximized = false; fullscreen = false; constrainWindowToDisplays(window, [small], small)
    assert.deepEqual(bounds, { x: 0, y: 0, width: 800, height: 600 })
  }
})

test('host connects restore/move and display changes to the same constraint coordinator', async () => {
  const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(source, /for \(const event of \['unmaximize', 'leave-full-screen'\]\)/)
  assert.match(source, /ownedWindow\.on\(event, \(\) => constrainEditorWindow\(ownedWindow\)\)/)
  assert.match(source, /const constrainWindow = \(\) => constrainEditorWindow\(window\)/)
})


test('cross-display drag updates minimum without snapping intermediate bounds back', async () => {
  const { constrainWindowToDisplays } = await import('../src/window-state.mjs')
  const large = { workArea: { x: 0, y: 0, width: 1440, height: 900 } }, small = { workArea: { x: 1440, y: 0, width: 800, height: 600 } }
  let bounds, minimum = [1000, 640]
  const mutations = []
  const window = { isDestroyed: () => false, isMaximized: () => false, isFullScreen: () => false,
    getNormalBounds: () => bounds, getMinimumSize: () => minimum,
    setMinimumSize: (w, h) => { minimum = [w, h] }, setBounds: next => { mutations.push(next); bounds = next } }
  for (const x of [100, 600, 900, 1200, 1440]) {
    bounds = { x, y: 30, width: 1000, height: 640 }
    const dragging = { ...bounds }
    constrainWindowToDisplays(window, [large, small], large, { fitBounds: false })
    assert.deepEqual(bounds, dragging)
  }
  assert.deepEqual(mutations, []); assert.deepEqual(minimum, [800, 600])
  // Removal/restore still performs a full fit, unlike a live drag.
  constrainWindowToDisplays(window, [small], small)
  assert.deepEqual(bounds, { x: 1440, y: 0, width: 800, height: 600 })
  const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(source, /ownedWindow\.on\('move', \(\) => constrainEditorWindow\(ownedWindow, \{ fitBounds: false \}\)\)/)
})

test('Sketch keeps an 800 floor and Figma can narrow to the 860 split-screen floor', () => {
  const saved = { version: 1, bounds: { x: 60, y: 55, width: 840, height: 690 } }
  assert.equal(fitWindowState(saved, [primary], primary, { layout: 'sketch' }).bounds.width, 840)
  const figma = fitWindowState(saved, [primary], primary, { layout: 'figma' })
  assert.equal(figma.minWidth, 860)
  assert.equal(figma.bounds.width, 860)
  const split = { version: 1, bounds: { x: 40, y: 20, width: 860, height: 640 } }
  assert.equal(fitWindowState(split, [primary], primary, { layout: 'figma' }).bounds.width, 860)
  assert.equal(fitWindowState(saved, [primary], primary, { layout: 'figma', preferredWidth: 1120 }).bounds.width, 1120)
  const small = { workArea: { x: 40, y: 20, width: 760, height: 600 } }
  const fitted = fitWindowState(saved, [small], small, { layout: 'sketch' })
  assert.deepEqual(fitted.bounds, small.workArea)
  assert.equal(fitted.minWidth, 760)
})

test('a synchronous write leaves the same durable window state and no temp file', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fx window sync '))
  try {
    const filename = path.join(directory, 'window-state-v1.json')
    const state = { version: 1, bounds: { x: 12, y: 34, width: 1100, height: 700 }, maximized: true, fullscreen: false, layout: 'sketch', layoutWidths: { sketch: 1100 } }
    writeWindowStateSync(filename, state)
    assert.deepEqual(await readWindowState(filename), {
      version: 1, bounds: state.bounds, maximized: true, fullscreen: false, layout: 'sketch', layoutWidths: { sketch: 1100 },
    })
    writeWindowStateSync(filename, { version: 1, bounds: { x: 0, y: 0, width: 1000, height: 640 } })
    assert.deepEqual((await readWindowState(filename)).bounds, { x: 0, y: 0, width: 1000, height: 640 })
    assert.deepEqual(await readdir(directory), ['window-state-v1.json'])
    assert.throws(() => writeWindowStateSync(filename, { version: 2, bounds: { x: 0, y: 0, width: 10, height: 10 } }), /Invalid window state/)
    assert.throws(() => writeWindowStateSync(filename, { version: 1, bounds: { x: 0, y: 0, width: 0, height: 640 } }), /Invalid window state/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('subpixel areas remain usable and disk state cannot inject options or redirect reads', async t => {
  const workArea = { x: 0, y: 0, width: 0.5, height: 0.9 }
  const { bounds } = fitWindowState(null, [{ workArea }], { workArea })
  assert.equal(bounds.width, 1)
  assert.equal(bounds.height, 1)
  const root = await mkdtemp(path.join(os.tmpdir(), 'fx-window-state-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'state.json')
  await writeFile(file, JSON.stringify({ version: 1, bounds: { ...bounds, extra: true }, extra: 1, fullscreen: true }))
  const state = await readWindowState(file)
  assert.equal(state.extra, undefined)
  assert.deepEqual(state.bounds, bounds)
  assert.equal(state.fullscreen, true)
  await writeFile(file, JSON.stringify({ version: 1, bounds, maximized: 'yes' }))
  await assert.rejects(readWindowState(file))
  await writeWindowState(file, { version: 1, bounds })
  await symlink(file, file + '.link')
  await assert.rejects(readWindowState(file + '.link'))
})
