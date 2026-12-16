// Issue #2425. The Sketch inspector's default width squeezed the export
// heading into two lines and pushed the add button 10px past the panel.
// This measures the production stylesheet in Chrome at the reported widths.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const root = new URL('.', import.meta.url)

test('the Sketch export heading stays on one line and its actions fit the inspector', { timeout: 120_000 }, async () => {
  const measured = await measure()
  assert.match(measured.browser, /Chrome\/\d+/)
  for (const view of measured.views) {
    assert.equal(view.viewport, view.requested)
    assert.ok(view.title.width >= 20, `${view.width}px heading collapsed to ${view.title.width}`)
    assert.ok(view.title.height <= 22, `${view.width}px heading wrapped to ${view.title.height}`)
    assert.equal(view.title.whiteSpace, 'nowrap')
    assert.ok(view.select.width >= 48, `${view.width}px preset select collapsed to ${view.select.width}`)
    assert.ok(view.actions.right <= view.panel.right + 0.5, `${view.width}px actions overflow by ${view.actions.right - view.panel.right}`)
    assert.ok(view.plus.right <= view.panel.right + 0.5, `${view.width}px add button overflow`)
    assert.ok(view.plus.left >= view.panel.left - 0.5, `${view.width}px add button left`)
    assert.ok(view.panel.scrollWidth <= view.panel.clientWidth + 1, `${view.width}px panel scrollWidth ${view.panel.scrollWidth} > ${view.panel.clientWidth}`)
    assert.ok(view.remove.left >= view.panel.left - 0.5 && view.remove.right <= view.panel.right + 0.5, `${view.width}px remove setting escaped`)
    assert.ok(Math.abs(view.remove.top - view.format.top) <= 2, `${view.width}px remove setting stayed on its own row`)
    assert.ok(view.remove.top >= view.scale.bottom - 1, `${view.width}px remove setting overlapped the scale row`)
  }
})

function probeHtml() {
  const href = (name) => pathToFileURL(join(root.pathname, name)).href
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${href('styles.css')}">
<link rel="stylesheet" href="${href('chrome-polish.css')}">
<style>html,body{margin:0;background:#fff}*,*::before,*::after{animation:none!important;transition:none!important}</style>
</head><body>
<div class="app-shell editor-shell" id="shell" data-ui-mode="sketch" data-density="wide">
  <div class="properties-workspace" id="workspace">
    <div class="properties-content"><div class="inspector">
      <section class="node-export-panel" id="panel" aria-label="图层导出设置">
        <div class="section-title" id="title-row">
          <h3 id="heading">导出</h3>
          <span class="node-export-title-actions" id="actions">
            <button type="button" class="menu-select-trigger" id="preset" aria-label="导出预设" aria-haspopup="listbox" aria-expanded="false"><span class="menu-select-value">预设…</span><svg class="menu-select-chevron" width="12" height="12" aria-hidden="true"></svg></button>
            <button type="button" class="text-button create-slice-button" id="slice">创建切片</button>
            <button type="button" id="plus" aria-label="添加图层导出设置">＋</button>
          </span>
        </div>
        <div>
          <select class="node-export-scale-preset" id="scale-preset" aria-label="导出倍率预设 1"><option>1x</option></select>
          <div class="node-export-setting" id="setting">
            <div class="number-field" id="scale"><input aria-label="导出倍率 1" value="1"><span>×</span></div>
            <select id="affix" aria-label="前后缀模式 1"><option>后缀</option></select>
            <input id="suffix" aria-label="导出后缀 1" value="@2x">
            <button type="button" class="menu-select-trigger" id="format" aria-label="导出格式 1" aria-haspopup="listbox" aria-expanded="false"><span class="menu-select-value">PNG</span><svg class="menu-select-chevron" width="12" height="12" aria-hidden="true"></svg></button>
            <button type="button" id="remove" aria-label="删除导出设置 1">−</button>
          </div>
        </div>
      </section>
    </div></div>
  </div>
</div>
<script>
function box(element) {
  const rect = element.getBoundingClientRect()
  return { x: rect.x, y: rect.y, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }
}
window.__read = (width) => {
  const workspace = document.getElementById('workspace')
  workspace.style.width = width + 'px'
  const panel = document.getElementById('panel')
  const panelBox = box(panel)
  const heading = document.getElementById('heading')
  return {
    viewport: innerWidth,
    width,
    panel: { ...panelBox, clientWidth: panel.clientWidth, scrollWidth: panel.scrollWidth },
    title: { ...box(heading), whiteSpace: getComputedStyle(heading).whiteSpace },
    actions: box(document.getElementById('actions')),
    select: box(document.getElementById('preset')),
    plus: box(document.getElementById('plus')),
    scale: box(document.getElementById('scale')),
    format: box(document.getElementById('format')),
    remove: box(document.getElementById('remove')),
  }
}
</script></body></html>`
}

async function measure() {
  const binary = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync)
  assert.ok(binary, 'Chrome is required')
  const dir = await mkdtemp(join(tmpdir(), 'node-export-fit-'))
  const port = 9700 + Math.floor(Math.random() * 200)
  const file = join(dir, 'probe.html')
  await writeFile(file, probeHtml())
  const chrome = spawn(binary, [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--force-color-profile=srgb', '--headless=new', '--hide-scrollbars', '--window-size=800,600',
    `--user-data-dir=${join(dir, 'profile')}`, `--remote-debugging-port=${port}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  let chromeLog = ''
  chrome.stderr?.on('data', (chunk) => { chromeLog = (chromeLog + chunk.toString()).slice(-4000) })
  try {
    const version = await waitJson(`http://127.0.0.1:${port}/json/version`)
    const pages = await waitJson(`http://127.0.0.1:${port}/json/list`)
    const page = pages.find((item) => item.type === 'page')
    assert.ok(page?.webSocketDebuggerUrl, chromeLog)
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    const client = cdp(ws)
    await client.send('Page.enable')
    await client.send('Runtime.enable')
    const loaded = client.wait('Page.loadEventFired')
    await client.send('Page.navigate', { url: pathToFileURL(file).href })
    await loaded
    const views = []
    for (const width of [241, 252, 261, 300]) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 800, height: 600, deviceScaleFactor: 1, mobile: false, screenWidth: 800, screenHeight: 600,
      })
      const result = await client.send('Runtime.evaluate', { expression: `window.__read(${width})`, returnByValue: true })
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails))
      views.push({ ...result.result.value, requested: 800, viewport: 800 })
    }
    ws.close()
    return { browser: version.Browser, views }
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${chromeLog}`)
  } finally {
    chrome.kill('SIGKILL')
    await new Promise((resolve) => setTimeout(resolve, 150))
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {})
  }
}

function cdp(ws) {
  let sequence = 0
  const pending = new Map()
  const waiting = []
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(message.error.message))
      else resolve(message.result)
    }
    for (let index = waiting.length - 1; index >= 0; index -= 1) {
      if (waiting[index].method === message.method) waiting.splice(index, 1)[0].resolve(message.params)
    }
  })
  return {
    send(method, params = {}) {
      const id = ++sequence
      ws.send(JSON.stringify({ id, method, params }))
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    },
    wait(method) { return new Promise((resolve) => waiting.push({ method, resolve })) },
  }
}

async function waitJson(url) {
  const deadline = Date.now() + 15_000
  let last = 'unreachable'
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.json()
      last = `${response.status}`
    } catch (error) { last = error instanceof Error ? error.message : String(error) }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${url} did not become ready (${last})`)
}