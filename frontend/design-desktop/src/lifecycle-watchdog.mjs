// Bounded, content-free host lifecycle watchdog & stderr diagnostics.
// Prints structured failure codes for crashes, hangs, close/quit blocks, and
// shutdown timeouts without emitting document/node IDs, paths, URLs, or raw
// exception messages, and without writing any files to disk.

export const CLOSE_SAVE_TIMEOUT_MS = 60_000
export const SHUTDOWN_STAGE_TIMEOUT_MS = 5_000
export const QUIT_FORCE_EXIT_MS = 5_000
export const SIGNAL_GRACE_TIMEOUT_MS = 5_000
export const PEER_ORPHAN_CHECK_INTERVAL_MS = 5_000

const ALLOWED_EVENTS = new Set([
  'render-process-gone',
  'secondary-render-process-gone',
  'child-process-gone',
  'renderer-unresponsive',
  'renderer-responsive',
  'renderer-load-failed',
  'preload-error',
  'sidecar-unavailable',
  'sidecar-respawn-exhausted',
  'preparation-exited',
  'native-render-exited',
  'sqlite-worker-exited',
  'uncaught-exception',
  'unhandled-rejection',
  'close-fallback',
  'close-save-timeout',
  'close-renderer-not-ready',
  'quit-cancelled',
  'quit-blocked',
  'shutdown-stage-timeout',
  'shutdown-stage-error',
  'quit-force-exit',
  'peer-parent-disconnected',
  'signal-received',
  'signal-force-exit',
  'crash-reporter-enabled',
])

const ALLOWED_REASONS = new Set([
  'clean-exit',
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure',
  'memory-eviction',
  'watchdog-timeout',
  'save-timeout',
  'renderer-unresponsive',
  'renderer-not-ready',
  'renderer-gone',
  'close-response',
  'close-fallback',
  'peer-cancelled',
  'peer-failed',
  'error',
  'messageerror',
  'workspace-missing',
  'isolated-peer',
  'parent-quit-pending',
  'clean-peer',
  'hidden-peer',
  'SIGTERM',
  'SIGINT',
  'SIGKILL',
  'SIGSEGV',
  'SIGTRAP',
  'SIGABRT',
  'SIGBUS',
  'unknown',
])

const NATIVE_PANIC_RE = /^FUTUREOX_NATIVE_PANIC role=([a-z0-9_-]{1,32}) code=([A-Za-z0-9_-]{1,32})$/

export function parseNativePanicLine(line) {
  if (typeof line !== 'string') return null
  const match = NATIVE_PANIC_RE.exec(line.trim())
  return match ? { role: match[1], code: match[2] } : null
}

/** Strictly drains child stderr without buffering arbitrary diagnostics;
 * captures only fixed-token `FUTUREOX_NATIVE_PANIC` markers. Call `.flush()`
 * on stderr `end`/`close` to inspect any trailing unterminated marker line. */
export function createNativePanicStderrScanner(onPanic) {
  let carry = ''
  let discarding = false
  const finishLine = () => {
    const parsed = discarding ? null : parseNativePanicLine(carry)
    carry = ''
    discarding = false
    if (parsed) onPanic?.(parsed)
  }
  const scan = chunk => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '')
    for (let start = 0; start < text.length;) {
      const newline = text.indexOf('\n', start)
      const end = newline < 0 ? text.length : newline
      if (carry.length + end - start > 256) discarding = true
      if (!discarding) carry += text.slice(start, end)
      if (newline < 0) break
      finishLine()
      start = end + 1
    }
  }
  scan.flush = finishLine
  return scan
}

const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/

export function classifyHostErrorCode(error) {
  try {
    const code = typeof error?.code === 'string' ? error.code.trim() : ''
    if (SAFE_TOKEN.test(code)) return code
    const name = typeof error?.name === 'string' ? error.name.trim() : ''
    if (SAFE_TOKEN.test(name)) return name
    if (typeof error === 'number' && Number.isSafeInteger(error)) return String(error)
  } catch { /* fall through */ }
  return 'UNKNOWN_ERROR'
}

function sanitizeToken(value, allowSet) {
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value))
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (allowSet && !allowSet.has(trimmed)) return 'unknown'
  return SAFE_TOKEN.test(trimmed) ? trimmed : undefined
}

