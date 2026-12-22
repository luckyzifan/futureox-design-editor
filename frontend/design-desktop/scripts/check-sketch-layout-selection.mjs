import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from './lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { acceptanceChord, commandModifier, sketchAcceptanceLaunchArgs } from './lib/acceptance-host.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const { _electron, expect: assertions } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const scratch = await createTestScratch('sketch-layout-selection-')
const profile = path.join(scratch.root, 'profile')
let app
let failure
try {
  await mkdir(profile, { mode: 0o700 })
  app = await _electron.launch({
    executablePath, args: sketchAcceptanceLaunchArgs(desktop, profile),
    cwd: desktop, env: scratch.environment(), timeout: 60000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const size = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, dimensions) => {
      BrowserWindow.getAllWindows()[0].setContentSize(...dimensions)
    }, [width, height])
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
  }
  await size(1280, 660)
  await page.getByTestId('home-new-design').click({ timeout: 90000 })
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 90000 })
  await page.locator('.editor-header .ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  const shell = page.locator('.editor-shell[data-ui-mode="sketch"]')
  const canvas = shell.getByTestId('canvas')
  const tree = shell.getByRole('tree')
  const rows = tree.getByRole('treeitem')
  const selected = tree.locator('[aria-selected=true]')
  const expectSelection = (...ids) => expect.poll(() =>
    selected.evaluateAll(elements => elements.map(el => el.dataset.layerId).sort())
  ).toEqual([...ids].sort())
  const search = shell.locator('.sketch-layer-search input')
  const pages = shell.locator('.layers-pages')
  const filters = shell.locator('.sketch-layer-filters summary')
  const inspector = shell.locator('[data-workspace-host="sketch-inspector"]')
  async function checkSidebar() {
    const searchBox = await search.boundingBox(), pagesBox = await pages.boundingBox(), treeBox = await tree.boundingBox()
    assert.ok(searchBox && pagesBox && treeBox)
    const documentsBox = await shell.locator('.sketch-document-list').boundingBox()
    assert.ok(documentsBox && documentsBox.y + documentsBox.height <= pagesBox.y + 1, 'Documents precede pages')
    assert.ok(treeBox.y + treeBox.height <= searchBox.y + 1, 'Search follows the layer tree')
    assert.ok(pagesBox.y + pagesBox.height <= treeBox.y + 1, 'Pages precede the layer tree')
    await filters.click()
    const option = shell.locator('[data-layer-filter=shape]')
    await expect(option).toBeVisible()
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(option).toBeHidden()
    await expect(filters).toBeFocused()
    await shell.getByTestId('clear-layer-filters').click()
    await expect(search).toBeFocused()
  }
  await checkSidebar()
  await expect(rows).toHaveCount(0)
  await expect(inspector.getByRole('tablist')).toHaveCount(0)
  await expect(inspector.getByRole('button', { name: '色彩配置文件', exact: true })).toBeVisible()
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 60000 })
  const bounds = await canvas.boundingBox()
  assert.ok(bounds)
  const point = (x, y) => [bounds.x + x, bounds.y + y]
  await canvas.focus()
  const ids = []
  for (const x of [110, 245, 380]) {
    await page.keyboard.press('r')
    await page.mouse.move(...point(x, 180))
    await page.mouse.down()
    await page.mouse.move(...point(x + 65, 230), { steps: 5 })
    await page.mouse.up()
    await expect(rows).toHaveCount(ids.length + 1)
    await expect(selected).toHaveCount(1)
    ids.push(await selected.getAttribute('data-layer-id'))
  }
  const [back, middle, front] = ids
  await page.mouse.click(...point(500, 375))
  await expectSelection()
  await page.keyboard.press('Tab')
  await expectSelection(back)
  await expect(shell.locator('#sketch-show-prototype')).toBeVisible()
  await page.keyboard.press('Tab')
  await expectSelection(front)
  await page.mouse.click(...point(500, 375))
  await page.keyboard.press('Shift+Tab')
  await expectSelection(front)
  await page.keyboard.press('Tab')
  await expectSelection(middle)
  await page.mouse.click(...point(135, 202))
  await page.keyboard.down('Shift')
  await page.mouse.click(...point(270, 202))
  await page.keyboard.up('Shift')
  await expectSelection(back, middle)
  await page.keyboard.press(acceptanceChord('g'))
  await expect(selected).toHaveCount(1)
  const group = await selected.getAttribute('data-layer-id')
  assert.ok(group && !ids.includes(group))
  await page.keyboard.press('Enter')
  await expectSelection(back, middle)
  await page.keyboard.press('Tab')
  await expectSelection(middle)
  await page.keyboard.press('Escape')
  await expectSelection()
  await page.mouse.click(...point(135, 202))
  await expectSelection(group)
  await page.keyboard.press('Enter')
  await expectSelection(back, middle)
  await page.keyboard.press('Tab')
  await expectSelection(middle)
  await page.keyboard.press('Shift+Enter')
  await expectSelection(group)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Shift+Tab')
  await expectSelection(back)
  await page.keyboard.press(acceptanceChord('Alt+f'))
  await expect(search).toBeFocused()
  const name = await tree.locator('[data-layer-id="' + group + '"]').getAttribute('aria-label')
  await search.fill(name)
  await expect(tree.locator('[data-layer-id="' + front + '"]')).toHaveCount(0)
  await shell.getByTestId('sketch-pages-toggle').click()
  await expect(search).toHaveValue(name)
  await expect(pages.locator('.page-list-body')).toBeHidden()
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await shell.getByTestId('sketch-pages-toggle').click()
  const locale = shell.locator('[data-locale-switch] .menu-select-trigger')
  await locale.click()
  await page.locator('[role="listbox"] [role="option"][data-value="en"]').click()
  await expect(locale).toHaveAttribute('data-value', 'en')
  await size(1040, 660)
  await checkSidebar()
  await expect(search).toHaveAttribute('aria-label', 'Search layers')

  if (process.platform === 'darwin') {
    const selectRow = async id => {
      await tree.locator('[data-layer-id="' + id + '"]').click()
      await expectSelection(id)
    }
    const pauseState = click => app.evaluate(({ Menu, BrowserWindow }, click) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('sketch-toggle-smart-layout-pause')
      if (!item || !item.enabled) throw Error('Pause Smart Layout is unavailable')
      if (click) item.click(item, BrowserWindow.getAllWindows()[0])
      return item.checked
    }, click)
    const togglePause = async expected => {
      await canvas.focus()
      await pauseState(true)
      await expect.poll(() => pauseState(false)).toBe(expected)
    }
    const width = inspector.locator('input[aria-label="W"]')
    const x = inspector.locator('input[aria-label="X"]')
    const setWidth = async value => { await width.fill(String(value)); await width.press('Enter') }
    await selectRow(group)
    const direction = inspector.getByTestId('sketch-smart-layout-editor').locator('.menu-select-trigger')
    await direction.click()
    await page.locator('[role="listbox"] [role="option"][data-value="ltr"]').click()
    await expect(direction).toHaveAttribute('data-value', 'ltr')
    await selectRow(middle)
    const siblingX = Number(await x.inputValue())
    await selectRow(back)
    const originalWidth = Number(await width.inputValue())
    assert.ok(Number.isFinite(siblingX) && originalWidth > 15)
    await togglePause(true)
    await setWidth(originalWidth - 10)
    await selectRow(middle)
    await expect.poll(async () => Number(await x.inputValue())).toBe(siblingX)
    await togglePause(false)
    await selectRow(back)
    await setWidth(originalWidth - 15)
    await selectRow(middle)
    await expect.poll(async () => Number(await x.inputValue())).toBe(siblingX - 5)
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ status: 'passed', electron: await app.evaluate(() => process.versions.electron),
    backend: await canvas.locator('.kernel-presentation').getAttribute('data-presentation-backend'),
    viewport: [1280, 660], narrowViewport: [1040, 660], locales: ['zh-CN', 'en'],
    shortcutModifier: commandModifier(), nativeSmartLayoutMenu: process.platform === 'darwin' ? 'checked' : 'not-run' }))
} catch (error) {
  failure = error
} finally {
  // The newly drawn design is an unsaved local draft. Only the scratch
  // profile's own window may receive this response to its close request.
  const window = app?.windows()[0]
  const discard = window?.locator('[data-desktop-dialog] [aria-labelledby="desktop-unsaved-title"]')
    .getByRole('button', { name: /^(不保存|Don[’']t save)$/i })
  const closing = closeTestElectron(scratch, app, undefined, { priorError: failure })
  const answer = discard?.click({ timeout: 15000 }).catch(error => {
    // The process may close directly if the check failed before the first edit.
    if (!window.isClosed() && !failure) throw error
  })
  const [closed, answered] = await Promise.allSettled([closing, answer])
  if (closed.status === 'rejected') throw closed.reason
  if (answered.status === 'rejected') throw answered.reason
}
