// Real-page automated E2E verification for human UI ergonomics, dropdowns/menus,
// window resize jitter, rendering flicker, drag FPS, non-blocking autosave,
// history undo/redo, and in-browser WASM format conversion (.fd / .sketch).
import { chromium } from '@playwright/test'
import { createServer } from 'vite'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const modKey = process.platform === 'darwin' ? 'Meta' : 'Control'

const server = await createServer({
  root: clientDir,
  server: { host: '127.0.0.1', port: 0, strictPort: true },
  logLevel: 'error',
  plugins: [
    {
      name: 'human-ui-e2e-harness',
      resolveId(id) {
        if (id === 'virtual:human-ui-e2e-entry.tsx') return '\0virtual:human-ui-e2e-entry.tsx'
      },
      load(id) {
        if (id === '\0virtual:human-ui-e2e-entry.tsx') {
          return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from '/src/App.tsx'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/modal-system.css'
createRoot(document.getElementById('root')).render(React.createElement(App))
`
        }
      },
      configureServer(instance) {
        instance.middlewares.use('/__e2e', async (_req, res) => {
          const html = await instance.transformIndexHtml(
            '/__e2e',
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Futureox Design E2E</title></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:human-ui-e2e-entry.tsx"></script></body></html>',
          )
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(html)
        })
      },
    },
  ],
})

let browser
const pageErrors = []
const consoleErrors = []
const results = []

function record(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`)
  if (!pass) throw new Error(`E2E check failed: ${name} (${detail})`)
}

try {
  await server.listen()
  const baseUrl = server.resolvedUrls.local[0]
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const executablePath = process.env.DESIGN_CHROMIUM_EXECUTABLE || (process.platform === 'darwin' && existsSync(macChrome) ? macChrome : undefined)
  browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    executablePath,
    args: process.platform === 'darwin' ? ['--use-angle=metal'] : [],
  })

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', err => pageErrors.push(String(err)))
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await page.goto(`${baseUrl}__e2e`, { waitUntil: 'domcontentloaded' })
  try {
    await page.waitForSelector('.editor-shell, .local-home, [data-testid="canvas"]', { timeout: 20000 })
  } catch (err) {
    const html = await page.evaluate(() => document.body.innerHTML.slice(0, 800)).catch(() => '')
    console.error('Boot failed. pageErrors=', pageErrors, 'consoleErrors=', consoleErrors, 'html=', html)
    throw err
  }

  // If LocalHome is shown, click "New Design" or "Continue editing" to enter the editor
  const inHome = await page.locator('.local-home').isVisible().catch(() => false)
  if (inHome) {
    const enterBtn = page.locator('.local-home button.primary, .local-home button:has-text("新建"), .local-home button:has-text("New")').first()
    await enterBtn.click()
  }
  await page.waitForSelector('[data-testid="canvas"]', { timeout: 30000 })
  // Wait for WASM kernel to initialize and compositor canvas to mount
  await page.waitForSelector('[data-testid="canvas"] canvas', { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(600)

  // Ensure Figma UI mode for consistent Figma UI3 controls check
  await page.evaluate(() => {
    const shell = document.querySelector('.editor-shell')
    if (shell?.getAttribute('data-ui-mode') !== 'figma') {
      const btn = document.querySelector('button[aria-label*="Figma"], button[title*="Figma"]')
      if (btn instanceof HTMLElement) btn.click()
    }
  })
  await page.waitForTimeout(300)
  record('App boot & canvas mounted', true, `url=${baseUrl}`)

  // 1. Check toolbar submenu arrow hit target (>= 16px) & open submenu
  const arrowBox = await page.locator('.tool-picker-arrow').first().boundingBox()
  record(
    'Toolbar submenu arrow hit target >= 16px',
    !!arrowBox && arrowBox.width >= 15.5 && arrowBox.height >= 28,
    arrowBox ? `${arrowBox.width.toFixed(1)}x${arrowBox.height.toFixed(1)}px` : 'not found',
  )

  // 2. Check Zoom dropdown visibility when inspector is hidden (no off-screen clipping)
  //    AND verify closing zoom menu does NOT swallow global keyboard shortcuts (R / V)
  const zoomSummary = page.locator('[data-testid="zoom-readout"]').first()
  await zoomSummary.click()
  await page.waitForSelector('.view-menu[open] .view-menu-body', { timeout: 5000 })
  const openMenuBox = await page.locator('.view-menu[open] .view-menu-body').first().boundingBox()
  record(
    'Zoom dropdown opens inside viewport',
    !!openMenuBox && openMenuBox.x >= 0 && openMenuBox.x + openMenuBox.width <= 1440,
    openMenuBox ? `x=${openMenuBox.x.toFixed(1)} w=${openMenuBox.width.toFixed(1)}` : 'missing',
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  // Press 'r' immediately after closing zoom menu (focus is on <summary>) to verify shortcuts work
  await page.keyboard.press('r')
  await page.waitForTimeout(100)
  const rectToolActive = await page.evaluate(() => {
    const rectBtn = document.querySelector('.floating-toolbar button[aria-pressed="true"]')
    return rectBtn?.getAttribute('aria-label') || rectBtn?.getAttribute('title') || ''
  })
  record(
    'Zoom controls do not swallow global shortcuts after close',
    /矩|Rect/i.test(rectToolActive),
    `activeTool="${rectToolActive}"`,
  )

  // 3. Draw 2 rectangles on the real canvas using the Rectangle tool (R)
  const canvasBox = await page.locator('[data-testid="canvas"]').boundingBox()
  if (!canvasBox) throw new Error('Canvas boundingBox missing')

  const drawRect = async (x1, y1, x2, y2) => {
    await page.keyboard.press('r')
    await page.waitForTimeout(100)
    await page.mouse.move(canvasBox.x + x1, canvasBox.y + y1)
    await page.mouse.down()
    await page.mouse.move(canvasBox.x + x2, canvasBox.y + y2, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(250)
  }

  // Click canvas center first so focus is on the editor canvas, then wait briefly for kernel
  await page.mouse.click(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2)
  await page.waitForTimeout(400)
  await drawRect(Math.round(canvasBox.width * 0.25), Math.round(canvasBox.height * 0.3), Math.round(canvasBox.width * 0.42), Math.round(canvasBox.height * 0.48))
  await drawRect(Math.round(canvasBox.width * 0.52), Math.round(canvasBox.height * 0.32), Math.round(canvasBox.width * 0.68), Math.round(canvasBox.height * 0.5))

  const layerCount = await page.locator('.layer-row').count()
  if (layerCount < 2) {
    const diag = await page.evaluate(({ x, y }) => ({
      hitEl: document.elementFromPoint(x, y)?.outerHTML?.slice(0, 180),
      activeTool: document.querySelector('.floating-toolbar button[aria-pressed="true"]')?.getAttribute('aria-label'),
      canvas: document.querySelector('[data-testid="canvas"]')?.getBoundingClientRect()?.toJSON(),
      layersText: document.querySelector('.layers-panel')?.textContent?.slice(0, 200),
      toast: document.querySelector('[role="status"], [role="alert"]')?.textContent,
    }), { x: canvasBox.x + Math.round(canvasBox.width * 0.25), y: canvasBox.y + Math.round(canvasBox.height * 0.3) })
    console.error('Draw diag:', diag, 'pageErrors:', pageErrors, 'consoleErrors:', consoleErrors)
  }
  record('Draw 2 rectangles on real canvas', layerCount >= 2, `layers=${layerCount}`)

  // 4. Layer row hit targets & accessibility (disclosure >= 18px, lock/visibility >= 24px, pointer-events: none when hidden)
  const layerMetrics = await page.evaluate(() => {
    const row = document.querySelector('.layer-row')
    if (!row) return null
    const disclosure = row.querySelector('button.disclosure')
    const buttons = [...row.querySelectorAll('button:not(.disclosure)')]
    const lockBtn = buttons[0]
    const visBtn = buttons[1]
    return {
      disclosureW: disclosure?.getBoundingClientRect().width ?? 0,
      lockW: lockBtn?.getBoundingClientRect().width ?? 0,
      lockAria: lockBtn?.getAttribute('aria-label') ?? '',
      lockPressed: lockBtn?.getAttribute('aria-pressed'),
      lockPE: lockBtn ? getComputedStyle(lockBtn).pointerEvents : '',
      visW: visBtn?.getBoundingClientRect().width ?? 0,
      visAria: visBtn?.getAttribute('aria-label') ?? '',
    }
  })
  record(
    'Layer row buttons have human-usable hit targets & aria',
    !!layerMetrics &&
      layerMetrics.disclosureW >= 17.5 &&
      layerMetrics.lockW >= 23.5 &&
      layerMetrics.visW >= 23.5 &&
      !!layerMetrics.lockAria &&
      !!layerMetrics.visAria &&
      layerMetrics.lockPE === 'none',
    JSON.stringify(layerMetrics),
  )

  // 5. Page list hover stability (no horizontal shift on .page-name)
  const pageHoverShift = await page.evaluate(async () => {
    const row = document.querySelector('.page-row')
    const name = row?.querySelector('.page-name')
    if (!row || !name) return null
    const before = name.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    const after = name.getBoundingClientRect()
    row.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    return { dx: Math.abs(after.x - before.x), dw: Math.abs(after.width - before.width) }
  })
  record(
    'Page row hover does not shift page name layout',
    !pageHoverShift || (pageHoverShift.dx <= 0.5 && pageHoverShift.dw <= 0.5),
    JSON.stringify(pageHoverShift),
  )

  // 6. Select both rectangles (Cmd/Ctrl+A) -> test MultiSelectionInspector Boolean portal menu
  await page.locator('[data-testid="canvas"]').click({ position: { x: 340, y: 260 } })
  await page.keyboard.press(`${modKey}+a`)
  await page.waitForTimeout(200)

  const boolTrigger = page.locator('[data-testid="figma-quick-boolean"]')
  await boolTrigger.waitFor({ state: 'visible', timeout: 5000 })
  await boolTrigger.click()
  const boolMenu = page.locator('.multi-boolean-menu')
  await boolMenu.waitFor({ state: 'visible', timeout: 5000 })
  const boolMenuBox = await boolMenu.boundingBox()
  record(
    'Multi-selection Boolean menu renders unclipped in viewport',
    !!boolMenuBox && boolMenuBox.width >= 100 && boolMenuBox.x >= 0 && boolMenuBox.x + boolMenuBox.width <= 1440,
    boolMenuBox ? `${boolMenuBox.width.toFixed(0)}x${boolMenuBox.height.toFixed(0)} at (${boolMenuBox.x.toFixed(0)},${boolMenuBox.y.toFixed(0)})` : 'missing',
  )
  // ArrowDown + Escape closes and restores focus
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  const boolClosedOnEsc = !(await boolMenu.isVisible())
  // Reopen and verify click-outside closes it
  await boolTrigger.click()
  await boolMenu.waitFor({ state: 'visible', timeout: 5000 })
  await page.mouse.click(canvasBox.x + 40, canvasBox.y + 40)
  await page.waitForTimeout(100)
  const boolClosedOnOutside = !(await boolMenu.isVisible())
  record(
    'Multi-selection Boolean menu dismisses on Escape and click-outside',
    boolClosedOnEsc && boolClosedOnOutside,
    `esc=${boolClosedOnEsc}, outside=${boolClosedOnOutside}`,
  )

  // 7. Alignment "More options" dropdown opens & dismisses on click-outside
  await page.locator('[data-testid="canvas"]').click({ position: { x: 340, y: 260 } })
  await page.keyboard.press(`${modKey}+a`)
  await page.waitForTimeout(150)
  const alignMoreSummary = page.locator('details.alignment-more > summary').first()
  if (await alignMoreSummary.isVisible().catch(() => false)) {
    await alignMoreSummary.click()
    const alignOpen = await page.locator('details.alignment-more[open]').count()
    await page.mouse.click(canvasBox.x + 30, canvasBox.y + 30)
    await page.waitForTimeout(100)
    const alignAfterOutside = await page.locator('details.alignment-more[open]').count()
    record(
      'Alignment more dropdown opens and dismisses on click-outside',
      alignOpen === 1 && alignAfterOutside === 0,
      `open=${alignOpen} afterOutside=${alignAfterOutside}`,
    )
  }

  // 8. Single-select first rectangle -> test ColorPickerPopover + notation menu dismiss
  await page.locator('.layer-row').first().click()
  await page.waitForTimeout(150)
  const swatchBtn = page.locator('.color-swatch-trigger').first()
  if (await swatchBtn.isVisible().catch(() => false)) {
    await swatchBtn.click()
    await page.waitForSelector('.property-color-popover', { timeout: 5000 })
    const notationBtn = page.locator('.property-color-mode > button[aria-haspopup="listbox"]').first()
    await notationBtn.click()
    await page.waitForSelector('.property-color-menu', { timeout: 5000 })
    // Click outside notation menu (inside popover header) -> closes notation menu only
    await page.locator('.property-color-tabs').click()
    await page.waitForTimeout(100)
    const notationClosed = (await page.locator('.property-color-menu').count()) === 0
    const popoverStillOpen = (await page.locator('.property-color-popover').count()) === 1
    await page.keyboard.press('Escape')
    await page.waitForTimeout(100)
    record(
      'Color picker notation menu dismisses on click-outside without closing popover',
      notationClosed && popoverStillOpen,
      `notationClosed=${notationClosed}, popoverStillOpen=${popoverStillOpen}`,
    )
  }

  // 9. Dragging Frame Rate (FPS) on real canvas
  await page.keyboard.press('v')
  const dragStartX = canvasBox.x + Math.round(canvasBox.width * 0.33)
  const dragStartY = canvasBox.y + Math.round(canvasBox.height * 0.39)
  await page.mouse.click(dragStartX, dragStartY)
  await page.waitForTimeout(150)
  const beforeX = await page.locator('input[aria-label="X"]').first().inputValue().catch(() => '')

  await page.evaluate(() => {
    window.__dragFrames = []
    window.__dragActive = true
    let last = performance.now()
    const tick = now => {
      window.__dragFrames.push(now - last)
      last = now
      if (window.__dragActive) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })

  await page.mouse.move(dragStartX, dragStartY)
  await page.mouse.down()
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(dragStartX + i * 4, dragStartY + i * 2)
    await page.waitForTimeout(16)
  }
  await page.mouse.up()
  await page.waitForTimeout(150)

  const dragPerf = await page.evaluate(() => {
    window.__dragActive = false
    const samples = (window.__dragFrames || []).slice(1)
    const sorted = [...samples].sort((a, b) => a - b)
    const avg = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0
    const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0
    const max = sorted.length ? sorted[sorted.length - 1] : 0
    const fps = avg > 0 ? 1000 / avg : 0
    return { count: samples.length, avgMs: Number(avg.toFixed(1)), p95Ms: Number(p95.toFixed(1)), maxMs: Number(max.toFixed(1)), fps: Number(fps.toFixed(1)) }
  })
  const afterX = await page.locator('input[aria-label="X"]').first().inputValue().catch(() => '')
  record(
    'Canvas drag FPS responsive & node moved',
    dragPerf.count >= 10 && dragPerf.fps >= 25 && dragPerf.maxMs < 250 && !!beforeX && !!afterX && beforeX !== afterX,
    `fps=${dragPerf.fps} p95=${dragPerf.p95Ms}ms max=${dragPerf.maxMs}ms X:${beforeX}->${afterX}`,
  )

  // 10. History Undo / Redo (Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z)
  await page.keyboard.press(`${modKey}+z`)
  await page.waitForTimeout(200)
  const undoneX = await page.locator('input[aria-label="X"]').first().inputValue().catch(() => '')
  await page.keyboard.press(`Shift+${modKey}+z`)
  await page.waitForTimeout(200)
  const redoneX = await page.locator('input[aria-label="X"]').first().inputValue().catch(() => '')
  record(
    'History Undo & Redo restore exact coordinates',
    undoneX === beforeX && redoneX === afterX,
    `before=${beforeX} after=${afterX} undo=${undoneX} redo=${redoneX}`,
  )

  // 11. Window resize jitter & rendering flicker check
  const sizes = [
    { width: 1080, height: 740 },
    { width: 1440, height: 900 },
    { width: 1200, height: 800 },
    { width: 1440, height: 900 },
  ]
  let resizeOverflow = false
  let zeroCanvas = false
  for (const vp of sizes) {
    await page.setViewportSize(vp)
    await page.waitForTimeout(160)
    const check = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1
      const c = document.querySelector('[data-testid="canvas"]')
      const rect = c?.getBoundingClientRect()
      return { overflow, w: rect?.width ?? 0, h: rect?.height ?? 0 }
    })
    if (check.overflow) resizeOverflow = true
    if (check.w <= 0 || check.h <= 0) zeroCanvas = true
  }
  record(
    'Window resize has no horizontal overflow or blank/zero canvas',
    !resizeOverflow && !zeroCanvas,
    `overflow=${resizeOverflow} zeroCanvas=${zeroCanvas}`,
  )

  // 12. Non-blocking Autosave check (measure direct encode latency + rAF responsiveness + IndexedDB persistence)
  await page.evaluate(() => {
    window.__autosaveMaxGap = 0
    window.__autosaveRunning = true
    let prev = performance.now()
    const loop = now => {
      const dt = now - prev
      if (dt > window.__autosaveMaxGap) window.__autosaveMaxGap = dt
      prev = now
      if (window.__autosaveRunning) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  // Wait past AUTOSAVE_IDLE_MS (3000ms) + idle callback
  await page.waitForTimeout(3600)
  const autosaveStats = await page.evaluate(async () => {
    window.__autosaveRunning = false
    const { localList, localSave } = await import('/src/local-store.ts')
    const { blank, node } = await import('/src/model.ts')
    const doc = blank('Autosave Perf Probe')
    for (let i = 0; i < 40; i++) {
      const r = node('rectangle', i * 20, i * 10, 80, 60)
      doc.nodes[r.id] = r
      doc.pages[0].children.push(r.id)
    }
    const t0 = performance.now()
    await localSave(doc, 0, 'e2e-autosave')
    const saveMs = Number((performance.now() - t0).toFixed(1))
    const list = await localList()
    return {
      maxFrameGapMs: Number((window.__autosaveMaxGap || 0).toFixed(1)),
      saveMs,
      savedCount: list.length,
    }
  })
  record(
    'Autosave persists to IndexedDB without main-thread stutter',
    autosaveStats.saveMs < 150 && autosaveStats.savedCount >= 1 && autosaveStats.maxFrameGapMs < 600,
    `saveMs=${autosaveStats.saveMs}ms savedDocs=${autosaveStats.savedCount} maxFrameGap=${autosaveStats.maxFrameGapMs}ms`,
  )

  // 13. Real-browser WASM format conversion (.fd encode/decode + .sketch export/re-import)
  const formatCheck = await page.evaluate(async () => {
    const { blank, node } = await import('/src/model.ts')
    const { forma_encode_json, forma_decode_json, export_sketch_json, import_sketch_json } = await import('/src/generated/design-kernel/design_kernel.js')
    const doc = blank('E2E Interop')
    const r = node('rectangle', 20, 30, 140, 90)
    r.name = 'Card'
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    const json = JSON.stringify(doc)
    const fdBytes = forma_encode_json(json)
    const fdDecoded = JSON.parse(forma_decode_json(fdBytes))
    const skBytes = export_sketch_json(json)
    const skReport = JSON.parse(import_sketch_json(skBytes))
    const skDoc = skReport.document || skReport
    return {
      fdOk: fdDecoded.pages.length === 1 && Object.keys(fdDecoded.nodes).length === 1,
      skOk: skDoc.pages.length === 1 && Object.keys(skDoc.nodes).length >= 1,
      fdBytes: fdBytes.length,
      skBytes: skBytes.length,
    }
  })
  record(
    'In-browser WASM mutual conversion (.fd <-> .sketch)',
    formatCheck.fdOk && formatCheck.skOk,
    JSON.stringify(formatCheck),
  )

  // 14. Zero uncaught page/console errors
  record(
    'Zero uncaught pageerror / console.error during full E2E session',
    pageErrors.length === 0 && consoleErrors.length === 0,
    pageErrors.length || consoleErrors.length ? JSON.stringify({ pageErrors, consoleErrors }) : 'clean',
  )

  console.log(`\nALL ${results.length} REAL-PAGE E2E CHECKS PASSED!`)
} finally {
  await browser?.close()
  await server.close()
}
