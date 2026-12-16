import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root: clientDir,
  server: { host: '127.0.0.1', port: 0, strictPort: true },
  logLevel: 'error',
  plugins: [{
    name: 'sketch-gradient-opacity-3627',
    resolveId(id) {
      if (id === 'virtual:sketch-gradient-opacity-3627.tsx') return '\0virtual:sketch-gradient-opacity-3627.tsx'
    },
    load(id) {
      if (id !== '\0virtual:sketch-gradient-opacity-3627.tsx') return
      return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { Editor } from '/src/engine.ts'
import { Inspector } from '/src/Inspector.tsx'
import { interfacePreference } from '/src/interface-preference.ts'
import { initializePicking } from '/src/kernel/picking.ts'
import { blank, node, paint } from '/src/model.ts'
import { PendingEditContext } from '/src/pending-edit-context.ts'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/sketch-workspace.css'
import '/src/modal-system.css'

await initializePicking()
interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
const doc = blank('Issue 3627')
const rect = node('rectangle', 20, 30, 228, 201)
rect.fills = [{ ...paint('#ff0000'), kind: 'linear', angle: 90, opacity: 0.8,
  stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
doc.nodes[rect.id] = rect
doc.pages[0].children = [rect.id]
const editor = new Editor(doc)
editor.select([rect.id])
window.__gradientOpacity3627 = {
  paint: () => editor.state.doc.nodes[rect.id].fills[0],
  details: () => ({ version: editor.state.version, message: editor.state.message,
    busy: editor.state.busy, interactionActive: editor.interactionActive, outcome: editor.lastChangeOutcome }),
}
createRoot(document.getElementById('root')).render(
  React.createElement('div', { className: 'editor-shell', 'data-ui-mode': 'sketch', 'data-side-panels-docked': 'true' },
    React.createElement('div', { className: 'properties-workspace' },
      React.createElement('div', { className: 'properties-content' },
        React.createElement(PendingEditContext.Provider, { value: editor }, React.createElement(Inspector, { editor }))))),
)
`
    },
    configureServer(instance) {
      instance.middlewares.use('/__3627', async (_req, res) => {
        const html = await instance.transformIndexHtml('/__3627', '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Issue 3627</title><style>html,body,#root{margin:0;width:100%;height:100%}.editor-shell{display:flex!important;width:100%!important;height:100%!important;--workspace-inspector-width:262px!important}.properties-workspace{height:100%;margin-left:auto}</style></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:sketch-gradient-opacity-3627.tsx"></script></body></html>')
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(html)
      })
    },
  }],
})

let browser
try {
  await server.listen()
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const executablePath = process.env.DESIGN_CHROMIUM_EXECUTABLE || (process.platform === 'darwin' && existsSync(macChrome) ? macChrome : undefined)
  browser = await chromium.launch({ headless: true, chromiumSandbox: true, executablePath, args: ['--disable-gpu'] })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1200 }, deviceScaleFactor: 1 })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  await page.goto(`${server.resolvedUrls.local[0]}__3627`, { waitUntil: 'domcontentloaded' })
  const opacity = page.getByRole('spinbutton', { name: '不透明度 %', exact: true })
  await opacity.waitFor({ state: 'visible', timeout: 30000 })
  const disclosure = page.locator('[data-property-section="fill"] .sketch-style-disclosure').first()
  await disclosure.click()
  await opacity.waitFor({ state: 'hidden' })
  await disclosure.click()
  await opacity.waitFor({ state: 'visible' })

  const measure = () => page.evaluate(() => {
    const paint = document.querySelector('[data-property-section="fill"] .paint-editor')
    const scroll = paint.closest('.inspector-scroll')
    const grid = paint.querySelector(':scope > .field-grid, :scope > .paint-options > .field-grid')
    const angle = paint.querySelector('.angle-field-row')
    const box = element => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return { clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
        left: rect.left, right: rect.right, width: rect.width,
        horizontalOverflow: Math.max(0, element.scrollWidth - element.clientWidth) }
    }
    const captions = [...paint.querySelectorAll('.number-scrub')]
      .filter(element => ['不透明度', '渐变角度'].includes(element.textContent))
      .map(element => ({ text: element.textContent, ...box(element),
        textOverflow: getComputedStyle(element).textOverflow,
        clipped: element.scrollWidth > element.clientWidth + 1 }))
    const labels = [...paint.querySelectorAll('label.labeled-select')].flatMap(element => {
      const textNode = [...element.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
      if (!textNode || !['填充类型', '混合模式', '插值方法'].includes(textNode.textContent.trim())) return []
      const control = element.querySelector('select, button')
      const range = document.createRange()
      range.selectNodeContents(textNode)
      const text = range.getBoundingClientRect()
      const controlBox = control.getBoundingClientRect()
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0
      return [{ text: textNode.textContent.trim(), ...box(element), textWidth: text.width,
        controlWidth: controlBox.width, gap,
        clipped: element.scrollWidth > element.clientWidth + 1,
        overlapsControl: text.right > controlBox.left - gap + 1 }]
    })
    const paintBox = paint.getBoundingClientRect()
    const stops = [...paint.querySelectorAll('.gradient-stop-thumb')].map(element => {
      const rect = element.getBoundingClientRect()
      return { ...box(element), outsidePaint: rect.right > paintBox.right + 1 || rect.left < paintBox.left - 1 }
    })
    const overflowingDescendants = [...paint.querySelectorAll('*')].flatMap(element => {
      const rect = element.getBoundingClientRect()
      if ((!rect.width && !rect.height) || element.classList.contains('sr-only')) return []
      const outside = rect.right > paintBox.right + 1 || rect.left < paintBox.left - 1
      const ownOverflow = element.scrollWidth > element.clientWidth + 1
      if (!outside && !ownOverflow) return []
      return [{ tag: element.tagName, className: typeof element.className === 'string' ? element.className : '',
        text: element.childNodes.length === 1 ? element.textContent.slice(0, 40) : '',
        ...box(element), outsidePaint: outside }]
    }).slice(0, 40)
    return { viewport: { width: innerWidth, height: innerHeight }, inspector: box(scroll), paint: box(paint), grid: box(grid), angle: box(angle), captions, labels, stops, overflowingDescendants }
  })

  const beforeEdits = await measure()
  await opacity.fill('37')
  await opacity.press('Enter')
  for (const [label, value] of [['填充混合模式', 'multiply'], ['渐变插值', 'oklab']]) {
    const trigger = page.getByRole('combobox', { name: label, exact: true })
    await trigger.click()
    const menu = page.getByRole('listbox', { name: label, exact: true })
    await menu.locator(`[role="option"][data-value="${value}"]`).click()
    await menu.waitFor({ state: 'hidden' })
  }
  const angle = page.getByRole('spinbutton', { name: '渐变角度', exact: true })
  await angle.fill('135')
  await angle.press('Enter')
  await page.getByRole('button', { name: '填充类型', exact: true }).click()
  await page.getByRole('option', { name: '径向渐变', exact: true }).click()
  await page.waitForTimeout(250)
  const editedPaint = await page.evaluate(() => window.__gradientOpacity3627.paint())
  const editorDetails = await page.evaluate(() => window.__gradientOpacity3627.details())
  const afterEdits = await measure()
  console.log(JSON.stringify({ platform: process.platform, browser: browser.version(), beforeEdits, afterEdits, editorDetails, editedPaint: {
    kind: editedPaint.kind, opacity: editedPaint.opacity, blend: editedPaint.blend,
    colorInterpolation: editedPaint.colorInterpolation, angle: editedPaint.angle,
  }, pageErrors }, null, 2))
  assert.equal(editedPaint.kind, 'radial')
  assert.equal(editedPaint.opacity, 0.37)
  assert.equal(editedPaint.blend, 'multiply')
  assert.equal(editedPaint.colorInterpolation, 'oklab')
  assert.equal(editedPaint.angle, 135)

  for (const metrics of [beforeEdits, afterEdits]) {
    assert.deepEqual(metrics.captions.map(caption => caption.text).sort(), ['不透明度', '渐变角度'].sort())
    assert.deepEqual(metrics.labels.map(label => label.text).sort(), ['填充类型', '混合模式', '插值方法'].sort())
    assert.equal(metrics.stops.length, 2)
    for (const stop of metrics.stops) assert.equal(stop.outsidePaint, false, 'gradient endpoint stop leaves the paint panel')
    for (const caption of metrics.captions) assert.equal(caption.clipped, false, `${caption.text} caption is truncated`)
    for (const label of metrics.labels) {
      assert.equal(label.clipped, false, `${label.text} label overflows`)
      assert.equal(label.overlapsControl, false, `${label.text} label overlaps its control`)
    }
    for (const [name, element] of Object.entries({ inspector: metrics.inspector, paint: metrics.paint, grid: metrics.grid, angle: metrics.angle })) {
      assert.ok(element && element.horizontalOverflow <= 1, `${name} has horizontal overflow: ${JSON.stringify(element)}`)
    }
  }
  assert.deepEqual(pageErrors, [])
  console.log('PASS #3627: complete Sketch gradient labels, no horizontal overflow, and working value edits')
} finally {
  await browser?.close()
  await server.close()
}
