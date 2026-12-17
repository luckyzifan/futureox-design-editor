// #3610 / #3611: the vector-brush help text in the Figma/Sketch inspector must
// wrap inside the narrow inspector. The reported clipping came from the native
// <select> source picker widening the panel's implicit grid track to its
// longest option; #3535 replaced it with the in-app AppSelect listbox, whose
// trigger clips long labels instead of widening the panel. This measures the
// production stylesheets in Chrome and keeps the native-select regression as a
// negative control.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const root = new URL('.', import.meta.url)
const stylesheets = ['styles.css', 'chrome-polish.css', 'figma-editor-workspace.css', 'sketch-workspace.css', 'app-select.css']
const description = '支持单轮廓、奇偶孔洞与多色编组复合笔刷源，以及数位板真实倾角输入。Scatter 保留贝塞尔曲线；Stretch 在同向直线上是精确仿射，曲线与压感宽度沿有界弧长与法线映射。'
const longOption = 'Sub links 这是一个很长的候选图层名称用于验证网格轨道的最小内容宽度是否撑开检查器'

function panelMarkup(kind) {
  if (kind === 'legacy-native-select') {
    return `<select aria-label="笔刷源图形"><option value="">选择闭合矢量或多色编组源</option><option value="x">${longOption}</option></select>`
  }
  const label = kind === 'long-label' ? longOption : '选择闭合矢量或多色编组源'
  return `<div class="app-select"><button type="button" role="combobox" class="app-select-trigger"><span class="app-select-label">${label}</span><span class="app-select-chevron">▾</span></button></div>`
}

function probeHtml(mode, kind) {
  const links = stylesheets.map(name => `<link rel="stylesheet" href="${pathToFileURL(join(root.pathname, name)).href}">`).join('\n')
  const legacyCss = kind === 'legacy-native-select'
    ? `<style>.vector-brush-panel{grid-template-columns:none;min-width:auto}.vector-brush-panel>*{min-width:auto}.vector-brush-panel>p{overflow-wrap:normal}</style>`
    : ''
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">${links}${legacyCss}
<style>html,body{margin:0}*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body>
<div class="app-shell editor-shell" data-ui-mode="${mode}" data-density="wide" style="height:900px">
  <div class="properties-workspace" id="workspace" style="grid-column:4;grid-row:1/5;height:900px">
    <div class="properties-content"><aside class="inspector" data-node-id="n1" aria-label="图层">
      <fieldset class="inspector-edit-scope"><div class="inspector-scroll" id="scroll"><fieldset class="sketch-locked-fieldset">
        <section data-property-section="position"><h3>位置</h3><div style="height:260px"></div></section>
        <details class="vector-brush-panel" id="panel" open><summary>矢量笔刷</summary>
          <p id="description">${description}</p>
          ${panelMarkup(kind)}
          <button type="button" disabled>应用 Scatter 笔刷</button>
        </details>
      </fieldset></div></fieldset>
    </aside></div>
  </div>
</div>
<script>
window.__measure = (width) => {
  const workspace = document.getElementById('workspace')
  workspace.style.width = width + 'px'
  const scroll = document.getElementById('scroll')
  const description = document.getElementById('description')
  const panel = document.getElementById('panel')
  const bounds = (element) => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height, top: r.top, bottom: r.bottom } }
  return {
    workspace: bounds(workspace),
    scroll: { ...bounds(scroll), clientWidth: scroll.clientWidth, scrollWidth: scroll.scrollWidth },
    description: { ...bounds(description), whiteSpace: getComputedStyle(description).whiteSpace, overflowWrap: getComputedStyle(description).overflowWrap },
    panel: { ...bounds(panel), scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth },
  }
}
</script></body></html>`
}

async function measure() {
  const binary = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(existsSync)
  assert.ok(binary, 'Chrome is required for the inspector layout probe')
  const dir = await mkdtemp(join(tmpdir(), 'vector-brush-wrap-'))
  const port = 9800 + Math.floor(Math.random() * 150)
  const chrome = spawn(binary, [
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--force-color-profile=srgb', '--headless=new', '--window-size=1600,1000',
    `--user-data-dir=${join(dir, 'profile')}`, `--remote-debugging-port=${port}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  let chromeLog = ''
  chrome.stderr?.on('data', (chunk) => { chromeLog = (chromeLog + chunk.toString()).slice(-4000) })
  try {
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
    const results = []
    for (const mode of ['figma', 'sketch']) {
      for (const kind of ['app-select', 'long-label', 'legacy-native-select']) {
        const file = join(dir, `${mode}-${kind}.html`)
        await writeFile(file, probeHtml(mode, kind))
        const loaded = client.wait('Page.loadEventFired')
        await client.send('Page.navigate', { url: pathToFileURL(file).href })
        await loaded
        for (const width of [241, 240]) {
          const result = await client.send('Runtime.evaluate', { expression: `window.__measure(${width})`, returnByValue: true })
          assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails))
          results.push({ mode, kind, width, ...result.result.value })
        }
      }
    }
    ws.close()
    return results
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${chromeLog}`)
  } finally {
    chrome.kill('SIGKILL')
    await new Promise((resolve) => setTimeout(resolve, 150))
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {})
  }
}

async function waitJson(url) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(url)
      if (response.ok) return await response.json()
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${url}`)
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
    for (let index = waiting.length - 1; index >= 0; index--) {
      if (waiting[index].method === message.method) waiting.splice(index, 1)[0].resolve(message.params)
    }
  })
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    wait(method) {
      return new Promise((resolve) => waiting.push({ method, resolve }))
    },
  }
}