export function formatLifecycleLine(event, fields = {}) {
  fields ??= {}
  const safeEvent = ALLOWED_EVENTS.has(event) ? event : 'unknown'
  const parts = [`[futureox-host] event=${safeEvent}`]
  const ordered = [
    ['type', null],
    ['code', null],
    ['reason', ALLOWED_REASONS],
    ['exitCode', null],
    ['stage', null],
    ['state', null],
    ['count', null],
    ['gpuDisabled', null],
    ['closePending', null],
    ['dirty', null],
    ['quitRequested', null],
    ['permitClose', null],
    ['timeoutMs', null],
  ]
  for (const [key, allowSet] of ordered) {
    if (!Object.hasOwn(fields, key) || fields[key] === undefined || fields[key] === null) continue
    const token = sanitizeToken(fields[key], allowSet)
    if (token !== undefined) parts.push(`${key}=${token}`)
  }
  return parts.join(' ')
}

export function createLifecycleLogger({ sink = globalThis.console, now = Date.now, throttleMs = 1000 } = {}) {
  const recent = new Map()
  return function log(event, fields = {}, severity = 'error') {
    if (!ALLOWED_EVENTS.has(event)) return false
    const line = formatLifecycleLine(event, fields)
    const key = `${event}:${fields?.stage ?? fields?.type ?? fields?.reason ?? fields?.code ?? ''}`
    const ts = (() => {
      try { const t = now(); return Number.isSafeInteger(t) && t >= 0 ? t : Date.now() }
      catch { return Date.now() }
    })()
    const prev = recent.get(key)
    if (throttleMs > 0 && prev && ts >= prev.ts && ts - prev.ts < throttleMs) {
      prev.suppressed = Math.min(prev.suppressed + 1, 9999)
      return false
    }
    const suppressed = prev?.suppressed ?? 0
    recent.set(key, { ts, suppressed: 0 })
    if (recent.size > 64) {
      const oldest = recent.keys().next().value
      if (oldest !== undefined) recent.delete(oldest)
    }
    const output = suppressed > 0 ? `${line} suppressed=${suppressed}` : line
    try {
      const method = severity === 'warn' ? 'warn' : 'error'
      if (typeof sink?.[method] === 'function') sink[method](output)
      else sink?.error?.(output)
    } catch { /* logging must never throw */ }
    return true
  }
}

const MAX_TIMER_DELAY_MS = 2_147_483_647
function normalizeTimeoutMs(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_TIMER_DELAY_MS
    ? value
    : fallback
}

function detachEventListener(emitter, event, listener) {
  if (typeof emitter?.off === 'function') emitter.off(event, listener)
  else emitter?.removeListener?.(event, listener)
}

export async function runBoundedStage(stage, task, { timeoutMs = SHUTDOWN_STAGE_TIMEOUT_MS, log, onTimeout } = {}) {
  const effectiveTimeoutMs = normalizeTimeoutMs(timeoutMs, SHUTDOWN_STAGE_TIMEOUT_MS)
  let timer
  let settled = false
  try {
    const outcome = await Promise.race([
      Promise.resolve().then(task).then(
        value => ({ status: 'ok', value }),
        error => ({ status: 'error', error }),
      ),
      new Promise(resolve => {
        timer = setTimeout(() => resolve({ status: 'timeout' }), effectiveTimeoutMs)
        timer.unref?.()
      }),
    ])
    settled = true
    if (outcome.status === 'timeout') {
      log?.('shutdown-stage-timeout', { stage, timeoutMs: effectiveTimeoutMs }, 'error')
      try {
        Promise.resolve(onTimeout?.(stage, effectiveTimeoutMs)).catch(() => {})
      } catch { /* A reporting hook must never interrupt remaining shutdown stages. */ }
      return { ok: false, timedOut: true }
    }
    if (outcome.status === 'error') {
      log?.('shutdown-stage-error', { stage, code: classifyHostErrorCode(outcome.error) }, 'error')
      return { ok: false, timedOut: false, error: outcome.error }
    }
    return { ok: true, timedOut: false, value: outcome.value }
  } finally {
    if (!settled || timer !== undefined) clearTimeout(timer)
  }
}

export async function runShutdownStages(stages, options = {}) {
  const results = []
  for (const [stage, task] of stages) {
    results.push({ stage, ...(await runBoundedStage(stage, task, options)) })
  }
  return results
}

