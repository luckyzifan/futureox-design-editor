// Host-owned error reporting for the Electron main process. Console output is
// always one concise, redacted line; full redacted details (message, stack and
// allowed context) are retained only in an explicitly opted-in local log file.
// Renderer or document data never enables logging or chooses its path.
import { chmodSync, closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { renameWithRetrySync } from './atomic-replace.mjs'

export const HOST_ERROR_LOG_ENV = 'CORE_HOST_ERROR_LOG'
export const HOST_ERROR_LOG_DIRECTORY = 'error-log'
export const HOST_ERROR_LOG_FILENAME = 'host-errors-v1.json'
export const HOST_ERROR_LOG_SCHEMA = 1
export const HOST_ERROR_LOG_MAX_ENTRIES = 128
export const HOST_ERROR_LOG_MAX_BYTES = 128 * 1024
export const HOST_ERROR_MAX_MESSAGE_CHARS = 1024
export const HOST_ERROR_MAX_STACK_CHARS = 4096
export const HOST_ERROR_MAX_SUMMARY_CHARS = 120
export const HOST_ERROR_MAX_CONSOLE_MESSAGE_CHARS = 120
export const HOST_ERROR_MAX_CONSOLE_LINE_CHARS = 240
export const HOST_ERROR_MAX_CONTEXT_KEYS = 12
export const HOST_ERROR_MAX_CONTEXT_VALUE_CHARS = 200
export const HOST_ERROR_MAX_CAUSE_DEPTH = 2
export const HOST_ERROR_DEDUPE_WINDOW_MS = 5000
export const HOST_ERROR_DEDUPE_MAX_ENTRIES = 64

const MAX_RAW_TEXT_CHARS = 32 * 1024
const REDACTED = '[redacted]'
const SAFE_CONTEXT_KEYS = new Set([
  'action', 'component', 'event', 'mode', 'operation', 'phase', 'platform',
  'reason', 'scope', 'source', 'stage', 'surface',
])
const LINE_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const STACK_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/** Diagnostic host switch; default off and only an explicit host value enables it. */
export function hostErrorLogEnabled(env = process.env) {
  try {
    return env?.[HOST_ERROR_LOG_ENV] === '1'
  } catch {
    return false
  }
}

function truncate(text, limit) {
  if (typeof text !== 'string' || limit <= 0) return ''
  if (text.length <= limit) return text
  if (limit <= 3) return text.slice(0, limit)
  return `${text.slice(0, limit - 3).trimEnd()}...`
}

/** Redact credentials, opaque tokens, payload URLs, identifiers and host paths. */
export function redactHostErrorText(value) {
  if (typeof value !== 'string' || !value) return ''
  let text = value.length > MAX_RAW_TEXT_CHARS ? value.slice(0, MAX_RAW_TEXT_CHARS) : value
  try {
    text = text
      .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED)
      .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED)
      .replace(/\bdata:[^\s"'`<>]+;base64,[A-Za-z0-9+/=]+/gi, REDACTED)
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, `$1 ${REDACTED}`)
      .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, REDACTED)
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED)
      .replace(/([A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi, `$1${REDACTED}@`)
      .replace(/([A-Za-z0-9_.-]{0,48}(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|authorization|cookie|credential|private[_-]?key)[A-Za-z0-9_.-]{0,48})(["']?\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?("[^"]*"|'[^']*'|[^\s,;&]+)/gi, `$1$2${REDACTED}`)
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
      .replace(/\bfile:\/\/[^\s"'`<>|]+/gi, '<path>')
      .replace(/\b[A-Za-z]:\\[^\s"'`<>|]+/g, '<path>')
      .replace(/\\\\[^\s"'`<>|]+/g, '<path>')
      .replace(/(^|[^A-Za-z0-9_:/])\/[^\s"'`<>|;,)]+/g, '$1<path>')
  } catch {
    return ''
  }
  return text
}

function normalizeLine(value, limit) {
  if (typeof value !== 'string') return ''
  const cleaned = redactHostErrorText(value)
    .replace(LINE_CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return truncate(cleaned, limit)
}

function normalizeStack(value) {
  if (typeof value !== 'string' || !value) return undefined
  const cleaned = redactHostErrorText(value)
    .replace(/\r\n?/g, '\n')
    .replace(STACK_CONTROL_CHARS, ' ')
    .trim()
  return truncate(cleaned, HOST_ERROR_MAX_STACK_CHARS) || undefined
}

function readProperty(value, key) {
  try {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined
    return value[key]
  } catch {
    return undefined
  }
}

function safeCode(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 64 || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(trimmed)) return undefined
  return redactHostErrorText(trimmed) === trimmed ? trimmed : 'REDACTED'
}

function resolveCode(error) {
  const explicit = safeCode(readProperty(error, 'code'))
  if (explicit) return explicit
  const name = safeCode(readProperty(error, 'name'))
  if (name && name !== 'Error') return name
  return error !== null && (typeof error === 'object' || typeof error === 'function') ? 'ERROR' : 'UNKNOWN_ERROR'
}

function rawMessage(error) {
  if (typeof error === 'string') return error
  if (typeof error === 'number' || typeof error === 'boolean') return String(error)
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return ''
  const message = readProperty(error, 'message')
  return typeof message === 'string' ? message : ''
}

/** Normalize any thrown value into the bounded `{code,message,cause?}` shape. */
export function normalizeHostError(error) {
  const seen = new WeakSet()
  const walk = (value, depth) => {
    const result = {
      code: resolveCode(value),
      message: normalizeLine(rawMessage(value), HOST_ERROR_MAX_MESSAGE_CHARS),
    }
    const objectLike = value !== null && (typeof value === 'object' || typeof value === 'function')
    if (objectLike) {
      if (seen.has(value)) return result
      seen.add(value)
    }
    if (depth >= HOST_ERROR_MAX_CAUSE_DEPTH) return result
    const cause = readProperty(value, 'cause')
    if (cause === undefined || cause === null) return result
    const causeObject = typeof cause === 'object' || typeof cause === 'function'
    if (causeObject && seen.has(cause)) return result
    result.cause = walk(cause, depth + 1)
    return result
  }
  return walk(error, 0)
}

/** Keep only bounded scalar context under a fixed allowlist of non-sensitive keys. */
export function sanitizeHostErrorContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return undefined
  let keys
  try { keys = Object.keys(context).slice(0, 64) } catch { return undefined }
  const out = {}
  let count = 0
  for (const key of keys) {
    if (!SAFE_CONTEXT_KEYS.has(key)) continue
    if (count >= HOST_ERROR_MAX_CONTEXT_KEYS) break
    let value
    try { value = context[key] } catch { continue }
    if (typeof value === 'string') {
      out[key] = normalizeLine(value, HOST_ERROR_MAX_CONTEXT_VALUE_CHARS)
    } else if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12) {
      out[key] = value
    } else if (typeof value === 'boolean') {
      out[key] = value
    } else {
      continue
    }
    count += 1
  }
  return count ? out : undefined
}

function normalizeSeverity(value) {
  return value === 'warn' || value === 'warning' ? 'warn' : 'error'
}

function errorStack(error) {
  const stack = readProperty(error, 'stack')
  return typeof stack === 'string' ? normalizeStack(stack) : undefined
}

function formatConsoleLine(level, summary, normalized, repeat) {
  const repeatText = repeat > 1 ? ` (x${Math.min(repeat, 9999)})` : ''
  const prefix = `[design-desktop] ${level}: ${summary} [${normalized.code}]${repeatText}`
  if (!normalized.message) return truncate(prefix, HOST_ERROR_MAX_CONSOLE_LINE_CHARS)
  if (prefix.length >= HOST_ERROR_MAX_CONSOLE_LINE_CHARS - 2) return truncate(prefix, HOST_ERROR_MAX_CONSOLE_LINE_CHARS)
  const budget = HOST_ERROR_MAX_CONSOLE_LINE_CHARS - prefix.length - 2
  return `${prefix}: ${truncate(normalized.message, Math.min(HOST_ERROR_MAX_CONSOLE_MESSAGE_CHARS, budget))}`
}

function safeTime(now) {
  try {
    const value = now()
    if (Number.isFinite(value) && value >= 0 && value <= 8.64e15) return Math.floor(value)
  } catch {}
  return Date.now()
}

export function createHostErrorReporter({
  enabled,
  directory,
  env = process.env,
  scope = 'desktop',
  sink = globalThis.console,
  now = Date.now,
  dedupeWindowMs = HOST_ERROR_DEDUPE_WINDOW_MS,
  maxEntries = HOST_ERROR_LOG_MAX_ENTRIES,
  maxBytes = HOST_ERROR_LOG_MAX_BYTES,
} = {}) {
  const logRequested = typeof enabled === 'boolean' ? enabled : hostErrorLogEnabled(env)
  const logDirectory = typeof directory === 'string' && directory ? directory : undefined
  const logPath = logRequested && logDirectory ? path.join(logDirectory, HOST_ERROR_LOG_FILENAME) : undefined
  const entryLimit = Number.isSafeInteger(maxEntries) && maxEntries > 0 ? maxEntries : HOST_ERROR_LOG_MAX_ENTRIES
  const byteLimit = Number.isSafeInteger(maxBytes) && maxBytes >= 128 ? maxBytes : HOST_ERROR_LOG_MAX_BYTES
  const dedupeMs = Number.isFinite(dedupeWindowMs) && dedupeWindowMs >= 0 ? dedupeWindowMs : HOST_ERROR_DEDUPE_WINDOW_MS
  const safeScope = normalizeLine(scope, 48) || 'desktop'
  const dedupe = new Map()
  let logFailed = false

  function shouldEmit(level, summary, normalized, time) {
    if (!(dedupeMs > 0)) return { emit: true, repeat: 0 }
    const key = `${level}\u0000${summary}\u0000${normalized.code}\u0000${normalized.message}`
    const previous = dedupe.get(key)
    if (previous && time - previous.time < dedupeMs) {
      previous.suppressed = Math.min(previous.suppressed + 1, 9999)
      return { emit: false, repeat: 0 }
    }
    if (!previous && dedupe.size >= HOST_ERROR_DEDUPE_MAX_ENTRIES) {
      const oldest = dedupe.keys().next().value
      if (oldest !== undefined) dedupe.delete(oldest)
    }
    const repeat = previous ? Math.min(previous.suppressed + 1, 9999) : 0
    dedupe.set(key, { time, suppressed: 0 })
    return { emit: true, repeat }
  }

  function emitConsole(level, line) {
    try {
      const target = sink
      if (!target) return
      const method = level === 'warn'
        ? (typeof target.warn === 'function' ? target.warn : target.log)
        : (typeof target.error === 'function' ? target.error : target.log)
      if (typeof method === 'function') method.call(target, line)
    } catch {}
  }

  function readExistingLog() {
    let fd
    try {
      fd = openSync(logPath, 'r')
      const info = fstatSync(fd)
      if (!info.isFile() || info.size > byteLimit) return { entries: [], dropped: 0 }
      const parsed = JSON.parse(readFileSync(fd, 'utf8'))
      if (parsed?.schema !== HOST_ERROR_LOG_SCHEMA || !Array.isArray(parsed.entries)) return { entries: [], dropped: 0 }
      const dropped = Number.isSafeInteger(parsed.dropped) && parsed.dropped >= 0 ? parsed.dropped : 0
      const entries = parsed.entries.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry))
      if (entries.length > entryLimit) {
        const overflow = entries.length - entryLimit
        entries.splice(0, overflow)
        return { entries, dropped: dropped + overflow }
      }
      return { entries, dropped }
    } catch {
      return { entries: [], dropped: 0 }
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd) } catch {}
      }
    }
  }

  function persist(record) {
    if (!logPath || logFailed) return
    try {
      const loaded = readExistingLog()
      const entries = [...loaded.entries, record]
      let dropped = loaded.dropped
      while (entries.length > entryLimit) {
        entries.shift()
        dropped += 1
      }
      let raw = JSON.stringify({ schema: HOST_ERROR_LOG_SCHEMA, dropped, entries })
      while (entries.length > 1 && Buffer.byteLength(raw, 'utf8') > byteLimit) {
        entries.shift()
        dropped += 1
        raw = JSON.stringify({ schema: HOST_ERROR_LOG_SCHEMA, dropped, entries })
      }
      if (Buffer.byteLength(raw, 'utf8') > byteLimit) {
        entries.length = 0
        dropped += 1
        raw = JSON.stringify({ schema: HOST_ERROR_LOG_SCHEMA, dropped, entries })
      }
      if (Buffer.byteLength(raw, 'utf8') > byteLimit) return
      mkdirSync(logDirectory, { recursive: true, mode: 0o700 })
      try { chmodSync(logDirectory, 0o700) } catch {}
      const temporary = path.join(logDirectory, `.${HOST_ERROR_LOG_FILENAME}.${process.pid}.${randomUUID()}.tmp`)
      let fd
      let created = false
      try {
        fd = openSync(temporary, 'wx', 0o600)
        created = true
        writeFileSync(fd, raw)
        fsyncSync(fd)
        closeSync(fd)
        fd = undefined
        renameWithRetrySync(temporary, logPath)
      } finally {
        if (fd !== undefined) {
          try { closeSync(fd) } catch {}
        }
        if (created) {
          try { unlinkSync(temporary) } catch {}
        }
      }
    } catch {
      logFailed = true
    }
  }

  function report(severity, summary, error, context) {
    try {
      const level = normalizeSeverity(severity)
      const normalized = normalizeHostError(error)
      const safeSummary = normalizeLine(summary, HOST_ERROR_MAX_SUMMARY_CHARS) || 'Desktop error'
      const time = safeTime(now)
      const outcome = shouldEmit(level, safeSummary, normalized, time)
      if (outcome.emit) emitConsole(level, formatConsoleLine(level, safeSummary, normalized, outcome.repeat))
      if (logPath && !logFailed) {
        const record = { time, severity: level, scope: safeScope, summary: safeSummary, ...normalized }
        const stack = errorStack(error)
        if (stack) record.stack = stack
        const safeContext = sanitizeHostErrorContext(context)
        if (safeContext) record.context = safeContext
        persist(record)
      }
    } catch {}
  }

  return {
    warn: (summary, error, context) => report('warn', summary, error, context),
    error: (summary, error, context) => report('error', summary, error, context),
  }
}
