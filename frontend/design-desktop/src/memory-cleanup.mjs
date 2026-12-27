// Host-owned Electron active memory reclamation coordinator (#2321).
// Reclaims the idle Chromium HTTP cache, background worker threads,
// host-retained scene mirrors, and signals the renderer to trim idle GPU
// surfaces and retained document buffers on minimize, hide, system suspend,
// lock-screen, window close, shutdown, or explicit request — without imposing
// any static cap on active GPU or document workloads.
// The V8 bytecode (code) cache is a startup asset, not idle working memory:
// clearing it on ordinary app switching would force a full re-parse/re-compile
// on the next window or launch, so no reclaim reason ever destroys it.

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
  reportError = () => {},
} = {}) {
  let disposed = false
  const pendingTimers = new Map()
  let inFlight = null
  let lastReclaimAt = 0
  const stats = { runs: 0, lastReason: null }

  const safeRun = async (operation, fn) => {
    try { await fn() } catch {
      try { reportError(operation) } catch { /* Diagnostics never block the remaining cleanup. */ }
    }
  }

  function runReclaim(reason, { destructive = false, allowAfterDispose = false } = {}) {
    if (disposed && !allowAfterDispose) return Promise.resolve({ status: 'skipped', reason })
    if (inFlight) {
      if (!destructive) return inFlight
      const pending = inFlight
      return (async () => {
        await pending.then(() => undefined, () => undefined)
        return runReclaim(reason, { destructive, allowAfterDispose })
      })()
    }
    const task = (async () => {
      const targetSession = getSession()
      await Promise.allSettled([
        safeRun('memory-cache-clear', async () => {
          if (targetSession && typeof targetSession.clearCache === 'function') {
            await targetSession.clearCache()
          }
        }),
        // Never clearCodeCaches here: the design-app scheme registers codeCache
        // for hashed immutable JS, and wiping it on minimize/hide (or even on
        // window close/shutdown) would tax every later warm start.
        safeRun('memory-sampler-close', closeSourceBitmapSampler),
        safeRun(destructive ? 'memory-large-document-dispose' : 'memory-large-document-trim', destructive ? disposeLargeDocuments : trimLargeDocuments),
        ...(destructive ? [safeRun('memory-sketch-dispose', disposeSketchSessions)] : []),
      ])
      if (!disposed && !destructive) {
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

  function schedule(win, reason) {
    if (disposed) return
    cancelWindowTimer(win)
    if (idleDelayMs <= 0) {
      void runReclaim(reason)
      return
    }
    const timer = setTimeout(() => {
      pendingTimers.delete(win)
      if (!disposed) void runReclaim(reason)
    }, idleDelayMs)
    pendingTimers.set(win, timer)
    timer.unref?.()
  }

  function cancelWindowTimer(win) {
    clearTimeout(pendingTimers.get(win))
    pendingTimers.delete(win)
  }

  function cancelScheduled() {
    for (const timer of pendingTimers.values()) clearTimeout(timer)
    pendingTimers.clear()
  }

  const onSuspend = () => { void runReclaim('power-suspend') }
  const onLockScreen = () => { void runReclaim('lock-screen') }
  if (powerMonitor && typeof powerMonitor.on === 'function') {
    powerMonitor.on('suspend', onSuspend)
    powerMonitor.on('lock-screen', onLockScreen)
  }

  function attachWindow(win) {
    if (disposed || !win || typeof win.on !== 'function') return () => {}
    const onMinimize = () => schedule(win, 'window-minimize')
    const onHide = () => schedule(win, 'window-hide')
    const onRestore = () => cancelWindowTimer(win)
    const onShow = () => cancelWindowTimer(win)
    const onFocus = () => cancelWindowTimer(win)
    win.on('minimize', onMinimize)
    win.on('hide', onHide)
    win.on('restore', onRestore)
    win.on('show', onShow)
    win.on('focus', onFocus)
    return () => {
      cancelWindowTimer(win)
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
      if (disposed) return Promise.resolve({ status: 'skipped', reason: normalized })
      cancelScheduled()
      return runReclaim(normalized, { destructive: normalized === 'window-closed' || normalized === 'shutdown' })
    },
    onWindowClosed() {
      if (disposed) return Promise.resolve({ status: 'skipped', reason: 'window-closed' })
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
      await runReclaim('shutdown', { destructive: true, allowAfterDispose: true })
    },
    get stats() {
      return { ...stats, lastReclaimAt }
    },
  }
}
