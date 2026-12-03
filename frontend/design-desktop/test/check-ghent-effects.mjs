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
const fade = () => ({ _class: 'graphicsContextSettings', opacity: 1, blendMode: 0, isProgressive: true,
  gradient: { _class: 'gradient', gradientType: 0, from: '{0, 0.5}', to: '{1, 0.5}', elipseLength: 0,
    stops: [0, 1].map(i => ({ _class: 'gradientStop', position: i, color: rgb(1, 1, 1, 1-i) })),
  },
})
function fixture() {
  const layer = rectangle(8, box(8, 8, 48, 36))
  layer.style.contextSettings = fade()
  layer.style.shadows = [{ _class: 'shadow', isEnabled: true, offsetX: -6, offsetY: 8, blurRadius: 0, spread: 0, color: rgb(0, 0, 0) }]
  const vector = rectangle(9, box(280, 0, 48, 36))
  vector.style.contextSettings = fade()
  vector.exportOptions = options('svg', true)
  vector.name = 'Vector'
  const gradient = rectangle(10, box(340, 0, 64, 48))
  gradient.name = 'Gradient'
  gradient.exportOptions = options('png')
  gradient.style.fills[0].fillType = 1
  gradient.style.fills[0].gradient = { ...fade().gradient, colorInterpolation: 0,
    stops: [rgb(1, 0, 0, 0), rgb(0, 1, 0), rgb(0, 0, 1, 0.5)].map(
      (color,i) => ({ _class:'gradientStop', color, position: i / 2 })),
  }
  const mixed = rectangle(11, box(420, 0, 48, 48))
  mixed.name = 'Mixed'
  mixed.exportOptions = options('png')
  mixed.points.forEach((point, i) => { point.cornerStyle = i; point.cornerRadius = 16 })
  const child = rectangle(13, box(12, 12, 40, 40))
  child.rotation = 45
  child.style.corners = { _class:'MSImmutableStyleCorners', style: 0, radii: [16.2842712474619], prefersConcentric: true }
  for (const point of child.points) point.cornerRadius = 16.2842712474619
  const parent = frame(12, 'Angles', 510, [child])
  parent.style.corners = { _class:'MSImmutableStyleCorners', style: 0, radii: [20] }
  parent.exportOptions = options('png')
  const layers = [
    vector, gradient, mixed, parent,
    frame(3, 'Trim', 0, [rectangle(4, box(7, 11, 48, 36))]),
    frame(5, 'Empty', 72, []),
    { ...frame(7, 'Fade', 200, [layer]), exportOptions: options('png') },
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
  // The native SVG has no mask for this opacity gradient. Our vector
  // export keeps the canvas appearance explicitly through an SVG mask.
  viewport(await readFile(path.join(dir, 'Vector.svg'), 'utf8'), '48 36')
  const faded = await readFile(path.join(dir, 'Fade.png'))
  assert.deepEqual([faded.readUInt32BE(16), faded.readUInt32BE(20)], [64, 64])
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
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 60000 })
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await row(3).click()
  const panel = page.getByRole('region', { name: '图层导出设置' })
  const generate = panel.getByRole('button', { name: '预览并导出此图层', exact: true })
  const format = panel.getByLabel('导出格式 1', { exact: true })
  const trim = panel.getByLabel('修剪透明像素')
  const outputs = []
  async function download(name) {
    const destination = path.join(scratch.root, String(outputs.length) + '-' + name)
    await app.evaluate(({ BrowserWindow }, args) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      globalThis.ghentDownload = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Export download timed out')), 20000)
        contents.session.once('will-download', (event, item, owner) => {
          if (owner !== contents || item.getFilename() !== args.name) {
            event.preventDefault()
            clearTimeout(timer)
            reject(Error('Unexpected download'))
            return
          }
          item.setSavePath(args.destination)
          item.once('done', (_, state) => {
            clearTimeout(timer)
            if (state === 'completed') resolve()
            else reject(Error('Download ' + state))
          })
        })
      })
      void globalThis.ghentDownload.catch(() => {})
    }, { name, destination })
    await panel.getByRole('link', { name, exact: true }).click()
    await app.evaluate(async () => { await globalThis.ghentDownload; delete globalThis.ghentDownload })
    return readFile(destination)
  }
  async function svg(name, expected) {
    await generate.click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
    const source = (await download(name)).toString('utf8')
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
  await row(7).click()
  await generate.click()
  await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
  const observed = await panel.getByAltText('图层导出预览 1').evaluate(async img => {
    await img.decode()
    const ctx = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [[4, 18], [32, 20], [32, 49]].map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data))
  })
  assert.deepEqual(observed[0], [0, 0, 0, 255])
  assert.equal(observed[1][0], 255)
  assert.equal(observed[2][0], 0)
  for (const pixel of observed.slice(1)) assert.ok(Math.abs(pixel[3] - 125) <= 5)
  outputs.push({ name: 'Fade.png', observed })
  await row(9).click()
  const vector = await svg('Vector.svg', '48 36')
  assert.ok(vector.includes('mask="url(#fade-'))
  const alpha = await panel.getByAltText('图层导出预览 1').evaluate(async img => {
    await img.decode()
    const ctx = new OffscreenCanvas(48, 36).getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [0,24,47].map(x => ctx.getImageData(x, 16, 1, 1).data[3])
  })
  assert.ok(alpha[0] >= 248 && Math.abs(alpha[1]-125) <= 5 && alpha[2] <= 8, String(alpha))
  await format.selectOption('pdf-vector')
  await generate.click()
  await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
  const pdf = await download('Vector.pdf')
  assert.ok(pdf.includes('/SMask << /S /Luminosity'))
  assert.ok(!pdf.includes('/Subtype /Image'))
  outputs.push({ name: 'Vector.pdf', sha256: digest(pdf), svgAlpha: alpha })
  await row(10).click()
  await expect(page.getByLabel('渐变插值', { exact: true })).toHaveValue('classic')
  await generate.click()
  await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
  const gradientPixel = await panel.getByAltText('图层导出预览 1').evaluate(async img => {
    await img.decode()
    const ctx = new OffscreenCanvas(64, 48).getContext('2d')
    ctx.drawImage(img, 0, 0)
    return Array.from(ctx.getImageData(16, 24, 1, 1).data)
  })
  assert.ok(gradientPixel.every((channel,i) => Math.abs(channel - [125,132,0,131][i]) <= 3), String(gradientPixel))
  outputs.push({ name: 'Gradient.png', gradientPixel })
  await row(11).click()
  const cornerStyle = page.getByLabel('圆角样式', { exact: true })
  await expect(cornerStyle).toHaveValue('mixed')
  const corners = async expected => {
    await generate.click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件')
    const alpha = await panel.getByAltText('图层导出预览 1').evaluate(async img => {
      await img.decode()
      const ctx = new OffscreenCanvas(48, 48).getContext('2d')
      ctx.drawImage(img, 0, 0)
      return [[9, 9], [38, 9], [38, 38], [9, 38]].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3])
    })
    assert.deepEqual(alpha, expected)
    outputs.push({ name: 'Mixed.png', alpha })
  }
  await corners([0, 255, 0, 255])
  await cornerStyle.selectOption('rounded')
  await corners([255, 255, 255, 255])
  await page.getByTestId('canvas').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(cornerStyle).toHaveValue('mixed')
  await corners([0, 255, 0, 255])
  await row(12).click()
  const radius = page.getByRole('spinbutton', { name: '圆角', exact: true })
  await radius.fill('26')
  await radius.press('Enter')
  if (await row(12).getAttribute('aria-expanded') === 'false')
    await row(12).getByRole('button', { name: /展开.*Angles/ }).click()
  await row(13).click()
  await expect(cornerStyle).toHaveValue('auto')
  await expect(radius).toHaveAttribute('placeholder', '22.28')
  outputs.push({ name: 'Rotated Auto', resolved: await radius.getAttribute('placeholder') })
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
