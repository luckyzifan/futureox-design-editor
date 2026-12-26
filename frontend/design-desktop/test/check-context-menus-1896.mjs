// Issue #1896. Real Electron window, CPU renderer, temporary profile.
// Proves blank-canvas, page-list, and document-tab context menus in Figma and Sketch.
import assert from 'node:assert/strict'
import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeScratchDesign } from './close-scratch-design.mjs'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from '../scripts/lib/electron-app-path.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const { _electron, expect: assertions } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const scratch = await createTestScratch('context-menus-1896-')
const shots = path.join(scratch.root, 'shots')
await mkdir(shots)
let app
let failure
const errors = []
try {
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    chromiumSandbox: true,
    cwd: desktop,
    args: electronLaunchArgs(desktop, ['--desktop-gui-test', '--core-cpu-only']),
    env: scratch.environment(),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 940))
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'))
  assert.ok(argv.includes('--core-cpu-only'))
  assert.equal(await page.evaluate(() => window.coreDesktop.renderPolicy.cpuOnly), true)

  await expect(page.getByTestId('home-new-design')).toBeEnabled({ timeout: 90000 })
  await page.getByTestId('home-new-design').click()
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma')

  const editorState = () => page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    const state = editor.state
    return {
      tool: state.tool,
      rulers: !!state.rulers,
      grid: !!state.grid,
      nodes: Object.keys(state.doc.nodes).length,
      pages: state.doc.pages.length,
      name: state.doc.name,
      canUndo: editor.canUndo,
    }
  })
  const menuCommands = () => page.locator('.canvas-context-menu [data-menu-command]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-menu-command')))
  async function rightClickCanvas() {
    const box = await canvas.boundingBox()
    assert.ok(box)
    await page.mouse.click(box.x + box.width / 2, box.y + Math.min(220, box.height / 2), { button: 'right' })
    await expect(page.locator('.canvas-context-menu')).toBeVisible()
  }

  const before = await editorState()
  assert.equal(before.nodes, 0)
  assert.equal(before.rulers, false)
  await rightClickCanvas()
  assert.equal(await page.locator('.canvas-context-menu').getAttribute('data-menu-origin'), 'empty-canvas')
  const windows = process.platform === 'win32'
  const viewCommands = ['toggle-rulers', 'toggle-layout-grids', 'toggle-pixel-grid', 'toggle-outlines', 'toggle-pixel-snapping']
  assert.deepEqual(await menuCommands(), windows
    ? ['paste-here', 'toggle-ui', 'figma-show-comments', 'open-command-search']
    : ['paste-here', 'select-all', 'check-designs', ...viewCommands, 'figma-show-comments', 'zoom-fit', 'zoom-100'])
  await expect(page.locator('.canvas-context-menu')).toContainText('快速操作')
  await expect(page.locator('.canvas-context-menu')).toContainText('插件')
  await page.screenshot({ path: path.join(shots, 'figma-empty-canvas-menu.png') })
  if (windows) {
    await page.locator('.canvas-context-menu [data-menu-group="more"]').click()
    const commands = await page.locator('.canvas-context-submenu [data-menu-command]').evaluateAll(rows => rows.map(row => row.dataset.menuCommand))
    assert.deepEqual(commands, ['select-all', 'check-designs', ...viewCommands, 'zoom-fit', 'zoom-100'])
  }
  await page.locator('.canvas-context-menu [data-menu-command="toggle-rulers"]').click()
  await expect.poll(async () => (await editorState()).rulers).toBe(true)
  const ruled = await editorState()
  assert.equal(ruled.nodes, 0)
  assert.equal(ruled.canUndo, false)
  await expect(page.locator('[data-testid="horizontal-ruler"]')).toBeVisible()

  const pages = page.locator('.layers-pages')
  if (await pages.getAttribute('data-pages-expanded') !== 'true') await pages.locator('.pages-current').click()
  await pages.locator('.page-row').first().click({ button: 'right' })
  const pageMenu = page.locator('.page-menu')
  await expect(pageMenu).toBeVisible()
  await expect(pageMenu.getByRole('menuitem')).toHaveText(['复制页面链接', '重命名页面', '复制页面', '添加分隔线', '导出页面…', '删除页面'])
  await page.screenshot({ path: path.join(shots, 'figma-page-menu.png') })
  await pageMenu.getByRole('menuitem', { name: '复制页面', exact: true }).click()
  await expect.poll(async () => (await editorState()).pages).toBe(2)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await canvas.focus()
  await page.keyboard.press(`${mod}+z`)
  await expect.poll(async () => (await editorState()).pages).toBe(1)
  assert.equal((await editorState()).canUndo, false)

  await canvas.focus()
  await page.keyboard.press(`${mod}+n`)
  const tabs = page.locator('[data-workspace-tabs] .workspace-tab')
  await expect(tabs).toHaveCount(2, { timeout: 30000 })
  const activeIndex = async () => {
    const count = await tabs.count()
    for (let index = 0; index < count; index += 1) {
      if (/active/.test(await tabs.nth(index).getAttribute('class') || '')) return index
    }
    return -1
  }
  const active = async () => tabs.nth(await activeIndex())
  await (await active()).click({ button: 'right' })
  const tabMenu = page.locator('.document-tab-menu')
  await expect(tabMenu).toBeVisible()
  const expectedRevealLabel = process.platform === 'darwin'
    ? '在访达中显示工作区目录'
    : process.platform === 'win32'
      ? '在文件资源管理器中显示工作区目录'
      : '在文件管理器中显示工作区目录'
  await expect(tabMenu.getByRole('menuitem')).toHaveText(['关闭', '关闭其他标签', '关闭右侧标签', '关闭全部标签', '重命名', '复制文档', expectedRevealLabel])
  await expect(tabMenu.locator('[data-menu-command="reveal-workspace"]')).toBeEnabled()
  await page.screenshot({ path: path.join(shots, 'figma-tab-menu.png') })
  await tabMenu.locator('[data-menu-command="reveal-workspace"]').click()
  await expect(tabMenu).toBeHidden()
  await expect(tabs).toHaveCount(2)
  await (await active()).getByRole('tab').dblclick()
  const name = (await active()).getByRole('textbox', { name: '文档名称' })
  await expect(name).toBeVisible()
  await name.fill('菜单文档')
  await name.press('Enter')
  await expect.poll(async () => (await editorState()).name).toBe('菜单文档')
  const labeled = tabs.filter({ hasText: '菜单文档' })
  const from = await activeIndex()
  const destination = from === 0 ? 1 : 0
  const target = await tabs.nth(destination).boundingBox()
  assert.ok(target && target.width > 16)
  await labeled.dragTo(tabs.nth(destination), {
    targetPosition: { x: from === 0 ? Math.max(12, target.width - 12) : 8, y: target.height / 2 },
  })
  await expect.poll(activeIndex).not.toBe(from)
  await canvas.focus()
  const startTab = await activeIndex()
  assert.ok(startTab >= 0)
  await page.keyboard.press('Control+Tab')
  await expect.poll(activeIndex).not.toBe(startTab)
  if (await tabs.count() > 1) {
    await page.keyboard.press(`${mod}+1`)
    await expect.poll(activeIndex).toBe(0)
  }

  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'sketch')
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true')
  await rightClickCanvas()
  assert.equal(await page.locator('.canvas-context-menu').getAttribute('data-menu-origin'), 'empty-canvas')
  assert.deepEqual(await menuCommands(), [
    'paste-here', 'select-all', 'zoom-100', 'zoom-fit', 'set-tool-frame', 'set-tool-rectangle', 'set-tool-ellipse', 'set-tool-text',
  ])
  await page.locator('.canvas-context-menu [data-menu-group="view"]').click()
  const view = page.locator('.canvas-context-submenu [data-menu-command]')
  assert.deepEqual(await view.evaluateAll(rows => rows.map(row => row.dataset.menuCommand)),
    ['toggle-rulers', 'toggle-grid', 'toggle-layout-grids'])
  await page.keyboard.press('Escape')
  await page.screenshot({ path: path.join(shots, 'sketch-empty-canvas-menu.png') })
  const sketchBefore = await editorState()
  await page.locator('.canvas-context-menu [data-menu-command="set-tool-frame"]').click()
  await expect.poll(async () => (await editorState()).tool).toBe('frame')
  const sketched = await editorState()
  assert.equal(sketched.nodes, sketchBefore.nodes)
  assert.equal(sketched.canUndo, sketchBefore.canUndo)

  await page.locator('.layers-pages .page-row').first().click({ button: 'right' })
  await expect(page.locator('.page-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('.sketch-document-list .workspace-tab').first().click({ button: 'right' })
  await expect(page.locator('.document-tab-menu [data-menu-command="close-tab"]')).toBeVisible()
  await page.screenshot({ path: path.join(shots, 'sketch-tab-menu.png') })
  assert.deepEqual(errors, [])
  const artifacts = process.env.FUTUREOX_TEST_ARTIFACTS
  if (artifacts) {
    await mkdir(artifacts, { recursive: true })
    for (const name of ['figma-empty-canvas-menu.png', 'figma-page-menu.png', 'figma-tab-menu.png', 'sketch-empty-canvas-menu.png', 'sketch-tab-menu.png'])
      await copyFile(path.join(shots, name), path.join(artifacts, name))
  }
  console.log('PASS context menus #1896', { shots, artifacts: artifacts || 'scratch-only' })
} catch (error) {
  failure = error
  throw error
} finally {
  await closeScratchDesign(scratch, app, failure)
}
