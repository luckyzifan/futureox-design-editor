// Real Blink layout for #3638, #3642, #3643 and #3644. The rows come from the
// production Linux menu builder; CPU headless Chromium is not Linux Electron GUI.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { linuxCommandMenu } from '../../design-desktop/src/app-menu-template.mjs'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}
const groups = linuxCommandMenu({
  interfaceMode: 'sketch', interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty', sketchView,
  figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
  sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
  sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
})
const cases = [
  { id: 'edit', trigger: '编辑', target: '选择 › 选择包含的组件', popupIndex: 1 },
  { id: 'view', trigger: '视图', target: '界面缩放 › 缩小界面', popupIndex: 8 },
  { id: 'arrange', trigger: '排列', target: '对齐 › 顶部', popupIndex: 6 },
  { id: 'layer', trigger: '图层', target: '共享样式 › 包含圆角', popupIndex: 3 },
]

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

const harnessCode = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/sketch-workspace.css'
import '/src/modal-system.css'
import { AppMenuBar } from '/src/AppMenuBar.tsx'
const groups = ${JSON.stringify(groups)}
window.__menuPopups = []
const desktop = {
  linuxMenuModel: async () => ({ status: 'ok', mode: 'sketch', locale: 'zh-CN', groups }),
  linuxMenuPopup: async index => {
    window.__menuPopups.push(index)
    return { status: 'ok' }
  },
}
createRoot(document.getElementById('root')).render(
  React.createElement('div', {
    className: 'editor-shell app-shell', 'data-app-menu': 'true', 'data-ui-mode': 'sketch',
    style: { width: '100vw', height: '100vh' },
  }, React.createElement(AppMenuBar, {
    uiMode: 'sketch', locale: 'zh-CN', desktop, onCommand: () => {},
  })),
)
`

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function measure(page, target) {
  return page.evaluate(target => {
    const menu = document.querySelector('.app-menu-dropdown')
    if (!(menu instanceof HTMLElement)) throw new Error('No open app menu')
    const box = menu.getBoundingClientRect()
    const style = getComputedStyle(menu)
    const clipTop = box.top + menu.clientTop
    const clipBottom = clipTop + menu.clientHeight
    const rows = [...menu.children].map((element, index) => {
      const row = element.getBoundingClientRect()
      const text = element.querySelector('span')?.textContent || element.textContent || ''
      const visible = Math.max(0, Math.min(row.bottom, clipBottom) - Math.max(row.top, clipTop))
      const full = row.height > 0 && row.top >= clipTop - 0.05 && row.bottom <= clipBottom + 0.05 && visible > 0
      return {
        index, text: text.trim(), top: row.top, bottom: row.bottom, height: row.height,
        visible, full, partial: visible > 0.05 && !full,
      }
    })
    const targetIndex = rows.findIndex(row => row.text === target)
    return {
      viewport: { width: innerWidth, height: innerHeight },
      top: box.top, bottom: box.bottom, height: box.height,
      borderBottom: parseFloat(style.borderBottomWidth) || 0,
      maxHeight: style.maxHeight, clientHeight: menu.clientHeight, scrollHeight: menu.scrollHeight,
      scrollTop: menu.scrollTop, rowCount: rows.length,
      targetRow: targetIndex >= 0 ? rows[targetIndex] : null,
      afterTargetRow: targetIndex >= 0 ? rows[targetIndex + 1] || null : null,
      lastFull: rows.filter(row => row.full).at(-1) || null,
      partialRows: rows.filter(row => row.partial),
      finalRow: rows.at(-1) || null,
    }
  }, target)
}

function trigger(page, label) {
  return page.locator('.app-menu-trigger').filter({ hasText: new RegExp('^' + label + '$') })
}

async function openMenu(page, item) {
  await trigger(page, item.trigger).click()
  await page.locator('.app-menu-dropdown button').filter({ hasText: item.target }).waitFor()
  await settle(page)
}

function assertWholeRows(measurement, item, phase) {
  assert.equal(measurement.viewport.width, 1920)
  assert.equal(measurement.partialRows.length, 0,
    `${item.id} ${phase}: ${JSON.stringify(measurement.partialRows)}`)
  assert.ok(measurement.lastFull, `${item.id} ${phase}: at least one complete row`)
}

test('Sketch app menus end on whole rows and keep scrolling, native submenu and keyboard access', { timeout: 60_000 }, async t => {
  const executablePath = findChromium()
  if (!executablePath) {
    t.skip('No local Chromium/Chrome executable available')
    return
  }
  const server = await createServer({
    root: clientDir,
    server: { host: '127.0.0.1', port: 0, strictPort: true },
    logLevel: 'error',
    plugins: [{
      name: 'app-menu-bottom-regression',
      resolveId(id) {
        if (id === 'virtual:app-menu-bottom.tsx') return '\0virtual:app-menu-bottom.tsx'
      },
      load(id) {
        if (id === '\0virtual:app-menu-bottom.tsx') return harnessCode
      },
      configureServer(instance) {
        instance.middlewares.use('/__app-menu-bottom', async (_req, res) => {
          const html = await instance.transformIndexHtml(
            '/__app-menu-bottom',
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>App menu layout</title></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:app-menu-bottom.tsx"></script></body></html>',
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
    await page.goto(`${baseUrl}__app-menu-bottom`, { waitUntil: 'networkidle' })
    const results = []
    for (const item of cases) {
      await page.setViewportSize({ width: 1920, height: 1200 })
      await openMenu(page, item)
      const initial = await measure(page, item.target)
      assertWholeRows(initial, item, '1920x1200')
      assert.ok(initial.targetRow && initial.afterTargetRow, `${item.id}: production grouped rows`)

      // Put the old fixed cap one pixel into the item after the reported row.
      // The calculation uses measured geometry, so it also covers non-macOS rows.
      const boundaryHeight = Math.ceil(initial.afterTargetRow.top - initial.top + 1 + initial.borderBottom + 64)
      await page.setViewportSize({ width: 1920, height: boundaryHeight })
      await page.waitForFunction(height => innerHeight === height, boundaryHeight)
      await settle(page)
      const boundary = await measure(page, item.target)
      assertWholeRows(boundary, item, `1920x${boundaryHeight}`)
      assert.equal(boundary.targetRow.full, true, `${item.id}: reported row stays complete`)
      assert.equal(boundary.lastFull.text, item.target, `${item.id}: bottom ends at the reported row`)

      await page.evaluate(() => {
        const menu = document.querySelector('.app-menu-dropdown')
        menu.scrollTop = menu.scrollHeight
      })
      await settle(page)
      const scrolled = await measure(page)
      assert.equal(scrolled.finalRow.text, '完整系统菜单…')
      assert.equal(scrolled.finalRow.full, true, `${item.id}: full system menu is reachable`)
      results.push({
        id: item.id, initial: { height: initial.height, partialRows: initial.partialRows.length },
        boundary: { viewportHeight: boundaryHeight, height: boundary.height, lastFull: boundary.lastFull.text, partialRows: boundary.partialRows.length },
        scrolled: { scrollTop: scrolled.scrollTop, finalVisible: scrolled.finalRow.visible, finalHeight: scrolled.finalRow.height },
      })
      await page.locator('.app-menu-dropdown button').filter({ hasText: '完整系统菜单…' }).click()
      await page.locator('.app-menu-dropdown').waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => window.__menuPopups.at(-1)), item.popupIndex)
    }

    await page.setViewportSize({ width: 1920, height: 1200 })
    await trigger(page, '编辑').focus()
    await page.keyboard.press('ArrowDown')
    await page.locator('.app-menu-dropdown').waitFor()
    await page.waitForFunction(() => document.activeElement === document.querySelector('.app-menu-dropdown button:not(:disabled)'))
    await page.keyboard.press('End')
    await page.waitForFunction(() => document.activeElement?.textContent === '完整系统菜单…')
    const keyboardEnd = await measure(page)
    assert.equal(keyboardEnd.finalRow.full, true, 'End scrolls the focused system-menu row fully into view')
    await page.keyboard.press('Enter')
    await page.locator('.app-menu-dropdown').waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => window.__menuPopups.at(-1)), 1)

    await trigger(page, '编辑').focus()
    await page.keyboard.press('ArrowDown')
    await page.locator('.app-menu-dropdown').waitFor()
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => document.querySelector('.app-menu-dropdown')?.getAttribute('aria-label') === '插入')
    await page.keyboard.press('Escape')
    await page.locator('.app-menu-dropdown').waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), '插入')
    t.diagnostic(JSON.stringify(results))
  } finally {
    await browser?.close()
    await server.close()
  }
})
