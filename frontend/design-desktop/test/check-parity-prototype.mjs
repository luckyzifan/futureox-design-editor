// Imported Sketch 2026 overlay anchors in the independent Electron preview.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { crc32, deflateSync } from 'node:zlib'
import { createHash, randomUUID } from 'node:crypto'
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
const replace = link(9, 'Replace menu', rect(58, 20, 32, 15), 5)
replace.flow = { ...replace.flow, shouldCloseExistingOverlays: true, animationType: 0, animationTiming: 5,
  duration: 1.2, overlaySettings: settings(0, '{1, 0.5}', '{0, 0}', '{16, 24}') }
menu.layers.push(replace)
menu.style.fills.push({ ...color(0, 0, 0).fills[0], layeringType: 2,
  color: { _class: 'color', red: 0, green: 0, blue: 0, alpha: 0.6 } })
menu.style.blurs = [{ _class: 'blur', type: 3, radius: 10, saturation: 1, layeringType: 2, isEnabled: true }]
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
const triggers = [['Toggle', 1, 2], ['Hover', 2, 1], ['Press', 4, 1]].map(([label, interactionTrigger, interactionAction], i) => {
  const chip = link(72 + i, label, rect(26 + 88 * i, 32, 64, 36), 75)
  Object.assign(chip.flow, { interactionTrigger, interactionAction })
  return chip
})
const controls = frame(71, 'Controls', rect(0, 0, 320, 240), color(.92, .96, 1), triggers)
const modal = { ...frame(75, 'Message', rect(420, 0, 90, 48), color(.2, .7, .55)),
  presentationStyle: 1, overlayBackgroundInteraction: 0 }
