// Synthetic native producer, real Electron import and sandboxed application preload.
import { app, BrowserWindow, ipcMain, sharedTexture } from 'electron'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createDirectSurfacePresenter } from '../../src/zero-copy-surface-bridge.mjs'

async function run() {
  const producer = createRequire(import.meta.url)(process.env.FUTUREOX_TEST_RUN_DIR + '/surface.node')
  const window = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, nodeIntegration: false, contextIsolation: true,
    preload: fileURLToPath(new URL('../../src/preload.cjs', import.meta.url)),
  } })
  ipcMain.handle('native-render:shared-texture-receiver', () => ({sharedTextureEnabled:true}))
  await window.loadURL('data:text/html,<canvas hidden data-native-motion-staging="1"></canvas>')
  await window.webContents.executeJavaScript(`window.stopMotion = coreDesktop.nativeRender.onSharedTextureFrame(frame => {
    try { window.painted = frame.paintMotion() } finally { frame.release() }
  }); true`)
  const frame = window.webContents.mainFrame, slot = producer.create()
  let ready, releases = 0
  while (!(ready = producer.poll(slot))) await delay(1)
  const presenter = createDirectSurfacePresenter({
    frame,
    sharedTexture: {
      importSharedTexture: opts => sharedTexture.importSharedTexture(opts),
      sendSharedTexture: opts => sharedTexture.sendSharedTexture(opts, {frameId:1,width:65,height:37}),
    },
    acquireReady: () => ({...ready,width:65,height:37,purpose:'interactive-sdr',pixelFormat:'rgba',
      opaque:true,ready:true,release(){ producer.release(slot); releases++ } }),
  })
  assert.equal(await presenter.present(), true)
  presenter.close()
  while (await window.webContents.executeJavaScript('window.painted === undefined')) await delay(5)
  const mismatch = await window.webContents.executeJavaScript(`(() => {
    const canvas=document.querySelector('canvas')
    if (!window.painted || !canvas.hidden || canvas.width!==65 || canvas.height!==37) return -1
    const {data}=canvas.getContext('2d').getImageData(0,0,65,37)
    let bad=0
    for(let i=0;i<data.length;i+=4) if(data[i]!==255 || data[i+1] || data[i+2] || data[i+3]!==255) bad++
    window.stopMotion()
    return bad
  })()`)
  while (presenter.pending) await delay(5)
  assert.equal(mismatch,0)
  assert.equal(releases,1)
  console.log(JSON.stringify({motionPixels:65*37,mismatch,releases}))
  window.destroy()
}
const deadline = setTimeout(() => app.exit(1),15000)
app.whenReady().then(run).then(() => {clearTimeout(deadline);app.quit()},error => {console.error(error);app.exit(1)})
