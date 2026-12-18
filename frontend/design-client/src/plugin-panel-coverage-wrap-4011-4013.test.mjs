// Synthetic Blink layout for #4011 and #4013: headless Chromium renders the
// production PluginPanel at the 500px plugin panel width and verifies API
// coverage names break only at identifier boundaries. This is synthetic Blink
// coverage, not a Linux Electron GUI acceptance run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
import { interfacePreference } from '/src/interface-preference.ts'
import { PluginPanel } from '/src/plugins/PluginPanel.tsx'

const mode = new URLSearchParams(location.search).get('mode') === 'figma' ? 'figma' : 'sketch'
interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
window.__setCoverageMode = next => interfacePreference.set({ locale: 'zh-CN', uiMode: next })
createRoot(document.getElementById('root')).render(
  React.createElement(PluginPanel, {
    editor: {}, desktop: null, open: true, onClose: () => {},
  }),
)
`

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

/** A readable wrap point: after a dot, or before a camelCase word. */
function isIdentifierBoundary(api, index) {
  if (index <= 0 || index >= api.length) return false
  const previous = api[index - 1]
  const current = api[index]
  const next = api[index + 1] ?? ''
  if (previous === '.') return true
  return /[A-Z]/.test(current) && (
    /[a-z0-9]/.test(previous) || (/[A-Z]/.test(previous) && /[a-z]/.test(next))
  )
}

async function measure(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('.plugin-panel')
    const scroll = document.querySelector('.plugin-coverage-scroll')
    const table = document.querySelector('.plugin-coverage-table')
    if (!(panel instanceof HTMLElement) || !(scroll instanceof HTMLElement) || !(table instanceof HTMLElement)) {
      throw new Error('Plugin coverage table did not render')
    }
    function measureCode(code) {
      const text = code.textContent || ''
      const wbrOffsets = []
      let offset = 0
      for (const node of code.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) offset += node.textContent?.length || 0
        else if (node.nodeName === 'WBR') wbrOffsets.push(offset)
      }
      const chars = []
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
      let node
      while ((node = walker.nextNode())) {
        for (let index = 0; index < node.data.length; index += 1) {
          const range = document.createRange()
          range.setStart(node, index)
          range.setEnd(node, index + 1)
          const rect = range.getBoundingClientRect()
          chars.push({ char: node.data[index], top: rect.top })
        }
      }
      const lines = []
      for (const [index, char] of chars.entries()) {
        const last = lines.at(-1)
        if (last && Math.abs(last.top - char.top) < 1) {
          last.text += char.char
          last.end = index + 1
        } else {
          lines.push({ top: char.top, text: char.char, start: index, end: index + 1 })
        }
      }
      return { text, wbrOffsets, lines: lines.map(({ text, start, end }) => ({ text, start, end })) }
    }
    return {
      viewport: { width: innerWidth, height: innerHeight },
      panelWidth: panel.getBoundingClientRect().width,
      scrollClientWidth: scroll.clientWidth,
      scrollWidth: scroll.scrollWidth,
      overflowX: getComputedStyle(scroll).overflowX,
      rows: [...table.querySelectorAll('tbody tr')].map(row => measureCode(row.querySelector('.plugin-coverage-api code'))),
    }
  })
}

test('synthetic Blink: 500px plugin panel wraps coverage API names at identifier boundaries (#4011 #4013)', { timeout: 60_000 }, async t => {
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
      name: 'plugin-coverage-wrap-regression',
      resolveId(id) {
        if (id === 'virtual:plugin-coverage-wrap.tsx') return '\0virtual:plugin-coverage-wrap.tsx'
      },
      load(id) {
        if (id === '\0virtual:plugin-coverage-wrap.tsx') return harnessCode
      },
      configureServer(instance) {
        instance.middlewares.use('/__plugin-coverage-wrap', async (_req, res) => {
          const html = await instance.transformIndexHtml(
            '/__plugin-coverage-wrap',
            '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Plugin API coverage wrap</title></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:plugin-coverage-wrap.tsx"></script></body></html>',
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
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}__plugin-coverage-wrap?mode=sketch`, { waitUntil: 'networkidle' })
    await page.locator('.plugin-panel').waitFor()
    await page.evaluate(() => { document.querySelector('.plugin-panel details').open = true })
    await page.locator('.plugin-coverage-table tbody tr').first().waitFor()
    await settle(page)

    const results = []
    for (const mode of ['sketch', 'figma']) {
      await page.evaluate(next => window.__setCoverageMode(next), mode)
      await settle(page)
      const measured = await measure(page)
      assert.equal(measured.viewport.width, 1200)
      assert.equal(Math.round(measured.panelWidth), 500, `${mode}: plugin panel is 500px wide`)
      assert.equal(measured.overflowX, 'hidden', `${mode}: coverage scroll keeps horizontal overflow hidden`)
      assert.ok(measured.scrollWidth <= measured.scrollClientWidth + 1,
        `${mode}: coverage table has no horizontal overflow (${measured.scrollWidth} > ${measured.scrollClientWidth})`)
      assert.ok(measured.rows.length > 150, `${mode}: all coverage rows rendered`)

      let wrapped = 0
      for (const row of measured.rows) {
        const boundaries = []
        for (let index = 1; index < row.text.length; index += 1) {
          if (isIdentifierBoundary(row.text, index)) boundaries.push(index)
        }
        assert.deepEqual(row.wbrOffsets, boundaries, `${mode}: ${row.text} exposes only identifier break points`)
        assert.equal(row.lines.map(line => line.text).join(''), row.text, `${mode}: ${row.text} text is unchanged`)
        for (const line of row.lines.slice(1)) {
          assert.ok(isIdentifierBoundary(row.text, line.start),
            `${mode}: ${row.text} breaks mid-identifier at ${line.start} (${JSON.stringify(row.lines.map(item => item.text))})`)
          assert.ok(row.wbrOffsets.includes(line.start),
            `${mode}: ${row.text} break at ${line.start} is not a <wbr> boundary`)
        }
        if (row.lines.length > 1) wrapped += 1
        for (const line of row.lines) {
          assert.ok(line.text.length > 1,
            `${mode}: ${row.text} leaves a single character on a line (${JSON.stringify(row.lines.map(item => item.text))})`)
        }
      }
      assert.ok(wrapped > 0, `${mode}: long API names actually wrap at 500px`)

      for (const api of ['figma.createRectangle', 'figma.createComponentFromNode']) {
        const row = measured.rows.find(item => item.text === api)
        assert.ok(row, `${mode}: ${api} is rendered`)
        assert.ok(row.lines.length > 1, `${mode}: ${api} wraps at 500px`)
        assert.ok(row.lines.every(line => line.text.length > 1),
          `${mode}: ${api} has no lone trailing letter (${JSON.stringify(row.lines.map(line => line.text))})`)
      }

      const report = {}
      for (const api of ['figma.createRectangle', 'figma.createComponentFromNode']) {
        report[api] = measured.rows.find(item => item.text === api).lines.map(line => line.text)
      }
      results.push({ mode, panelWidth: measured.panelWidth, wrapped, lines: report })
    }
    t.diagnostic(JSON.stringify(results))
  } finally {
    await browser?.close()
    await server.close()
  }
})
