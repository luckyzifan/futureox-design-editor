// Real headless Chromium (Blink) Playwright regression test for #2806, #2807, and #2808.
// Exercises real Blink focusout + microtask timing, real CSS layout/viewport clamping,
// and real computed WCAG contrast (CPU headless Chromium, not real-GPU Electron GUI).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function findChromium() {
  const candidates = [
    process.env.DESIGN_CHROMIUM_EXECUTABLE,
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  return candidates.find(candidate => existsSync(candidate))
}

function relativeLuminance(r, g, b) {
  const lin = c => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(...rgbA)
  const l2 = relativeLuminance(...rgbB)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function parseRgb(value) {
  const m = value.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  assert.ok(m, `unexpected rgb string: ${value}`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

const harnessCode = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/modal-system.css'
import '/src/local-home.css'
import { Editor } from '/src/engine.ts'
import { blank, node } from '/src/model.ts'
import { interfacePreference } from '/src/interface-preference.ts'
import { SketchSymbolDialog } from '/src/SketchSymbolDialog.tsx'
import { SpecificationDialog } from '/src/SpecificationDialog.tsx'
import { SketchSmartLayoutDialog } from '/src/SketchSmartLayoutDialog.tsx'
import { chooseSmartLayout } from '/src/sketch-smart-layout-menu.ts'
import { usePageNameDialog } from '/src/PageNameDialog.tsx'
import { PluginPanel } from '/src/plugins/PluginPanel.tsx'
import { ExportPanel } from '/src/ExportPanel.tsx'
import { LocalHome } from '/src/LocalHome.tsx'
import { saveHomeOrganization } from '/src/home-organization.ts'

interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
document.body.setAttribute('data-ui-mode', 'sketch')
document.documentElement.removeAttribute('data-sketch-appearance')

const doc = blank('Chromium Regression')
const frame = node('frame', 20, 20, 320, 240)
frame.name = 'CardFrame'
const rect = node('rectangle', 40, 40, 120, 80)
rect.name = 'PrimaryButton'
const spec = node('text', 40, 160, 200, 100)
spec.name = 'Checkout Flow Spec'
spec.text = '# Spec Body'
doc.nodes[frame.id] = frame
doc.nodes[rect.id] = rect
doc.nodes[spec.id] = spec
doc.pages[0].children = [frame.id, rect.id, spec.id]
const editor = new Editor(doc)
editor.select([rect.id])

const homeEntries = Array.from({ length: 8 }, (_, i) => ({
  id: 'doc-' + i,
  name: 'Design ' + i + (i % 2 === 0 ? '.fd' : '.sketch'),
  revision: i + 1,
  updatedAt: Date.UTC(2026, 11, 13, 12 - i, 0),
  deleted: false,
}))
const homeSource = {
  kind: 'desktop-workspace',
  currentId: 'doc-0',
  list: async () => homeEntries,
  open: async () => true,
  ops: {
    rename: async () => true,
    duplicate: async () => true,
    trash: async () => true,
    exportFile: async () => true,
    reveal: async () => true,
  },
}

saveHomeOrganization(localStorage, {
  folders: [
    { id: 'f1', name: 'Marketing' },
    { id: 'f2', name: 'Mobile App' },
    { id: 'f3', name: 'Design System' },
    { id: 'f4', name: 'Archive' },
  ],
  membership: {},
  starred: [],
})

function Harness() {
  const [scene, setScene] = useState('symbol')
  const [askPageName, pageDialog] = usePageNameDialog()
  window.__setScene = next => {
    setScene(next)
    if (next === 'page-name') void askPageName('Page 1')
    if (next === 'smart-layout') {
      editor.select([frame.id])
      setTimeout(() => chooseSmartLayout(editor), 0)
    }
  }
  return React.createElement('div', { className: 'editor-shell', 'data-ui-mode': 'sketch', style: { width: '100vw', height: '100vh', position: 'relative' } },
    React.createElement('div', { id: 'mock-canvas', tabIndex: 0, style: { width: 100, height: 40 } }, 'Canvas'),
    scene === 'symbol' && React.createElement(SketchSymbolDialog, {
      editor,
      target: { ids: [rect.id], documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration },
      onClose: () => setScene('none'),
    }),
    scene === 'spec' && React.createElement(SpecificationDialog, {
      editor,
      session: { mode: 'edit', node: spec, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id },
      onClose: () => setScene('none'),
    }),
    scene === 'smart-layout' && React.createElement(SketchSmartLayoutDialog, { editor }),
    scene === 'page-name' && pageDialog,
    scene === 'plugin' && React.createElement(PluginPanel, { editor, onClose: () => setScene('none') }),
    scene === 'export' && React.createElement(ExportPanel, { editor, onClose: () => setScene('none') }),
    scene === 'local-home' && React.createElement(LocalHome, {
      source: homeSource,
      ready: true,
      currentName: 'Design 0.fd',
      libraries: [{ id: 'lib-1', name: 'iOS UI Kit' }],
      onResume: () => {},
      onNew: async () => true,
      onOpenFile: async () => 'pending',
      onCreateTemplate: async () => true,
      onSettings: () => {},
    }),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(Harness))
`

test('real headless Chromium verifies #2806 Blink focus transitions, #2807 Sketch light contrast, and #2808 LocalHome viewport layout', { timeout: 60_000 }, async t => {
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
      name: 'chromium-2806-2808-harness',
      resolveId(id) {
        if (id === 'virtual:harness-2806-2808.tsx') return '\0virtual:harness-2806-2808.tsx'
      },
      load(id) {
        if (id === '\0virtual:harness-2806-2808.tsx') return harnessCode
      },
      configureServer(instance) {
        instance.middlewares.use('/__harness', async (_req, res) => {
          const html = await instance.transformIndexHtml(
            '/__harness',
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Regression Harness</title></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:harness-2806-2808.tsx"></script></body></html>',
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
    browser = await chromium.launch({ headless: true, executablePath })
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()
    await page.goto(`${baseUrl}__harness`, { waitUntil: 'networkidle' })

    // --- #2806.1: SketchSymbolDialog click 2nd input + type in REAL Blink ---
    const symbolInputs = page.locator('[role="dialog"] input')
    await symbolInputs.nth(1).waitFor({ state: 'visible' })
    await symbolInputs.nth(1).click()
    await page.keyboard.type('MyGroup')
    assert.equal(await symbolInputs.nth(0).inputValue(), 'PrimaryButton')
    assert.equal(await symbolInputs.nth(1).inputValue(), 'MyGroup')

    // Forward & backward Tab must advance through controls without deadlocking on control #0
    await symbolInputs.nth(0).click()
    const focusedAfterTab = await page.evaluate(() => document.activeElement?.tagName)
    assert.equal(focusedAfterTab, 'INPUT')
    await page.keyboard.press('Tab')
    const afterTabVal = await page.evaluate(() => (document.activeElement)?.value)
    assert.equal(afterTabVal, 'MyGroup')
    await page.keyboard.press('Shift+Tab')
    const backTabVal = await page.evaluate(() => (document.activeElement)?.value)
    assert.equal(backTabVal, 'PrimaryButton')

    // --- #2806.2: SpecificationDialog click Name input + type without corrupting textarea ---
    await page.evaluate(() => window.__setScene('spec'))
    const specName = page.locator('[role="dialog"] input').first()
    const specBody = page.locator('[role="dialog"] textarea').first()
    await specName.waitFor({ state: 'visible' })
    await specName.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.type('NEW_SPEC_NAME')
    assert.equal(await specName.inputValue(), 'NEW_SPEC_NAME')
    assert.equal(await specBody.inputValue(), '# Spec Body')

    // --- #2806.3: SketchSmartLayoutDialog select LTR -> click Min Size -> type "120" ---
    await page.evaluate(() => window.__setScene('smart-layout'))
    const slSelect = page.locator('[role="dialog"] select').first()
    await slSelect.waitFor({ state: 'visible' })
    await slSelect.selectOption('ltr')
    const minSizeInput = page.locator('[role="dialog"] input[type="number"]').first()
    await minSizeInput.waitFor({ state: 'visible' })
    await minSizeInput.click()
    await page.keyboard.type('120')
    assert.equal(await minSizeInput.inputValue(), '120')

    // --- #2806.4: PageNameDialog forward Tab advances off input ---
    await page.evaluate(() => window.__setScene('page-name'))
    await page.locator('[role="dialog"][aria-label="Rename page"] input').waitFor({ state: 'visible' })
    await page.keyboard.press('Tab')
    const pageNextTag = await page.evaluate(() => document.activeElement?.tagName)
    assert.equal(pageNextTag, 'BUTTON')

    // --- #2806.5: PluginPanel Tab advances off Close & clicking canvas keeps canvas focus ---
    await page.evaluate(() => window.__setScene('plugin'))
    await page.locator('.plugin-panel[role="dialog"]').waitFor({ state: 'visible' })
    const initialPluginText = await page.evaluate(() => document.activeElement?.textContent)
    assert.equal(initialPluginText, 'Close')
    await page.keyboard.press('Tab')
    const nextPluginText = await page.evaluate(() => document.activeElement?.textContent)
    assert.notEqual(nextPluginText, 'Close')
    await page.locator('#mock-canvas').click()
    await page.waitForTimeout(30)
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'mock-canvas')

    // --- #2807: Sketch light ExportPanel .export-artboard-grid .check-row computed contrast >= 4.5:1 ---
    await page.evaluate(() => window.__setScene('export'))
    const checkRow = page.locator('.export-artboard-grid .check-row').first()
    await checkRow.waitFor({ state: 'visible' })
    const colors = await checkRow.evaluate(el => {
      const style = getComputedStyle(el)
      const card = el.closest('.dialog-card')
      const cardBg = card ? getComputedStyle(card).backgroundColor : 'rgb(255, 255, 255)'
      return { fg: style.color, bg: cardBg }
    })
    const ratio = contrastRatio(parseRgb(colors.fg), parseRgb(colors.bg))
    assert.ok(ratio >= 4.5, `Expected Sketch light .export-artboard-grid .check-row contrast >= 4.5:1, got ${ratio.toFixed(2)}:1 (${colors.fg} on ${colors.bg})`)

    // --- #2808: LocalHome narrow viewport wrap, clamped card menus, list non-overlap, styled controls ---
    await page.setViewportSize({ width: 660, height: 640 })
    await page.evaluate(() => window.__setScene('local-home'))
    await page.locator('.local-home').waitFor({ state: 'visible' })
    const narrowMetrics = await page.evaluate(() => {
      const home = document.querySelector('.local-home')
      const trashBtn = document.querySelector('[data-home-section="trash"]')
      const trashRect = trashBtn.getBoundingClientRect()
      return {
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        homeOverflow: home.scrollWidth - home.clientWidth,
        trashRight: trashRect.right,
      }
    })
    assert.ok(narrowMetrics.docOverflow <= 0, `Narrow 660px document overflow: ${narrowMetrics.docOverflow}px`)
    assert.ok(narrowMetrics.homeOverflow <= 0, `Narrow 660px LocalHome overflow: ${narrowMetrics.homeOverflow}px`)
    assert.ok(narrowMetrics.trashRight <= 660, `Trash tab clipped at ${narrowMetrics.trashRight}px`)

    // 800×640 card right-click & ... menu viewport clamping (with 4 folders = 13 menu items)
    await page.setViewportSize({ width: 800, height: 640 })
    const lastEntry = page.locator('.local-home-entry').last()
    await lastEntry.scrollIntoViewIfNeeded()
    const lastBox = await lastEntry.boundingBox()
    await page.mouse.click(Math.min(760, lastBox.x + lastBox.width - 12), Math.min(580, lastBox.y + lastBox.height - 12), { button: 'right' })
    const menuRect = await page.locator('.local-home-entry-actions').boundingBox()
    assert.ok(menuRect.x >= 0 && menuRect.y >= 0, `Context menu clipped top/left: ${JSON.stringify(menuRect)}`)
    assert.ok(menuRect.x + menuRect.width <= 800, `Context menu clipped right: ${menuRect.x + menuRect.width}`)
    assert.ok(menuRect.y + menuRect.height <= 640, `Context menu clipped bottom: ${menuRect.y + menuRect.height}`)
    await page.keyboard.press('Escape')

    // List view: zero overlap between checkbox/thumb and ... button/meta, plus clamped ... menu
    await page.locator('[aria-label="List"]').click()
    const listLayout = await page.evaluate(() => {
      const entry = document.querySelector('.local-home-entry')
      const cb = entry.querySelector('.local-home-select').getBoundingClientRect()
      const thumb = (entry.querySelector('.local-home-thumb') || entry.querySelector('.local-home-placeholder')).getBoundingClientRect()
      const meta = entry.querySelector('.local-home-file-meta').getBoundingClientRect()
      const menuBtn = entry.querySelector('.local-home-entry-menu').getBoundingClientRect()
      return { cbRight: cb.right, thumbLeft: thumb.left, metaRight: meta.right, menuBtnLeft: menuBtn.left }
    })
    assert.ok(listLayout.cbRight <= listLayout.thumbLeft + 1, `List checkbox overlapped thumb: ${JSON.stringify(listLayout)}`)
    assert.ok(listLayout.metaRight <= listLayout.menuBtnLeft + 1, `List ... button overlapped meta: ${JSON.stringify(listLayout)}`)

    // Click ... on last row in list view -> menu stays fully inside 800×640
    const lastMenuBtn = page.locator('.local-home-entry-menu').last()
    await lastMenuBtn.scrollIntoViewIfNeeded()
    await lastMenuBtn.click()
    const btnMenuRect = await page.locator('.local-home-entry-actions').boundingBox()
    assert.ok(btnMenuRect.x >= 0 && btnMenuRect.y >= 0)
    assert.ok(btnMenuRect.x + btnMenuRect.width <= 800, `Button menu clipped right: ${btnMenuRect.x + btnMenuRect.width}`)
    assert.ok(btnMenuRect.y + btnMenuRect.height <= 640, `Button menu clipped bottom: ${btnMenuRect.y + btnMenuRect.height}`)

    // Styled controls check: batch select, Delete folder button, Libraries card
    await page.keyboard.press('Escape')
    await page.locator('.local-home-select').first().click()
    const batchSelectStyle = await page.locator('.local-home-batch select').evaluate(el => {
      const s = getComputedStyle(el)
      return { borderWidth: parseFloat(s.borderTopWidth), bg: s.backgroundColor }
    })
    assert.ok(batchSelectStyle.borderWidth >= 1, `Batch select missing border: ${JSON.stringify(batchSelectStyle)}`)

    await page.locator('[data-home-section="projects"]').click()
    const delFolderStyle = await page.locator('.local-home-folder > button:not(:first-child)').first().evaluate(el => {
      const s = getComputedStyle(el)
      return { borderWidth: parseFloat(s.borderTopWidth), bg: s.backgroundColor }
    })
    assert.ok(delFolderStyle.borderWidth >= 1, `Delete folder button missing border: ${JSON.stringify(delFolderStyle)}`)

    await page.locator('[data-home-section="libraries"]').click()
    const libCardStyle = await page.locator('.local-home-libraries .local-home-folder').first().evaluate(el => {
      const s = getComputedStyle(el)
      return { borderWidth: parseFloat(s.borderTopWidth), bg: s.backgroundColor }
    })
    assert.ok(libCardStyle.borderWidth >= 1, `Library card missing border: ${JSON.stringify(libCardStyle)}`)
  } finally {
    await browser?.close()
    await server.close()
  }
})
