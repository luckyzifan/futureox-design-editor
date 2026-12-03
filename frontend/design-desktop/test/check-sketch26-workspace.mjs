// Ghent desktop checks. All input is synthetic and uses a throwaway local profile.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { buildInputs } from '../scripts/build-inputs.mjs'

assert.equal(process.platform, 'darwin', 'The reference shortcuts use the Mac keyboard')
const desktop = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(await readFile(path.join(desktop, 'dist/build-manifest.json'), 'utf8'))
assert.deepEqual(manifest.sources, await buildInputs(path.resolve(desktop, '../..')), 'Rebuild the desktop host')
const { _electron, expect: assertions } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const expect = assertions.configure({ timeout: 10000 })
const scratch = await createTestScratch('sketch26-workspace-')
let app, page
const capture = async name => {
  if (page && process.env.SKETCH_SCREENSHOT_DIR)
    await page.screenshot({ path: path.join(process.env.SKETCH_SCREENSHOT_DIR, name + '.png'), scale: 'css' })
}
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile, { mode: 0o700 })
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    args: [desktop, '--desktop-acceptance-profile=' + profile], cwd: desktop, env: scratch.environment(),
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  async function size(width) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 660), width)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
  }
  await size(1280)
  await page.getByTestId('home-new-design').click({timeout: 90000})
  const shell = page.locator('.editor-shell')
  const canvas = shell.getByTestId('canvas')
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })
  const press = async key => { await canvas.focus(); await page.keyboard.press(key) }
  const switchTo = async (key, mode) => { await press(key); await expect(shell).toHaveAttribute('data-ui-mode', mode) }
  await switchTo('Meta+Alt+s', 'sketch')
  const tree = shell.getByRole('tree')
  const item = id => tree.locator('[data-layer-id="' + id + '"]')
  const selected = tree.locator('[aria-selected=true]')
  const selectedId = async () => {
    await expect(selected).toHaveCount(1)
    return selected.getAttribute('data-layer-id')
  }
  const checkSelection = id => expect(selected).toHaveAttribute('data-layer-id', id)
  const search = shell.locator('.sketch-layer-search input')
  const left = shell.locator('.adaptive-layers-shell')
  const right = shell.locator('.properties-workspace')
  const tools = shell.locator('.sketch-window-tools')
  async function hitTargets() {
    const failures = await shell.locator('.editor-header button, .editor-header summary').evaluateAll(elements =>
      elements.filter(el => {
        if (!el.checkVisibility() || el.disabled) return false
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height) return false
        return !el.contains(document.elementFromPoint(box.left + box.width/2, box.top + box.height/2))
      }).map(el => el.getAttribute('aria-label') || el.className))
    assert.deepEqual(failures, [], 'Toolbar buttons must receive clicks at their center')
  }
  async function draw(key, x, y, w, h) {
    await press(key)
    const origin = await canvas.boundingBox()
    await page.mouse.move(origin.x+x, origin.y+y)
    await page.mouse.down()
    await page.mouse.move(origin.x+x+w, origin.y+y+h, {steps:6})
    await page.mouse.up()
    return selectedId()
  }
  await capture('empty')
  const docs = await left.locator('.sketch-document-list').boundingBox()
  const pages = await left.locator('.layers-pages').boundingBox()
  const layers = await tree.boundingBox()
  assert.ok(docs.y + docs.height <= pages.y + 1, 'Documents precede pages in Ghent')
  assert.ok(pages.y + pages.height <= layers.y + 1, 'Pages precede layers')
  assert.ok(layers.y + layers.height <= (await search.boundingBox()).y + 1, 'Search follows layers')
  assert.equal(Math.round((await left.boundingBox()).width), 230)
  assert.equal(Math.round((await right.boundingBox()).width), 262)
  await hitTargets()
  const frame = await draw('f', 90, 130, 250, 225)
  const one = await draw('r', 125, 165, 70, 38)
  const two = await draw('r', 130, 240, 70, 38)
  assert.notEqual(one, two)
  await expect(item(two)).toHaveAttribute('aria-level','2')
  await expect(canvas.getByTestId('sketch-selection-parent')).toHaveAttribute('data-node-id', frame)
  await expect(canvas.getByTestId('canvas-selection-outline')).toHaveAttribute('stroke','#595bff')
  await expect(tools.locator('.sketch-main-tool')).toHaveCount(0)
  await expect(tools.locator('.sketch-edit-tool')).toBeVisible()
  assert.equal(Math.round((await selected.boundingBox()).height),25)
  await capture('selected')
  await hitTargets()
  const graphic = await draw('g', 450, 130, 170, 185)
  await item(two).click()
  const focus = left.locator('.sketch-focus-list')
  await press('Control+f')
  await expect(focus).toHaveAttribute('aria-pressed','true')
  await expect(item(one)).toBeVisible()
  await expect(item(graphic)).toHaveCount(0)
  await press('Control+f')
  await press('Meta+Alt+1')
  await expect(left).toBeHidden()
  await press('Meta+Alt+f')
  await expect(search).toBeFocused()
  await search.fill('absent')
  await expect(item(two)).toHaveCount(0)
  await press('Meta+Shift+j')
  await checkSelection(two)
  await expect(search).toHaveValue('')
  const zoom = shell.locator('.sketch-window-zoom summary')
  const previousZoom = await zoom.textContent()
  await press('End')
  await checkSelection(graphic)
  await press('End')
  await checkSelection(frame)
  await press('Home')
  await checkSelection(graphic)
  assert.equal(await zoom.textContent(), previousZoom)
  await right.locator('.sketch-container-type').selectOption('section')
  await expect(left.locator('.sketch-section-jump')).toBeVisible()
  await item(one).click()
  await left.locator('.sketch-section-jump select').selectOption(graphic)
  await checkSelection(graphic)
  await press('Meta+z')
  await expect(left.locator('.sketch-section-jump')).toHaveCount(0)
  await item(two).click()
  await press('Meta+Alt+2')
  await press('Meta+Alt+1')
  await expect(left).toBeHidden()
  await expect(right).toBeHidden()
  await switchTo('Meta+Alt+Shift+f', 'figma')
  await expect(left).toBeVisible()
  await expect(right).toBeVisible()
  await expect(tools).toHaveCount(0)
  await expect(search).toHaveCount(0)
  await expect(canvas.getByTestId('canvas-selection-outline')).toHaveAttribute('stroke','#4597f7')
  await switchTo('Meta+Alt+s', 'sketch')
  await expect(left).toBeHidden()
  await expect(right).toBeHidden()
  await press('Meta+Shift+j')
  await checkSelection(two)
  await press('Meta+Alt+2')
  await shell.locator('.locale-switch select').selectOption('en')
  await size(1040)
  await hitTargets()
  await capture('narrow')
  await expect(search).toHaveAttribute('aria-label','Search layers')
  await press('Meta+Shift+z')
  await expect(left.locator('.sketch-section-jump')).toBeVisible()
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({status:'passed', backend:await canvas.locator('.kernel-presentation').getAttribute('data-presentation-backend'),
    dpr: await page.evaluate(() => devicePixelRatio), electron:await app.evaluate(() => process.versions.electron)}))
} catch (error) {
  await capture('error')
  throw error
} finally {
  await closeTestElectron(scratch, app)
}
