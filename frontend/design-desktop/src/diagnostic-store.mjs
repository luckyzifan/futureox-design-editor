/** No arbitrary message, stack, URL, path, or payload fields enter this store. */
export const DIAGNOSTIC_LIMIT = 256
export const DIAGNOSTIC_BYTES = 128 * 1024
const components = new Set(['runtime', 'react', 'storage', 'workspace', 'import', 'export', 'render', 'automation', 'desktop'])
const codes = new Set(['UNCAUGHT_ERROR', 'UNHANDLED_REJECTION', 'REACT_ERROR', 'PANEL_MODULE_LOAD_FAILED', 'STORAGE_ERROR', 'QUOTA_EXCEEDED', 'NETWORK_ERROR', 'TIMEOUT', 'ABORTED', 'INVALID_DATA', 'PERMISSION_DENIED', 'NOT_FOUND', 'OUT_OF_MEMORY', 'DEVICE_LOST', 'OPERATION_FAILED', 'PLUGIN_UI_LOAD_FAILED', 'PLUGIN_UI_NAVIGATION_BLOCKED', 'PLUGIN_UI_LOAD_TIMEOUT', 'PLUGIN_UI_TOO_LARGE', 'RENDERER_CRASHED', 'RENDERER_UNRESPONSIVE', 'GPU_CRASHED', 'UTILITY_CRASHED', 'NETWORK_CRASHED', 'CHILD_PROCESS_GONE', 'SIDECAR_EXITED', 'PREPARATION_EXITED', 'NATIVE_RENDER_EXITED', 'WORKER_CRASHED', 'KERNEL_RESET_LOOP', 'CLOSE_TIMEOUT', 'SHUTDOWN_TIMEOUT', 'HOST_ERROR'])
const count = value => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, Number.MAX_SAFE_INTEGER - 1) : 0
/** Intentional render supersession is not a user-visible error. Match the
 * same strict sentinel contract as the render-result classifier. */
