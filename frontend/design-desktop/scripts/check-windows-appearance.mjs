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
  // A portal can have layout before its lazy stylesheet or text transition
  // has settled. Require both opaque colors before taking the contrast sample.
  const opaque = /^rgb\(\d+, \d+, \d+\)$/
  await expect(surface).toHaveCSS('background-color', opaque, { timeout: 2000 })
  await expect(foreground ? surface.locator(foreground).first() : surface)
    .toHaveCSS('color', opaque, { timeout: 2000 })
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
      ink: luminance(getComputedStyle(selector ? element.querySelector(selector) : element).color),
    }
  }, foreground)
  assert.equal(background < ink, dark, 'Surface does not follow the selected appearance')
  const contrast = (Math.max(background, ink) + .05) / (Math.min(background, ink) + .05)
  assert.ok(contrast >= 4.5, `Insufficient contrast for ${foreground || surface} in ${dark ? 'dark' : 'light'} mode (${contrast.toFixed(2)})`)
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
  const windows = process.platform === 'win32'
  assert.equal(await page.evaluate(() => document.documentElement.dataset.desktopPlatform === 'win32'), windows)
  const checkWindows = windows && await page.evaluate(() => matchMedia('(forced-colors: none)').matches)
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
      if (checkWindows) {
        const inactive = page.locator('.local-home-sort button[aria-pressed="false"]').first()
        await expect(inactive).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        await expect(inactive).toHaveCSS('box-shadow', 'none')
      }
    }
  }
  await page.getByTestId('home-new-design').click()
  await page.locator('.kernel-presentation[data-presentation-ready="true"]').first().waitFor({ timeout: 45000 })
  const checkTitleBar = () => expect.poll(() => page.evaluate(() => {
    const rect = selector => document.querySelector(selector)?.getBoundingClientRect()
    const area = navigator.windowControlsOverlay?.getTitlebarAreaRect()
    const bar = rect('.desktop-titlebar')
    const menu = rect('.desktop-menu-launcher')
    const tabs = rect('.editor-header .workspace-tabs')
    const actions = rect('.editor-header .header-right')
    const canvas = rect('.canvas-workspace')
    return !!(area && bar && tabs && actions && menu && canvas &&
      bar.height >= area.height - 1 && Math.abs(canvas.top - bar.bottom) <= 1 &&
      tabs.width > 100 && tabs.left >= area.left && tabs.right <= actions.left + 1 &&
      actions.right <= menu.left + 1 && menu.right <= area.right + 1)
  })).toBe(true)
  for (const width of [960, 1024, 1180, 1200, 1280]) {
    await resize(width)
    await page.waitForFunction(width => innerWidth === width, width)
    if (windows) {
      await checkTitleBar()
      if (width === 960) {
        await page.getByTestId('canvas').click({ position: { x: 60, y: 180 } })
        await page.keyboard.press('Control+t')
        await page.locator('.desktop-titlebar [role=tab][aria-selected=true]').waitFor()
        await page.keyboard.press('Control+Shift+Tab')
        await page.locator('.editor-header .workspace-tab.active').waitFor()
        for (let step = 0; step < 5; step++) await page.keyboard.press('Control+Alt+Shift+Equal')
        await expect(page.locator('html')).toHaveAttribute('data-interface-scale', '1.5')
        await checkTitleBar()
        await page.locator('.editor-header .workspace-actions > summary').click()
        await expect(page.locator('.workspace-actions-menu .locale-switch')).toBeVisible()
        await expect(page.locator('.workspace-actions-menu .document-location')).toBeVisible()
        await page.keyboard.press('Escape')
      }
    }
    await expect.poll(async () => {
      const status = await page.locator('.kernel-status:visible').first().boundingBox()
      const help = await page.locator('.figma-help-trigger:visible').first().boundingBox()
      return !!status && !!help && status.y + status.height < help.y
    }).toBe(true)
    if (windows && width === 960) {
      await page.keyboard.press('Control+Alt+Shift+Digit0')
      await page.locator('.editor-header:not([data-compact-title])').waitFor()
      await checkTitleBar()
    }
  }
  for (const mode of ['Figma', 'Sketch']) {
    if (mode === 'Sketch') await page.locator('.ui-mode-switch:visible').getByText(mode, { exact: true }).click()
    if (checkWindows && mode === 'Sketch') {
      for (const dark of [false, true]) {
        await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value ? 'dark' : 'light' }, dark)
        await page.waitForFunction(dark => (document.documentElement.dataset.sketchAppearance === 'dark') === dark, dark)
        for (const width of [960, 1280]) {
          await resize(width)
          await page.waitForFunction(width => innerWidth === width, width)
          for (const [selector, edge] of [['.adaptive-layers-shell > .layers-panel', 'left'], ['.properties-workspace > .properties-content', 'right']]) {
            const surface = page.locator(selector).first()
            await expect.poll(() => surface.evaluate((node, side) => {
              const rect = node.getBoundingClientRect()
              const style = getComputedStyle(node)
              return Math.abs((side === 'left' ? rect.left : innerWidth - rect.right)) <= 1 &&
                Math.abs(innerHeight - rect.bottom) <= 1 && style.backdropFilter === 'none' &&
                style.backgroundColor.startsWith('rgb(') && style.borderRadius === '0px'
            }, edge)).toBe(true)
          }
        }
      }
    }
    for (const [trigger, panel, text] of [
      ['.brand', '.file-menu', 'button:not(:disabled)'],
      ['.app-settings-button', '.settings-dialog', 'h2'],
      ['.workspace-export', '.export-panel', 'header strong'],
      ['.color-swatch-trigger', '.property-color-popover', null],
    ]) {
      await page.locator(trigger + ':visible').first().click()
      await checkSurface(page.locator(panel), text, true)
      if (checkWindows && (panel === '.settings-dialog' || panel === '.export-panel')) {
        const filters = await page.locator(panel).evaluate(node => {
          const scrim = node.closest('.settings-backdrop, .modal-backdrop, .feature-backdrop')
          return scrim && getComputedStyle(scrim).backdropFilter
        })
        assert.equal(filters, 'none', 'Windows dialogs should not blur the entire canvas')
      }
      await page.keyboard.press('Escape')
      await page.locator(panel).waitFor({ state: 'hidden' })
    }
    // The same shortcut activates different tools in the two layouts.
    if (mode === 'Figma') {
      await page.keyboard.press('p')
      await page.getByTestId('canvas').click({ position: { x: 180, y: 215 } })
      await checkSurface(page.getByTestId('pen-hint'), null, true)
      await page.keyboard.press('Escape')
      await page.getByTestId('pen-hint').waitFor({ state: 'hidden' })
    }
    await page.keyboard.press(mode === 'Sketch' ? 'p' : 'Shift+p')
    const pencil = page.locator('.pencil-controls:visible')
    if (mode === 'Figma') {
      await checkSurface(page.locator('.properties-workspace [data-pencil-inspector]'), '.number-scrub', true)
      await checkSurface(pencil, '.number-field input', true)
      assert.equal(await page.locator('.canvas-workspace .pencil-controls:visible').count(), 0)
    } else {
      await checkSurface(pencil, '.brush-pressure-label', true)
      await checkSurface(pencil, 'small', true)
    }
    await page.keyboard.press('Escape')
    await pencil.waitFor({ state: 'hidden' })
  }
  assert.equal(errors, 0)
  console.log('Passed Home, menu, dialog and drawing tool contrast checks and compact canvas status placement')
} catch (error) {
  priorError = error
  throw error
} finally {
  // Drawing a point may leave an unsaved draft in this isolated profile.
  const discard = app?.windows()[0]?.locator('[data-desktop-dialog] [aria-labelledby="desktop-unsaved-title"]')
    .getByRole('button', { name: /^(不保存|Don[’']t save)$/i })
  const closing = closeTestElectron(scratch, app, child, { priorError })
  await Promise.all([closing, discard?.click({ timeout: 10000 }).catch(() => {})])
}
