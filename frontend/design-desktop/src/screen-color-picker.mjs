// App-owned cross-window screen color sampling. No browser EyeDropper API and
// no network access: a transparent local overlay asks the host to sample the
// screen under the pointer with Electron's desktopCapturer.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCREEN_PICK_COMMIT = 'design-desktop:screen-pick-commit'
export const SCREEN_PICK_CANCEL = 'design-desktop:screen-pick-cancel'
export const SCREEN_PICK_DEFAULT_PRELOAD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'screen-color-preload.cjs')

const PICK_TIMEOUT_MS = 120_000
const MAX_CAPTURE_DIMENSION = 16384
const overlayHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;cursor:crosshair}
.hint{position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:6px 10px;border-radius:6px;
background:rgba(17,17,17,.82);color:#fff;font:12px/1.3 system-ui,sans-serif;pointer-events:none;user-select:none}
</style></head><body><div class="hint">Click to sample · Esc or right-click to cancel</div></body></html>`

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function displayBounds(display) {
  const bounds = display?.bounds ?? display?.workArea
  if (!bounds || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(bounds[key])) ||
      bounds.width <= 0 || bounds.height <= 0) return null
  return bounds
}

/** Convert one point from a captured screen thumbnail to sRGB `#rrggbb`. */
export function sampleCapturedColor(thumbnail, normalizedX, normalizedY) {
  if (!Number.isFinite(normalizedX) || !Number.isFinite(normalizedY)) throw new Error('Invalid screen coordinates')
  const size = thumbnail?.getSize?.()
  if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) {
    throw new Error('Screen capture is unavailable')
  }
  const x = clamp(Math.floor(clamp(normalizedX, 0, 1) * size.width), 0, size.width - 1)
  const y = clamp(Math.floor(clamp(normalizedY, 0, 1) * size.height), 0, size.height - 1)
  const crop = thumbnail.crop({ x, y, width: 1, height: 1 })
  const bitmap = crop?.toBitmap?.()
  if (!bitmap || bitmap.length < 3) throw new Error('Screen capture returned no pixels')
  // Electron nativeImage bitmaps are little-endian BGRA.
  const hex = (value) => Number(value).toString(16).padStart(2, '0')
  return `#${hex(bitmap[2])}${hex(bitmap[1])}${hex(bitmap[0])}`
}

