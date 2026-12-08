// Native Sketch → isolated Electron → Sketch. The two variable axes of
// Skia use its native numeric coordinates. No system font is copied.
import { exportSketch } from './sketch-overlay-drag.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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
const expect = assertions.configure({ timeout: 30000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const tool = process.env.SKETCHTOOL || '/Applications/Sketch.app/Contents/MacOS/sketchtool'
const native = (...args) => execFileSync(tool, args, { timeout: 60000, encoding: 'utf8' })
assert.match(native('--version'), /2026\.4\.1 \(238420\)/)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const id = n => 'F2345678-ABCD-4321-9ABC-23456789AB' + String(n).padStart(2, '0')
const black = { _class: 'color', red: 0, green: 0, blue: 0, alpha: 1 }
const box = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const string = 'Atlas Paper\nAtlas Paper', font = 'MSAttributedStringFontAttribute', transform = 'MSAttributedStringTextTransformAttribute'
const run = (location, length, { name, variation, upper }) => ({
  _class: 'stringAttribute', location, length, attributes: {
    [font]: { _class: 'fontDescriptor', attributes: { name, size: 28, variation } },
    MSAttributedStringColorAttribute: black, [transform]: upper ? 1 : 0,
    paragraphStyle: { _class: 'paragraphStyle', paragraphSpacing: 4,
      alignment: location ? 1 : 0, minimumLineHeight: 38, maximumLineHeight: 38 },
  },
})
const skia = (weight, width) => ({ name: 'Skia-Regular', variation: { '2003265652': weight, '2003072104': width } })
const text = (n, name, y, a, b) => ({
  _class: 'text', name, do_objectID: id(n), frame: box(10, y, 460, 82), horizontalSizing: 0, verticalSizing: 0,
  attributedString: { _class: 'attributedString', string, attributes: [run(0, 12, a), run(12, 11, b)] },
})
const layers = [
  text(4, 'Weight', 10, skia(2.7, .74), skia(1.3, 1.26)),
  text(5, 'Case', 100, { name: 'Helvetica-Bold', upper: true }, { name: 'Helvetica' }),
]
const owner = { _class: 'group', groupBehavior: 1, clippingBehavior: 1, name: 'Type',
  do_objectID: id(3), frame: box(0, 0, 480, 200), layers,
  exportOptions: { _class: 'exportOptions', shouldTrim: false, exportFormats: [1, 2].map(scale => ({
    _class: 'exportFormat', fileFormat: 'png', name: scale === 1 ? '' : '@2x', scale,
    absoluteSize: 0, visibleScaleType: 0, namingScheme: 0,
  })) },
}
const entries = {
  'meta.json': { version: 197, compatibilityVersion: 99, app: 'com.bohemiancoding.sketch3', appVersion: '2026.4.1' },
  'document.json': { _class: 'document', do_objectID: id(1), colorSpace: 1,
    pages: [{ _class: 'MSJSONFileReference', _ref_class: 'MSImmutablePage', _ref: 'pages/' + id(2) }] },
  ['pages/' + id(2) + '.json']: { _class: 'page', do_objectID: id(2), name: 'Fonts', layers: [owner] },
  'user.json': {},
}

async function render(file) {
  native('migrate', file)
  native('export', 'frames', file, '--output=' + path.dirname(file), '--formats=png', '--scales=1,2')
  const archive = unzipSync(await readFile(file))
  const page = Object.keys(archive).find(k => k.startsWith('pages/') && k.endsWith('.json'))
  const frame = JSON.parse(strFromU8(archive[page])).layers[0]
  return frame.layers.map(node => ({
    name: node.name, horizontal: node.horizontalSizing, vertical: node.verticalSizing,
    value: node.attributedString.string,
    ranges: node.attributedString.attributes.map(({ attributes, location, length }) => ({
      location, length, font: attributes[font].attributes, transform: attributes[transform] ?? 0,
      alignment: attributes.paragraphStyle?.alignment, paragraphSpacing: attributes.paragraphStyle?.paragraphSpacing,
    })),
  }))
}

const scratch = await createTestScratch('ghent-typography-')
let app
try {
  const source = path.join(scratch.root, 'Source.sketch'), target = path.join(scratch.root, 'result/Export.sketch')
  await mkdir(path.dirname(target))
  await writeFile(source, zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(JSON.stringify(v))]))))
  const before = await render(source)
  assert.deepEqual(before[0].ranges.map(r => r.font.variation), [skia(2.7,.74).variation, skia(1.3,1.26).variation])
  app = await _electron.launch({ executablePath, args: [desktop, '--desktop-isolated-profile'], cwd: desktop,
    env: scratch.environment(), chromiumSandbox: true, timeout: 60000 })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]
    win.setContentSize(1360, 820); win.showInactive() })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-editor-ready', 'true', { timeout: 60000 })
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(source)
  const owner = page.getByRole('treeitem', { name: 'Type', exact: true })
  await expect(owner).toBeVisible({ timeout: 60000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 60000 })
  const notice = page.getByRole('button', { name: /关闭导入提示|Dismiss import/ })
  if (await notice.isVisible()) await notice.click()
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await owner.click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 60000 })
  if (process.env.SKETCH_SCREENSHOT_DIR)
    await canvas.screenshot({ path: path.join(process.env.SKETCH_SCREENSHOT_DIR, 'sketch-type.png') })
  await exportSketch(app, page, target)
  const after = await render(target)
  const panel = page.getByRole('region', { name: /图层导出设置|Layer export settings/ })
  await panel.getByRole('button', { name: /预览并导出此图层|Preview and export/ }).click()
  const preview = panel.locator('.node-export-preview img')
  await expect(preview).toHaveCount(2, { timeout: 60000 })
  const results = []
  for (const [scale, name] of [[1, 'Type.png'], [2, 'Type@2x.png']]) {
    const bytes = await Promise.all([source, target].map(file => readFile(path.join(path.dirname(file), name))))
    const captured = await preview.nth(scale - 1).evaluate(async img => {
      await img.decode()
      const surface = document.createElement('canvas')
      surface.width = img.naturalWidth; surface.height = img.naturalHeight
      surface.getContext('2d').drawImage(img, 0, 0)
      return surface.toDataURL().split(',')[1]
    })
    bytes.push(Buffer.from(captured, 'base64'))
    results.push(await app.evaluate(({ nativeImage }, { encoded, scale }) => {
      const [a, b, actual] = encoded.map(s => nativeImage.createFromBuffer(Buffer.from(s, 'base64')).toBitmap())
      if (a.length !== b.length || a.length !== actual.length || a.length !== 480 * 200 * 4 * scale * scale) throw Error('Unexpected sample dimensions')
      let changed = 0, max = 0, ink = 0
      const above16 = [0, 0], electronAbove16 = [0, 0]
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(...[0, 1, 2, 3].map(c => Math.abs(a[i+c] - b[i+c])))
        const kernelDiff = Math.max(...[0, 1, 2, 3].map(c => Math.abs(a[i+c] - actual[i+c])))
        if (kernelDiff > 16) electronAbove16[i < a.length / 2 ? 0 : 1]++
        if (a[i + 3]) ink++
        if (d > 16) above16[i < a.length / 2 ? 0 : 1]++
        if (d > 0) changed++
        max = Math.max(max, d)
      }
      return { scale, ink, above16, electronAbove16, max, changed }
    }, { scale, encoded: bytes.map(v => v.toString('base64')) }))
  }
  console.log(JSON.stringify({ manifest: hash(manifest), before, after, results }))
  assert.deepEqual(after, before, 'Native reopen must retain each text range and both fixed sizing axes')
  for (const { ink, changed } of results) assert(ink > 100 && changed === 0, 'Native text pixels changed')
  // Gray-scale edge coverage differs between the kernel and CoreText.
  // Keep this sample well below the old 9,806/34,621 mismatched pixels.
  for (const { scale, electronAbove16 } of results)
    assert(electronAbove16.reduce((sum, v) => sum + v, 0) < (scale === 1 ? 3000 : 8000), 'Editor PNG glyph alignment changed')
  if (await owner.getAttribute('aria-expanded') === 'false')
    await owner.getByRole('button', { name: /展开|Expand/ }).click()
  await page.getByRole('treeitem', { name: 'Weight', exact: true }).click()
  const size = page.locator('.inspector').getByLabel(/^(字号|Font size)$/)
  await size.fill('32'); await size.press('Enter')
  const edited = path.join(scratch.root, 'edited/Edit.sketch')
  await mkdir(path.dirname(edited))
  await exportSketch(app, page, edited)
  const [first] = await render(edited)
  assert.deepEqual(first.ranges.map(r => [r.font.size, r.font.variation]), [
    [32, skia(2.7, .74).variation], [32, skia(1.3, 1.26).variation],
  ])
  await canvas.focus(); await page.keyboard.press('Meta+z')
  await expect(size).toHaveValue('28')
  assert.deepEqual(errors, [])
  console.log('PASS mixed axes, case, paragraph alignment and 1×/2× native pixels')
} finally {
  await closeTestElectron(scratch, app)
}