export function attachWindowLifecycleWatchdog(ownedWindow, {
  log,
  onUnresponsive,
  onLoadFailed,
  onLoadFinished,
  onPreloadError,
} = {}) {
  ownedWindow?.on?.('unresponsive', () => {
    log?.('renderer-unresponsive', { closePending: !!onUnresponsive?.isClosePending?.() }, 'error')
    onUnresponsive?.handle?.()
  })
  ownedWindow?.on?.('responsive', () => {
    log?.('renderer-responsive', {}, 'warn')
  })
  ownedWindow?.webContents?.on?.('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
    // -3 is ERR_ABORTED (normal navigation cancellation); surface all real main-frame failures.
    if (isMainFrame === false || errorCode === -3) return
    log?.('renderer-load-failed', { code: typeof errorCode === 'number' ? String(errorCode) : 'LOAD_FAILED' }, 'error')
    onLoadFailed?.(errorCode)
  })
  ownedWindow?.webContents?.on?.('did-finish-load', () => {
    onLoadFinished?.()
  })
  ownedWindow?.webContents?.on?.('preload-error', (_event, _preloadPath, error) => {
    log?.('preload-error', { code: classifyHostErrorCode(error) }, 'error')
    onPreloadError?.(error)
  })
}

function sanitizeChildProcessType(raw) {
  if (typeof raw !== 'string') return 'Other'
  const normalized = raw.trim().replace(/\s+/g, '-')
  return SAFE_TOKEN.test(normalized) ? normalized : 'Other'
}

export function createChildProcessGoneHandler({
  lifecycleLog,
  gpuCrashTracker,
  terminalDiagnostics,
  hostDiagnostic,
  isShuttingDown,
  sendGpuGone,
}) {
  return (_event, details) => {
    const type = details?.type
    const shuttingDown = isShuttingDown()
    if (type !== 'GPU') {
      if (details?.reason !== 'clean-exit' && !shuttingDown.quitRequested && !shuttingDown.permitClose) {
        const safeType = sanitizeChildProcessType(type)
        lifecycleLog('child-process-gone', { type: safeType, reason: details?.reason, exitCode: details?.exitCode })
        const code = type === 'Utility' ? 'UTILITY_CRASHED'
          : type === 'Network' ? 'NETWORK_CRASHED'
          : 'CHILD_PROCESS_GONE'
        hostDiagnostic.record({
          component: type === 'Utility' ? 'render' : 'desktop',
          code,
          severity: 'error',
        })
      }
      return
    }
    const status = gpuCrashTracker.record(details.reason, shuttingDown.quitRequested || shuttingDown.permitClose)
    terminalDiagnostics.record('gpu-exit', {
      exitCode: details.exitCode,
      reasonCode: status.reasonCode,
      quitRequested: shuttingDown.quitRequested,
      permitClose: shuttingDown.permitClose,
    })
    terminalDiagnostics.flush()
    if (details.reason !== 'clean-exit' && !shuttingDown.quitRequested && !shuttingDown.permitClose) {
      lifecycleLog('child-process-gone', {
        type: 'GPU',
        reason: details.reason,
        exitCode: details.exitCode,
        count: status.crashCount,
        gpuDisabled: status.gpuDisabled,
      })
      hostDiagnostic.record({ component: 'render', code: 'GPU_CRASHED', severity: 'error' })
      sendGpuGone(status)
    }
  }
}

/** Shared structured crash reporter for secondary Electron windows/dialogs. */
export function createSecondaryRendererGoneReporter({ lifecycleLog, hostDiagnostic, isShuttingDown }) {
  return (kind, details) => {
    const shuttingDown = isShuttingDown?.() ?? { quitRequested: false, permitClose: false }
    if (details?.reason === 'clean-exit' || shuttingDown.quitRequested || shuttingDown.permitClose) return
    const safeKind = typeof kind === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(kind) ? kind : 'secondary-window'
    lifecycleLog?.('secondary-render-process-gone', {
      type: safeKind,
      reason: details?.reason,
      exitCode: details?.exitCode,
    })
    hostDiagnostic?.record?.({
      component: safeKind === 'prototype-window' ? 'render' : 'desktop',
      code: details?.reason === 'oom' ? 'OUT_OF_MEMORY' : 'RENDERER_CRASHED',
      operation: safeKind,
      severity: 'error',
    })
  }
}

