// Issue #1777. Author a 106×109 rectangle with radius 20 and an open path in
// the running Electron editor, then export Sketch from the app menu.
// Official Sketch and Figma Desktop are not invoked here.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const { unzipSync, strFromU8 } = client('fflate')
const expect = assertions.configure({ timeout: 15000 })

function layersOf(files) {
  const document = JSON.parse(strFromU8(files['document.json']))
  const reference = document.pages[0]._ref
  const name = reference.endsWith('.json') ? reference : `${reference}.json`
  const page = JSON.parse(strFromU8(files[name]))
  const all = layers => layers.flatMap(layer => [layer, ...all(layer.layers ?? [])])
  return all(page.layers)
}

const scratch = await createTestScratch('sketch-closed-rect-')
const shots = path.join(scratch.root, 'shots')
await mkdir(shots)
let app
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile)
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, `--desktop-acceptance-profile=${profile}`, '--core-cpu-only'],
    env: scratch.environment(),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800))
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.document-transition')).toHaveCount(0, { timeout: 90000 })
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect.poll(async () => page.locator('.editor-shell').getAttribute('data-ui-mode')).toBe('sketch')

  await page.getByRole('button', { name: /^(置入|Insert)$/ }).click()
  await page.getByRole('menuitem', { name: /^(圆角矩形|Rounded Rectangle)$/ }).click()
  // The menu arms the rounded-rectangle draw tool, as in Sketch; the layer
  // comes from the drag below rather than a default-size placement.
  const createBox = await canvas.boundingBox()
  await page.mouse.move(createBox.x + 120, createBox.y + 120)
  await page.mouse.down()
  await page.mouse.move(createBox.x + 266, createBox.y + 229, { steps: 6 })
  await page.mouse.up()
  const inspector = page.locator('[data-workspace-host="sketch-inspector"]')
  const commit = async (label, value) => {
    const input = inspector.getByRole('spinbutton', { name: label, exact: true })
    await input.click()
    await input.fill(String(value))
    await input.press('Enter')
  }
  const cornerLabel = await inspector.getByRole('spinbutton', { name: /^(圆角|Corner radius)$/ }).getAttribute('aria-label')
  await commit('W', 106)
  await commit('H', 109)
  await commit(cornerLabel, 20)
  const geometry = () => page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    let fiber = surface[Object.keys(surface).find(key => key.startsWith('__reactFiber$'))]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    return {
      tool: editor.state.tool,
      nodes: Object.values(editor.state.doc.nodes).map(node => ({
        kind: node.kind,
        name: node.name,
        width: node.width,
        height: node.height,
        radii: node.radii,
        vertices: node.network?.vertices?.length ?? 0,
        edges: node.network?.edges?.length ?? 0,
      })),
    }
  })
  await expect.poll(async () => {
    const state = await geometry()
    const rectangle = state.nodes.find(node => node.kind === 'rectangle')
    return rectangle && rectangle.width === 106 && rectangle.height === 109 && rectangle.radii.every(radius => radius === 20)
  }).toBe(true)
  await page.screenshot({ path: path.join(shots, 'rounded-rectangle.png') })

  await canvas.focus()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await expect.poll(async () => (await geometry()).tool).toBe('pen')
  const box = await canvas.boundingBox()
  const click = async (x, y) => page.mouse.click(box.x + x, box.y + y)
  await click(90, 240)
  await click(210, 250)
  await click(220, 360)
  await page.keyboard.press('Enter')
  await expect.poll(async () => {
    const vector = (await geometry()).nodes.find(node => node.kind === 'vector')
    return Boolean(vector && vector.vertices >= 3 && vector.edges === vector.vertices - 1)
  }).toBe(true)
  await page.screenshot({ path: path.join(shots, 'open-path.png') })

  const output = path.join(scratch.root, 'menu-export.sketch')
  const downloaded = app.evaluate(({ BrowserWindow }, file) => new Promise((resolve, reject) => {
    const session = BrowserWindow.getAllWindows()[0].webContents.session
    const timer = setTimeout(() => reject(Error('Timed out waiting for .sketch export')), 60000)
    session.once('will-download', (_, item) => {
      item.setSavePath(file)
      item.once('done', (_, status) => {
        clearTimeout(timer)
        if (status === 'completed') resolve(status)
        else reject(Error(`Sketch export ${status}`))
      })
    })
  }), output)
  await page.locator('.editor-header button.brand').click()
  await page.getByRole('button', { name: /导出 Sketch（兼容格式）|Export Sketch \(compatibility\)/ }).click()
  await downloaded

  const files = unzipSync(await readFile(output))
  const layers = layersOf(files)
  const rectangles = layers.filter(layer => layer._class === 'rectangle')
  const rounded = rectangles.find(layer => layer.frame?.width === 106 && layer.frame?.height === 109)
  assert.ok(rounded, 'menu export did not contain the 106×109 rectangle')
  assert.equal(rounded.isClosed, true)
  assert.equal(rounded.fixedRadius, 20)
  assert.deepEqual(rounded.points.map(point => point.cornerRadius), [20, 20, 20, 20])
  for (const rectangle of rectangles) assert.equal(rectangle.isClosed, true, rectangle.name)
  const open = layers.find(layer => layer._class === 'shapePath' && layer.isClosed === false)
  assert.ok(open, 'menu export did not keep an open shapePath')
  assert.ok(open.points.length >= 3)
  const summary = {
    rectangles: rectangles.map(layer => ({
      name: layer.name,
      width: layer.frame?.width,
      height: layer.frame?.height,
      isClosed: layer.isClosed,
      cornerRadius: layer.points?.map(point => point.cornerRadius),
    })),
    openPath: { points: open.points.length, isClosed: open.isClosed },
    pageErrors: errors,
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify(summary, null, 2))
  const artifacts = '/opt/cursor/artifacts'
  await mkdir(artifacts, { recursive: true })
  await copyFile(path.join(shots, 'rounded-rectangle.png'), path.join(artifacts, 'sketch-closed-rounded-rectangle.png'))
  await copyFile(path.join(shots, 'open-path.png'), path.join(artifacts, 'sketch-closed-open-path.png'))
  console.log('PASS Electron menu export closes the 106×109 radius-20 rectangle and keeps the pen path open')
} finally {
  await closeTestElectron(scratch, app)
  if (process.env.KEEP_SKETCH_CLOSED_RECT_SCRATCH !== '1') await scratch.remove()
}
