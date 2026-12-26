// Real Electron import, inspector, history and PNG export for Sketch #1678.
import assert from 'node:assert/strict'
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
const expect = assertions.configure({ timeout: 30000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const { zipSync, strToU8 } = client('fflate')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const id = n => `21000000-0000-4000-8000-00000000000${n}`
const rect = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const preset = (width = 0) => ({
  _class: 'exportOptions', shouldTrim: false, exportFormats: [{
    _class: 'exportFormat', fileFormat: 'png', name: '', scale: width ? 0 : 1,
    absoluteSize: width, visibleScaleType: width ? 1 : 0, namingScheme: 0,
  }],
})
function fixture() {
  const leaf = {
    _class: 'rectangle', do_objectID: id(4), name: 'Ink', frame: rect(7, 11, 48, 36),
    points: ['{0, 0}', '{1, 0}', '{1, 1}', '{0, 1}'].map(point => ({ _class: 'curvePoint', point, curveMode: 1, cornerRadius: 0 })),
    style: { _class: 'style', fills: [{ _class: 'fill', isEnabled: true, fillType: 0,
      color: { _class: 'color', red: 1, green: 0, blue: 0, alpha: 1 } }] },
  }
  const gradient = {
    _class: 'gradient', colorInterpolation: 1, gradientType: 0, from: '{0, 0.5}', to: '{1, 0.5}',
    stops: [0,1].map(i => ({ _class: 'gradientStop', position: i,
      color: { _class: 'color', red: 1-i, green: 0, blue: i, alpha: 1 } })),
  }
  const fade = {
    ...gradient, colorInterpolation: 0, stops: gradient.stops.map((s,i) => ({
      ...s, color: { _class: 'color', red: 1, green: 1, blue: 1, alpha: 1-i },
    })),
  }
  const layers = [
    { _class: 'group', do_objectID: id(3), name: 'Logo', frame: rect(0, 0, 64, 64),
      groupBehavior: 1, clippingBehavior: 1, style: { _class: 'style', fills: [] },
      layers: [leaf], exportOptions: preset() },
    { ...leaf, name: 'Other', do_objectID: id(5), frame: rect(80.25, 0, 32, 16), exportOptions: preset(80) },
    { ...leaf, name: 'Whole', do_objectID: id(8), frame: rect(160, 0, 32, 16), exportOptions: preset(80) },
    { ...leaf, name: 'Color', do_objectID: id(6), frame: rect(0, 80, 48, 48), exportOptions: preset(),
      style: { ...leaf.style, fills: [{ ...leaf.style.fills[0], fillType: 1, gradient }] } },
    { ...leaf, name: 'Fade', do_objectID: id(7), frame: rect(80, 80, 48, 48), exportOptions: preset(),
      style: { ...leaf.style, contextSettings: { _class: 'graphicsContextSettings', opacity: 1, blendMode: 0,
        gradient: fade, isProgressive: true } } },
  ]
  const files = {
    'meta.json': { version: 197, app: 'com.bohemiancoding.sketch3', appVersion: '2026.4.1', compatibilityVersion: 99 },
    'document.json': { _class: 'document', do_objectID: id(1), colorSpace: 1, pages: [
      { _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/' + id(2) },
    ] },
    'user.json': {},
    ['pages/' + id(2) + '.json']: { _class: 'page', do_objectID: id(2), name: 'Exports', layers },
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(JSON.stringify(v))])),
    { mtime: new Date(2026, 0, 1) })
}