entries['document.json'].pages.push({ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/' + id(70) })
entries['pages/' + id(70) + '.json'] = { _class: 'page', do_objectID: id(70), name: 'Gestures', layers: [controls, modal] }

// One valid 512 × 512 RGBA bitmap. In the Sketch archive 48 placements
// reference one resource. The editable JSON has one data URI per placement.
function largeSketch() {
  const word = n => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes }
  const chunk = (kind, data) => {
    const payload = Buffer.concat([Buffer.from(kind), data])
    return Buffer.concat([word(data.length), payload, word(crc32(payload))])
  }
  const rows = Buffer.alloc((512 * 4 + 1) * 512, 255)
  for (let i = 0; i < 512; i++) rows[i * (512 * 4 + 1)] = 0
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([word(512), word(512), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))])
  const file = structuredClone(entries)
  file['document.json'].do_objectID = id(91)
  const page = file['pages/' + id(2) + '.json']
  page.layers[0].name = 'Large Home'
  const asset = 'images/' + createHash('sha1').update(png).digest('hex') + '.png'
  for (let i = 0; i < 48; i++) page.layers.unshift({
    _class: 'bitmap', do_objectID: randomUUID().toUpperCase(), name: 'Image ' + i,
    frame: rect(410, 120 + i * 2, 40, 40), image: { _class: 'MSJSONFileReference',
      _ref_class: 'MSImageData', _ref: asset },
  })
  assert(48 * png.toString('base64').length > 64 * 1024 * 1024)
  return zipSync({ ...Object.fromEntries(Object.entries(file).map(([k, v]) => [k, strToU8(JSON.stringify(v))])),
    [asset]: [png, { level: 0 }] })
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
  const cards = player.locator('[data-prototype-overlay]')
  await expect(cards.first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)')
  await expect(cards.first()).toHaveCSS('backdrop-filter', /blur\(/)
  await cards.nth(1).click({ position: { x: 8, y: 8 } })
  await expect(overlays).toHaveCount(1)
  await player.emulateMedia({ reducedMotion: 'no-preference' })
  await activate('Replace menu')
  await expect(overlays).toHaveCount(1)
  const overshoots = await overlays.first().evaluate(async el => {
    const animation = el.getAnimations()[0]
    if (!animation) return false
    const result = animation.effect.getKeyframes().some(frame => new DOMMatrix(frame.transform).e < 0)
    await animation.finished
    return result
  })
  assert(overshoots, 'Ease Out Back should move the sliding overlay past its origin')
  await position(0, [16, 24])
  console.log('PASS backdrop, flow position override, close-existing and overshooting slide')
  const picker = player.getByRole('combobox', { name: /预览画框|Preview frame/ })
  for (const [i, [, index]] of layouts.entries()) {
    await picker.selectOption({ label: 'Source ' + i })
    await activate('Auto link')
    await expect(picker.locator('option:checked')).toHaveText('Frame ' + i + '-' + index)
  }
  console.log('PASS automatic navigation across ' + layouts.length + ' overlapping frame layouts')
  await picker.selectOption({ label: 'Controls' })
  const control = name => player.locator('.prototype-hotspot').and(player.getByRole('button', { name, exact: true }))
  await control('Toggle').click()
  await expect(overlays).toHaveCount(1)
  await expect(control('Press')).toBeDisabled()
  await control('Toggle').click()
  await expect(overlays).toHaveCount(0)
  await control('Hover').hover()
  await expect(overlays).toHaveCount(1)
  await player.mouse.move(2, 2)
  await expect(overlays).toHaveCount(0)
  await control('Press').hover()
  await player.mouse.down()
  await expect(overlays).toHaveCount(1)
  await player.mouse.up()
  await expect(overlays).toHaveCount(0)
  console.log('PASS toggle on tap, hover and press on modal overlays')
  const sourcePreview = await player.evaluate(async () => (await window.prototypeWindow.read(null)).snapshot)
  const preview = JSON.parse(sourcePreview)
  assert(!Object.values(preview.nodes).some(layer => layer.name === 'Scratch'))
  await Promise.all([player.waitForEvent('close'), player.keyboard.press('Meta+w').catch(error => {
    if (!player.isClosed()) throw error
  })])
  await expect(page.getByRole('treeitem', { name: 'Scratch', exact: true })).toBeVisible()

  await choose('Menu')
  const popup = page.locator('.sketch-prototype-popup')
  const canvas = page.getByTestId('canvas')
  if (!await popup.isVisible()) await page.locator('#sketch-show-prototype').click()
  await popup.getByTestId('overlay-frame-options').click()
  const x = popup.getByLabel(/^(水平|Horizontal)$/), y = popup.getByLabel(/^(垂直|Vertical)$/)
  const radio = name => popup.getByRole('radio', { name })
  const check = name => popup.getByRole('checkbox', { name })
  const field = async (control, text) => { await control.fill(text); await control.press('Enter') }
  await expect(x).toHaveValue('-8')
  await expect(y).toHaveValue('-20')
  await expect(popup.getByLabel(/^(不透明度|Opacity)$/)).toHaveValue('60%')
  await check(/包含于导出项|Include fills/).uncheck()
  await radio(/^(图层|Layer)$/).click()
  await radio(/中间 右侧|Middle After/).click()
  await expect(x).toHaveValue('0')
  await field(x, '3'); await field(y, '4')
  await field(popup.getByLabel(/^(不透明度|Opacity)$/), '44')
  await field(popup.getByLabel(/模糊半径|Blur radius/), '6')
  await field(popup.getByLabel(/模糊饱和度|Blur saturation/), '15')
  if (process.env.SKETCH_SCREENSHOT_DIR)
    await popup.screenshot({ path: path.join(process.env.SKETCH_SCREENSHOT_DIR, 'prototype-options.png') })
  await popup.getByTestId('overlay-back').click()
  await choose('Home')
  await canvas.focus(); await page.keyboard.press('Enter')
  await popup.getByRole('combobox', { name: /^(触发方式|Trigger On)$/ }).selectOption('toggle-on-tap')
  await check(/关闭现有的覆盖层|Close Existing/).check()
  await popup.getByTestId('overlay-link-options').click()
  await expect(x).toHaveValue('3')
  await radio(/^(视图|View)$/).click()
  await radio(/^(上 左|Top Left)$/).click()
  await field(x, '16'); await field(y, '24')
  await popup.getByRole('button', { name: /重置覆盖层位置|Reset overlay position/ }).click()
  await expect(x).toHaveValue('3')
  await canvas.focus(); await page.keyboard.press('Meta+z')
  await expect(x).toHaveValue('16')
  await popup.getByTestId('overlay-back').click()
  await expect(check(/关闭现有的覆盖层|Close Existing/)).toBeChecked()
  console.log('PASS default overlay options, per-link overrides, reset and undo')
  await canvas.focus()
  const [edited] = await Promise.all([app.waitForEvent('window'), page.keyboard.press('Meta+p')])
  edited.on('pageerror', error => errors.push(error.message))
  await edited.getByRole('button', { name: 'Open menu', exact: true }).click()
  const editedBox = edited.locator('.prototype-overlay')
  const origin = await editedBox.evaluate(el => {
    const box = el.getBoundingClientRect(), area = el.closest('[data-prototype-overlay]').getBoundingClientRect()
    return [box.x - area.x, box.y - area.y].map(v => Math.round(v / area.width * 320))
  })
  assert.deepEqual(origin, [16, 24])
  const pixelAlpha = await editedBox.locator('img').evaluate(async img => {
    await img.decode()
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(img, 0, 0, 100, 60)
    return [ctx.getImageData(0, 0, 1, 1).data[3], ctx.getImageData(10, 28, 1, 1).data[3]]
  })
  assert.deepEqual(pixelAlpha, [0, 255], 'Only frame fill is hidden, not its contents')
  await Promise.all([edited.waitForEvent('close'), edited.keyboard.press('Meta+w').catch(error => {
    if (!edited.isClosed()) throw error
  })])
  console.log('PASS edited position and transparent frame pixels in independent preview')

  const written = path.join(scratch.root, 'Export.sketch')
  const downloaded = app.evaluate(({ BrowserWindow }, filename) => new Promise((resolve, reject) => {
    const session = BrowserWindow.getAllWindows()[0].webContents.session
    const timer = setTimeout(() => reject(Error('Timed out waiting for .sketch export')), 60000)
    session.once('will-download', (_, item) => {
      item.setSavePath(filename)
      item.once('done', (_, status) => {
        clearTimeout(timer)
        if (status === 'completed') resolve(status)
        else reject(Error('Sketch export ' + status))
      })
    })
  }), written)
  await page.locator('.editor-header button.brand').click()
  await page.getByRole('button', { name: /导出 Sketch（兼容格式）|Export Sketch \(compatibility\)/ }).click()
  await downloaded
  if (process.env.SKETCHTOOL) {
    const native = (...args) => execFileSync(process.env.SKETCHTOOL, args, { timeout: 60000 })
    assert.match(native('--version').toString(), /2026\.4\.1 \(238420\)/)
    native('migrate', written) // Sketch opens and rewrites this disposable export.
    console.log('PASS native Sketch migration of the edited overlay sample')
  }
  const exported = unzipSync(await readFile(written))
  const sheets = Object.keys(exported).filter(k => k.startsWith('pages/')).map(k => JSON.parse(strFromU8(exported[k])))
  const layers = sheets.find(sheet => sheet.name === 'Flows').layers
  const owner = layers.find(l => l.name === 'Menu'), route = layers.find(l => l.name === 'Home').layers[0].flow
  const tint = owner.style.fills.find(f => f.layeringType === 2), blur = owner.style.blurs.find(b => b.layeringType === 2)
  assert.equal(route.shouldCloseExistingOverlays, true)
  assert.equal(route.interactionAction, 2)
  assert.equal(route.overlaySettings.offset, '{16, 24}')
  assert.equal(owner.overlaySettings.overlayType, 1)
  assert.equal(owner.overlaySettings.offset, '{3, 4}')
  assert.equal(owner.includeBackgroundColorInExport, false)
  assert.deepEqual([tint.color.alpha, blur.radius, blur.saturation], [.44, 6, 1.15])
  console.log('PASS Sketch export includes edited frame, flow and backdrop records')
  const largeFile = path.join(scratch.root, 'Large.sketch')
  await writeFile(largeFile, largeSketch())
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
