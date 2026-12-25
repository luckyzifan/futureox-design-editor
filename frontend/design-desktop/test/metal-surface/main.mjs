import { app, BrowserWindow, ipcMain, sharedTexture } from 'electron'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createDirectSurfacePresenter } from '../../src/zero-copy-surface-bridge.mjs'

async function check() {
  assert.equal(process.env.DESIGN_GPU_DIRECT_SURFACE, '1')
  assert.equal(process.env.DESIGN_GPU_MSL_TILE_BLEND, '1')
  const producer = createRequire(import.meta.url)(process.env.FUTUREOX_TEST_RUN_DIR + '/surface.node')
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true,
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)) },
  })
  await window.loadURL('data:text/html,<canvas width="65" height="37"></canvas>')
  const frame = window.webContents.mainFrame
  const result = new Promise(resolve => {
    ipcMain.once('surface-probe-result', (event, badPixels) => {
      if (event.senderFrame === frame) resolve(badPixels)
    })
  })
  const slot = producer.create()
  let ready
  while (!(ready = producer.poll(slot))) await delay(1)
  let releases = 0
  const presenter = createDirectSurfacePresenter({ sharedTexture, frame, acquireReady: () => ({
    ...ready, width: 65, height: 37, purpose: 'interactive-sdr', pixelFormat: 'rgba',
    opaque: true, ready: true, release() { producer.release(slot); releases++ },
  }) })
  assert.equal(await presenter.present(), true)
  presenter.close()
  const badPixels = await result
  while (presenter.pending) await delay(5)
  assert.equal(releases, 1)
  assert.equal(badPixels, 0)
  console.log(JSON.stringify({ electron: process.versions.electron, pixels: 65 * 37, badPixels, releases }))
  window.destroy()
}
const deadline = setTimeout(() => { console.error('METAL_SURFACE_TIMEOUT'); app.exit(1) }, 15000)
app.whenReady().then(check).then(() => { clearTimeout(deadline); app.quit() }, error => {
  console.error(error)
  app.exit(1)
})
