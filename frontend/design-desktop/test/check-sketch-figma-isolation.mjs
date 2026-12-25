import assert from 'node:assert/strict'
import { withGhentWindow } from './ghent-window.mjs'

await withGhentWindow(async ({ page, app, expect, canvas, row, tree, press, shot, native, camera }) => {
  const shell = page.locator('.editor-shell')
  const layout = mode => expect(shell).toHaveAttribute('data-ui-mode', mode)
  const currentMenu = () => app.evaluate(({ Menu }) => Boolean(Menu.getApplicationMenu().getMenuItemById('sketch-find-color')))
  async function checkMode(mode) {
    await layout(mode)
    await expect.poll(currentMenu).toBe(mode === 'sketch')
  }
  const selectCount = n => expect(tree.locator('[data-layer-id][aria-selected=true]')).toHaveCount(n)
  const left = shell.locator('.panel-resize-left[role=separator]')
  const right = shell.locator('.panel-resize-right[role=separator]')
  const widths = async () => [
    Number(await left.getAttribute('aria-valuenow')), Number(await right.getAttribute('aria-valuenow')),
  ]
  async function adjust(panel, key) {
    const before = Number(await panel.getAttribute('aria-valuenow'))
    await panel.press(key)
    await expect.poll(async () => Number(await panel.getAttribute('aria-valuenow'))).not.toBe(before)
  }

  // Observe the native format write for this process without replacing the
  // user's clipboard. Record before-input commands at their actual IPC boundary.
  assert.ok(await app.evaluate(({ BrowserWindow, clipboard }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    globalThis.layoutClipboard = { images: [], routes: [] }
    const send = webContents.send
    const write = clipboard.write
    const record = (channel, ...args) => {
      if (channel === 'design-desktop:command') globalThis.layoutClipboard.routes.push(args[0])
      return send.call(webContents, channel, ...args)
    }
    const capture = async (items) => {
      for (const item of items) {
        if (item.types.includes('image/png')) {
          const bytes = Buffer.from(await (await item.getType('image/png')).arrayBuffer())
          globalThis.layoutClipboard.images.push([bytes.readUInt32BE(16), bytes.readUInt32BE(20)])
        }
      }
    }
    webContents.send = record
    clipboard.write = capture
    globalThis.restoreLayoutClipboard = () => {
      webContents.send = send
      clipboard.write = write
    }
    return webContents.send === record && clipboard.write === capture
  }))

  const pngCopies = () => app.evaluate(() => globalThis.layoutClipboard.images)
  const nativeCopies = () => app.evaluate(() => globalThis.layoutClipboard.routes.filter(command => command === 'copy-as-png').length)
  const nativeChord = () => app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]
    let consumed = false
    webContents.emit('before-input-event', {
      preventDefault() { consumed = true },
    }, { type: 'keyDown', key: 'c', code: 'KeyC', shift: true, meta: true })
    return consumed
  })
  const selected = () => expect(row(10)).toHaveAttribute('aria-selected', 'true')
  const find = page.locator('[data-layer-find=open]')

  try {
    await checkMode('sketch')
    await adjust(left, 'ArrowRight')
    await adjust(right, 'ArrowLeft')
    const sketchWidths = await widths()
    await press('Meta+Alt+Shift+f')
    await checkMode('figma')
    await adjust(left, 'Shift+ArrowRight')
    const figmaWidths = await widths()
    assert.notDeepEqual(figmaWidths, sketchWidths)
    await row(10).click()
    await press('Meta+f')
    await expect(find).toBeVisible()
    await find.locator('input').first().fill('Wash')
    await page.keyboard.press('Escape')
    await expect(find).toHaveCount(0)
    await selected()
    await press('Meta+Shift+c')
    await expect.poll(pngCopies).toEqual([[560, 336]])

    // The same chord after a layout change used to reach Sketch as a native
    // Copy as PNG command. Menu choice remains available in the Sketch layout.
    await press('Meta+Alt+Shift+s')
    const routes = await nativeCopies()
    assert.equal(await nativeChord(), false, 'Clipboard chord stays in the renderer during a layout switch')
    assert.equal(await nativeCopies(), routes, 'Sketch shortcut must not forward Figma Copy as PNG')
    await checkMode('sketch')
    await press('Meta+Shift+c')
    assert.deepEqual(await pngCopies(), [[560, 336]])
    // Sketch zh-CN uses the localized "Copy as PNG" label; native() focuses the owned
    // window and asserts BrowserWindow.isFocused() before checking the item.
    await native('拷贝为 PNG')
    await expect.poll(pngCopies).toEqual([[560, 336], [560, 336]])
    await expect.poll(widths).toEqual(sketchWidths)
    await selected()
    await press('Control+2')
    const assets = shell.locator('.sketch-components-view')
    await expect(assets).toBeVisible()
    assert.equal(await page.evaluate(() => {
      const node = document.querySelector('[data-testid="canvas"]')
      return !!node && node.isConnected
    }), true)
    await shell.locator('.ui-mode-switch').getByRole('button', { name: 'Figma', exact: true }).click()
    await checkMode('figma')
    await expect(assets).toHaveCount(0)
    await expect(canvas).toBeVisible()
    await selected()
    await press('Meta+Alt+Shift+s')
    await checkMode('sketch')
    await expect(assets).toHaveCount(0)
    await expect(canvas).toBeVisible()
    await press('Meta+f')
    await expect(find).toHaveCount(0)
    const grouped = tree.locator('[data-layer-id][aria-selected=true]')
    await expect(grouped).toHaveCount(1)
    await expect(grouped).not.toHaveAttribute('data-layer-id', await row(10).getAttribute('data-layer-id'))
    await press('Meta+z')
    await selected()
    await camera()
    await shot('sketch-isolated')

    // Repeat the transitions and verify the Figma layer search and PNG
    // clipboard shortcut continue to work after visiting Sketch.
    for (let i = 0; i < 2; i++) {
      await press('Meta+Alt+Shift+f')
      await checkMode('figma')
      await expect.poll(widths).toEqual(figmaWidths)
      await selected()
      await expect(shell.locator('.sketch-components-view')).toHaveCount(0)
      await press('Meta+f')
      await expect(find).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(find).toHaveCount(0)
      await press('Meta+Shift+c')
      await expect.poll(async () => (await pngCopies()).length).toBe(i + 3)
      await camera()
      await shot('figma-isolated')
      await press('Meta+Alt+Shift+s')
      await checkMode('sketch')
      await expect.poll(widths).toEqual(sketchWidths)
      await selected()
      const before = await nativeCopies()
      await nativeChord()
      await press('Meta+Shift+c')
      assert.equal(await nativeCopies(), before)
      await expect.poll(async () => (await pngCopies()).length).toBe(i + 3)
    }
    await press('Meta+a')
    await selectCount(3)
    console.log(JSON.stringify({ sketchWidths, figmaWidths, clipboardImageSizes: await pngCopies() }))
    console.log('PASS repeated layout switches, separate panel sizes, native menus, clipboard formats and selection')
  } finally {
    await app.evaluate(() => globalThis.restoreLayoutClipboard())
  }
})
