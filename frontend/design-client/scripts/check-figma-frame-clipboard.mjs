// Exercise the desktop Figma comparison with real Chromium input, the mounted
// workbench, and CPU/WASM drawing. Clipboard contents stay in this test tab.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const entry = 'virtual:figma-frame-clipboard'
const fixture = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from '/src/App.tsx'
import { Editor } from '/src/engine.ts'
import { blank, node, paint } from '/src/model.ts'
import { initializePicking } from '/src/kernel/picking.ts'
import { interfacePreference } from '/src/interface-preference.ts'
import '/src/styles.css'
import '/src/chrome-polish.css'
import '/src/figma-editor-workspace.css'
import '/src/modal-system.css'

await initializePicking()
interfacePreference.set({ uiMode: 'figma', locale: 'en' })
const doc = blank('Frame clipboard')
const left = node('frame', 25, 100, 180, 160), right = node('frame', 270, 100, 180, 160)
const a = node('rectangle', 20, 20, 50, 40), b = node('rectangle', 20, 20, 50, 40)
left.name = 'Frame 1'; right.name = 'Frame 2'; a.name = 'Rectangle 1'; b.name = 'Rectangle 2'
left.fills = [paint('#ffffff')]; right.fills = [paint('#ffffff')]
left.children = [a.id]; right.children = [b.id]; doc.pages[0].children = [left.id, right.id]
doc.nodes = Object.fromEntries([left, right, a, b].map(n => [n.id, n]))
const editor = new Editor(doc)
const workspace = {
  editor, ready: true, busy: false, locked: false, dirty: false, name: doc.name, notice: '', error: '',
  canvas: { current: null }, navigation: null, showLayers: true, warnings: [],
  cancel() {}, async save() {}, async exportFile() {}, async leave() {}, async openFile() {},
  prepareExport(open) { open() }, dismissWarnings() {},
}
let clipboard = ''
Object.defineProperty(navigator, 'clipboard', {
  value: { readText: async () => clipboard, writeText: async value => { clipboard = value } },
})
window.readClipboardFixture = () => {
  const { doc, selection, view, version } = editor.state
  const names = frame => doc.nodes[frame.id].children.map(id => doc.nodes[id].name)
  return { selection, view, version, hasClipboard: !!clipboard, left: names(left), right: names(right),
    ids: [a.id, b.id], roots: doc.pages[0].children.length }
}
createRoot(document.getElementById('root')).render(React.createElement(App, { sourceWorkspace: workspace }))
`
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, strictPort: true },
  logLevel: 'error',
  plugins: [{
    name: 'figma-frame-clipboard',
    resolveId(id) { if (id === entry) return '\0' + entry },
    load(id) { if (id === '\0' + entry) return fixture },
    configureServer(instance) {
      instance.middlewares.use('/__clipboard', async (_, res) => {
        const html = await instance.transformIndexHtml('/__clipboard',
          '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>' +
          '<script type="module" src="/@id/__x00__' + entry + '"></script></body></html>')
        res.setHeader('Content-Type', 'text/html')
        res.end(html)
      })
    },
  }],
})

let browser
try {
  await server.listen()
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const executablePath = process.env.DESIGN_CHROMIUM_EXECUTABLE || (existsSync(macChrome) ? macChrome : undefined)
  browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage({ viewport: { width: 1500, height: 880 } })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))
  // Supply the CPU launch policy without opening an Electron session or the
  // user's clipboard. The editor components and the WASM are the production ones.
  await page.addInitScript(() => { window.coreDesktop = { renderPolicy: { cpuOnly: true } } })
  await page.goto(new URL('__clipboard', server.resolvedUrls.local[0]).href)
  const surface = page.locator('[data-presentation-ready="true"]')
  await surface.waitFor({ timeout: 30000 })
  console.log('Browser', browser.version(), 'presented backend', await surface.getAttribute('data-presentation-backend'))

  const canvas = page.locator('[data-testid="canvas"]')
  const read = () => page.evaluate(() => window.readClipboardFixture())
  const wait = predicate => page.waitForFunction(predicate, undefined, { timeout: 8000 })
  const click = async (x, y, button = 'left') => {
    const box = await canvas.boundingBox(), { view } = await read()
    assert.ok(box)
    await page.mouse.click(box.x + view.x + x * view.zoom, box.y + view.y + y * view.zoom, { button })
  }
  const menu = async (x, y, name) => {
    await click(x, y, 'right')
    await page.getByRole('menuitem', { name }).first().click({ timeout: 5000 })
  }
  const mod = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control')
  const initial = await read()
  await click(60, 137)
  await wait(() => window.readClipboardFixture().selection.length === 1)
  await page.keyboard.down('Shift')
  await click(306, 137)
  await page.keyboard.up('Shift')
  await wait(() => window.readClipboardFixture().selection.length === 2)
  assert.deepEqual(new Set((await read()).selection), new Set(initial.ids))
  console.log('PASS painted child click and Shift multi-select across two frames')

  await page.keyboard.press(mod + '+c')
  await wait(() => window.readClipboardFixture().hasClipboard)
  await page.keyboard.press(mod + '+v')
  await wait(() => window.readClipboardFixture().version === 1)
  let state = await read()
  assert.deepEqual(state.left, ['Rectangle 1', 'Rectangle 2'])
  assert.deepEqual(state.right, ['Rectangle 2', 'Rectangle 3'])
  console.log('PASS Copy and Paste number each same-parent sibling')
  await page.keyboard.press(mod + '+z')
  await wait(() => window.readClipboardFixture().left.length === 1 && window.readClipboardFixture().right.length === 1)
  await page.keyboard.press(mod + '+Shift+z')
  await wait(() => window.readClipboardFixture().left.length === 2 && window.readClipboardFixture().right.length === 2)
  console.log('PASS one Undo and Redo restore both copies')

  await click(60, 137)
  await wait(() => window.readClipboardFixture().selection.length === 1)
  await menu(60, 137, /^Copy(?:\s|$)/)
  await menu(411, 230, /^Paste here/)
  await wait(() => window.readClipboardFixture().right.length === 3)
  state = await read()
  assert.equal(state.roots, 2)
  console.log('PASS Paste here enters the frame under the pointer')
  await page.keyboard.press(mod + '+z')
  await wait(() => window.readClipboardFixture().right.length === 2)
  assert.deepEqual(pageErrors, [])
  console.log('PASS Undo restores the target frame')
} finally {
  await browser?.close()
  await server.close()
}
