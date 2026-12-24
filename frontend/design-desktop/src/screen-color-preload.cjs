// Sandboxed preload for the transparent screen-color overlay. No API is
// exposed; it only forwards pointer/keyboard confirmation to the host.
const { ipcRenderer } = require('electron')
window.addEventListener('mousedown', event => {
  if (event.button === 0) {
    event.preventDefault()
    ipcRenderer.send('design-desktop:screen-pick-commit')
  } else if (event.button === 2) {
    event.preventDefault()
    ipcRenderer.send('design-desktop:screen-pick-cancel')
  }
}, true)
window.addEventListener('contextmenu', event => event.preventDefault(), true)
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault()
    ipcRenderer.send('design-desktop:screen-pick-cancel')
  }
}, true)