/** Shared structured exit/crash reporters for native subprocesses & SQLite worker. */
export function createHostSubprocessDiagnostics({ lifecycleLog, hostDiagnostic, isShuttingDown }) {
  const active = () => {
    const state = isShuttingDown?.() ?? { quitRequested: false, permitClose: false }
    return !state.quitRequested && !state.permitClose
  }
  return {
    onSidecarUnavailable(error) {
      if (!active()) return
      lifecycleLog?.('sidecar-unavailable', {
        code: error?.panicCode || classifyHostErrorCode(error),
        ...(error?.signal ? { reason: error.signal } : {}),
        ...(typeof error?.exitCode === 'number' ? { exitCode: error.exitCode } : {}),
      })
      hostDiagnostic?.record?.({ component: 'desktop', code: 'SIDECAR_EXITED', operation: 'sidecar', severity: 'error' })
    },
    onPreparationExited(info = {}) {
      if (!active()) return
      lifecycleLog?.('preparation-exited', {
        code: info.code || 'PREPARATION_EXITED',
        ...(info.reason ? { reason: info.reason } : {}),
        ...(typeof info.exitCode === 'number' ? { exitCode: info.exitCode } : {}),
      })
      hostDiagnostic?.record?.({ component: 'render', code: 'PREPARATION_EXITED', operation: 'design-prepare', severity: 'error' })
    },
    onNativeRenderExited(info = {}) {
      if (!active()) return
      lifecycleLog?.('native-render-exited', {
        code: info.panicCode || 'NATIVE_RENDER_EXITED',
        reason: info.signal || 'abnormal-exit',
        ...(typeof info.exitCode === 'number' ? { exitCode: info.exitCode } : {}),
      })
      hostDiagnostic?.record?.({ component: 'render', code: 'NATIVE_RENDER_EXITED', operation: 'design-render', severity: 'error' })
    },
    onSqliteWorkerFailure(info = {}) {
      if (!active()) return
      lifecycleLog?.('sqlite-worker-exited', {
        reason: info.reason || 'error',
        ...(info.code ? { code: info.code } : {}),
        ...(typeof info.exitCode === 'number' ? { exitCode: info.exitCode } : {}),
      })
      hostDiagnostic?.record?.({ component: 'storage', code: 'WORKER_CRASHED', operation: 'sqlite-worker', severity: 'error' })
    },
  }
}

/** Guards `--local-peer` child windows from lingering as orphans after their
 * parent Electron process dies or test cleanup removes the workspace storage. */
export function attachPeerParentDisconnectGuard(proc, {
  lifecycleLog,
  isShuttingDown = () => false,
  isDirty = () => false,
  isIsolated = () => false,
  isWindowHiddenOrUnready = () => false,
  workspaceStorageExists = () => true,
  onResetParentCoordination,
  onTriggerExit,
  checkIntervalMs = PEER_ORPHAN_CHECK_INTERVAL_MS,
} = {}) {
  if (!proc || typeof proc.on !== 'function') return () => {}
  const effectiveCheckIntervalMs = Number.isFinite(checkIntervalMs) && checkIntervalMs > 0
    ? Math.min(checkIntervalMs, MAX_TIMER_DELAY_MS)
    : 0
  let orphanTimer
  let triggered = false
  const stopTimer = () => {
    if (orphanTimer !== undefined) {
      clearInterval(orphanTimer)
      orphanTimer = undefined
    }
  }
  const triggerExit = reason => {
    if (triggered || isShuttingDown()) return
    triggered = true
    stopTimer()
    onTriggerExit?.(reason)
  }
  const onDisconnect = () => {
    const hadParentQuitPending = Boolean(onResetParentCoordination?.())
    if (isShuttingDown()) return
    let reason = null
    if (hadParentQuitPending) reason = 'parent-quit-pending'
    else if (isIsolated()) reason = 'isolated-peer'
    else if (!workspaceStorageExists()) reason = 'workspace-missing'
    else if (isWindowHiddenOrUnready()) reason = 'hidden-peer'
    lifecycleLog?.('peer-parent-disconnected', { reason: reason ?? 'clean-peer', dirty: !!isDirty() }, 'warn')
    if (reason) {
      triggerExit(reason)
      return
    }
    if (orphanTimer === undefined && effectiveCheckIntervalMs > 0) {
      orphanTimer = setInterval(() => {
        if (isShuttingDown()) { stopTimer(); return }
        if (!workspaceStorageExists()) {
          lifecycleLog?.('peer-parent-disconnected', { reason: 'workspace-missing', dirty: !!isDirty() }, 'warn')
          triggerExit('workspace-missing')
        }
      }, effectiveCheckIntervalMs)
      orphanTimer.unref?.()
    }
  }
  proc.on('disconnect', onDisconnect)
  return () => {
    stopTimer()
    proc.off?.('disconnect', onDisconnect)
    proc.removeListener?.('disconnect', onDisconnect)
  }
}

