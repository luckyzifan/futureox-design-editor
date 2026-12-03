// Real Electron, isolated profile, synthetic document, no workspace access.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import * as builds from '../scripts/build-inputs.mjs'

assert.equal(process.platform, 'darwin')
const desktop = fileURLToPath(new URL('..', import.meta.url))
const manifest = await readFile(path.join(desktop, 'dist/build-manifest.json'))
if (builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources, await builds.buildInputs(path.resolve(desktop, '../..')), 'Rebuild Electron first')
const { _electron, expect: assertions } = createRequire(path.join(desktop, '../design-client/package.json'))('@playwright/test')
const expect = assertions.configure({ timeout: 20000 })
const executablePath = createRequire(path.join(desktop, 'package.json'))('electron')
const scratch = await createTestScratch('ghent-prototype-')
let app
try {
  const profile = path.join(scratch.root, 'profile')
  await mkdir(profile, { mode: 0o700 })
  app = await _electron.launch({ executablePath, args: [desktop, '--desktop-acceptance-profile=' + profile],
    cwd: desktop, env: scratch.environment(), timeout: 60000 })
  const page = await app.firstWindow()
  const errors = []
  const watch = page => page.on('pageerror', error => errors.push(error.message))
  watch(page)
  app.on('window', watch)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 820))
  await page.getByTestId('home-new-design').click({ timeout: 90000 })
  const shell = page.locator('.editor-shell')
  const layout = async mode => {
    await page.locator('.ui-mode-switch').getByRole('button', { name: mode, exact: true }).click()
    await expect(shell).toHaveAttribute('data-ui-mode', mode.toLowerCase())
  }
  await layout('Sketch')
  const canvas = page.getByTestId('canvas')
  const tree = shell.getByRole('tree')
  const selected = tree.locator('[data-layer-id][aria-selected=true]')
  const select = async id => {
    await page.bringToFront()
    await tree.locator(`[data-layer-id="${id}"]`).click()
    await expect(selected).toHaveAttribute('data-layer-id', id)
  }
  const shortcut = async key => { await canvas.focus(); await page.keyboard.press(key) }
  const frame = async x => {
    await shortcut('f')
    await expect(canvas).toHaveClass(/canvas-frame/)
    const box = await canvas.boundingBox()
    await page.mouse.move(box.x + x, box.y + 140)
    await page.mouse.down()
    await page.mouse.move(box.x + x + 120, box.y + 340, { steps: 8 })
    await page.mouse.up()
    await expect(canvas).toHaveClass(/canvas-select/)
    await expect(selected).toHaveCount(1)
    return selected.getAttribute('data-layer-id')
  }
  await expect(canvas.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready', 'true', { timeout: 60000 })
  const a = await frame(70), b = await frame(245), c = await frame(430)
  const preview = p => p.getByRole('combobox', { name: /预览画框|Preview frame/ })
  const top = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/prototype.html'))?.isAlwaysOnTop())
  const open = async initial => {
    const [p] = await Promise.all([app.waitForEvent('window'), shortcut('Meta+p')])
    await expect(preview(p)).toHaveValue(initial, { timeout: 60000 })
    await expect(p.locator('.kernel-presentation').first()).toHaveAttribute('data-presentation-ready', 'true', { timeout: 60000 })
    assert.match(p.url(), /prototype\.html$/)
    return p
  }
  const options = async p => {
    await p.bringToFront()
    if (!(await p.getByTestId('prototype-follow').isVisible())) await p.locator('.prototype-window-settings summary').click()
  }
  const close = async p => {
    await p.bringToFront()
    await Promise.all([p.waitForEvent('close'), p.keyboard.press('Meta+w')])
    await page.bringToFront()
  }
  const p = await open(c)
  assert.equal(await p.evaluate(() => typeof window.coreDesktop), 'undefined')
  await expect(page.locator('.prototype-player')).toHaveCount(0)
  await select(a)
  await expect(preview(p)).toHaveValue(a)
  await options(p)
  await p.getByTestId('prototype-follow').click()
  await expect(p.getByTestId('prototype-follow')).not.toBeChecked()
  await select(b)
  await expect(preview(p)).toHaveValue(a)
  await options(p)
  await p.getByTestId('prototype-follow').click()
  await expect(preview(p)).toHaveValue(b)
  await options(p)
  await p.getByTestId('prototype-float').click()
  await expect.poll(top).toBe(true)
  await p.getByTestId('prototype-follow').click()
  await expect(p.getByTestId('prototype-follow')).not.toBeChecked()
  await close(p)
  console.log('PASS independent window, isolated renderer, follow, pin and native close')

  const next = await open(b)
  await options(next)
  await expect(next.getByTestId('prototype-follow')).not.toBeChecked()
  await expect.poll(top).toBe(true)
  await next.getByTestId('prototype-float').click()
  await expect.poll(top).toBe(false)
  await next.locator('.prototype-window-settings summary').click()
  await preview(next).selectOption(c)
  await next.getByTestId('prototype-reveal').click()
  await expect(selected).toHaveAttribute('data-layer-id', c)
  await page.bringToFront()
  await Promise.all([next.waitForEvent('close'), layout('Figma')])
  assert.deepEqual(errors, [])
  console.log('PASS preview settings survive reopening, reveal frame and Figma switch', {
    manifest: createHash('sha256').update(manifest).digest('hex'),
  })
} finally {
  await closeTestElectron(scratch, app)
}