export function isCancelledDiagnostic(error) {
  try {
    if (error === 'PREVIEW_CANCELLED') return true
    if (typeof error?.code === 'string' && error.code === 'PREVIEW_CANCELLED') return true
    const message = typeof error?.message === 'string' ? error.message : ''
    return message === 'PREVIEW_CANCELLED' || message.startsWith('PREVIEW_CANCELLED:')
  } catch { return false }
}
export function classifyDiagnostic(error) {
  try {
  const name = typeof error?.name === 'string' ? error.name : ''
  const code = typeof error?.code === 'string' ? error.code : ''
  if (codes.has(code)) return code
  const native = {
    BACKEND_TIMEOUT:'TIMEOUT', BACKEND_UNAVAILABLE:'STORAGE_ERROR', WORKSPACE_UNAVAILABLE:'STORAGE_ERROR',
    WORKSPACE_WRITE_FAILED:'STORAGE_ERROR', SOURCE_WRITE_FAILED:'STORAGE_ERROR', WORKSPACE_MIGRATION:'STORAGE_ERROR',
    WORKSPACE_JOURNAL_UNAVAILABLE:'STORAGE_ERROR', PLUGIN_STORAGE_FAILED:'STORAGE_ERROR',
    WORKSPACE_INVALID:'INVALID_DATA', WORKSPACE_FUTURE_VERSION:'INVALID_DATA', INVALID_DOCUMENT:'INVALID_DATA',
    INVALID_PATH:'INVALID_DATA', RECOVERY_INVALID:'INVALID_DATA', CATALOG_INVALID:'INVALID_DATA', UNSUPPORTED_FORMAT:'INVALID_DATA',
    WORKSPACE_NOT_FOUND:'NOT_FOUND', ENOENT:'NOT_FOUND', SOURCE_UNAVAILABLE:'NOT_FOUND', PLUGIN_FILE_MISSING:'NOT_FOUND',
    WORKSPACE_LIMIT:'QUOTA_EXCEEDED', WORKSPACE_STORAGE_FULL:'QUOTA_EXCEEDED', SOURCE_STORAGE_FULL:'QUOTA_EXCEEDED',
    DOCUMENT_TOO_LARGE:'QUOTA_EXCEEDED', DOCUMENT_RESOURCE_LIMIT:'QUOTA_EXCEEDED', TOO_LARGE:'QUOTA_EXCEEDED',
    IMAGE_TOO_LARGE:'QUOTA_EXCEEDED', FONT_TOO_LARGE:'QUOTA_EXCEEDED', SKETCH_ARCHIVE_TOO_LARGE:'QUOTA_EXCEEDED',
    CLIPBOARD_TOO_LARGE:'QUOTA_EXCEEDED', RECOVERY_LIMIT:'QUOTA_EXCEEDED', PLUGIN_STORAGE_LIMIT:'QUOTA_EXCEEDED',
    STALE_DIRECTORY:'PERMISSION_DENIED', DIRECTORY_RESELECT:'PERMISSION_DENIED', EACCES:'PERMISSION_DENIED',
    PLUGIN_NETWORK_DENIED:'PERMISSION_DENIED', INVALID_EXTERNAL_URL:'PERMISSION_DENIED',
    MEMORY_LIMIT:'OUT_OF_MEMORY',
  }
  if (Object.hasOwn(native, code)) return native[code]
  const names = {QuotaExceededError:'QUOTA_EXCEEDED', NetworkError:'NETWORK_ERROR', TimeoutError:'TIMEOUT', AbortError:'ABORTED', SyntaxError:'INVALID_DATA', NotAllowedError:'PERMISSION_DENIED', SecurityError:'PERMISSION_DENIED', NotFoundError:'NOT_FOUND'}
  return Object.hasOwn(names, name) ? names[name] : 'OPERATION_FAILED'
  } catch { return 'OPERATION_FAILED' }
}
export function normalizeDiagnosticSeverity(value) {
  return value === 'warn' || value === 'warning' ? 'warning' : 'error'
}
const requestIdPattern = /^diag-[a-f0-9]{16}-[0-9]{1,12}$/
const DIAGNOSTIC_COUNT_MAX = 999_999
export function sanitizeDiagnostic(value, now = Date.now()) {
  if (!value || typeof value !== 'object') return null
  const row = {
    time: Number.isFinite(value.time) && value.time >= 0 && value.time <= now + 60000 ? value.time : now,
    severity: normalizeDiagnosticSeverity(value.severity),
    component: components.has(value.component) ? value.component : 'runtime',
    code: codes.has(value.code) ? value.code : 'OPERATION_FAILED',
    requestId: requestIdPattern.test(value.requestId) ? value.requestId : undefined,
    ...(typeof value.operation === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value.operation) ? { operation: value.operation } : {}),
    ...(Number.isSafeInteger(value.count) && value.count >= 2 ? { count: Math.min(value.count, DIAGNOSTIC_COUNT_MAX) } : {}),
  }
  if (row.requestId === undefined) delete row.requestId
  return row
}
export function parseDiagnostics(raw) {
  if (typeof raw !== 'string' || raw.length > DIAGNOSTIC_BYTES) throw new Error('Invalid diagnostic storage')
  const value = JSON.parse(raw)
  if (value?.schema !== 1 || !Array.isArray(value.records) || value.records.length > DIAGNOSTIC_LIMIT) throw new Error('Invalid diagnostic schema')
  return {schema:1, dropped:count(value.dropped), records:value.records.map(row => sanitizeDiagnostic(row)).filter(Boolean)}
}
export function parseDiagnosticExport(raw, now = Date.now()) {
  if (typeof raw !== 'string' || raw.length > DIAGNOSTIC_BYTES) throw new Error('Invalid diagnostic export')
  const value = JSON.parse(raw)
  if (value?.schema !== 1 || !Array.isArray(value.records) || value.records.length > DIAGNOSTIC_LIMIT) throw new Error('Invalid diagnostic schema')
  const exportedAt = Number.isFinite(value.exportedAt) && value.exportedAt >= 0 && value.exportedAt <= now + 60000 ? value.exportedAt : now
  return {schema:1, exportedAt, dropped:count(value.dropped), records:value.records.map(row => sanitizeDiagnostic(row, now)).filter(Boolean)}
}
const diagnosticRowKey = row => typeof row?.requestId === 'string' && row.requestId
  ? `request:${row.requestId}`
  : `record:${JSON.stringify(row)}`
