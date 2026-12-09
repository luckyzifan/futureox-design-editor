// Sketch 2026.4.1 keyboard, canvas, menu, and inspector paths in the built desktop host.
// Run after building with node scripts/run-test.mjs -- node frontend/design-desktop/test/check-sketch26-editing.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'

assert.equal(process.platform, 'darwin', 'The Ghent shortcut and menu oracle requires macOS')
const desktop = electronAppDirectory(import.meta.url)
const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop, '../..')), 'Rebuild the desktop host for this source')
const { _electron, expect: assertions } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const scratch = await createTestScratch('sketch26-editing-')
let app
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile, { mode: 0o700 })
  app = await _electron.launch({
    executablePath, args: [desktop, '--desktop-acceptance-profile=' + profile],
    cwd: desktop, env: scratch.environment(), timeout: 60000,
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 820))
  await page.getByTestId('home-new-design').click({ timeout: 90000 })
  const shell = page.locator('.editor-shell')
  await expect(shell).toBeVisible({ timeout: 90000 })
  const layout = async mode => {
    await page.locator('.ui-mode-switch').getByRole('button', { name: mode, exact: true }).click()
    await expect(shell).toHaveAttribute('data-ui-mode', mode.toLowerCase())
  }
  await layout('Sketch')
  const canvas = shell.getByTestId('canvas')
  const tree = shell.getByRole('tree')
  const row = id => tree.locator(`[data-layer-id="${id}"]`)
  const selected = tree.locator('[data-layer-id][aria-selected=true]')
  const id = async () => {
    await expect(selected).toHaveCount(1)
    return selected.getAttribute('data-layer-id')
  }
  const shortcut = async chord => { await canvas.focus(); await page.keyboard.press(chord) }
  const draw = async (key, tool, x, y, width, height) => {
    await shortcut(key)
    await expect(canvas).toHaveClass(new RegExp('canvas-' + tool))
    const box = await canvas.boundingBox()
    await page.mouse.move(box.x + x, box.y + y)
    await page.mouse.down()
    await page.mouse.move(box.x + x + width, box.y + y + height, { steps: 8 })
    await page.mouse.up()
    await expect(canvas).toHaveClass(/canvas-select/)
  }
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 60000 })
  await expect.poll(() => app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu().items.flatMap(menu => menu.submenu?.items ?? [])
    return items.filter(item => item.accelerator === 'Control+S' || item.accelerator === 'S').map(item => item.accelerator).sort()
  })).toEqual(['Control+S', 'S'])
  await draw('f', 'frame', 85, 180, 110, 140)
  const sourceFrame = await id()
  await draw('r', 'rectangle', 110, 210, 45, 32)
  const child = await id()
  await expect(row(child)).toHaveAttribute('aria-level', '2')
  await shortcut('Meta+g')
  await shortcut('Enter')
  await expect(selected).toHaveAttribute('data-layer-id', child)
  await expect(row(child)).toHaveAttribute('aria-level', '3')
  await canvas.focus()
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const move = Menu.getApplicationMenu().getMenuItemById('sketch-move-to-frame')
    if (!move?.enabled) throw Error('Arrange > Move to Frame is unavailable')
    move.click(move, BrowserWindow.getAllWindows()[0])
  })
  await expect(row(child)).toHaveAttribute('aria-level', '2')
  await shortcut('Meta+z')
  await expect(row(child)).toHaveAttribute('aria-level', '3')
  await shortcut('Meta+z')
  await expect(row(child)).toHaveAttribute('aria-level', '2')
  await shortcut('Meta+z')
  await expect(row(child)).toHaveCount(0)
  console.log('PASS native Move to Frame and undo')

  await draw('f', 'frame', 270, 180, 110, 140)
  const targetFrame = await id()
  const openPreview = async frame => {
    const [player] = await Promise.all([app.waitForEvent('window'), shortcut('Meta+p')])
    await expect(player.getByRole('combobox', { name: /预览画框|Preview frame/ })).toHaveValue(frame, { timeout: 60000 })
    return player
  }
  const closePreview = async player => {
    // keyDown destroys the native window; Chromium can reject keyUp once
    // the target is gone. Only accept that result after observing 'close'.
    const [, keyError] = await Promise.all([
      player.waitForEvent('close'),
      player.keyboard.press('Escape').catch(error => error),
    ])
    assert.ok(player.isClosed())
    if (keyError && !keyError.message.includes('Target page, context or browser has been closed')) throw keyError
    await page.bringToFront()
  }
  await closePreview(await openPreview(targetFrame))
  await row(sourceFrame).click()
  await shortcut('i')
  const popup = page.locator('.sketch-prototype-popup')
  await expect(popup).toBeVisible()
  await expect(canvas.getByTestId('sketch-wire-target')).toBeVisible()
  const box = await canvas.boundingBox()
  await page.mouse.click(box.x + 325, box.y + 245)
  await expect(popup.getByRole('combobox', { name: /链接到|Link to/ })).toHaveValue(targetFrame)
  await expect(canvas.getByTestId('prototype-link')).toHaveCount(1)
  const player = await openPreview(sourceFrame)
  await player.keyboard.press('Shift+1')
  await expect(player.getByRole('combobox', { name: /显示模式|Display mode/ })).toHaveValue('width')
  await closePreview(player)
  await shortcut('Escape')
  await expect(popup).toHaveCount(0)
  await shortcut('Meta+z')
  await shortcut('Meta+z')
  await expect(row(targetFrame)).toHaveCount(0)
  await shortcut('Meta+z')
  await expect(row(sourceFrame)).toHaveCount(0)
  console.log('PASS selected preview, I wire, start point, display mode, cancel and undo')

  await draw('r', 'rectangle', 200, 180, 100, 60)
  const shape = await id()
  await draw('s', 'section', 140, 120, 220, 180)
  const outline = canvas.locator('[data-section-outline]')
  await expect(outline).toHaveCount(1)
  const drawn = await id()
  await expect(outline).toHaveAttribute('data-section-outline', drawn)
  await expect(canvas.locator(`[data-frame-title="${drawn}"]`)).toHaveAttribute('font-weight', 'bold')
  await shortcut('Enter')
  await expect(selected).toHaveAttribute('data-layer-id', shape)
  await shortcut('Meta+z')
  await expect(outline).toHaveCount(0)
  await row(shape).click()
  await shortcut('Control+s')
  await expect(outline).toHaveCount(1)
  const wrappedWidth = Number(await outline.getAttribute('width'))
  await shortcut('Enter')
  await expect(selected).toHaveAttribute('data-layer-id', shape)
  await shortcut('Meta+d')
  await expect.poll(async () => Number(await outline.getAttribute('width'))).toBeGreaterThan(wrappedWidth)
  await shortcut('Meta+z')
  await expect(outline).toHaveAttribute('width', String(wrappedWidth))
  await shortcut('Meta+z')
  await expect(outline).toHaveCount(0)
  console.log('PASS section drawing, grouping, tiling and undo')

  await row(shape).click()
  await shortcut('Meta+y')
  const create = page.getByRole('dialog', { name: /创建组件|Create Component/ })
  await create.getByRole('textbox', { name: /组件名称|Component name/ }).fill('Button')
  const destination = create.locator('select')
  await destination.selectOption({ index: 1 })
  await create.locator('button[type=submit]').click()
  await expect(create).toHaveCount(0)
  const instance = await id()
  await shortcut('Meta+Enter')
  await expect(selected).not.toHaveAttribute('data-layer-id', instance)
  const main = await id()
  await shortcut('Meta+y')
  await expect(outline).toHaveCount(1)
  const set = await id()
  assert.notEqual(set, main)
  await expect(outline).toHaveAttribute('data-section-outline', set)
  await expect(canvas.locator('[data-sketch-add-variant]')).toBeVisible()
  const second = canvas.locator('[data-variant-owner]').filter({ hasText: /^(值|Value) 2$/ })
  await expect(second).toHaveCount(1)
  const variant = await second.getAttribute('data-variant-owner')
  await row(instance).click()
  const property = shell.getByRole('combobox', { name: /^(变体 属性|Variant Property) 1$/ })
  const source = shell.locator('.component-panel select[aria-label="替换组件"], .component-panel select[aria-label="Replace component"]')
  await expect(property).toHaveValue(/^(值|Value) 1$/)
  await property.selectOption({ index: 1 })
  await expect(property).toHaveValue(/^(值|Value) 2$/)
  await expect(source).toHaveValue(variant)
  await shortcut('Meta+z')
  await expect(property).toHaveValue(/^(值|Value) 1$/)
  await expect(source).toHaveValue(main)
  await shortcut('c')
  const picker = page.getByRole('dialog', { name: /置入组件|Insert Component/ })
  await expect(picker.getByText('Button', { exact: true })).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  console.log('PASS component creation, add variant, instance switch, undo and component picker')

  await layout('Figma')
  await shortcut('s')
  await expect(canvas).toHaveClass(/canvas-slice/)
  await layout('Sketch')
  await shortcut('s')
  await expect(canvas).toHaveClass(/canvas-section/)
  await expect(outline).toHaveCount(1)
  assert.deepEqual(errors, [])
  console.log('PASS independent S shortcuts', { manifest: createHash('sha256').update(manifest).digest('hex') })
} finally {
  await closeTestElectron(scratch, app)
}
