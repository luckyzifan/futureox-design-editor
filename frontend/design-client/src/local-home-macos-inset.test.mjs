// Issue #1496. macOS hiddenInset LocalHome traffic-light clearance & top drag strip.
// Measures real styles.css + local-home.css in headless Chrome on wide (1440×960)
// and narrow (640×800) viewports for both Sketch and Figma modes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const srcDir = fileURLToPath(new URL('.', import.meta.url))
const chromeCandidates = [
  process.env.CHROME_PATH,
  process.env.PUPPETEER_EXECUTABLE_PATH,
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean)

function findChrome() {
  return chromeCandidates.find(path => existsSync(path))
}

test('local-home.css clears macOS inset traffic lights and exposes a drag strip without changing document-chooser', async () => {
  const css = await readFile(join(srcDir, 'local-home.css'), 'utf8')
  assert.match(css, /\.editor-shell\[data-window-controls="inset"\]:not\(\[data-document-chooser\]\) > \.local-home \.local-home-sidebar[\s\S]*?padding-top:\s*44px/)
  assert.match(css, /\.editor-shell\[data-window-controls="inset"\]:not\(\[data-document-chooser\]\) > \.local-home::after[\s\S]*?-webkit-app-region:\s*drag/)
})

test('live Chrome verifies macOS inset LocalHome clears traffic lights and keeps header/sidebar controls clickable', { timeout: 30_000 }, async () => {
  const chromePath = findChrome()
  assert.ok(chromePath, 'Chrome is required')
  const dir = await mkdtemp(join(tmpdir(), 'local-home-inset-'))
  const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(join(srcDir, 'styles.css')).href}">
<link rel="stylesheet" href="${pathToFileURL(join(srcDir, 'local-home.css')).href}">
<style>html,body{margin:0;width:100vw;height:100vh;overflow:hidden}</style>
</head><body>
<div id="shell" class="app-shell editor-shell home-route-active" data-host="electron" data-window-controls="inset" data-ui-mode="sketch" style="width:100vw;height:100vh">
  <section class="local-home" aria-label="本地设计主页">
    <aside class="local-home-sidebar">
      <div class="local-home-brand" id="brand"><div style="width:28px;height:28px;background:#0a6eb4"></div><strong>Futureox Design</strong></div>
      <div class="local-home-identity"><span>a</span><div><strong>admin</strong><small>本地工作区</small></div></div>
      <nav><button id="recent-btn" type="button" aria-current="page">最近设计</button></nav>
    </aside>
    <div class="local-home-content">
      <header id="hdr"><div><h1>最近的设计</h1><p>保存在这台电脑</p></div><button id="resume-btn" type="button">继续编辑</button></header>
    </div>
  </section>
</div></body></html>`
  await writeFile(join(dir, 'index.html'), html)
  const port = 9410 + Math.floor(Math.random() * 400)
  const chrome = spawn(chromePath, [
    '--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`,
    `--user-data-dir=${join(dir, 'profile')}`, pathToFileURL(join(dir, 'index.html')).href,
  ], { stdio: 'ignore' })
  try {
    let wsUrl
    for (let i = 0; i < 50; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        const page = list.find(t => t.type === 'page')
        if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break }
      } catch {}
      await new Promise(r => setTimeout(r, 100))
    }
    assert.ok(wsUrl, 'Chrome CDP target did not become ready')
    const ws = new WebSocket(wsUrl)
    await new Promise(r => ws.addEventListener('open', r, { once: true }))
    let id = 0
    const send = (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id
      const onMsg = ev => {
        const m = JSON.parse(ev.data)
        if (m.id === mid) {
          ws.removeEventListener('message', onMsg)
          m.error ? rej(new Error(m.error.message)) : res(m.result)
        }
      }
      ws.addEventListener('message', onMsg)
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
    await send('Page.enable')
    await new Promise(r => setTimeout(r, 250))

    for (const mode of ['sketch', 'figma']) {
      for (const [w, h] of [[1440, 960], [640, 800]]) {
        await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
        const res = await send('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => {
            const shell = document.getElementById('shell')
            shell.setAttribute('data-ui-mode', '${mode}')
            shell.setAttribute('data-window-controls', 'inset')
            shell.removeAttribute('data-document-chooser')
            const b = document.getElementById('brand').getBoundingClientRect()
            const hd = document.getElementById('hdr').getBoundingClientRect()
            const resume = document.getElementById('resume-btn')
            const rb = resume.getBoundingClientRect()
            const hitResume = document.elementFromPoint(rb.x + rb.width / 2, rb.y + rb.height / 2)
            const recent = document.getElementById('recent-btn')
            const rcb = recent.getBoundingClientRect()
            const hitRecent = document.elementFromPoint(rcb.x + rcb.width / 2, rcb.y + rcb.height / 2)
            const after = getComputedStyle(document.querySelector('.local-home'), '::after')
            return {
              brandY: b.y,
              headerY: hd.y,
              resumeHit: !!hitResume && resume.contains(hitResume),
              recentHit: !!hitRecent && recent.contains(hitRecent),
              dragHeight: parseFloat(after.height),
              dragContent: after.content,
            }
          })()`,
        })
        const m = res.result.value
        assert.ok(m.brandY >= 40, `${mode} ${w}x${h} brandY=${m.brandY} overlaps macOS traffic lights (y 12..28)`)
        assert.ok(m.headerY >= 40, `${mode} ${w}x${h} headerY=${m.headerY} overlaps top drag strip`)
        assert.equal(m.resumeHit, true, `${mode} ${w}x${h} resume button must remain clickable`)
        assert.equal(m.recentHit, true, `${mode} ${w}x${h} recent button must remain clickable`)
        assert.equal(m.dragHeight, 38, `${mode} ${w}x${h} top drag strip height`)
        assert.equal(m.dragContent, '""', `${mode} ${w}x${h} top drag strip present`)
      }
    }

    // Non-inset (Web/Linux/Windows) keeps original 24px sidebar padding and no drag strip.
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
    const webRes = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const shell = document.getElementById('shell')
        shell.removeAttribute('data-window-controls')
        const b = document.getElementById('brand').getBoundingClientRect()
        const after = getComputedStyle(document.querySelector('.local-home'), '::after')
        return { brandY: b.y, dragContent: after.content }
      })()`,
    })
    assert.equal(webRes.result.value.brandY, 24)
    assert.equal(webRes.result.value.dragContent, 'none')
    ws.close()
  } finally {
    chrome.kill()
    await new Promise(r => setTimeout(r, 150))
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})
