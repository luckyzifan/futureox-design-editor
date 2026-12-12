// Issue #2360. Real macOS Electron window: the legacy 117 document, opened
// from disk through the product's own import path, paints the archived white
// backing of its nested artboards on the presented canvas.
import assert from 'node:assert/strict'
import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 120_000 })
const fixture = new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url)
const NESTED = '58D4BBDB-91C5-40D0-BF1C-BD41F692F340'
// Artboard-local points that Sketch paints white behind a nested artboard,
// and one just outside the backing.
// Each backed point sits in a 19×19 all-white neighbourhood of the native
// export and was dark before the fix.
const BACKED = [[82, 217], [55, 351], [291, 361]]
const OUTSIDE = [30, 331]

// 8-bit non-interlaced PNG to RGBA rows; enough for a canvas screenshot.
function pngPixels(buffer) {
  let at = 8, width = 0, height = 0, bpp = 0
  const idat = []
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at), type = buffer.toString('latin1', at + 4, at + 8)
    const data = buffer.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      assert.equal(data[8], 8, '8-bit PNG'); assert.equal(data[12], 0, 'non-interlaced PNG')
      bpp = data[9] === 6 ? 4 : 3
      assert.ok(data[9] === 6 || data[9] === 2, 'RGB(A) PNG')
    } else if (type === 'IDAT') idat.push(data)
    at += 12 + length
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * bpp, out = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[y * stride + i - bpp] : 0
      const b = y ? out[(y - 1) * stride + i] : 0
      const c = y && i >= bpp ? out[(y - 1) * stride + i - bpp] : 0
      let value = raw[y * (stride + 1) + 1 + i]
      if (filter === 1) value += a
      else if (filter === 2) value += b
      else if (filter === 3) value += (a + b) >> 1
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      } else assert.equal(filter, 0, 'PNG filter')
      out[y * stride + i] = value & 255
    }
  }
  return { width, height, bpp, data: out }
}

const scratch = await createTestScratch('nested-backing-')
let app
try {
  const file = path.join(scratch.root, '117.sketch')
  await copyFile(fixture, file)
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true, cwd: desktop, args: [desktop, '--desktop-acceptance-profile=' + profile], env: scratch.environment(),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(120_000)
  const errors = []
  page.on('console', message => { if (message.type() === 'error') { errors.push(message.text()); console.error(message.text()) } })
  page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 660))
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.getByTestId('home-new-design')).toBeEnabled()
  await page.locator('.local-home').getByRole('button', { name: 'Sketch', exact: true }).click()
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)

  const canvas = page.getByTestId('canvas')
  const presentation = canvas.locator('.kernel-presentation')
  await expect(page.getByRole('tree').locator('[data-layer-id]').first()).toBeVisible()
  await expect(page.locator('.document-transition')).toHaveCount(0)
  await expect(presentation).toHaveAttribute('data-presentation-ready', 'true')
  const backend = await presentation.getAttribute('data-presentation-backend')
  const notice = page.locator('.import-notice button')
  if (await notice.isVisible()) await notice.click()
  const before = await presentation.getAttribute('data-camera-zoom')
  await canvas.focus()
  await page.keyboard.press('Meta+1')
  // The fitted camera shows a preview frame first and settles a moment later.
  await expect.poll(async () => (await presentation.getAttribute('data-presentation-ready')) === 'true'
    && (await presentation.getAttribute('data-camera-zoom')) !== before, { timeout: 120_000 }).toBe(true)

  // The imported document as the product holds it: board origin and the fill.
  const imported = await canvas.evaluate((element, nested) => {
    let fiber = element[Object.keys(element).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor, doc = editor.state.doc, page = doc.pages.find(p => p.id === editor.state.page)
    const board = page.children.map(id => doc.nodes[id]).find(node => node.name === '117' && node.kind === 'frame')
    const fills = doc.nodes[nested]?.fills.map(fill => fill.color) ?? []
    return { x: board.transform[4], y: board.transform[5], width: board.width, height: board.height, fills }
  }, NESTED)
  assert.deepEqual([imported.width, imported.height], [1922, 1080])
  assert.deepEqual(imported.fills, ['#ffffff'], 'the nested artboard carries its archived background')

  const camera = {
    x: Number(await presentation.getAttribute('data-camera-x')),
    y: Number(await presentation.getAttribute('data-camera-y')),
    zoom: Number(await presentation.getAttribute('data-camera-zoom')),
  }
  const shot = pngPixels(await canvas.screenshot({ scale: 'css' }))
  const average = ([px, py]) => {
    const cx = Math.round(camera.x + (imported.x + px) * camera.zoom), cy = Math.round(camera.y + (imported.y + py) * camera.zoom)
    const sum = [0, 0, 0]
    let count = 0
    for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
      if (x < 0 || y < 0 || x >= shot.width || y >= shot.height) continue
      const at = (y * shot.width + x) * shot.bpp
      sum[0] += shot.data[at]; sum[1] += shot.data[at + 1]; sum[2] += shot.data[at + 2]; count++
    }
    return { canvas: [cx, cy], rgb: sum.map(value => Math.round(value / count)) }
  }
  const backed = BACKED.map(average), outside = average(OUTSIDE)
  for (const sample of backed) assert.ok(Math.min(...sample.rgb) >= 235, `white backing missing at ${sample.canvas}: ${sample.rgb}`)
  assert.ok(Math.max(...outside.rgb) < 110, `the control point should stay on the dark image: ${outside.rgb}`)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ status: 'passed', backend, backendNote: backend === 'gpu' ? 'hardware presentation' : 'not the hardware presentation',
    nestedFills: imported.fills, camera, backed, outside }))
} finally {
  await closeTestElectron(scratch, app)
}
