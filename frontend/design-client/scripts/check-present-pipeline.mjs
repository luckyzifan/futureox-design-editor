// Run with Node after installing the client and desktop dependencies.
// Keep the Electron profile, page and worker bundles in an isolated directory.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

async function check() {
  const electron = createRequire(new URL('../../design-desktop/package.json', import.meta.url))('electron')
  const { bundleProbe } = await import('./lib/rolldown-bundle.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'futureox-present-'))
  try {
    for (const enabled of [0, 1]) {
      const flag = String(enabled)
      const code = await bundleProbe({
        input: fileURLToPath(new URL('present-pipeline-worker.mjs', import.meta.url)),
        platform: 'browser', format: 'esm',
        define: { 'import.meta.env': JSON.stringify({
          VITE_DESIGN_PRESENTER_TEXTURE_POOL: flag,
          VITE_DESIGN_DOUBLE_BUFFER_PRESENT: flag,
          VITE_DESIGN_RESIDENT_VERTEX_BANKS: flag,
        }) },
      })
      writeFileSync(join(dir, 'phase-' + flag + '.js'), code)
    }
    writeFileSync(join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><body></body>')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electron, ['--user-data-dir=' + join(dir, 'profile'),
      fileURLToPath(import.meta.url), dir], { stdio: 'inherit', env, timeout: 120000 })
    if (result.error) throw result.error
    if (result.status !== 0) throw Error('Electron presenter check failed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Runs in a sandboxed, local window. A standalone worker canvas is used for
// transferToImageBitmap. Only the direct route owns the DOM canvas swapchain.
async function runInWindow() {
  const results = []
  for (const enabled of [false, true]) for (const atomic of [true, false]) {
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    const worker = new Worker('phase-' + Number(enabled) + '.js', { type: 'module' })
    try {
      const result = await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => data.failure ? reject(Error(data.failure)) : resolve(data.result)
        worker.onerror = event => reject(Error(event.message))
        const screen = atomic ? new OffscreenCanvas(1, 1) : canvas.transferControlToOffscreen()
        worker.postMessage({ canvas: screen, atomic, enabled }, [screen])
      })
      results.push(result)
    } finally {
      worker.terminate()
      canvas.remove()
    }
  }
  return results
}

if (process.versions.electron) {
  const { app, BrowserWindow } = createRequire(import.meta.url)('electron')
  const timer = setTimeout(() => app.exit(2), 90000)
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ width: 400, height: 300, show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
    await window.loadFile(join(process.argv.at(-1), 'index.html'))
    const results = await window.webContents.executeJavaScript('(' + runInWindow.toString() + ')()')
    console.log(JSON.stringify(results))
    clearTimeout(timer)
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
} else {
  await check()
}