/** Merge bounded diagnostic snapshots without losing another window or host
 * record. An explicit empty snapshot (the store's clear command) clears all. */
export function mergeDiagnosticStates(prior, incoming) {
  const base = prior ?? {schema:1, dropped:0, records:[]}
  const next = incoming ?? {schema:1, dropped:0, records:[]}
  if (next.records.length === 0 && next.dropped === 0) return {schema:1, dropped:0, records:[]}
  const byKey = new Map()
  let records = []
  for (const row of [...base.records, ...next.records]) {
    if (!row || typeof row !== 'object') continue
    const key = diagnosticRowKey(row)
    const existingIndex = byKey.get(key)
    if (existingIndex !== undefined) {
      const priorRow = records[existingIndex]
      const mergedCount = Math.max(priorRow.count ?? 1, row.count ?? 1)
      if (mergedCount > (priorRow.count ?? 1)) {
        records[existingIndex] = { ...priorRow, count: Math.min(mergedCount, DIAGNOSTIC_COUNT_MAX) }
      }
      continue
    }
    byKey.set(key, records.length)
    records.push(row)
  }
  let dropped = count(Math.max(count(base.dropped), count(next.dropped)))
  if (records.length > DIAGNOSTIC_LIMIT) {
    const drop = records.length - DIAGNOSTIC_LIMIT
    dropped = count(dropped + drop)
    records = records.slice(-DIAGNOSTIC_LIMIT)
  }
  return {schema:1, dropped, records}
}
const TRANSIENT_STORAGE_CODES = new Set(['BUSY'])
function diagnosticErrorCode(error) {
  try { return typeof error?.code === 'string' ? error.code : '' } catch { return '' }
}
export function createDiagnosticStore({
  adapter,
  now = Date.now,
  random = () => globalThis.crypto.getRandomValues(new Uint32Array(2)),
  delay = 250,
  dedupeWindowMs = 0,
  coalesceAfter = 1,
  coalesceWriteIntervalMs = 30_000,
} = {}) {
  let records = [], dropped = 0, status = 'loading', timer, coalesceTimer, inFlight, dirty = false, loaded = false
  let hostDisabled = false, clearedBeforeLoad = false
  let sequence = 0, busyRetries = 0
  let lastCoalesceKey = null, lastCoalesceTime = 0, streakCount = 0, lastCoalesceFlushAt = 0, pendingCoalesce = false
  const maxBusyRetries = 3
  const dedupeMs = Number.isFinite(dedupeWindowMs) && dedupeWindowMs > 0 ? dedupeWindowMs : 0
  const streakAllowance = Number.isSafeInteger(coalesceAfter) && coalesceAfter >= 1 ? coalesceAfter : 1
  const writeThrottleMs = Number.isFinite(coalesceWriteIntervalMs) && coalesceWriteIntervalMs >= 0 ? coalesceWriteIntervalMs : 30_000
  const session = Array.from(random(), value => value.toString(16).padStart(8, '0')).join('').slice(0,16)
  const listeners = new Set()
  let snapshot = {records, dropped, status}
  const notify = () => { snapshot = {records:records.slice(), dropped, status}; for (const listener of listeners) { try { listener() } catch {} } }
  const trim = () => { if (records.length > DIAGNOSTIC_LIMIT) { dropped = count(dropped + records.length - DIAGNOSTIC_LIMIT); records = records.slice(-DIAGNOSTIC_LIMIT) } }
  const serialize = () => JSON.stringify({schema:1, dropped, records})
  const clearTimers = () => {
    if (timer) { clearTimeout(timer); timer = undefined }
    if (coalesceTimer) { clearTimeout(coalesceTimer); coalesceTimer = undefined }
  }
  const schedule = () => {
    if (hostDisabled || !loaded || timer || inFlight || !dirty || busyRetries >= maxBusyRetries) return
    if (coalesceTimer) { clearTimeout(coalesceTimer); coalesceTimer = undefined }
    timer = setTimeout(() => { timer = undefined; void flush() }, delay)
    try { timer?.unref?.() } catch {}
  }
  const scheduleCoalesce = waitMs => {
    if (hostDisabled || !loaded || timer || coalesceTimer || inFlight || !pendingCoalesce || busyRetries >= maxBusyRetries) return
    const ms = Number.isFinite(waitMs) && waitMs >= 0 ? waitMs : delay
    coalesceTimer = setTimeout(() => { coalesceTimer = undefined; void flush() }, ms)
    try { coalesceTimer?.unref?.() } catch {}
  }
  const ready = Promise.resolve().then(() => adapter?.read()).then(raw => {
    if (raw != null && !clearedBeforeLoad) {
      const prior = parseDiagnostics(raw)
      const seen = new Set(prior.records.map(row => row.requestId).filter(Boolean))
      records = [...prior.records, ...records.filter(row => !row.requestId || !seen.has(row.requestId))]
      dropped = count(dropped + prior.dropped)
      trim()
    }
    status = dirty || pendingCoalesce ? 'pending' : adapter ? 'saved' : 'session-only'
  }).catch(error => {
    const code = diagnosticErrorCode(error)
    if (code === 'PERMISSION_DENIED') {
      hostDisabled = true
      status = 'host-disabled'
      dirty = false
      pendingCoalesce = false
      clearTimers()
    } else {
      status = 'session-only'
    }
  }).finally(() => {
    loaded = true
    notify()
    if (!hostDisabled) {
      if (dirty) schedule()
      else if (pendingCoalesce) scheduleCoalesce(Math.max(delay, writeThrottleMs))
    }
  })
  async function flush() {
    await ready
    clearTimers()
    if (hostDisabled) {
      dirty = false
      pendingCoalesce = false
      return
    }
    if (inFlight) { await inFlight; if (!hostDisabled && (dirty || pendingCoalesce)) return flush(); return }
    if (!dirty && pendingCoalesce) { dirty = true; pendingCoalesce = false }
    if (!dirty) return
    dirty = false
    pendingCoalesce = false
    const data = serialize()
    inFlight = Promise.resolve().then(() => {
      if (!adapter) throw Object.assign(new Error('No storage'), { code: 'NO_STORAGE' })
      return adapter.write(data)
    }).then(() => {
      busyRetries = 0
      lastCoalesceFlushAt = now()
      status = dirty || pendingCoalesce ? 'pending' : 'saved'
    }).catch(error => {
      // The host owns these structured codes; never retain error messages.
      // BUSY keeps dirty data for a bounded delayed retry or explicit later
      // flush. PERMISSION_DENIED means host policy disabled disk persistence.
      const code = diagnosticErrorCode(error)
      if (TRANSIENT_STORAGE_CODES.has(code)) {
        busyRetries = Math.min(busyRetries + 1, maxBusyRetries)
        dirty = true
        status = 'pending'
      } else {
        busyRetries = 0
        dirty = false
        pendingCoalesce = false
        if (code === 'PERMISSION_DENIED') {
          hostDisabled = true
          status = 'host-disabled'
          clearTimers()
        } else {
          status = 'session-only'
        }
      }
    }).finally(() => { inFlight = undefined; notify() })
    await inFlight
    if (!hostDisabled) {
      if (dirty) schedule()
      else if (pendingCoalesce) {
        const elapsed = Math.max(0, now() - lastCoalesceFlushAt)
        scheduleCoalesce(Math.max(delay, writeThrottleMs - elapsed))
      }
    }
  }
  return {
    ready, flush,
    record(value) {
      const supplied = typeof value?.requestId === 'string' && requestIdPattern.test(value.requestId) ? value.requestId : undefined
      if (supplied && records.some(item => item.requestId === supplied)) return undefined
      const time = now()
      const requestId = supplied ?? `diag-${session}-${++sequence}`
      const row = sanitizeDiagnostic({...value, time:value?.time ?? time, requestId}, time)
      if (!row) return undefined
      if (dedupeMs > 0 && !supplied) {
        const key = `${row.component}|${row.code}|${row.severity}|${row.operation ?? ''}`
        const tail = records[records.length - 1]
        if (tail && key === lastCoalesceKey && row.time >= lastCoalesceTime && row.time - lastCoalesceTime <= dedupeMs) {
          streakCount += 1
          lastCoalesceTime = row.time
          if (streakCount > streakAllowance) {
            const nextCount = Math.min((tail.count ?? 1) + 1, DIAGNOSTIC_COUNT_MAX)
            records = [...records.slice(0, -1), { ...tail, count: nextCount }]
            if (!hostDisabled && status !== 'host-disabled' && status !== 'session-only') {
              const elapsed = Math.max(0, row.time - lastCoalesceFlushAt)
              if (elapsed >= writeThrottleMs) {
                dirty = true; pendingCoalesce = false; busyRetries = 0; status = 'pending'; notify(); schedule()
              } else {
                pendingCoalesce = true; busyRetries = 0; status = 'pending'; notify()
                scheduleCoalesce(Math.max(delay, writeThrottleMs - elapsed))
              }
            } else {
              notify()
            }
            return undefined
          }
        } else {
          lastCoalesceKey = key
          lastCoalesceTime = row.time
          streakCount = 1
          lastCoalesceFlushAt = row.time
        }
      }
      records = [...records, row]; trim()
      if (hostDisabled) {
        dirty = false; pendingCoalesce = false; status = 'host-disabled'; notify(); return requestId
      }
      dirty = true; pendingCoalesce = false; busyRetries = 0; status = 'pending'; notify(); schedule(); return requestId
    },
    snapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    clear() {
      records = []; dropped = 0; pendingCoalesce = false; busyRetries = 0
      lastCoalesceKey = null; lastCoalesceTime = 0; streakCount = 0; lastCoalesceFlushAt = 0
      if (!loaded) clearedBeforeLoad = true
      if (hostDisabled) {
        dirty = false; clearTimers(); status = 'host-disabled'; notify(); return
      }
      dirty = true; status = 'pending'; notify(); schedule()
    },
    exportJSON: () => JSON.stringify({schema:1, exportedAt:now(), dropped, records}, null, 2),
  }
}
export function browserDiagnosticAdapter(storage) {
  const key = 'forma-local-errors-v1'
  return { read: () => storage().getItem(key), write: value => storage().setItem(key, value) }
}
export function installDiagnosticHooks(target, store) {
  const record = (value, fallback) => {
    if (isCancelledDiagnostic(value)) return
    const classified = classifyDiagnostic(value)
    store.record({component:'runtime', code:classified === 'OPERATION_FAILED' ? fallback : classified})
  }
  const error = event => record(event.error, 'UNCAUGHT_ERROR')
  const rejection = event => record(event.reason, 'UNHANDLED_REJECTION')
  const flush = () => { void store.flush() }
  target.addEventListener('error', error); target.addEventListener('unhandledrejection', rejection); target.addEventListener('pagehide', flush)
  return () => { target.removeEventListener('error', error); target.removeEventListener('unhandledrejection', rejection); target.removeEventListener('pagehide', flush) }
}