export function createScreenColorPicker({
  BrowserWindow,
  desktopCapturer,
  screen,
  ipcMain,
  preloadPath = SCREEN_PICK_DEFAULT_PRELOAD,
  timeoutMs = PICK_TIMEOUT_MS,
  hideDelayMs = process.versions?.electron ? 32 : 0,
}) {
  const effectiveHideDelayMs = typeof hideDelayMs === 'number' && Number.isFinite(hideDelayMs) && hideDelayMs > 0
    ? Math.min(hideDelayMs, 500)
    : 0
  let active = false
  return async function pickScreenColor() {
    if (active) {
      return { status: 'error', code: 'SCREEN_PICK_BUSY', message: 'Screen color picking is already active' }
    }
    const displays = typeof screen?.getAllDisplays === 'function' ? screen.getAllDisplays() : []
    const bounds = displays.map(displayBounds).filter(Boolean)
    if (!bounds.length || typeof BrowserWindow !== 'function') {
      return { status: 'error', code: 'SCREEN_PICK_UNAVAILABLE', message: 'Screen color sampling is unavailable' }
    }
    const left = Math.min(...bounds.map(item => item.x))
    const top = Math.min(...bounds.map(item => item.y))
    const right = Math.max(...bounds.map(item => item.x + item.width))
    const bottom = Math.max(...bounds.map(item => item.y + item.height))
    active = true
    let overlay
    try {
      overlay = new BrowserWindow({
        x: left, y: top, width: right - left, height: bottom - top,
        frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
        resizable: false, movable: false, minimizable: false, maximizable: false,
        fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
        webPreferences: {
          preload: preloadPath,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          webviewTag: false,
          navigateOnDragDrop: false,
          devTools: false,
          contextIsolation: true,
          sandbox: true,
          backgroundThrottling: false,
        },
      })
    } catch {
      active = false
      return { status: 'error', code: 'SCREEN_PICK_UNAVAILABLE', message: 'Screen color sampling is unavailable' }
    }
    return new Promise(resolve => {
      let settled = false
      let committing = false
      let timer
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer)
        ipcMain?.removeListener?.(SCREEN_PICK_COMMIT, commit)
        ipcMain?.removeListener?.(SCREEN_PICK_CANCEL, cancel)
        overlay?.removeListener?.('closed', closed)
        active = false
        try { if (!overlay.isDestroyed?.()) overlay.destroy?.() } catch { /* overlay already disposed */ }
      }
      const finish = (result) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }
      const closed = () => finish({ status: 'cancelled' })
      const contents = overlay.webContents
      const senderMatches = event => Boolean(event?.sender && event.sender === contents &&
        event.senderFrame && event.senderFrame === contents.mainFrame)
      const cancel = event => {
        if (!senderMatches(event)) return
        finish({ status: 'cancelled' })
      }
      const commit = async event => {
        if (settled || committing || !senderMatches(event)) return
        committing = true
        try {
          if (typeof desktopCapturer?.getSources !== 'function' || typeof screen?.getCursorScreenPoint !== 'function') {
            throw new Error('Screen sampling unavailable')
          }
          const point = screen.getCursorScreenPoint()
          if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error('Invalid cursor')
          const all = screen.getAllDisplays()
          const display = screen.getDisplayNearestPoint?.(point) ??
            all.find(item => {
              const area = displayBounds(item)
              return area && point.x >= area.x && point.y >= area.y && point.x < area.x + area.width && point.y < area.y + area.height
            }) ?? all[0]
          const area = displayBounds(display)
          if (!area) throw new Error('Display bounds unavailable')
          const scale = Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1
          const thumbnailSize = {
            width: clamp(Math.round(area.width * scale), 1, MAX_CAPTURE_DIMENSION),
            height: clamp(Math.round(area.height * scale), 1, MAX_CAPTURE_DIMENSION),
          }
          // Hide the translucent hint overlay before capturing the screen so
          // sampling near the top banner reads underlying pixels, not the UI.
          try {
            if (!overlay.isDestroyed?.()) {
              overlay.setOpacity?.(0)
              overlay.hide?.()
            }
          } catch { /* ignore hide failure */ }
          if (effectiveHideDelayMs > 0) {
            await new Promise(resolveDelay => {
              const delayTimer = setTimeout(resolveDelay, effectiveHideDelayMs)
              delayTimer.unref?.()
            })
            if (settled) return
          }
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize, fetchWindowIcons: false })
          if (settled) return
          if (!Array.isArray(sources) || !sources.length) throw new Error('No screen source')
          const displayIndex = all.findIndex(item => item.id === display.id)
          const source = sources.find(item => String(item.display_id) === String(display.id)) ??
            sources[displayIndex >= 0 ? displayIndex : 0] ?? sources[0]
          const nx = (point.x - area.x) / area.width
          const ny = (point.y - area.y) / area.height
          const sRGBHex = sampleCapturedColor(source?.thumbnail, nx, ny)
          finish({ status: 'ok', sRGBHex })
        } catch {
          finish({ status: 'error', code: 'SCREEN_PICK_FAILED', message: 'Screen color sampling failed' })
        }
      }
      ipcMain?.on?.(SCREEN_PICK_COMMIT, commit)
      ipcMain?.on?.(SCREEN_PICK_CANCEL, cancel)
      overlay.on?.('closed', closed)
      overlay.once?.('ready-to-show', () => {
        if (settled) return
        try {
          overlay.setAlwaysOnTop?.(true, 'screen-saver')
          overlay.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })
          overlay.show?.()
          overlay.focus?.()
        } catch { /* presentation failure still leaves the click target */ }
      })
      timer = setTimeout(() => finish({ status: 'cancelled' }), timeoutMs)
      try {
        contents.setWindowOpenHandler(() => ({ action: 'deny' }))
        for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
          contents.on(name, event => event.preventDefault())
        }
        contents.once('render-process-gone', () =>
          finish({ status: 'error', code: 'SCREEN_PICK_FAILED', message: 'Screen color sampling failed' }))
        const loaded = overlay.loadURL?.(`data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml)}`)
        if (loaded && typeof loaded.catch === 'function') loaded.catch(() => finish({ status: 'cancelled' }))
      } catch {
        finish({ status: 'error', code: 'SCREEN_PICK_UNAVAILABLE', message: 'Screen color sampling is unavailable' })
      }
    })
  }
}
