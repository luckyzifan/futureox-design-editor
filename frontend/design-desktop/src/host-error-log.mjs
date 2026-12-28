// Desktop-host diagnostic vocabulary. No renderer or exception data is accepted.
import { chmodSync, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { renameWithRetrySync, writeFileAtomic } from './atomic-replace.mjs'

export const HOST_ERROR_LOG_ENV = 'CORE_HOST_ERROR_LOG'
export const HOST_ERROR_LOG_DIRECTORY = 'error-log'
export const HOST_ERROR_LOG_FILENAME = 'host-errors-v1.json'
export const HOST_ERROR_LOG_SCHEMA = 1
export const HOST_ERROR_LOG_MAX_ENTRIES = 128
export const HOST_ERROR_LOG_MAX_BYTES = 128 * 1024

const operations = new Map([
  ['legacy-user-data-migration', ['warn', 'Legacy user data migration skipped']],
  ['plugin-storage-profile', ['warn', 'Local plugin storage profile is unavailable']],
  ['recent-documents-add', ['warn', 'Could not update recent documents']],
  ['recent-documents-clear', ['warn', 'Could not clear recent documents']],
  ['windows-jump-list', ['warn', 'Could not register Windows Jump List tasks']],
  ['window-open', ['error', 'Could not open desktop window']],
  ['renderer-recovery', ['error', 'Could not complete renderer recovery']],
  ['window-state-save', ['warn', 'Could not save window preferences']],
  ['command-queue', ['warn', 'Desktop command queue is full. Wait for the editor to finish loading']],
  ['window-state-restore', ['warn', 'Could not restore window preferences']],
  ['session-end-state', ['warn', 'Could not flush the session-end window state']],
  ['gui-screenshot', ['error', 'Desktop GUI screenshot failed']],
  ['plugin-scan', ['warn', 'Local plugin scan skipped']],
  ['plugin-refresh', ['warn', 'Local plugin refresh skipped']],
  ['plugin-ui-message', ['warn', 'A plugin UI message was dropped because it was malformed']],
  ['plugin-ui-close', ['warn', 'A plugin UI window could not be closed']],
  ['plugin-ui-load', ['warn', 'A plugin UI window failed to load']],
  ['plugin-storage-reconcile', ['warn', 'Local plugin storage scope cleanup skipped']],
  ['plugin-storage-evict', ['warn', 'Local plugin storage scope cleanup failed']],
  ['plugin-enabled-state', ['warn', 'Local plugin enablement could not be saved']],
  ['plugin-storage-purge', ['warn', 'Local plugin storage purge failed']],
  ['plugin-storage-registry', ['warn', 'Local plugin storage registry could not be saved']],
  ['recent-documents-read', ['warn', 'Saved recent documents could not be read']],
  ['recent-documents-persist', ['warn', 'Could not save recent documents']],
  ['skills-remove', ['warn', 'A local skill could not be removed']],
  ['skills-scan', ['warn', 'Local skills folder scan was skipped']],
  ['figma-mcp-start', ['warn', 'Local Figma MCP loopback endpoint unavailable']],
  ['single-instance-lock', ['warn', 'Single-instance lock skipped: AF_UNIX sockets are unavailable on this host']],
  ['external-mcp-autoconnect', ['warn', 'Saved external MCP connections could not be restored']],
  ['linux-mime-register', ['warn', 'Could not register the desktop MIME type']],
  ['interface-locale-save', ['warn', 'Could not save the interface locale']],
  ['appearance-preference-save', ['warn', 'Could not save the interface appearance preference']],
  ['saving-preferences-save', ['warn', 'Could not save saving preferences']],
  ['saving-preferences-apply', ['warn', 'Could not apply recovery retention to the backend']],
  ['startup', ['error', 'Desktop startup failed']],
  ['workspace-leave', ['warn', 'Local presence lease will expire']],
  ['shutdown', ['error', 'Backend termination did not complete within the timeout']],
  ['memory-cache-clear', ['warn', 'Chromium cache cleanup failed']],
  ['memory-sampler-close', ['warn', 'Source bitmap sampler cleanup failed']],
  ['memory-large-document-trim', ['warn', 'Large document cache cleanup failed']],
  ['memory-large-document-dispose', ['warn', 'Large document session cleanup failed']],
  ['memory-sketch-dispose', ['warn', 'Sketch session cleanup failed']],
  ['native-render-shm-cleanup', ['warn', 'Native render temporary frame slot cleanup failed']],
  ['native-render-transport', ['warn', 'Native render shared-memory transport requires the frb1 protocol and was ignored']],
  ['native-render-binary', ['warn', 'Native render helper is not installed']],
  ['native-render-addon', ['warn', 'Native render in-process addon is unavailable; falling back to helper process']],
  ['native-render-shared-texture', ['warn', 'Native render shared-texture transport is unavailable on this host']],
  ['preparation-fatal', ['error', 'Native preparation session failed']],
  ['automation-error-dialog', ['warn', 'Local automation activation failed']],
  ['peer-merge-commit', ['error', 'Peer workspace merge commit failed']],
])

/** Diagnostic host switch; default off and only an explicit host value enables it. */
export function hostErrorLogEnabled(env = process.env) {
  try {
    return env?.[HOST_ERROR_LOG_ENV] === '1'
  } catch {
    return false
  }
}

// Keep a bounded snapshot of this process only. Never parse or republish a
// previous file, which can originate from an older build or another process.
function replaceSnapshot(directory, data) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  let info = lstatSync(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) return false
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
    // Tighten a pre-existing app-owned directory back to owner-only instead of
    // permanently abandoning diagnostics for the rest of the process. A
    // directory owned by another user or a symlink stays fail-closed.
    if (typeof process.getuid === 'function' && typeof info.uid === 'number' && info.uid !== process.getuid()) return false
    try { chmodSync(directory, 0o700) } catch { return false }
    info = lstatSync(directory)
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) return false
  }
  const target = path.join(directory, HOST_ERROR_LOG_FILENAME)
  try {
    const existing = lstatSync(target)
    if (existing.isSymbolicLink()) throw Object.assign(new Error('Unsafe host error log'), { code: 'ELOOP' })
    if (!existing.isFile()) throw new Error('Host error log destination is not a regular file')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const temporary = path.join(directory, `.${randomUUID()}.tmp`)
  const file = openSync(temporary, 'wx', 0o600)
  let committed = false
  try {
    try {
      if (!fstatSync(file).isFile()) return false
      writeFileSync(file, data)
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameWithRetrySync(temporary, target)
    committed = true
    return true
  } finally {
    if (!committed) try { unlinkSync(temporary) } catch {}
  }
}

function buildHostErrorReporter({ enabled = false, directory, sink = globalThis.console, now = Date.now, onRecord } = {}) {
  let persist = enabled === true && typeof directory === 'string' && path.isAbsolute(directory)
  const recent = new Map()
  const entries = []
  let dropped = 0
  let failedAt = null
  return function report(operation) {
    const event = operations.get(operation)
    if (!event) return
    const [severity, label] = event
    let time
    try { time = now() } catch { time = Date.now() }
    if (!Number.isSafeInteger(time) || time < 0) time = Date.now()
    // Only fixed operation keys can enter this map. Bound repeated writes as
    // well as console output during startup and failure loops.
    const previous = recent.get(operation)
    if (previous && time >= previous.time && time - previous.time < 5000) {
      previous.suppressed = Math.min(previous.suppressed + 1, 9999)
      return
    }
    const suppressed = previous?.suppressed ?? 0
    recent.set(operation, { time, suppressed: 0 })
    try {
      sink?.[severity]?.(`[design-desktop] ${label}${suppressed ? ` (+${suppressed})` : ''}`)
    } catch {}
    // Host-side diagnostic events are also disabled unless the trusted host
    // switch enabled this reporter; console output above stays content-free.
    if (enabled === true) try { onRecord?.({ time, severity, operation, suppressed }) } catch {}
    if (!persist) return
    try {
      if (entries.length >= HOST_ERROR_LOG_MAX_ENTRIES) {
        entries.shift()
        dropped = Math.min(dropped + 1, Number.MAX_SAFE_INTEGER)
      }
      entries.push({ time, severity, operation, suppressed })
      // Keep the bounded snapshot during transient failures. Give the
      // shutdown event a final flush even inside the retry window.
      if (failedAt !== null && time >= failedAt && time - failedAt < 5000 && operation !== 'shutdown') return
      let data = JSON.stringify({ schema: HOST_ERROR_LOG_SCHEMA, dropped, entries })
      // Keep the snapshot under its byte ceiling even if a future field grows.
      // Dropping the oldest records preserves a recoverable bounded log.
      while (Buffer.byteLength(data) > HOST_ERROR_LOG_MAX_BYTES && entries.length > 1) {
        entries.shift()
        dropped = Math.min(dropped + 1, Number.MAX_SAFE_INTEGER)
        data = JSON.stringify({ schema: HOST_ERROR_LOG_SCHEMA, dropped, entries })
      }
      if (Buffer.byteLength(data) > HOST_ERROR_LOG_MAX_BYTES) return
      persist = replaceSnapshot(directory, data)
      failedAt = null
    } catch (error) {
      if (error?.code === 'ELOOP') persist = false
      else failedAt = time
    }
  }
}

let sharedHostErrorReporter

/** Configure the process-wide reporter used by module-default reporters.
 * Explicit options still create isolated reporters for tests and embedders. */
export function configureHostErrorLog(options = {}) {
  sharedHostErrorReporter = buildHostErrorReporter(options)
  return sharedHostErrorReporter
}

export function createHostErrorReporter(options) {
  if (options !== undefined) return buildHostErrorReporter(options)
  const fallback = buildHostErrorReporter({})
  return function report(operation) {
    (sharedHostErrorReporter ?? fallback)(operation)
  }
}

function ownEntry(info) {
  return typeof process.getuid !== 'function' || typeof info.uid !== 'number' || info.uid === process.getuid()
}

function validTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function normalizeHostErrorEntry(value, now) {
  if (!value || typeof value !== 'object') return null
  const event = typeof value.operation === 'string' ? operations.get(value.operation) : undefined
  if (!event) return null
  const time = Number.isFinite(value.time) && value.time >= 0 && value.time <= now + 60000 ? value.time : now
  const suppressed = Number.isSafeInteger(value.suppressed) && value.suppressed >= 0 ? Math.min(value.suppressed, 9999) : 0
  return {
    time,
    severity: event[0] === 'warn' ? 'warning' : 'error',
    operation: value.operation,
    suppressed,
  }
}

export function parseHostErrorLog(raw, now = Date.now()) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > HOST_ERROR_LOG_MAX_BYTES) throw new Error('Invalid host error log')
  const value = JSON.parse(raw)
  if (value?.schema !== HOST_ERROR_LOG_SCHEMA || !Array.isArray(value.entries) || value.entries.length > HOST_ERROR_LOG_MAX_ENTRIES) {
    throw new Error('Invalid host error log schema')
  }
  const effectiveNow = validTimestamp(now) ? now : Date.now()
  const dropped = Number.isSafeInteger(value.dropped) && value.dropped >= 0 ? Math.min(value.dropped, Number.MAX_SAFE_INTEGER - 1) : 0
  return { schema: HOST_ERROR_LOG_SCHEMA, dropped, entries: value.entries.map(entry => normalizeHostErrorEntry(entry, effectiveNow)).filter(Boolean) }
}