/** Bounded SIGTERM/SIGINT handler so signals are never wedged by `closePending`
 * or modal dialogs; a second signal exits immediately. */
export function installSignalTerminationHandler(proc, app, {
  lifecycleLog,
  graceMs = SIGNAL_GRACE_TIMEOUT_MS,
  isClosePending = () => false,
  isDirty = () => false,
  isQuitRequested = () => false,
  onGracefulQuit,
  onForceExit,
  allowOutsideElectron = false,
} = {}) {
  const effectiveGraceMs = normalizeTimeoutMs(graceMs, SIGNAL_GRACE_TIMEOUT_MS)
  let terminating = false
  let forced = false
  let disposed = false
  let signalCount = 0
  let graceTimer
  const clearGrace = () => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer)
      graceTimer = undefined
    }
  }
  const onSigTerm = () => handleSignal('SIGTERM')
  const onSigInt = () => handleSignal('SIGINT')
  const dispose = () => {
    if (disposed) return
    disposed = true
    clearGrace()
    detachEventListener(app, 'quit', dispose)
    detachEventListener(proc, 'SIGTERM', onSigTerm)
    detachEventListener(proc, 'SIGINT', onSigInt)
  }
  const forceExit = (signal, fields) => {
    if (forced || disposed) return
    forced = true
    clearGrace()
    detachEventListener(app, 'quit', dispose)
    detachEventListener(proc, 'SIGTERM', onSigTerm)
    detachEventListener(proc, 'SIGINT', onSigInt)
    lifecycleLog?.('signal-force-exit', { type: signal, ...fields }, 'error')
    try { onForceExit?.(signal) } catch { /* ignore */ }
    if (typeof app?.exit === 'function' && (allowOutsideElectron || process.versions?.electron)) {
      try { app.exit(0) } catch { /* ignore */ }
    }
  }
  const handleSignal = signal => {
    if (disposed) return
    signalCount += 1
    if (terminating) {
      forceExit(signal, { count: signalCount })
      return
    }
    terminating = true
    lifecycleLog?.('signal-received', {
      type: signal,
      closePending: !!isClosePending(),
      dirty: !!isDirty(),
      quitRequested: !!isQuitRequested(),
    }, 'warn')
    graceTimer = setTimeout(() => forceExit(signal, { timeoutMs: effectiveGraceMs }), effectiveGraceMs)
    graceTimer.unref?.()
    try { onGracefulQuit?.(signal) } catch { forceExit(signal, { count: signalCount }) }
  }
  proc?.on?.('SIGTERM', onSigTerm)
  proc?.on?.('SIGINT', onSigInt)
  app?.once?.('quit', dispose)
  return {
    isTerminating: () => terminating,
    dispose,
  }
}

/** Opt-in (default OFF) pure-local offline crash dumps; never uploads anything. */
export function configureLocalCrashReporter({ crashReporter, app, env = process.env, crashesDirectory, log } = {}) {
  if (env?.CORE_LOCAL_CRASH_DUMPS !== '1') return false
  if (typeof crashReporter?.start !== 'function') return false
  try {
    if (typeof crashesDirectory === 'string' && crashesDirectory && typeof app?.setPath === 'function') {
      app.setPath('crashDumps', crashesDirectory)
    }
    crashReporter.start({
      uploadToServer: false,
      submitURL: '',
      ignoreSystemCrashHandler: false,
      compress: true,
    })
    log?.('crash-reporter-enabled', {}, 'warn')
    return true
  } catch {
    return false
  }
}

export function armForceExitWatchdog(app, { timeoutMs = QUIT_FORCE_EXIT_MS, log, allowOutsideElectron = false } = {}) {
  if (typeof app?.exit !== 'function') return () => {}
  if (!allowOutsideElectron && !process.versions?.electron) return () => {}
  const effectiveTimeoutMs = normalizeTimeoutMs(timeoutMs, QUIT_FORCE_EXIT_MS)
  let settled = false
  const cancel = () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    detachEventListener(app, 'quit', cancel)
  }
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    detachEventListener(app, 'quit', cancel)
    log?.('quit-force-exit', { timeoutMs: effectiveTimeoutMs }, 'error')
    try { app.exit(0) } catch { /* ignore */ }
  }, effectiveTimeoutMs)
  timer.unref?.()
  app?.once?.('quit', cancel)
  return cancel
}
