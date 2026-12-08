import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from '../scripts/lib/high-zoom-contract.mjs'

const desktop = electronAppDirectory(import.meta.url)
const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop, '../..')), 'Rebuild Electron first')
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const { zipSync, strToU8 } = client('fflate')
const expect = assertions.configure({ timeout: 30000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const uid = n => `10000000-0000-4000-8000-00000000000${n}`
const rect = (x, y, width, height) => ({ _class: 'rect', x, y, width, height })
const color = (red, green, blue) => ({ _class: 'color', red, green, blue, alpha: 1 })
const fill = color => ({ _class: 'fill', isEnabled: true, fillType: 0, color })
const border = (color, [topInset, rightInset, bottomInset, leftInset]) => ({
  ...fill(color), _class: 'border', position: 1, thickness: 16,
  sides: { _class: 'MSImmutableStyleBorderSides', topInset, rightInset, bottomInset, leftInset },
})
function fixture() {
  const rectangle = (id, name, frame, fills, borders = []) => ({
    _class: 'rectangle', do_objectID: id, name, frame, style: { _class: 'style', fills, borders },
    points: ['{0, 0}', '{1, 0}', '{1, 1}', '{0, 1}'].map(point => ({ _class: 'curvePoint', point, curveMode: 1, cornerRadius: 0 })),
  })
  const layers = [
    rectangle(uid(3), 'Borders', rect(0, 0, 160, 160), [fill(color(1, 1, 1))], [
      border(color(1, 0, 0), [16, 16, 0, 16]),
      border(color(0, 0, 1), [16, 0, 16, 16]),
    ]),
    {
      _class: 'group', name: 'Frame', do_objectID: uid(4), frame: rect(208, 0, 160, 160),
      groupBehavior: 1, clippingBehavior: 1,
      style: { _class: 'style', fills: [], corners: { _class: 'MSImmutableStyleCorners', style: 0, radii: [56, 0, 56, 0] } },
      layers: [rectangle(uid(5), 'Black child', rect(-16, -16, 192, 192), [fill(color(0, 0, 0))])],
    },
  ]
  const files = {
    'meta.json': { version: 197, compatibilityVersion: 99, appVersion: '2026.4.1', build: 238420 },
    'user.json': {},
    'document.json': { _class: 'document', do_objectID: uid(1), colorSpace: 1, pages: [
      { _class: 'MSJSONFileReference', _ref: 'pages/' + uid(2), _ref_class: 'MSImmutablePage' },
    ] },
    ['pages/' + uid(2) + '.json']: { _class: 'page', do_objectID: uid(2), name: 'Control', layers },
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(JSON.stringify(v))])), { mtime: new Date(2026, 0, 1) })
}

const scratch = await createTestScratch('sketch-border-electron-')
let app
try {
  const file = path.join(scratch.root, 'Borders.sketch')
  const bytes = fixture()
  await writeFile(file, bytes)
  app = await _electron.launch({
    executablePath, args: [desktop, '--desktop-isolated-profile'], cwd: desktop,
    env: scratch.environment(), timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(1280, 840)
    window.webContents.setBackgroundThrottling(false)
    window.showInactive()
  })
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 60000 })
  await page.locator('input[type=file][accept*=".fd"]').setInputFiles(file)
  const row = page.getByTestId('layer-' + uid(3))
  await expect(row).toBeVisible({ timeout: 60000 })
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  const layout = name => page.locator('.ui-mode-switch').getByRole('button', { name, exact: true }).click()
  await layout('Sketch')
  await row.click()
  const sides = n => page.getByLabel(`边框 ${n} 边`, { exact: true })
  const canvas = page.getByTestId('canvas')
  const frames = []
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true')
  if (await notice.isVisible()) await notice.click()
  // Fit the entire 368-by-160 fixture and wait for that camera, not the
  // previous document's startup camera or a transition between layouts.
  await canvas.focus()
  await page.keyboard.press('ControlOrMeta+1')
  const visible = await canvas.boundingBox()
  // Ghent applies a margin of 25 document points on each edge, before scaling.
  const fit = visible.width / (368 + 50)
  await expect.poll(async () => Number(await canvas.locator('.kernel-presentation')
    .getAttribute('data-camera-zoom'))).toBeCloseTo(fit, 4)

  // Sample away from overlays, corner handles and antialiased boundaries.
  // Use the actual window screenshot, after the renderer and revision agree.
  const verify = async (step, blueSide, alsoTop = false) => {
    await page.mouse.move(16, 100)
    const { current } = await waitForNativeZoomFrame(page)
    assertNativeZoomFrame(current)
    const camera = current.presentation.find(p => p.presentationReady === 'true' && p.presentationBackend === 'gpu')
    const box = await canvas.boundingBox()
    const points = [[55, 152], [152, 55], [8, 55], [55, 8], [216, 8], [360, 8], [360, 152], [216, 152], [284, 82], [188, 54]]
      .map(([x, y]) => [
        Math.floor(box.x + Number(camera.cameraX) + x * Number(camera.cameraZoom)),
        Math.floor(box.y + Number(camera.cameraY) + y * Number(camera.cameraZoom)),
      ])
    assert.ok(points.every(([x, y]) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height))
    let png, rgb
    await expect.poll(async () => {
      png = await page.screenshot({ scale: 'css' })
      rgb = await page.evaluate(async ({ png, points }) => {
        const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        const surface = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
        surface.drawImage(bitmap, 0, 0)
        bitmap.close()
        return points.map(([x, y]) => Array.from(surface.getImageData(x, y, 1, 1).data).slice(0, 3))
      }, { png: png.toString('base64'), points })
      const paper = rgb.at(-1), black = [0, 0, 0], white = [255, 255, 255], blue = [0, 0, 255]
      const wanted = [[255, 0, 0], blueSide === 'right' ? blue : white, blueSide === 'left' ? blue : white,
        alsoTop ? blue : white, paper, black, paper, black, black]
      const misses = wanted.flatMap((color, i) => color.some((channel, c) => Math.abs(channel - rgb[i][c]) > 8)
        ? [{ point: points[i], actual: rgb[i], wanted: color }] : [])
      if (paper.every(c => c <= 8)) misses.push('missing backdrop')
      return misses
    }, { message: step, timeout: 20000 }).toEqual([])
    frames.push({ step, dpr: current.dpr, zoom: Number(camera.cameraZoom), rgb, sha256: hash(png) })
  }

  await expect(sides(1)).toHaveValue('bottom')
  await expect(sides(2)).toHaveValue('right')
  await verify('import', 'right')
  await sides(2).selectOption('left')
  await verify('second border', 'left')
  await canvas.focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(sides(2)).toHaveValue('right')
  await verify('undo', 'right')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(sides(2)).toHaveValue('left')
  await verify('redo', 'left')
  await sides(2).selectOption('custom')
  const top = page.getByRole('spinbutton', { name: '上边粗细', exact: true })
  await top.fill('16')
  await top.press('Enter')
  await expect(sides(1)).toHaveValue('bottom')
  await verify('custom', 'left', true)
  await layout('Figma')
  await expect(sides(1)).toHaveCount(0)
  await layout('Sketch')
  await expect(sides(1)).toHaveValue('bottom')
  await expect(sides(2)).toHaveValue('custom')
  await verify('layout return', 'left', true)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ backend: 'WebGPU', manifest: hash(manifest), source: hash(bytes), frames }))
} finally {
  await closeTestElectron(scratch, app, app?.process())
}
