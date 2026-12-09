// Real Electron export, external edits via Sketch 2026.4.1 diff + patch, and
// Electron reopen. The installed app is never replaced or reconfigured.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop, '../..')), 'Rebuild Electron first')
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const { unzipSync, zipSync, strToU8, strFromU8 } = client('fflate')
const expect = assertions.configure({ timeout: 20000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const tool = process.env.SKETCHTOOL || process.argv[2] || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const run = (...args) => execFileSync(tool, args, { timeout: 60000, maxBuffer: 16 * 1024 * 1024 })
assert.match(run('--version').toString(), /2026\.4\.1 \(238420\)/)
const id = n => 'F1234567-1234-4321-8123-1234567890' + String(n).padStart(2, '0')
const rect = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const frame = (n, name, x) => ({
  _class: 'group', do_objectID: id(n), name, groupBehavior: 1, clippingBehavior: 1,
  frame: rect(x, 0, 320, 460), style: { _class: 'style', fills: [] }, layers: [],
})
const home = frame(3, 'Home', 0), info = frame(5, 'Info', 370)
home.prototypeScrolling = 2
home.prototypeScrollingArea = 1
home.prototypeViewport = { _class: 'MSImmutablePrototypeViewport', name: 'Custom', size: '{320, 320}' }
home.isFlowHome = true
home.layers.push({
  _class: 'rectangle', name: 'Chip', do_objectID: id(4), frame: rect(20, 30, 100, 50),
  hasCustomPrototypeVisibility: true, prototypeVisibility: 2, prototypeVisibilityTrigger: 4,
  flow: { _class: 'MSImmutableFlowConnection', destinationArtboardID: 'automatic',
    interactionTrigger: 2, interactionAction: 1, duration: .45, animationType: 4, animationTiming: 3 },
})
const placements = frame(6, 'Placements', -400)
const source = { ...frame(7, 'Button component', 760), _class: 'symbolMaster', symbolID: id(8),
  frame: rect(760, 0, 100, 60) }
source.layers.push({
  _class: 'rectangle', do_objectID: id(9), name: 'Instance button', frame: rect(0, 0, 100, 60),
  style: { _class: 'style', fills: [{ _class: 'fill', fillType: 0, isEnabled: true,
    color: { _class: 'color', red: 0.3, green: 0.6, blue: 1, alpha: 1 } }] },
  hasCustomPrototypeVisibility: true, prototypeVisibility: 1, prototypeVisibilityTrigger: 4,
  flow: { _class: 'MSImmutableFlowConnection', destinationArtboardID: 'automatic',
    interactionTrigger: 1, interactionAction: 1, duration: 0, animationType: -1 },
})
for (let i = 0; i < 2; i++) placements.layers.push({
  _class: 'symbolInstance', symbolID: id(8), do_objectID: id(10 + i), name: 'Placed ' + i,
  frame: rect(40, 60 + 140 * i, 100, 60), overrideValues: [],
})
const entries = {
  'meta.json': { version: 197, compatibilityVersion: 99, app: 'com.bohemiancoding.sketch3', appVersion: '2026.4.1' },
  'document.json': { _class: 'document', do_objectID: id(1), colorSpace: 1,
    pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/' + id(2) }] },
  ['pages/' + id(2) + '.json']: { _class: 'page', do_objectID: id(2), name: 'Flows', layers: [home, info, placements, source] },
  'user.json': {},
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const scratch = await createTestScratch('ghent-prototype-files-')
let app
try {
  const start = path.join(scratch.root, 'Source.sketch')
  await writeFile(start, zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(JSON.stringify(v))]))))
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
  const canvas = page.getByTestId('canvas'), popup = page.locator('.sketch-prototype-popup')
  const importAndInspect = async (filename, label) => {
    await page.locator('input[type=file][accept*=".fd"]').setInputFiles(filename)
    const row = page.getByRole('treeitem', { name: label, exact: true })
    await expect(row).toBeVisible({ timeout: 60000 })
    const notice = page.getByRole('button', { name: /关闭导入提示|Dismiss import/ })
    if (await notice.isVisible()) await notice.click()
    await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
    await row.click()
    if (!(await popup.isVisible())) await page.locator('#sketch-show-prototype').click()
    await expect(popup.getByRole('combobox', { name: /^(视口|Viewport)$/ })).toHaveValue('custom')
    await expect(popup.getByLabel(/视口高度|Viewport height/)).toHaveValue('320')
    await canvas.focus(); await page.keyboard.press('Enter')
    await expect(popup.getByRole('combobox', { name: /链接到|Link to/ })).toHaveValue('__automatic_frame__')
  }
  const trigger = popup.getByRole('combobox', { name: /^(触发方式|Trigger On)$/ })
  const duration = popup.getByLabel(/持续时间（秒）|Duration \(s\)/)
  const visibility = popup.getByRole('combobox', { name: /可见性操作|Visibility action/ })
  await importAndInspect(start, 'Home')
  await expect(trigger).toHaveValue('hover')
  await expect(duration).toHaveValue('0.45')
  await expect(visibility).toHaveValue('hide')
  await canvas.focus(); await page.keyboard.press('Escape')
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
  const exported = await readFile(written)
  const zip = unzipSync(exported)
  const name = Object.keys(zip).find(key => key.startsWith('pages/') && key.endsWith('.json'))
  const payload = JSON.parse(strFromU8(zip[name]))
  const owner = payload.layers.find(layer => layer.name === 'Home'), chip = owner.layers[0]
  assert.deepEqual([chip.flow.destinationArtboardID, chip.flow.interactionTrigger, chip.flow.duration,
    chip.prototypeVisibility, owner.prototypeViewport.size], ['automatic', 2, .45, 2, '{320, 320}'])
  const desired = path.join(scratch.root, 'Desired.sketch'), patch = path.join(scratch.root, 'changes.json')
  owner.name = 'Patched Home'
  chip.flow.interactionTrigger = 1; chip.flow.duration = .65; chip.prototypeVisibility = 1
  zip[name] = strToU8(JSON.stringify(payload))
  await writeFile(desired, zipSync(zip))
  // Sketch itself computes the difference and rewrites the original archive.
  await writeFile(patch, run('diff', written, desired))
  run('patch', written, patch)
  await importAndInspect(written, 'Patched Home')
  await expect(trigger).toHaveValue('click')
  await expect(duration).toHaveValue('0.65')
  await expect(visibility).toHaveValue('show')
  await canvas.focus()
  const [player] = await Promise.all([app.waitForEvent('window'), page.keyboard.press('Meta+p')])
  const active = player.getByRole('combobox', { name: /预览画框|Preview frame/ })
  await expect(active).toBeVisible({ timeout: 60000 })
  const homeId = await active.inputValue()
  await active.selectOption({ label: 'Placements' })
  const instances = player.locator('button.prototype-hotspot[aria-label="Instance button"]')
  await expect(instances).toHaveCount(2)
  const one = instances.first(), two = instances.last()
  await expect(one).toHaveAttribute('data-visible', 'false')
  const bounds = await one.boundingBox()
  await player.mouse.move(bounds.x + 8, bounds.y + 8)
  await player.mouse.down()
  await expect(one).toHaveAttribute('data-visible', 'true')
  await expect(two).toHaveAttribute('data-visible', 'false')
  await player.mouse.up()
  await expect(active).toHaveValue(homeId)
  console.log('PASS inherited relative navigation and press visibility isolated between placements')
  assert.deepEqual(errors, [])
  console.log('PASS Electron .sketch export → native diff and patch → Electron reopen', {
    manifest: hash(manifest), original: hash(exported), edited: hash(await readFile(written)),
  })
} finally {
  await closeTestElectron(scratch, app)
}
