'use strict'
// Only the test consumer reads the transferred VideoFrame back for comparison.
const { ipcRenderer, sharedTexture } = require('electron')
sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }) => {
  let frame
  try {
    frame = importedSharedTexture.getVideoFrame()
    const bytes = new Uint8Array(64 * 48 * 4)
    await frame.copyTo(bytes, { format: 'RGBA' })
    ipcRenderer.send('preview-pixels', bytes)
  } catch {
    ipcRenderer.send('preview-failed')
  } finally {
    frame?.close()
    importedSharedTexture.release()
  }
})
