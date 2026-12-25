const { ipcRenderer, sharedTexture } = require('electron')

// Only aggregate test observations cross the channel. Neither pointers nor
// texture handles are exposed in the DOM.
sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }) => {
  let video
  try {
    video = importedSharedTexture.getVideoFrame()
    const canvas = document.querySelector('canvas')
    const ctx = canvas.getContext('2d')
    ctx.drawImage(video, 0, 0)
    const { data } = ctx.getImageData(0, 0, 65, 37)
    let mismatches = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== 255 || data[i+1] !== 0 || data[i+2] !== 0 || data[i+3] !== 255) mismatches++
    }
    ipcRenderer.send('surface-probe-result', mismatches)
  } finally {
    video?.close()
    importedSharedTexture.release()
  }
})
