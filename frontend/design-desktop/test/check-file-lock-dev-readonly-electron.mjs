// Issue #1944. Linux CPU Electron window: Dev Mode cannot delete a layer,
// a read-only .fd shows the lock banner, an external write shows the reload
// banner, and Save writes the opened .fd in place.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { electronAppDirectory } from '../scripts/lib/electron-app-path.mjs'
import { assertCurrentDesktopBuild } from '../scripts/build-inputs.mjs'

const desktop = electronAppDirectory(import.meta.url)
await assertCurrentDesktopBuild(desktop)
const client = createRequire(path.join(desktop, '../design-client/package.json'))
const { _electron, expect } = client('@playwright/test')
const electron = createRequire(path.join(desktop, 'package.json'))('electron')

const document = (name) => ({
  schemaVersion: 2,
  rasterProfile: 'analytic',
  id: '10000000-0000-4000-8000-000000000001',
  name,
  pages: [{ id: '10000000-0000-4000-8000-000000000002', name: '页面 1', children: [], background: '#f5f5f5' }],
  nodes: {},
})

async function launch(scratch, extraArgs = []) {
  const app = await _electron.launch({
    executablePath: electron,
    chromiumSandbox: true,
    cwd: desktop,
    args: [desktop, '--desktop-gui-test', ...(process.platform === 'linux' ? ['--force-device-scale-factor=1'] : []), '--core-cpu-only', ...extraArgs],
    env: scratch.environment(),
  })
  const argv = await app.evaluate(() => process.argv)
  assert.ok(argv.includes('--desktop-gui-test'), 'desktop gui test launch')
  assert.ok(argv.includes('--core-cpu-only'), 'CPU Electron launch')
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  return { app, page, errors }
}

function editorState(page) {
  return page.evaluate(() => {
    const surface = document.querySelector('[data-testid="canvas"]')
    if (!surface) return null
    const key = Object.keys(surface).find(name => name.startsWith('__reactFiber$'))
    let fiber = surface[key]
    while (fiber && !fiber.memoizedProps?.editor) fiber = fiber.return
    const editor = fiber?.memoizedProps?.editor
    if (!editor) return null
    return {
      name: editor.state.doc.name,
      ids: Object.keys(editor.state.doc.nodes),
      dev: document.querySelector('[data-dev-mode]')?.getAttribute('data-dev-mode') || '',
    }
  })
}

const scratch = await createTestScratch('file-lock-dev-')
let app
try {
  const writable = path.join(scratch.root, 'editable.fd')
  const original = JSON.stringify(document('Disk file'))
  await writeFile(writable, original)
  ;({ app } = await launch(scratch, [writable]))
  const page = await app.firstWindow()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 90000 })
  const canvas = page.getByTestId('canvas')
  await expect(canvas).toBeVisible({ timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-backend', 'cpu', { timeout: 90000 })
  await expect(page.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 90000 })
  assert.equal((await editorState(page))?.name, 'Disk file')

  const bounds = await canvas.boundingBox()
  assert.ok(bounds)
  await canvas.focus()
  await page.keyboard.press('r')
  await page.mouse.move(bounds.x + 180, bounds.y + 160)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 320, bounds.y + 280, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await editorState(page))?.ids.length, { timeout: 20000 }).toBe(1)
  const ids = (await editorState(page)).ids

  const devToggle = page.getByTestId('dev-mode-toggle').first()
  await devToggle.click()
  await expect(page.locator('[data-dev-mode="on"]')).toBeVisible({ timeout: 10000 })
  await page.getByTestId(`layer-${ids[0]}`).focus()
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Delete')
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('design-desktop:command', 'delete')
  })
  await page.waitForTimeout(300)
  assert.deepEqual((await editorState(page)).ids, ids, 'Dev Mode kept the layer')

  await devToggle.click()
  await expect(page.locator('[data-dev-mode="on"]')).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('design-desktop:command', 'save')
  })
  await expect.poll(async () => readFile(writable, 'utf8').catch(() => ''), { timeout: 20000 }).not.toBe(original)
  const names = await readdir(scratch.root)
  assert.equal(names.filter(name => name.endsWith('.fd')).join(','), 'editable.fd')
  const saved = await readFile(writable)
  assert.ok(saved.length > 0)

  const external = JSON.stringify(document('External edit'))
  await writeFile(writable, external)
  await expect(page.getByTestId('external-change-banner')).toBeVisible({ timeout: 10000 })
  console.log('EDITABLE_FD_OK')
  await Promise.race([
    app.close(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('close timeout')), 20000)),
  ]).catch(async () => { app.process()?.kill('SIGKILL') })
  app = undefined

  const locked = path.join(scratch.root, 'readonly.fd')
  await writeFile(locked, JSON.stringify(document('Read only')))
  await chmod(locked, 0o444)
  ;({ app } = await launch(scratch, [locked]))
  const readonlyPage = await app.firstWindow()
  await expect(readonlyPage.locator('.app-shell')).toHaveAttribute('data-desktop-ready', 'true', { timeout: 90000 })
  await expect(readonlyPage.getByTestId('file-readonly-banner')).toBeVisible({ timeout: 90000 })
  const before = await readFile(locked)
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('design-desktop:command', 'save')
  })
  await readonlyPage.waitForTimeout(500)
  assert.deepEqual(await readFile(locked), before)
  console.log('READONLY_FD_OK')
} finally {
  if (app) await closeTestElectron(scratch, app)
  else await scratch.remove()
}
