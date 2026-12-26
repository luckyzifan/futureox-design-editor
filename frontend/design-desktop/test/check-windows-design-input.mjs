// Windows Electron Design interactions on a disposable local document.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeScratchDesign } from './close-scratch-design.mjs'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from '../scripts/lib/electron-app-path.mjs'

const desktop = electronAppDirectory(import.meta.url)
const electron = createRequire(path.resolve(desktop, 'package.json'))('electron')
const { _electron, expect } = createRequire(path.resolve(desktop, '../design-client/package.json'))('@playwright/test')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CORE_|VITE_DESIGN_|FUTUREOX_ACCEPTANCE_PROFILE|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/i.test(key)))

await assertCurrentDesktopBuild(desktop)
const scratch = await createTestScratch('desktop-input-')
let app, child, priorError
try {
  app = await _electron.launch({
    executablePath: electron, cwd: desktop, chromiumSandbox: true,
    args: electronLaunchArgs(desktop, ['--desktop-isolated-profile', '--core-cpu-only']),
    env: scratch.environment(env), timeout: 45000,
  })
  child = app.process()
  const page = await app.firstWindow({ timeout: 45000 })
  let errors = 0
  page.on('pageerror', () => { errors++ })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    if (win.isMaximized()) win.unmaximize()
    win.setContentSize(1440, 880)
    win.webContents.setBackgroundThrottling(false)
  })
  page.setDefaultTimeout(6500)
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 60000 })
  await page.locator('.local-home .ui-mode-switch').getByText('Figma', { exact: true }).click()
  await page.getByTestId('home-new-design').click()
  await page.locator('.kernel-presentation[data-presentation-ready="true"]').first().waitFor({ timeout: 60000 })

  const canvas = page.getByTestId('canvas')
  const key = async combo => {
    await page.keyboard.press(combo)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  }
  await canvas.focus()
  // Observe the live editor. All mutations go through keyboard, mouse or menu controls.
  const state = () => canvas.evaluate(element => {
    let owner = element[Object.keys(element).find(k => k.startsWith('__reactFiber$'))]
    while (owner && !owner.memoizedProps?.editor) owner = owner.return
    const editor = owner.memoizedProps.editor
    const { doc, selection, page } = editor.state
    const { x, y, zoom } = editor.effectiveView()
    const order = doc.pages.find(p => p.id === page).children
    const nodes = Object.values(doc.nodes)
    return {
      active: editor.interactionActive, n: doc.nodes[selection[0]], selected: selection.length, index: order.indexOf(selection[0]),
      nodes, count: nodes.length, page, x, y, zoom,
    }
  })
  const verify = (message, predicate) => expect.poll(async () => Boolean(await predicate(await state())),
    { message, timeout: 6000 }).toBe(true)
  const checked = new Set()
  async function check(combo, predicate) {
    await key(combo)
    await verify(combo, predicate)
    checked.add(combo)
  }
  async function clear() {
    await key('Escape')
    await canvas.focus()
    await key('Control+a')
    await key('Delete')
    await verify('clear fixture', s => !s.count)
  }
  const { mouse, keyboard } = page
  const box = await canvas.boundingBox()
  async function withModifier(modifier, perform) {
    if (modifier) await keyboard.down(modifier)
    try { await perform() }
    finally { if (modifier) await keyboard.up(modifier) }
  }
  async function click(x, y, options = {}, modifier) {
    await withModifier(modifier, () => mouse.click(box.x + x, box.y + y, options))
    await page.waitForTimeout(120)
  }
  async function drag(tool, x, y, dx, dy, modifier) {
    if (tool) await key(tool)
    await mouse.move(box.x + x, box.y + y)
    await withModifier(modifier, async () => {
      await mouse.down()
      await mouse.move(box.x + x + dx, box.y + y + dy, { steps: 9 })
      await mouse.up()
    })
    await verify('drag committed', s => !s.active)
    // Let pointer capture and Chromium's post-drag click suppression settle.
    await page.waitForTimeout(200)
  }

  // Keep the Windows clipboard untouched. The renderer still uses the host IPC.
  await app.evaluate(({ clipboard }) => {
    let items = []
    clipboard.write = async next => { items = next }
    clipboard.read = async () => items
  })
  const formats = () => app.evaluate(async ({ clipboard }) => (await clipboard.read()).flatMap(i => i.types))
  const nodeFormat = 'web application/x-forma-nodes-v1'
  const toolbar = page.locator('.floating-toolbar')
  const activePanel = () => page.locator('.workspace-rail [aria-pressed=true]').first().innerText()
  const files = await activePanel()
  await check('Control+Backslash', async () => !(await toolbar.isVisible()))
  await check('Control+Backslash', () => toolbar.isVisible())
  await check('Alt+2', async () => /资源|Assets/i.test(await activePanel()))
  await check('Alt+1', async () => await activePanel() === files)
  await check('Alt+3', () => page.locator('.design-tools').isVisible())
  await key('Escape')
  const bar = page.locator('.windows-find-bar')
  await check('Control+f', () => bar.locator('input').evaluate(input => input === document.activeElement))
  assert.equal(await page.locator('.layers-pages').isVisible(), false)
  await bar.locator('button').first().click()
  await page.locator('[data-find-mode=replace]').waitFor()
  await bar.locator('button').last().click()
  await page.locator('.layers-pages').waitFor()
  await canvas.focus()

  const rightClick = { button: 'right' }
  const menu = page.locator('.canvas-context-menu[data-windows-canvas]:not(.canvas-context-submenu)')
  const command = name => menu.locator('[data-menu-command="' + name + '"]')
  await click(170, 140, rightClick)
  await command('open-command-search').click()
  await page.locator('.command-search-dialog').waitFor()
  await key('Escape')
  await canvas.focus()
  await drag('r', 135, 188, 140, 86)
  await click(158, 207, rightClick)
  await menu.locator('[data-menu-group=copy-as]').hover()
  const submenu = page.locator('.canvas-context-submenu')
  await submenu.locator('[data-menu-command=copy-link]').waitFor()
  assert.ok(await menu.evaluate(el => el.scrollHeight <= el.clientHeight + 1))
  await key('Escape')
  await submenu.waitFor({ state: 'hidden' })
  assert.ok(await menu.isVisible())
  await key('Escape')
  await canvas.focus()
  await check('Control+l', async () => (await formats()).join() === 'text/plain')
  await check('Control+c', async () => (await formats()).includes(nodeFormat))
  await check('Control+v', s => s.count === 2 && s.n.kind === 'rectangle')
  await key('Control+z')
  await key('Control+Alt+g')
  await key('Control+d')
  await key('Enter')
  await verify('child of duplicate', s => s.n.kind === 'rectangle' && s.selected === 1)
  await check('Control+Alt+a', s => s.selected === 2 && s.n.kind === 'rectangle')
  await clear()

  await key('t')
  await click(160, 135)
  await page.locator('textarea:visible').first().waitFor()
  await keyboard.type('Type here')
  await key('Escape')
  await canvas.focus()
  await check('Control+u', s => s.n.textRuns?.[0]?.underline)
  await check('Control+Shift+x', s => s.n.textRuns[0].strikethrough)
  await check('Control+Shift+7', s => s.n.textStyle.list === 'ordered')
  await check('Control+Shift+8', s => s.n.textStyle.list === 'bullet')
  const lineHeight = (await state()).n.textStyle.lineHeight
  await check('Alt+Shift+Comma', s => s.n.textStyle.lineHeight < lineHeight)
  await check('Alt+Shift+Period', s => Math.abs(s.n.textStyle.lineHeight - lineHeight) < 0.00001)
  await key('Control+f')
  await bar.locator('input').fill('Type here')
  await page.locator('[data-find-type=text]').first().click()
  await key('Escape')
  await bar.waitFor({ state: 'hidden' })
  await clear()

  await drag('r', 110, 115, 110, 100)
  await key('5')
  await verify('source opacity', s => s.n.opacity === 0.5)
  await check('Control+x', s => !s.count)
  await check('Control+v', s => s.count === 1 && s.n.opacity === 0.5)
  await check('Control+Alt+c', async () => (await formats()).join() === 'text/plain')
  await drag('o', 335, 145, 136, 86)
  await verify('unformatted target', s => s.n.kind === 'ellipse' && s.n.opacity === 1)
  await check('Control+Alt+v', s => s.n.kind === 'ellipse' && s.n.opacity === 0.5)
  await click(155, 160)
  await check('Control+c', async () => (await formats()).includes(nodeFormat))
  await click(395, 183)
  await check('Control+Shift+v', s => s.count === 3 && s.nodes.some(n => n.kind === 'ellipse') && s.n.kind === 'rectangle')
  await key('Control+z')
  await click(395, 183)
  await check('Control+Shift+r', s => s.count === 2 && s.nodes.every(n => n.kind === 'rectangle'))
  await check('Control+Shift+c', async () => {
    const types = await formats()
    return types.includes('image/png') && !types.includes(nodeFormat)
  })
  await clear()

  await drag('r', 115, 155, 50, 60)
  await drag('r', 200, 155, 50, 60)
  await key('Control+a')
  await key('Control+Alt+g')
  await check('Control+Alt+Shift+a', s => s.n.kind === 'frame' && s.n.layout)
  await key('Escape')
  await canvas.focus()
  await key('Control+a')
  await key('Control+Alt+k')
  await key('Control+d')
  await verify('component instance', s => s.n.instance)
  await check('Control+Alt+b', s => !s.n.instance && !s.n.component && s.count === 6)
  await clear()
  await drag('r', 155, 220, 90, 64)
  await key('Control+Alt+g')
  await key('Control+Alt+g')
  await key('Control+Alt+k')
  await key('Enter')
  await check('Control+Shift+s', s => s.nodes.some(n => Object.keys(n.component?.slots ?? {}).length === 1))
  await clear()

  // Substitute only the native picker. Exercise the app's PNG loader and click-to-place path.
  const image = path.join(scratch.root, 'input.png')
  await page.screenshot({ path: image, clip: { x: 50, y: 68, width: 42, height: 33 } })
  await app.evaluate(({ dialog }, file) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [file] }
    }
  }, image)
  await key('Control+Shift+k')
  await page.getByTestId('place-image-bar').getByRole('status').waitFor()
  assert.equal(await page.getByText(/已加载图片|Image loaded/i).count(), 0)
  await click(240, 180)
  await verify('placed image', s => s.n?.fills[0]?.kind === 'image')
  checked.add('Control+Shift+k')
  await clear()

  await drag('r', 120, 142, 120, 84)
  const { transform, id } = (await state()).n
  const moved = (dx, dy) => s => s.n?.id === id &&
    s.n.transform[4] === transform[4] + dx && s.n.transform[5] === transform[5] + dy
  await drag('v', 160, 180, 40, 35)
  await verify('move', moved(40, 35))
  await key('Control+z')
  await drag('v', 155, 172, 75, 23, 'Shift')
  await verify('axis lock', moved(75, 0))
  await key('Control+z')
  await drag('v', 152, 170, 215, 45, 'Alt')
  await verify('duplicate', s => s.count === 2 && s.n.id !== id)
  await click(160, 180, {}, 'Shift')
  await verify('add to selection', s => s.selected === 2)
  await click(160, 180, rightClick)
  await menu.waitFor()
  await verify('preserve selection', s => s.selected === 2)
  await key('Escape')
  await menu.waitFor({ state: 'hidden' })
  await canvas.focus()
  await click(72, 70)
  await verify('deselect', s => !s.selected)
  await drag('v', 72, 70, 435, 250)
  await verify('marquee', s => s.selected === 2)
  await click(165, 178, rightClick)
  await command('group').click()
  await verify('group via menu', s => s.n.kind === 'group' && s.count === 3)
  await click(160, 175, { clickCount: 2, delay: 80 })
  await verify('double-click into group', s => s.n.id === id)
  await key('Escape')
  await click(380, 224, {}, 'Control')
  await verify('deep-select sibling', s => s.n.kind === 'rectangle' && s.n.id !== id)
  await clear()
  await drag('r', 150, 135, 101, 59, 'Shift')
  await verify('constrained square', s => s.n.width === 101 && s.n.height === 101)
  await drag('o', 375, 295, 52, 39, 'Alt')
  await verify('ellipse from center', s => s.n.width === 104 && s.n.height === 78)
  await clear()

  await drag('r', 90, 140, 120, 80)
  await drag('r', 260, 290, 100, 130)
  await drag('o', 470, 256, 110, 90)
  await click(146, 170)
  const bottom = (await state()).n.id
  const at = index => s => s.index === index && s.n.id === bottom
  await check('Control+BracketRight', at(1))
  await check('Control+BracketLeft', at(0))
  await check('BracketRight', at(2))
  await check('BracketLeft', at(0))
  await check('Shift+h', s => s.n.transform[0] < 0)
  await check('Shift+v', s => s.n.transform[3] < 0)
  await key('Control+a')
  const aligned = edge => s => s.selected === 3 && new Set(s.nodes.map(edge)).size === 1
  await check('Alt+d', aligned(n => n.transform[4] + (n.transform[0] > 0 ? n.width : 0)))
  await key('Control+z')
  await check('Alt+s', aligned(n => n.transform[5] + (n.transform[3] > 0 ? n.height : 0)))
  await key('Control+z')
  await check('Shift+2', s => s.zoom > 1)
  await key('Control+0')
  await clear()

  await drag('f', 95, 150, 150, 190)
  await drag('f', 380, 130, 220, 230)
  await key('Escape')
  const frame = index => s => s.index === index && s.n.kind === 'frame'
  await check('n', frame(0))
  await check('n', frame(1))
  await check('Shift+n', frame(0))
  await check('End', frame(1))
  await check('Home', frame(0))
  await key('Control+0')
  const first = (await state()).page
  await page.getByRole('button', { name: /^(添加页面|Add page)$/i }).first().click()
  await verify('add page', s => s.page !== first)
  await key('Enter')
  await canvas.focus()
  const second = (await state()).page
  await check('PageUp', s => s.page === first)
  await check('PageDown', s => s.page === second)
  await key('v')
  const before = await state()
  await drag(null, 592, 401, 62, 35, 'Space')
  await verify('hand pan', s => s.x === before.x + 62 && s.y === before.y + 35)
  await mouse.wheel(0, 155)
  await verify('wheel pan', s => s.y < before.y)
  await withModifier('Control', () => mouse.wheel(0, -121))
  await verify('wheel zoom', s => s.zoom > before.zoom)
  assert.equal(checked.size, 40)
  assert.equal(errors, 0)
  console.log('Windows Design input passed', [...checked].join(' '))
} catch (error) {
  priorError = error
  throw error
} finally {
  await closeScratchDesign(scratch, app, priorError)
}
