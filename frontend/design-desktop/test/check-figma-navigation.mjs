import assert from 'node:assert/strict'
import { withGhentWindow } from './ghent-window.mjs'

// The library dialog contains several tabs. Test the active editor, not the
// mere presence of a Libraries tab in the dialog's navigation.
await withGhentWindow(async ({page,app,expect,canvas,row,press,camera}) => {
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.webContents.setBackgroundThrottling(false)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
  })
  const shell = page.locator('.editor-shell')
  const dialog = page.getByRole('dialog',{name:'设计系统与交互'})
  const assets = page.locator('.assets-library-entry')
  const selected = () => expect(row(10)).toHaveAttribute('aria-selected','true')
  async function library(entry, closeTo) {
    await expect(dialog).toBeVisible()
    const active = dialog.locator('.design-tools-tabs [aria-pressed="true"]')
    console.log(entry, await active.innerText())
    await expect(active).toHaveText('组件库')
    await expect(dialog.getByLabel('组件库版本')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(closeTo).toBeFocused()
  }
  await press('Meta+Alt+Shift+f')
  await expect(shell).toHaveAttribute('data-ui-mode','figma')
  await row(10).click()
  await press('Alt+2')
  await assets.click()
  await library('Assets button',assets)
  await press('Alt+3')
  await library('Alt+3 in Assets',canvas)
  await expect(assets).toBeVisible()
  const filter = page.locator('.assets-search input')
  await filter.press('Alt+3')
  await expect(dialog).toHaveCount(0)
  await expect(filter).toBeFocused()
  await press('Alt+1')
  await selected()
  // Figma's Mac floor is 860; these widths stay above it.
  for (const width of [1000,1280]) {
    const actual = await app.evaluate(({BrowserWindow},width) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(width,660)
      return win.getContentSize()
    },width)
    assert.deepEqual(actual,[width,660])
    await camera()
    await press('Alt+3')
    await library('Alt+3 in Layers '+width,canvas)
    await selected()
  }
  await press('Meta+Shift+Backslash')
  await expect(shell.locator('.workspace-rail')).toBeHidden()
  await expect(shell.locator('.adaptive-layers-shell')).toBeHidden()
  await expect(shell.locator('.properties-workspace')).toBeVisible()
  await press('Alt+3')
  await library('Alt+3 in minimized UI',canvas)
  await expect(shell).toHaveClass(/chrome-minimized/)
  await press('Escape')
  await expect(shell.locator('.properties-workspace')).toBeHidden()
  await press('Meta+a')
  await expect(shell.locator('.properties-workspace')).toBeVisible()
  await press('Meta+Shift+Backslash')
  await row(10).click()
  await press('Meta+Alt+Shift+s')
  await expect(shell).toHaveAttribute('data-ui-mode','sketch')
  await press('Alt+3')
  await expect(dialog).toHaveCount(0)
  await selected()
  console.log('PASS Figma navigation, library focus and Sketch isolation')
})
