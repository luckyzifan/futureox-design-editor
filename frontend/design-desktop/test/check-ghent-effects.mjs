// Sketch 2026.4.1 export parity. Use --native-only to verify the pinned
// reference without launching Electron. The default checks the built host.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'

const desktop = fileURLToPath(new URL('..', import.meta.url))
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { zipSync, strToU8, unzipSync } = client('fflate')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const id = n => `22000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const box = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const rgb = (red, green, blue, alpha = 1) => ({ _class: 'color', red, green, blue, alpha })
const style = color => ({ _class: 'style', fills: color ? [{ _class: 'fill', isEnabled: true, fillType: 0, color }] : [] })
const options = (fileFormat, shouldTrim = false) => ({
  _class: 'exportOptions', shouldTrim, exportFormats: [{
    _class: 'exportFormat', fileFormat, name: '', scale: 1, absoluteSize: 0, visibleScaleType: 0, namingScheme: 0,
  }],
})
const rectangle = (i, frame) => ({
  _class: 'rectangle', do_objectID: id(i), name: 'Ink' + i, frame,
  points: ['{0, 0}', '{1, 0}', '{1, 1}', '{0, 1}'].map(point => ({ _class: 'curvePoint', point, curveMode: 1, cornerRadius: 0 })),
  style: style(rgb(1, 0, 0)),
})
const frame = (i, name, x, layers) => ({
  _class: 'group', do_objectID: id(i), name, frame: box(x, 0, 64, 64), layers,
  groupBehavior: 1, clippingBehavior: 1, style: style(), exportOptions: options('svg', true),
})
const pagePath = `pages/${id(2)}.json`
function fixture() {
  const layers = [
    frame(3, 'Trim', 0, [rectangle(4, box(7, 11, 48, 36))]),
    frame(5, 'Empty', 72, []),
    { ...rectangle(6, box(144, 0, 32, 32)), name: 'Legacy', exportOptions: options('eps') },
  ]
  const contents = {
    'meta.json': { version: 197, appVersion: '2026.4.1', compatibilityVersion: 99 },
    'user.json': {},
    'document.json': { _class: 'document', do_objectID: id(1), colorSpace: 1,
      pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/' + id(2) }] },
    [pagePath]: { _class: 'page', do_objectID: id(2), name: 'Effects', layers },
  }
  return zipSync(Object.fromEntries(Object.entries(contents).map(([file, data]) => [file, strToU8(JSON.stringify(data))])),
    { mtime: new Date(2026, 0, 1) })
}
function viewport(source, expected) {
  assert.ok(source.includes(`viewBox="0 0 ${expected}"`), source.slice(0, 180))
  assert.ok(!source.includes('<image'), 'SVG must preserve vector paths')
}

async function checkNative(file, dir) {
  const tool = process.env.SKETCHTOOL
  assert.ok(tool, 'Set SKETCHTOOL to the signed 2026.4.1 executable')
  const run = (...args) => execFileSync(tool, args, { timeout: 60000, encoding: 'utf8' })
  const version = run('--version').trim()
  assert.match(version, /2026\.4\.1 \(238420\)/)
  await mkdir(dir)
  const output = '--output=' + dir
  run('export', 'layers', file, output)
  viewport(await readFile(path.join(dir, 'Trim.svg'), 'utf8'), '48 36')
  viewport(await readFile(path.join(dir, 'Empty.svg'), 'utf8'), '0 0')
  assert.ok(!(await readdir(dir)).includes('Legacy.eps'))
  assert.equal((await readFile(path.join(dir, 'Legacy.png'))).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  run('export', 'layers', file, '--items=' + id(3), '--formats=svg', '--trimmed=YES', '--scales=2', output)
  viewport(await readFile(path.join(dir, 'Trim@2x.svg'), 'utf8'), '48 36')
  const saved = path.join(dir, 'saved.sketch')
  run('migrate', file, '--output=' + saved)
  const page = JSON.parse(Buffer.from(unzipSync(await readFile(saved))[pagePath]).toString())
  assert.equal(page.layers.find(layer => layer.do_objectID === id(6)).exportOptions.exportFormats[0].fileFormat, 'eps')
  return { version, trim: '48×36', empty: '0×0', legacyPreset: 'eps', nativeLegacyOutput: 'PNG' }
}

let app
async function checkElectron(file, scratch) {
  const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
  if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
  else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop, '../..')), 'Rebuild Electron first')
  const { _electron, expect: assertions } = client('@playwright/test')
  const expect = assertions.configure({ timeout: 30000 })
  const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
  app = await _electron.launch({
    executablePath, cwd: desktop, args: [desktop, '--desktop-isolated-profile'],
    env: scratch.environment(), chromiumSandbox: true, timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(1280, 840)
    window.webContents.setBackgroundThrottling(false)
    window.showInactive()
  })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-editor-ready', 'true', { timeout: 60000 })
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(file)
  const row = n => page.getByTestId('layer-' + id(n))
  await expect(row(3)).toBeVisible({ timeout: 60000 })
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await row(3).click()
  const panel = page.getByRole('region', { name: '图层导出设置' })
  const generate = panel.getByRole('button', { name: '预览并导出此图层', exact: true })
  const format = panel.getByLabel('导出格式 1', { exact: true })
  const trim = panel.getByLabel('修剪透明像素')
  const outputs = []
  async function svg(name, expected) {
    await generate.click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
    const link = panel.getByRole('link', { name, exact: true })
    const source = await link.evaluate(link => fetch(link.href).then(response => response.text()))
    viewport(source, expected)
    outputs.push({ name, expected, sha256: digest(source) })
    return source
  }
  await expect(trim).toBeChecked()
  await expect(format.locator('option[value=eps]')).toHaveCount(0)
  await svg('Trim.svg', '48 36')
  await trim.uncheck()
  await svg('Trim.svg', '64 64')
  await page.getByTestId('canvas').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(trim).toBeChecked()
  const size = panel.getByRole('spinbutton', { name: '导出倍率 1', exact: true })
  await size.fill('2x')
  await size.press('Enter')
  await svg('Trim@2x.svg', '48 36')
  await row(5).click()
  await svg('Empty.svg', '0 0')
  await row(6).click()
  await expect(format).toHaveValue('eps')
  await expect(panel.getByText('Sketch 2026 无法生成 EPS。预设已保留，请选择 SVG 或 PDF。')).toBeVisible()
  await generate.click()
  await expect(panel.getByRole('status')).toContainText('EPS')
  await expect(panel.getByRole('link')).toHaveCount(0)
  assert.deepEqual(errors, [])
  return { manifest: digest(manifest), outputs }
}

const scratch = await createTestScratch('ghent-effects-')
try {
  const file = path.join(scratch.root, 'Ghent.sketch')
  const source = fixture()
  await writeFile(file, source)
  const nativeOnly = process.argv.includes('--native-only')
  const native = nativeOnly || process.env.SKETCHTOOL ? await checkNative(file, path.join(scratch.root, 'native')) : 'not run'
  const electron = nativeOnly ? 'not run' : await checkElectron(file, scratch)
  assert.equal(digest(await readFile(file)), digest(source))
  console.log(JSON.stringify({ source: digest(source), native, electron }))
} finally {
  await closeTestElectron(scratch, app, app?.process())
}
