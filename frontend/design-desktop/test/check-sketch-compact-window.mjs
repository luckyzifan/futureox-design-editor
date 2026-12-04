import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { withGhentWindow } from './ghent-window.mjs'

assert.equal(process.platform, 'darwin', 'The compact native reference is on macOS')
await withGhentWindow(async ({ page, app, expect, row, canvas, press, shot, camera }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const shell = page.locator('.editor-shell')
  const sidebar = shell.locator('.adaptive-layers-shell')
  const inspector = shell.locator('.properties-workspace')
  const assetsButton = shell.locator('.sketch-asset-switch')
  const mode = name => expect(shell).toHaveAttribute('data-ui-mode', name)
  const measures = []

  const placement = () => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return { size: win.getContentSize(), min: win.getMinimumSize()[0] }
  })
  async function size(width, min) {
    await expect.poll(placement).toEqual({ size: [width, 660], min })
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, 660])
  }
  async function resize(width, min) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 660), width)
    await size(width, min)
  }
  const selected = () => expect(row(10)).toHaveAttribute('aria-selected', 'true')
  async function hittable(control) {
    await expect(control).toBeVisible()
    await expect.poll(() => control.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    })).toBe(true)
  }

  async function panelWidths() {
    const panels = await Promise.all([sidebar.boundingBox(), inspector.boundingBox()])
    assert.ok(panels.every(Boolean))
    return panels.map(panel => panel.width)
  }

  await row(10).click()
  await press('Meta+Alt+Shift+f')
  await mode('figma')
  await expect.poll(async () => (await placement()).min).toBe(1000)
  await resize(1120, 1000)
  await expect(shell).toHaveAttribute('data-density', 'desk')
  const figmaWidths = await panelWidths()
  await selected()
  await press('Meta+Alt+s')
  await mode('sketch')
  await size(1280, 800)
  for (const width of [1280, 1000, 900, 840, 800]) {
    await resize(width, 800)
    if (width <= 900) await expect(shell).toHaveAttribute('data-docked-sketch-compact', 'true')
    else await expect(shell).not.toHaveAttribute('data-docked-sketch-compact', 'true')
    const [left, middle, right] = await Promise.all([sidebar.boundingBox(), canvas.boundingBox(), inspector.boundingBox()])
    assert.ok(left && middle && right, 'The layer list, canvas and inspector stay visible')
    assert.ok(Math.abs(left.x + left.width - middle.x) <= 2, 'Layer list must dock before the canvas')
    assert.ok(Math.abs(middle.x + middle.width - right.x) <= 2, 'Inspector must dock after the canvas')
    assert.ok(middle.width >= 280, 'Keep an interactive canvas with both panels open')
    await selected()
    await hittable(assetsButton)
    await hittable(shell.locator('.sketch-window-zoom summary'))
    await hittable(shell.locator('.sketch-insert-tool'))
    await hittable(shell.locator('#sketch-show-prototype'))
    await hittable(shell.locator('button.workspace-export'))
    measures.push({ viewport: width, panels: [left.width, right.width], canvas: middle.width })
  }

  await camera()
  await shot('sketch-compact-800')
  await assetsButton.click()
  await expect(shell.locator('.sketch-components-view')).toBeVisible()
  await page.keyboard.press('Control+1')
  await expect(canvas).toBeVisible()
  await selected()
  await press('Control+2')
  await expect(shell.locator('.sketch-components-view')).toBeVisible()
  await assetsButton.click()
  await expect(canvas).toBeVisible()
  await selected()

  await press('Meta+Alt+2')
  await expect(inspector).toBeHidden()
  const switchButton = shell.locator('.sketch-workspace-switch').getByRole('button', { name: 'Figma', exact: true })
  await hittable(switchButton)
  await switchButton.click()
  await mode('figma')
  await size(1120, 1000)
  await selected()
  assert.deepEqual(await panelWidths(), figmaWidths)
  await press('Meta+Alt+s')
  await mode('sketch')
  await size(800, 800)
  await selected()
  await expect(inspector).toBeHidden()
  await press('Meta+Alt+2')
  await expect(inspector).toBeVisible()

  const profile = await app.evaluate(({ app }) => app.getPath('userData'))
  const readLayout = async () => {
    const saved = JSON.parse(await readFile(path.join(profile, 'window-state-v1.json'), 'utf8'))
    return [saved.layout, saved.bounds.width, saved.layoutWidths]
  }
  await expect.poll(readLayout).toEqual(['sketch', 800, { sketch: 800, figma: 1120 }])
  console.log(JSON.stringify({ measures, figmaWidths }))
  console.log('PASS compact Sketch docking, native minimum, clickable toolbar, assets, individual window widths and selection')
})