test('#3610/#3611: vector-brush source uses the in-app listbox with a shrinkable label', async () => {
  const panel = await readFile(new URL('./VectorBrushPanel.tsx', root), 'utf8')
  assert.match(panel, /<AppSelect\s+ariaLabel=\{tr\('笔刷源图形'\)\}/)
  assert.doesNotMatch(panel, /<select\b/)
  const styles = await readFile(new URL('./styles.css', root), 'utf8')
  const selectCss = await readFile(new URL('./app-select.css', root), 'utf8')
  assert.match(styles, /\.vector-brush-panel \.app-select,\s*\.vector-brush-panel \.app-select > \.app-select-trigger \{\s*width: 100%;/)
  assert.match(styles, /\.vector-brush-panel \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);[^}]*min-width:\s*0;/)
  assert.match(styles, /\.vector-brush-panel > p \{[^}]*overflow-wrap:\s*anywhere;/)
  assert.match(selectCss, /\.app-select \{[^}]*min-width:\s*0;/)
  assert.match(selectCss, /\.app-select-label \{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/)
})

test('#3610/#3611: Figma and Sketch inspector wrap the brush help without horizontal overflow', { timeout: 120_000 }, async () => {
  const results = await measure()
  for (const view of results) {
    const key = `${view.mode}/${view.kind}/${view.width}`
    if (view.kind === 'legacy-native-select') {
      // Negative control: pre-fix unbounded grid track + native select inflated
      // the panel and clipped the paragraph, so this harness must still detect it.
      assert.ok(view.scroll.scrollWidth > view.scroll.clientWidth + 1, `${key} legacy control did not reproduce overflow`)
      assert.ok(view.description.width > view.workspace.width, `${key} legacy paragraph should outgrow the inspector`)
      continue
    }
    assert.ok(view.scroll.scrollWidth <= view.scroll.clientWidth + 1, `${key} scrollWidth ${view.scroll.scrollWidth} > clientWidth ${view.scroll.clientWidth}`)
    assert.ok(view.description.right <= view.workspace.right + 0.5, `${key} description right ${view.description.right} escaped workspace ${view.workspace.right}`)
    assert.ok(view.description.height >= 30, `${key} description did not wrap (height ${view.description.height})`)
    assert.ok(view.panel.scrollWidth <= view.panel.clientWidth + 1, `${key} panel overflowed (${view.panel.scrollWidth} > ${view.panel.clientWidth})`)
    assert.equal(view.description.whiteSpace, 'normal')
  }
})
