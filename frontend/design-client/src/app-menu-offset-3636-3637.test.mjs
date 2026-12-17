// Real Blink layout for #3636 (Figma) and #3637 (Sketch). Every top menu must
// open from its own trigger's left edge, Help included; the dropdown may only
// pull back inside the window when left alignment would run past the viewport's
// right edge. The production Linux menu builder supplies the rows.
// CPU headless Chromium is not Linux Electron GUI acceptance.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { linuxCommandMenu } from '../../design-desktop/src/app-menu-template.mjs'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODES = ['figma', 'sketch']
const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}
const buildGroups = interfaceMode => linuxCommandMenu({
  interfaceMode, interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty', sketchView,
  figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
  sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
  sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
})

const harnessCode = mode => `
import React from 'react'
import { createRoot } from 'react-dom/client'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/sketch-workspace.css'
import '/src/modal-system.css'
import { AppMenuBar } from '/src/AppMenuBar.tsx'
const groups = ${JSON.stringify(buildGroups(mode))}
const desktop = {
  linuxMenuModel: async () => ({ status: 'ok', mode: '${mode}', locale: 'zh-CN', groups }),
  linuxMenuPopup: async () => ({ status: 'ok' }),
}
createRoot(document.getElementById('root')).render(
  React.createElement('div', {
    className: 'editor-shell app-shell', 'data-app-menu': 'true', 'data-ui-mode': '${mode}',
    style: { width: '100vw', height: '100vh' },
  }, React.createElement(AppMenuBar, {
    uiMode: '${mode}', locale: 'zh-CN', desktop, onCommand: () => {},
  })),
)
`

function findChromium() {
  return [
    process.env.DESIGN_CHROMIUM_EXECUTABLE,
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean).find(candidate => existsSync(candidate))
}

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

function measure(page) {
  return page.evaluate(() => {
    const trigger = document.querySelector('.app-menu-trigger[aria-expanded="true"]')
    const menu = document.querySelector('.app-menu-dropdown')
    if (!trigger || !menu) return null
    const t = trigger.getBoundingClientRect()
    const m = menu.getBoundingClientRect()
    return {
      label: trigger.textContent.trim(),
      triggerLeft: t.left, triggerRight: t.right,
      menuLeft: m.left, menuRight: m.right, menuWidth: m.width,
      viewportWidth: window.innerWidth,
      end: menu.classList.contains('app-menu-dropdown--end'),
    }
  })
}

for (const mode of MODES) {
  test(`#3636/#3637 Linux ${mode} top menus open from their own label's left edge`, { timeout: 120_000 }, async t => {
    const executablePath = findChromium()
    if (!executablePath) {
      t.skip('No local Chromium/Chrome executable available')
      return
    }
    const virtualId = `virtual:app-menu-offset-${mode}.tsx`
    const server = await createServer({
      root: clientDir,
      server: { host: '127.0.0.1', port: 0, strictPort: true },
      logLevel: 'error',
      plugins: [{
        name: 'app-menu-offset-regression',
        resolveId(id) { if (id === virtualId) return `\0${virtualId}` },
        load(id) { if (id === `\0${virtualId}`) return harnessCode(mode) },
        configureServer(instance) {
          instance.middlewares.use(`/__app-menu-offset-${mode}`, async (_req, res) => {
            const html = await instance.transformIndexHtml(
              `/__app-menu-offset-${mode}`,
              `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>App menu offset</title></head><body><div id="root"></div><script type="module" src="/@id/__x00__${virtualId}"></script></body></html>`,
            )
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(html)
          })
        },
      }],
    })
    let browser
    try {
      await server.listen()
      const baseUrl = server.resolvedUrls.local[0]
      browser = await chromium.launch({
        headless: true, executablePath,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      })
      const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 1 })
      await page.goto(`${baseUrl}__app-menu-offset-${mode}`, { waitUntil: 'networkidle' })
      await page.locator('.app-menu-trigger').first().waitFor()
      await settle(page)

      const labels = await page.evaluate(() =>
        [...document.querySelectorAll('.app-menu-trigger')].map(button => button.textContent.trim()))
      assert.ok(labels.includes('帮助'), `${mode}: the menu bar has a 帮助 trigger, got ${labels.join('/')}`)

      const results = []
      for (const label of labels) {
        await page.locator('.app-menu-trigger').filter({ hasText: new RegExp('^' + label + '$') }).click()
        await page.locator('.app-menu-dropdown').waitFor()
        await settle(page)
        const m = await measure(page)
        assert.ok(m, `${mode} ${label}: dropdown measured`)
        assert.equal(m.label, label)
        // A wide window has room on the right, so no menu is pulled left.
        assert.equal(m.end, false, `${mode} ${label}: no right-alignment while it fits`)
        assert.ok(Math.abs(m.menuLeft - m.triggerLeft) < 1,
          `${mode} ${label}: dropdown left ${m.menuLeft} should match trigger left ${m.triggerLeft}`)
        assert.ok(m.menuRight <= m.viewportWidth - 8,
          `${mode} ${label}: dropdown right ${m.menuRight} stays inside ${m.viewportWidth}`)
        results.push({ label, left: Math.round(m.menuLeft), triggerLeft: Math.round(m.triggerLeft), width: Math.round(m.menuWidth) })
        await page.keyboard.press('Escape')
        await page.locator('.app-menu-dropdown').waitFor({ state: 'detached' })
      }
      const help = results.find(row => row.label === '帮助')
      assert.ok(help)
      assert.equal(help.left, help.triggerLeft)
      t.diagnostic(JSON.stringify(results))
    } finally {
      await browser?.close()
      await server.close()
    }
  })
}
