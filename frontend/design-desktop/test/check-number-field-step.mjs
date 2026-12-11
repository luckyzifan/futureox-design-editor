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
const scratch = await createTestScratch('number-field-step-')
const errors = []
let app, failure
try {
  app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron'),
    cwd: desktop, args: [desktop, '--desktop-gui-test', '--core-cpu-only'],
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
  await expect(page.locator('.editor-shell .kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })
  await page.locator('.ui-mode-switch').getByRole('button', { name: 'Sketch', exact: true }).click()
  const canvas = page.getByTestId('canvas')
  await canvas.focus()
  await page.keyboard.press('r')
  const board = await canvas.boundingBox()
  await page.mouse.move(board.x + 300, board.y + 200)
  await page.mouse.down()
  await page.mouse.move(board.x + 440, board.y + 330, { steps: 6 })
  await page.mouse.up()
  const width = page.getByRole('spinbutton', { name: 'W', exact: true })
  const read = () => page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber.memoizedProps.editor
    return {
      width: editor.state.doc.nodes[editor.state.selection[0]]?.width,
      tool: editor.state.tool,
      version: editor.state.version,
      pending: editor.interactionActive,
    }
  })
  const value = async expected => {
    await expect(width).toHaveValue(String(expected))
    assert.equal((await read()).width, expected)
  }
  const undo = async expected => {
    await canvas.focus()
    await page.keyboard.press(`${primary}+z`)
    await value(expected)
  }
  await value(140)
  await width.click()
  await page.keyboard.press('ArrowUp')
  await value(141)
  assert.equal((await read()).pending, false)
  await page.keyboard.press('Escape')
  await expect(width).not.toBeFocused()
  await page.waitForTimeout(450)
  await value(141)
  await page.keyboard.press('r')
  assert.equal((await read()).tool, 'rectangle')
  await undo(140)
  await width.click()
  await page.keyboard.press('Shift+ArrowUp')
  await value(150)
  await page.keyboard.press('Tab')
  await expect(width).not.toBeFocused()
  await value(150)
  await undo(140)
  await width.click()
  await width.fill('208')
  await width.press('Enter')
  await value(208)
  await width.click()
  for (let index = 0; index < 3; index++) await page.keyboard.press('ArrowUp')
  await value(211)
  await page.keyboard.press('Escape')
  await expect(width).not.toBeFocused()
  await value(211)
  await undo(210)
  await undo(209)
  await undo(208)
  await width.click()
  await width.fill('140')
  await width.press('Enter')
  await value(140)
  await width.click()
  await width.fill('140+16')
  await width.press('Enter')
  await value(156)
  await undo(140)
  await width.click()
  await width.fill('140+16')
  await page.keyboard.press('Escape')
  await expect(width).not.toBeFocused()
  await value(140)
  await width.click()
  await width.fill('invalid')
  await width.press('Enter')
  assert.equal((await read()).width, 140)
  assert.equal(await width.evaluate(element => element.validity.customError), true)
  await page.keyboard.press('Escape')
  assert.equal(await width.evaluate(element => element.validity.customError), false)
  await expect(width).not.toBeFocused()
  assert.deepEqual(errors, [])
  console.log('PASS Sketch number-field single/Shift/continuous steps, Esc release, undo, expression commit/cancel and invalid input')
} catch (error) {
  failure = error
  throw error
} finally {
  await closeTestElectron(scratch, app, undefined, { priorError: failure })
}