const scratch = await createTestScratch('sketch26-export-')
let app
try {
  const file = path.join(scratch.root, 'Export.sketch')
  const bytes = fixture()
  await writeFile(file, bytes)
  app = await _electron.launch({
    executablePath, cwd: desktop, args: [desktop, '--desktop-isolated-profile'],
    env: scratch.environment(), chromiumSandbox: true, timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setContentSize(1280, 840)
    w.webContents.setBackgroundThrottling(false)
    w.showInactive()
  })
  const shell = page.locator('.app-shell')
  await expect(shell).toHaveAttribute('data-editor-ready', 'true', { timeout: 60000 })
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(file)
  const row = n => page.getByTestId('layer-' + id(n))
  await expect(row(3)).toBeVisible({ timeout: 60000 })
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  const layout = async name => {
    await page.locator('.ui-mode-switch').getByRole('button', { name, exact: true }).click()
    await expect(shell).toHaveAttribute('data-ui-mode', name.toLowerCase())
  }
  await layout('Sketch')
  await row(3).click()
  const panel = page.getByRole('region', { name: '图层导出设置' })
  const trim = panel.getByLabel('修剪透明像素')
  const size = panel.getByRole('spinbutton', { name: '导出倍率 1', exact: true })
  const setSize = async value => {
    await size.fill(value)
    await size.press('Enter')
    await expect(size).toHaveValue(value)
  }
  const exports = []
  const verify = async (name, width, height, center = [255, 0, 0, 255], tolerance = 0) => {
    await panel.getByRole('button', { name: '预览并导出此图层', exact: true }).click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
    await expect(panel.getByRole('button', { name: '保存 ' + name + '…', exact: true })).toBeVisible()
    const observed = await panel.getByAltText('图层导出预览 1').evaluate(async img => {
      await img.decode()
      const { naturalWidth: width, naturalHeight: height } = img
      const ctx = new OffscreenCanvas(width, height).getContext('2d')
      ctx.drawImage(img, 0, 0)
      const center = Array.from(ctx.getImageData(width >> 1, height >> 1, 1, 1).data)
      const corner = ctx.getImageData(0, 0, 1, 1).data[3]
      return { width, height, center, corner }
    })
    assert.deepEqual([observed.width, observed.height], [width, height])
    assert.ok(observed.center.every((v,i) => Math.abs(v - center[i]) <= tolerance),
      name + ' center pixel ' + observed.center + ', expected ' + center)
    if (name.startsWith('Logo')) assert.equal(observed.corner, width === 64 ? 0 : 255)
    exports.push({ name, ...observed })
  }

  await expect(trim).not.toBeChecked()
  await verify('Logo.png', 64, 64)
  await trim.check()
  await verify('Logo.png', 48, 36)
  await page.getByTestId('canvas').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(trim).not.toBeChecked()
  await verify('Logo.png', 64, 64)
  await page.getByTestId('canvas').focus()
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(trim).toBeChecked()
  // Native Sketch 238420 exports the same frame at 50w and 50h. Changing
  // only the unit must commit even if the displayed number is unchanged.
  await setSize('50w')
  await verify('Logo@50w.png', 50, 38)
  await setSize('50h')
  await verify('Logo@50h.png', 67, 50)
  // Native Sketch 2026.4.2 (238559) `sketchtool export layers` with preset 80w
  // (absoluteSize=80, visibleScaleType=1, shouldTrim=false) exports 80x40 on
  // an integer origin (X=160, Y=0, 32x16, no subpixel warning) and 79x39 on
  // fractional origin X=80.25 (33px snapped base box, subpixel warning shown).
  await row(8).click()
  await expect(trim).not.toBeChecked()
  await expect(size).toHaveValue('80w')
  await expect(panel.locator('.sketch-export-warning')).toHaveCount(0)
  await verify('Whole@80w.png', 80, 40)
  await row(5).click()
  await expect(trim).not.toBeChecked()
  await expect(size).toHaveValue('80w')
  await expect(panel.locator('.sketch-export-warning')).toBeVisible()
  await verify('Other@80w.png', 79, 39)
  await layout('Figma')
  await expect(trim).toHaveCount(0)
  await expect(panel.locator('.sketch-export-warning')).toHaveCount(0)
  await layout('Sketch')
  await row(3).click()
  await expect(trim).toBeChecked()
  await expect(size).toHaveValue('50h')
  await setSize('2x')
  await verify('Logo@2x.png', 96, 72)
  await row(6).click()
  const interpolation = page.getByRole('combobox', { name: '渐变插值', exact: true })
  await expect(interpolation).toContainText('感知')
  await verify('Color.png', 48, 48, [138, 82, 164, 255], 3)
  // The preview action scrolls the inspector to the bottom. Restore the
  // trigger's position and let that scroll finish before opening the list.
  await interpolation.evaluate(button => {
    button.scrollIntoView({ block: 'center', behavior: 'instant' })
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
  await interpolation.click()
  await expect(interpolation).toHaveAttribute('aria-expanded', 'true')
  const modes = page.getByTestId('gradient-interpolation-menu')
  const vibrant = modes.locator('[role="option"][data-value="oklch"]')
  await expect(vibrant).toContainText('鲜艳')
  await vibrant.click()
  await expect(interpolation).toContainText('鲜艳')
  await verify('Color.png', 48, 48, [183, 0, 196, 255], 3)
  await row(7).click()
  const fadeToggle = page.getByRole('switch', { name: '启用渐隐', exact: true })
  await expect(fadeToggle).toBeChecked()
  await verify('Fade.png', 48, 48, [255, 0, 0, 124], 5)
  await fadeToggle.uncheck()
  await verify('Fade.png', 48, 48)
  await page.getByTestId('canvas').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(fadeToggle).toBeChecked()
  await verify('Fade.png', 48, 48, [255, 0, 0, 124], 5)
  assert.equal(hash(await readFile(file)), hash(bytes))
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ manifest: hash(manifest), input: hash(bytes), exports, errors }))
} finally {
  await closeTestElectron(scratch, app)
}
