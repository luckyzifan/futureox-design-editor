// Real Electron check for inherited theme colors, portaled menus and compact chrome.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { electronAppDirectory, electronLaunchArgs } from './lib/electron-app-path.mjs'

const desktop = electronAppDirectory(import.meta.url)
const electron = createRequire(import.meta.url)('electron')
const { _electron, expect } = createRequire(path.resolve(desktop, '../design-client/package.json'))('@playwright/test')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(CORE_|VITE_DESIGN_|FUTUREOX_ACCEPTANCE_PROFILE|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/i.test(key)))

// Sample the computed colors after all workspace and portal styles have loaded.
async function checkSurface(surface, foreground, dark) {
  await surface.waitFor({ state: 'visible' })
  const { background, ink } = await surface.evaluate((element, selector) => {
    function luminance(color) {
      const channels = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
      if (!channels) throw new Error('Expected opaque surface and text colors')
      const [r, g, b] = channels.slice(1).map(n => Number(n) / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      return .2126 * r + .7152 * g + .0722 * b
    }
    return {
      background: luminance(getComputedStyle(element).backgroundColor),
      ink: luminance(getComputedStyle(element.querySelector(selector)).color),
    }
  }, foreground)
  assert.equal(background < ink, dark, 'Surface does not follow the selected appearance')
  const contrast = (Math.max(background, ink) + .05) / (Math.min(background, ink) + .05)
  assert.ok(contrast >= 4.5, `Insufficient contrast for ${foreground} in ${dark ? 'dark' : 'light'} mode (${contrast.toFixed(2)})`)
}

await assertCurrentDesktopBuild(desktop)
const scratch = await createTestScratch('desktop-appearance-')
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
  const resize = width => app.evaluate(({ BrowserWindow }, width) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    if (win.isMaximized()) win.unmaximize()
    win.setContentSize(width, 700)
    win.webContents.setBackgroundThrottling(false)
  }, width)
  await resize(1280)
  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
  for (const dark of [false, true]) {
    await app.evaluate(({ nativeTheme }, dark) => { nativeTheme.themeSource = dark ? 'dark' : 'light' }, dark)
    for (const mode of ['Sketch', 'Figma']) {
      await page.locator('.local-home .ui-mode-switch').getByText(mode, { exact: true }).click()
      await page.waitForFunction(({ mode, dark }) => {
        const root = document.documentElement.dataset
        return root.uiMode === mode && (root[mode + 'Appearance'] === 'dark') === dark
      }, { mode: mode.toLowerCase(), dark })
      await checkSurface(page.locator('.local-home'), 'h1', dark)
      await checkSurface(page.locator('.local-home'), 'header p', dark)
    }
  }
  await page.getByTestId('home-new-design').click()
  await page.locator('.kernel-presentation[data-presentation-ready="true"]').first().waitFor({ timeout: 45000 })
  for (const width of [960, 1024, 1180, 1200, 1280]) {
    await resize(width)
    await page.waitForFunction(width => innerWidth === width, width)
    await expect.poll(async () => {
      const status = await page.locator('.kernel-status:visible').first().boundingBox()
      const help = await page.locator('.figma-help-trigger:visible').first().boundingBox()
      return !!status && !!help && status.y + status.height < help.y
    }).toBe(true)
  }
  for (const mode of ['Figma', 'Sketch']) {
    if (mode === 'Sketch') await page.locator('.ui-mode-switch:visible').getByText(mode, { exact: true }).click()
    await page.locator('.brand:visible').first().click()
    await checkSurface(page.locator('.file-menu'), 'button:not(:disabled)', true)
    await page.keyboard.press('Escape')
    await page.locator('.file-menu').waitFor({ state: 'hidden' })
  }
  assert.equal(errors, 0)
  console.log('Passed Home and file menu contrast in both layouts and compact canvas status placement')
} catch (error) {
  priorError = error
  throw error
} finally {
  await closeTestElectron(scratch, app, child, { priorError })
}