/** Read and validate this profile's bounded host log without creating files. */
export function readHostErrorLogSnapshot(directory, now = Date.now()) {
  const target = path.join(directory, HOST_ERROR_LOG_FILENAME)
  let dirInfo
  try {
    dirInfo = lstatSync(directory)
  } catch (error) {
    if (error?.code === 'ENOENT') return { schema: HOST_ERROR_LOG_SCHEMA, dropped: 0, entries: [] }
    throw error
  }
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw new Error('Unsafe host error log directory')
  if (process.platform !== 'win32' && (!ownEntry(dirInfo) || (dirInfo.mode & 0o077) !== 0)) {
    throw new Error('Unsafe host error log directory')
  }
  let fileInfo
  try {
    fileInfo = lstatSync(target)
  } catch (error) {
    if (error?.code === 'ENOENT') return { schema: HOST_ERROR_LOG_SCHEMA, dropped: 0, entries: [] }
    throw error
  }
  if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) throw new Error('Unsafe host error log')
  if (process.platform !== 'win32' && (!ownEntry(fileInfo) || (fileInfo.mode & 0o077) !== 0)) {
    throw new Error('Unsafe host error log')
  }
  if (fileInfo.size > HOST_ERROR_LOG_MAX_BYTES) throw new Error('Host error log is oversized')
  return parseHostErrorLog(readFileSync(target, 'utf8'), validTimestamp(now) ? now : Date.now())
}

async function checkHostErrorLogExportTarget(targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw new Error('Invalid host error log export destination')
  }
  const components = targetPath.split(path.sep === '\\' ? /[\\/]/ : '/')
  if (components.includes('..')) {
    throw new Error('Unsafe host error log export path')
  }
  for (let parent = path.dirname(targetPath); parent !== path.dirname(parent); parent = path.dirname(parent)) {
    const info = await lstat(parent)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Unsafe host error log export path')
  }
  try {
    const info = await lstat(targetPath)
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('Unsafe host error log export path')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

export async function writeHostErrorLogExport(targetPath, raw, now = Date.now()) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw new Error('Invalid host error log export destination')
  }
  if (!validTimestamp(now)) {
    throw new Error('Invalid host error log export timestamp')
  }
  const parsed = parseHostErrorLog(raw, now)
  await checkHostErrorLogExportTarget(targetPath)
  const output = { schema: HOST_ERROR_LOG_SCHEMA, exportedAt: now, dropped: parsed.dropped, entries: parsed.entries }
  await writeFileAtomic(targetPath, JSON.stringify(output, null, 2), { mode: 0o600 })
  return output
}
