import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect: assertions } = client('@playwright/test')
const expect = assertions.configure({ timeout: 30000 })
const primary = process.platform === 'darwin' ? 'Meta' : 'Control'

async function offsets(track) {
  return track.locator('.gradient-stop-thumb').evaluateAll(nodes => nodes.map(node => Number.parseFloat(node.style.left)))
}
async function checkOffsets(track, expected) {
  const actual = await offsets(track)
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index++)
    assert.ok(Math.abs(actual[index] - expected[index]) <= .25, `${actual.join(', ')} != ${expected.join(', ')}`)
}
async function settledOffsets(track, expected) {
  await expect.poll(async () => {
    try { await checkOffsets(track, expected); return true } catch { return false }
  }, { timeout: 10000 }).toBe(true)
}
async function point(track, ratio) {
  const box = await track.boundingBox()
  assert.ok(box?.width > 0)
  return { x: box.x + box.width * ratio, y: box.y + box.height / 2 }
}
async function clickTrack(track, ratio) {
  const at = await point(track, ratio)
  await pageMouseClick(track, at)
}
async function pageMouseClick(track, at) {
  const page = trackPage.get(track)
  await page.mouse.click(at.x, at.y)
}
const trackPage = new WeakMap()
async function drag(track, index, destination) {
  const page = trackPage.get(track)
  const thumb = track.locator('.gradient-stop-thumb').nth(index)
  const from = await point(thumb, .5)
  const to = await point(track, destination)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 14 })
  await page.waitForTimeout(200)
  return to
}

async function verify(layout) {
  const scratch = await createTestScratch(`gradient-stops-${layout}-`)
  const errors = []
  let app, failure
  try {
    app = await _electron.launch({
      executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
      cwd: desktop, args: [desktop, '--desktop-gui-test', '--core-cpu-only', '--force-device-scale-factor=2'],
      env: scratch.environment(), chromiumSandbox: true, timeout: 60000,
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(30000)
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1440, 900)
      win.webContents.setBackgroundThrottling(false)
      win.showInactive()
    })
    await page.getByTestId('home-new-design').click({ timeout: 90000 })
    const canvas = page.getByTestId('canvas')
    await expect(page.locator('.editor-shell .kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })
    if (layout === 'sketch') await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
    await canvas.focus()
    await page.keyboard.press('r')
    const board = await canvas.boundingBox()
    await page.mouse.move(board.x + 300, board.y + 200)
    await page.mouse.down()
    await page.mouse.move(board.x + 396, board.y + 272, { steps: 6 })
    await page.mouse.up()
    const swatch = page.locator('.paint-color-row .color-swatch-trigger').first()
    await swatch.click()
    await page.locator('.property-color-popover').getByRole('button', { name: '线性渐变', exact: true }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '＋ 添加色标', exact: true }).click()
    const position = page.locator('.paint-editor input[aria-label="位置 %"]').nth(1)
    await position.fill('29')
    await position.press('Enter')
    const inline = page.locator('.paint-editor > .gradient-stop-bar')
    await settledOffsets(inline, [0, 29, 100])
    const open = async () => {
      await swatch.click()
      const track = page.locator('.property-color-popover [data-testid="popover-gradient-stops"]')
      trackPage.set(track, page)
      await expect(track).toBeVisible()
      return track
    }
    const undo = async expected => {
      await canvas.focus()
      await page.keyboard.press(`${primary}+z`)
      await settledOffsets(inline, expected)
    }
    const track = await open()
    const second = track.locator('.gradient-stop-thumb').nth(1)
    await second.click({ button: 'right' })
    await second.dblclick()
    await expect(track).toBeVisible()
    await clickTrack(track, .82)
    await checkOffsets(track, [0, 29, 82, 100])
    await drag(track, 1, .60)
    await checkOffsets(track, [0, 60, 82, 100])
    await page.mouse.up()
    await checkOffsets(track, [0, 60, 82, 100])
    await page.waitForTimeout(210)
    await checkOffsets(track, [0, 60, 82, 100])
    await page.waitForTimeout(700)
    await checkOffsets(track, [0, 60, 82, 100])
    await page.keyboard.press('Escape')
    await expect(track).toHaveCount(0)
    await checkOffsets(inline, [0, 60, 82, 100])
    await undo([0, 29, 82, 100])
    await undo([0, 29, 100])
    await canvas.focus()
    await page.keyboard.press(`${primary}+Shift+z`)
    await settledOffsets(inline, [0, 29, 82, 100])
    await page.keyboard.press(`${primary}+Shift+z`)
    await settledOffsets(inline, [0, 60, 82, 100])
    const reordered = await open()
    await drag(reordered, 1, .95)
    await checkOffsets(reordered, [0, 95, 82, 100])
    await page.mouse.up()
    await checkOffsets(reordered, [0, 82, 95, 100])
    await page.keyboard.press('Escape')
    await undo([0, 60, 82, 100])
    assert.deepEqual(errors, [])
    console.log(`PASS ${layout} right-click/double-click, insert, drag, capture release, reorder, Esc and undo history`)
  } catch (error) {
    failure = error
    throw error
  } finally {
    await closeTestElectron(scratch, app, undefined, { priorError: failure })
  }
}

for (const layout of ['figma', 'sketch']) await verify(layout)
