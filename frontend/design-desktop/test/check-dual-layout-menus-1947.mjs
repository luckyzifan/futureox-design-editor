// Issue #1947. CPU Electron window with host-native shortcut labels.
// Metal and real-GPU acceptance are not claimed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
const primary = process.platform === 'darwin' ? 'Meta' : 'Control'
const shortcutLabel = process.platform === 'darwin' ? /⌘/ : /Ctrl/
const otherPlatformLabel = process.platform === 'darwin' ? /Ctrl/ : /⌘/
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const scratch = await createTestScratch('dual-layout-menus-1947-')
let app
let failure
const errors = []
try {
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
    env: scratch.environment(),
    timeout: 60000,
  })
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'), 'desktop-gui-test launch is required')
  assert.ok(argv.includes('--core-cpu-only'), 'CPU Electron launch is required')
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(1440, 900)
    window.webContents.setBackgroundThrottling(false)
  })
  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const shell = page.locator('.editor-shell')
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', 'cpu', { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })

  async function draw(key, x, y) {
    await canvas.focus()
    await page.keyboard.press(key)
    const box = await canvas.boundingBox()
    await page.mouse.move(box.x + x, box.y + y)
    await page.mouse.down()
    await page.mouse.move(box.x + x + 80, box.y + y + 50, { steps: 4 })
    await page.mouse.up()
  }
  async function menuCommands() {
    return page.locator('.canvas-context-menu[role="menu"] [data-menu-command]').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('data-menu-command')))
  }
  await draw('r', 180, 160)
  const box = await canvas.boundingBox()
  await page.mouse.click(box.x + 200, box.y + 180, { button: 'right' })
  await expect(page.locator('.canvas-context-menu[role="menu"]')).toBeVisible()
  const figmaMenu = await menuCommands()
  assert.ok(figmaMenu.indexOf('paste') > figmaMenu.indexOf('copy') && figmaMenu.indexOf('paste') < figmaMenu.indexOf('bring-to-front'))
  assert.ok(figmaMenu.includes('rename'))
  for (const absent of ['paste-here', 'rotate-180', 'rotate-90-left', 'rotate-90-right'])
    assert.equal(figmaMenu.includes(absent), false, absent)
  assert.ok(figmaMenu.indexOf('auto-layout') < figmaMenu.indexOf('flatten'))
  assert.ok(figmaMenu.indexOf('create-component') < figmaMenu.indexOf('flatten'))
  await page.locator('[data-menu-group="copy-as"]').click()
  const copyAs = await page.locator('.canvas-context-submenu [data-menu-command]').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-menu-command')))
  assert.ok(copyAs.includes('copy-link'))
  for (const absent of ['copy-fills', 'copy-strokes', 'copy-effects']) assert.equal(copyAs.includes(absent), false, absent)
  await page.keyboard.press('Escape')
  await page.mouse.click(box.x + 200, box.y + 180, { button: 'right' })
  const labels = await page.locator('.canvas-context-menu[role="menu"] [role="menuitem"]').evaluateAll(nodes =>
    nodes.map(node => (node.getAttribute('aria-label') || node.textContent || '').trim()))
  assert.ok(labels.indexOf('垂直翻转') < labels.indexOf('选择图层'), labels.join(' | '))
  assert.ok(labels.indexOf('选择图层') < labels.indexOf('移动到页面'))
  const pasteShortcut = await page.locator('[data-menu-command="paste"] kbd').innerText()
  assert.match(pasteShortcut, shortcutLabel)
  assert.doesNotMatch(pasteShortcut, otherPlatformLabel)
  await page.keyboard.press('Escape')

  await page.locator('button[aria-label="排列与编辑"]').click()
  const arrange = await page.locator('[role="menu"]').innerText()
  assert.equal(arrange.includes('数据填充'), false)
  assert.equal(arrange.includes('Data Populate'), false)
  await page.keyboard.press('Escape')

  await draw('r', 360, 160)
  await canvas.focus()
  await page.keyboard.press(`${primary}+a`)
  await page.keyboard.press(`${primary}+g`)
  await expect(page.locator('aside.inspector h2')).toHaveText('编组')
  await expect(page.locator('aside.inspector .geometry-clip')).toHaveCount(0)
  await page.keyboard.press(`${primary}+Shift+g`)
  await draw('f', 520, 160)
  await expect(page.locator('aside.inspector .geometry-clip')).toHaveCount(1)

  await canvas.focus()
  await page.keyboard.press(`${primary}+Alt+Shift+KeyS`)
  await expect(shell).toHaveAttribute('data-ui-mode', 'sketch')
  const tools = page.locator('.sketch-window-tools')
  await expect(tools.locator('[data-sketch-tools="create"] button[aria-label="画框"]')).toBeVisible()
  await expect(tools.locator('[data-sketch-tools="edit"] button[aria-label="编辑"]')).toBeVisible()
  await expect(tools.locator('button[aria-label="剪刀"]')).toBeVisible()
  await expect(tools.locator('button[aria-label="层叠"]')).toBeVisible()
  await expect(tools.locator('button[aria-label="视图"]')).toBeVisible()
  await canvas.focus()
  await page.keyboard.press('v')
  const selected = page.locator('[role="tree"] [aria-selected="true"]')
  await selected.click({ button: 'right' })
  await expect(page.locator('.canvas-context-menu[role="menu"]')).toBeVisible()
  const sketchMenu = await menuCommands()
  assert.equal(sketchMenu[0], 'cut')
  for (const command of ['copy', 'paste', 'delete', 'export-selected']) assert.ok(sketchMenu.includes(command), command)
  assert.equal(sketchMenu.includes('paste-to-replace'), false)
  assert.equal(sketchMenu.includes('sketch-replace-layer-style') && sketchMenu.indexOf('sketch-replace-layer-style') === 0, false)
  await expect(page.locator('[data-menu-group="path"]')).toBeVisible()
  await expect(page.locator('[data-menu-group="more"]')).toHaveCount(0)
  await page.locator('[data-menu-group="move"]').click()
  const forward = page.locator('.canvas-context-submenu [data-menu-command="bring-forward"] kbd')
  await expect(forward).toBeVisible()
  const forwardText = await forward.innerText()
  assert.match(forwardText, shortcutLabel)
  assert.doesNotMatch(forwardText, process.platform === 'darwin' ? /Ctrl|Bring/ : /⌘|Bring/)
  await page.keyboard.press('Escape')

  await expect(page.locator('#design-properties-tab')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#prototype-properties-tab')).toBeVisible()
  await expect(page.locator('aside.inspector [data-property-section="stroke"] h3')).toContainText('边框')
  await expect(page.locator('aside.inspector')).not.toContainText('Hug contents')
  await expect(page.locator('aside.inspector')).not.toContainText('内容自适应')
  await expect(page.locator('aside.inspector').getByRole('radio', { name: '自由布局', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('aside.inspector [aria-label="选区颜色"]')).toHaveCount(0)
  await page.locator('#prototype-properties-tab').click()
  await expect(page.locator('.sketch-prototype-inspector .sketch-interaction-panel').first()).toBeVisible()
  await expect(page.locator('.properties-content .inspector')).toHaveCount(0)
  assert.deepEqual(errors, [])
  console.log('CPU Electron proved Figma and Sketch menus, host-native shortcuts, and inspector isolation')
} catch (error) {
  failure = error
} finally {
  await closeTestElectron(scratch, app, undefined, { priorError: failure })
}
