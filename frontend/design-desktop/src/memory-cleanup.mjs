// Host-owned Electron active memory reclamation coordinator (#2321).
// Reclaims idle Chromium HTTP/code caches, background worker threads,
// host-retained scene mirrors, and signals the renderer to trim idle GPU
// surfaces and retained document buffers on minimize, hide, system suspend,
// lock-screen, window close, shutdown, or explicit request — without imposing
// any static cap on active GPU or document workloads.

export const ALLOWED_RECLAIM_REASONS = Object.freeze([
  'manual',
  'window-minimize',
  'window-hide',
  'power-suspend',
  'lock-screen',
  'window-closed',
  'shutdown',
])

export function createElectronMemoryCleaner({
  getWindow = () => undefined,
  getSession = () => undefined,
  closeSourceBitmapSampler = async () => {},
  trimLargeDocuments = async () => {},
  disposeLargeDocuments = async () => {},
  disposeSketchSessions = async () => {},
  notifyRenderer = () => {},
  powerMonitor = undefined,
  idleDelayMs = 2000,
  runGc = () => { if (typeof globalThis.gc === 'function') globalThis.gc() },
} = {}) {
  let disposed = false
  let pendingTimer
  let inFlight = null
  let lastReclaimAt = 0
  const stats = { runs: 0, lastReason: null }

  const safeRun = async (fn) => {
    try { await fn() } catch { /* Best-effort cleanup must never crash host lifecycle */ }
  }

  function runReclaim(reason, { destructive = false } = {}) {
    if (disposed && !destructive) return Promise.resolve({ status: 'skipped', reason })
    if (inFlight && !destructive) return inFlight
    const task = (async () => {
      const targetSession = getSession()
      await Promise.allSettled([
        safeRun(async () => {
          if (targetSession && typeof targetSession.clearCache === 'function') {
            await targetSession.clearCache()
          }
        }),
        safeRun(async () => {
          if (targetSession && typeof targetSession.clearCodeCaches === 'function') {
            await targetSession.clearCodeCaches({})
          }
        }),
        safeRun(closeSourceBitmapSampler),
        safeRun(destructive ? disposeLargeDocuments : trimLargeDocuments),
        ...(destructive ? [safeRun(disposeSketchSessions)] : []),
      ])
      if (!destructive) {
        const win = getWindow()
        if (win && !win.isDestroyed?.()) {
          try { notifyRenderer(reason) } catch { /* ignore dead webContents */ }
        }
      }
      try { runGc() } catch { /* ignore */ }
      lastReclaimAt = Date.now()
      stats.runs++
      stats.lastReason = reason
      return { status: 'ok', reason, clearedAt: lastReclaimAt }
    })()
    inFlight = task
    const clear = () => { if (inFlight === task) inFlight = null }
    task.then(clear, clear)
    return task
  }

  function schedule(reason) {
    if (disposed) return
    clearTimeout(pendingTimer)
    if (idleDelayMs <= 0) {
      void runReclaim(reason)
      return
    }
    pendingTimer = setTimeout(() => {
      pendingTimer = undefined
      if (!disposed) void runReclaim(reason)
    }, idleDelayMs)
    if (typeof pendingTimer?.unref === 'function') pendingTimer.unref()
  }

  function cancelScheduled() {
    if (pendingTimer !== undefined) {
      clearTimeout(pendingTimer)
      pendingTimer = undefined
    }
  }

  const onSuspend = () => { void runReclaim('power-suspend') }
  const onLockScreen = () => { void runReclaim('lock-screen') }
  if (powerMonitor && typeof powerMonitor.on === 'function') {
    powerMonitor.on('suspend', onSuspend)
    powerMonitor.on('lock-screen', onLockScreen)
  }

  function attachWindow(win) {
    if (!win || typeof win.on !== 'function') return () => {}
    const onMinimize = () => schedule('window-minimize')
    const onHide = () => schedule('window-hide')
    const onRestore = () => cancelScheduled()
    const onShow = () => cancelScheduled()
    const onFocus = () => cancelScheduled()
    win.on('minimize', onMinimize)
    win.on('hide', onHide)
    win.on('restore', onRestore)
    win.on('show', onShow)
    win.on('focus', onFocus)
    return () => {
      cancelScheduled()
      win.removeListener?.('minimize', onMinimize)
      win.removeListener?.('hide', onHide)
      win.removeListener?.('restore', onRestore)
      win.removeListener?.('show', onShow)
      win.removeListener?.('focus', onFocus)
    }
  }

  return {
    attachWindow,
    reclaim(reason = 'manual') {
      const normalized = ALLOWED_RECLAIM_REASONS.includes(reason) ? reason : 'manual'
      cancelScheduled()
      return runReclaim(normalized, { destructive: normalized === 'window-closed' || normalized === 'shutdown' })
    },
    onWindowClosed() {
      cancelScheduled()
      return runReclaim('window-closed', { destructive: true })
    },
    async dispose() {
      if (disposed) return
      disposed = true
      cancelScheduled()
      if (powerMonitor && typeof powerMonitor.removeListener === 'function') {
        powerMonitor.removeListener('suspend', onSuspend)
        powerMonitor.removeListener('lock-screen', onLockScreen)
      }
      await runReclaim('shutdown', { destructive: true })
    },
    get stats() {
      return { ...stats, lastReclaimAt }
    },
  }
}
