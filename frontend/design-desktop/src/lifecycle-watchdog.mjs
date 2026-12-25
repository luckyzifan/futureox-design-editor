// Bounded, content-free host lifecycle watchdog & stderr diagnostics.
// Prints structured failure codes for crashes, hangs, close/quit blocks, and
// shutdown timeouts without emitting document/node IDs, paths, URLs, or raw
// exception messages, and without writing any files to disk.

export const CLOSE_SAVE_TIMEOUT_MS = 60_000
export const SHUTDOWN_STAGE_TIMEOUT_MS = 5_000
export const QUIT_FORCE_EXIT_MS = 5_000

const ALLOWED_EVENTS = new Set([
  'render-process-gone',
  'child-process-gone',
  'renderer-unresponsive',
  'renderer-responsive',
  'renderer-load-failed',
  'preload-error',
  'sidecar-unavailable',
  'sidecar-respawn-exhausted',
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
  'unknown',
])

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

export async function runBoundedStage(stage, task, { timeoutMs = SHUTDOWN_STAGE_TIMEOUT_MS, log, onTimeout } = {}) {
  let timer
  let settled = false
  try {
    const outcome = await Promise.race([
      Promise.resolve().then(task).then(
        value => ({ status: 'ok', value }),
        error => ({ status: 'error', error }),
      ),
      new Promise(resolve => {
        timer = setTimeout(() => resolve({ status: 'timeout' }), timeoutMs)
        timer.unref?.()
      }),
    ])
    settled = true
    if (outcome.status === 'timeout') {
      log?.('shutdown-stage-timeout', { stage, timeoutMs }, 'error')
      onTimeout?.(stage, timeoutMs)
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
    if (type !== 'GPU' && type !== 'Utility' && type !== 'Network') return
    const shuttingDown = isShuttingDown()
    if (type !== 'GPU') {
      if (details.reason !== 'clean-exit' && !shuttingDown.quitRequested && !shuttingDown.permitClose) {
        lifecycleLog('child-process-gone', { type, reason: details.reason, exitCode: details.exitCode })
        hostDiagnostic.record({
          component: type === 'Utility' ? 'render' : 'desktop',
          code: type === 'Utility' ? 'UTILITY_CRASHED' : 'NETWORK_CRASHED',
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
    }
    sendGpuGone(status)
  }
}

export function armForceExitWatchdog(app, { timeoutMs = QUIT_FORCE_EXIT_MS, log, allowOutsideElectron = false } = {}) {
  if (typeof app?.exit !== 'function') return () => {}
  if (!allowOutsideElectron && !process.versions?.electron) return () => {}
  const cancel = () => clearTimeout(timer)
  const timer = setTimeout(() => {
    log?.('quit-force-exit', { timeoutMs }, 'error')
    try { app.exit(0) } catch { /* ignore */ }
  }, timeoutMs)
  timer.unref?.()
  app?.once?.('quit', cancel)
  return cancel
}
