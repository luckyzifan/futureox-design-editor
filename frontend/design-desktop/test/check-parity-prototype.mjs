// Imported Sketch 2026 overlay anchors in the independent Electron preview.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop, '../..')), 'Rebuild Electron first')
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const { unzipSync, zipSync, strToU8, strFromU8 } = client('fflate')
const expect = assertions.configure({ timeout: 20000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const id = n => 'F1234567-1234-4321-8123-1234567890' + String(n).padStart(2, '0')
const rect = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const color = (red, green, blue) => ({ _class: 'style', fills: [{ _class: 'fill',
  fillType: 0, isEnabled: true, color: { _class: 'color', red, green, blue, alpha: 1 } }] })
const frame = (n, name, size, style, layers = []) => ({
  _class: 'group', do_objectID: id(n), name, groupBehavior: 1, clippingBehavior: 1, frame: size, style, layers,
})
const flow = destination => ({ _class: 'MSImmutableFlowConnection', destinationArtboardID: id(destination),
  interactionTrigger: 1, interactionAction: 1, duration: 0, animationType: -1 })
const link = (n, name, size, destination) => ({
  _class: 'rectangle', do_objectID: id(n), name, frame: size, style: color(.2, .55, 1), flow: flow(destination),
})
const settings = (overlayType, sourceAnchor, overlayAnchor, offset) => ({
  _class: 'MSImmutableFlowOverlaySettings', overlayType, sourceAnchor, overlayAnchor, offset,
})
const openMenu = link(6, 'Open menu', rect(26, 32, 76, 36), 4)
const showBadge = link(7, 'Show badge', rect(5, 20, 40, 15), 5)
const home = { ...frame(3, 'Home', rect(-300, 30, 320, 460), color(.82, .93, 1), [openMenu]), isFlowHome: true }
const menu = { ...frame(4, 'Menu', rect(400, -90, 100, 60), color(.13, .13, .24), [showBadge]),
  presentationStyle: 1, overlayBackgroundInteraction: 1, overlaySettings: settings(0, '{1, 1}', '{1, 1}', '{-8, -20}') }
const badge = { ...frame(5, 'Badge', rect(900, 20, 30, 18), color(.9, .5, .15)),
  presentationStyle: 1, overlayBackgroundInteraction: 1, overlaySettings: settings(1, '{1, 0.5}', '{0, 0.5}', '{4, 2}') }
const loose = { _class: 'rectangle', name: 'Scratch', do_objectID: id(8), frame: rect(420, 120, 40, 50) }
const entries = {
  'meta.json': { version: 197, compatibilityVersion: 99, app: 'com.bohemiancoding.sketch3', appVersion: '2026.4.1' },
  'document.json': { _class: 'document', do_objectID: id(1), colorSpace: 1,
    pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/' + id(2) }] },
  ['pages/' + id(2) + '.json']: { _class: 'page', do_objectID: id(2), name: 'Flows', layers: [home, menu, badge, loose] },
  'user.json': {},
}
// Coordinates sampled in the native 2026.4.1 preview. Source is 260 × 260.
const layouts = [
  [[[290, 207], [610, 0]], 0], [[[290, 208], [610, 0]], 1],
  [[[290, 239, 60], [610, 0]], 0], [[[290, 250, 60], [610, 0]], 1],
  [[[410, 280, 240], [0, 320, 240], [-340, 320, 240]], 2],
  [[[280, 55], [280, -95]], 1], [[[0, 0], [300, 0]], 0],
  [[[290, 215], [610, 110]], 0],
]
for (const [i, [boxes]] of layouts.entries()) {
  const n = 20 + i * 6, route = link(n + 2, 'Auto link', rect(10, 40, 48, 48), 0)
  route.flow.destinationArtboardID = 'automatic'
  const start = frame(n + 1, 'Source ' + i, rect(0, 0, 260, 260), color(.92, .96, 1), [route])
  const targets = boxes.map(([x, y, size = 260], j) =>
    frame(n + 3 + j, 'Frame ' + i + '-' + j, rect(x, y, size, size), color(.2, .7, .55)))
  const key = 'pages/' + id(n)
  entries['document.json'].pages.push({ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: key })
  entries[key + '.json'] = { _class: 'page', do_objectID: id(n), name: 'Layout ' + i, layers: [start, ...targets] }
}
const scratch = await createTestScratch('parity-prototype-')
let app
try {
  const source = path.join(scratch.root, 'Anchors.sketch')
  await writeFile(source, zipSync(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, strToU8(JSON.stringify(value))]))))
  app = await _electron.launch({ executablePath, args: [desktop, '--desktop-isolated-profile'],
    cwd: desktop, env: scratch.environment(), chromiumSandbox: true, timeout: 60000 })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1360, 820); win.showInactive()
  })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-editor-ready', 'true', { timeout: 60000 })
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(source)
  const choose = name => page.getByRole('treeitem', { name, exact: true }).click()
  await expect(page.getByRole('treeitem', { name: 'Home', exact: true })).toBeVisible({ timeout: 60000 })
  const notice = page.getByRole('button', { name: /关闭导入提示|Dismiss import/ })
  if (await notice.isVisible()) await notice.click()
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await choose('Home')
  await page.getByTestId('canvas').focus()
  const [player] = await Promise.all([app.waitForEvent('window'), page.keyboard.press('Meta+p')])
  player.on('pageerror', error => errors.push(error.message))
  const activate = name => player.getByRole('button', { name, exact: true }).click()
  const overlays = player.locator('.prototype-overlay')
  const position = async (i, expected) => {
    await expect.poll(async () => {
      const view = await player.getByTestId('prototype-scroll').boundingBox()
      const box = await overlays.nth(i).boundingBox(), scale = view.width / 320
      return [box.x - view.x, box.y - view.y].map(n => Math.round(n / scale * 10) / 10)
    }).toEqual(expected)
  }
  await activate('Open menu')
  await position(0, [212, 380])
  console.log('PASS bottom-right view anchor and negative offset')
  await activate('Show badge')
  await expect(overlays).toHaveCount(2)
  await position(1, [261, 400.5])
  console.log('PASS trigger-relative placement in a stacked overlay')
  if (process.env.SKETCH_SCREENSHOT_DIR)
    await player.screenshot({ path: path.join(process.env.SKETCH_SCREENSHOT_DIR, 'prototype-overlay.png') })
  const picker = player.getByRole('combobox', { name: /预览画框|Preview frame/ })
  for (const [i, [, index]] of layouts.entries()) {
    await picker.selectOption({ label: 'Source ' + i })
    await activate('Auto link')
    await expect(picker.locator('option:checked')).toHaveText('Frame ' + i + '-' + index)
  }
  console.log('PASS automatic navigation across ' + layouts.length + ' overlapping frame layouts')
  const sourcePreview = await player.evaluate(async () => (await window.prototypeWindow.read(null)).snapshot)
  const preview = JSON.parse(sourcePreview)
  assert(!Object.values(preview.nodes).some(layer => layer.name === 'Scratch'))
  await Promise.all([player.waitForEvent('close'), player.keyboard.press('Meta+w').catch(error => {
    if (!player.isClosed()) throw error
  })])
  await expect(page.getByRole('treeitem', { name: 'Scratch', exact: true })).toBeVisible()

  // Give an otherwise small local document an editor-only archive receipt
  // larger than the IPC limit. Do not raise the limit or bypass the importer.
  const largeFile = path.join(scratch.root, 'Large.json')
  preview.id = id(91)
  Object.values(preview.nodes).find(layer => layer.name === 'Home').name = 'Large Home'
  preview.designSystem.sketchContainers.archiveReceipt = 'x'.repeat(64 * 1024 * 1024)
  await writeFile(largeFile, JSON.stringify(preview))
  delete preview.designSystem.sketchContainers.archiveReceipt
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(largeFile)
  await expect(page.getByRole('treeitem', { name: 'Large Home', exact: true })).toBeVisible({ timeout: 120000 })
  if (await notice.isVisible()) await notice.click()
  await choose('Large Home')
  await page.getByTestId('canvas').focus()
  const [largePlayer] = await Promise.all([app.waitForEvent('window'), page.keyboard.press('Meta+p')])
  largePlayer.on('pageerror', error => errors.push(error.message))
  await largePlayer.getByRole('button', { name: 'Open menu', exact: true }).click({ timeout: 60000 })
  await expect(largePlayer.locator('.prototype-overlay')).toBeVisible()
  const bytes = await largePlayer.evaluate(async () =>
    new TextEncoder().encode((await window.prototypeWindow.read(null)).snapshot).byteLength)
  assert(bytes < 64 * 1024 * 1024)
  console.log('PASS independent preview of >64 MiB document', { snapshotBytes: bytes })
  assert.deepEqual(errors, [])
  console.log('PASS Electron overlay playback', createHash('sha256').update(manifest).digest('hex'))
} finally {
  await closeTestElectron(scratch, app)
}
