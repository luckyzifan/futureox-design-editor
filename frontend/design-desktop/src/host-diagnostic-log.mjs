// Host-owned local diagnostic persistence. Record input is sanitized to the
// fixed allowlist before it can reach disk; no message, path, payload or raw
// error text is accepted. Every write merges with the durable snapshot inside a
// cross-process lock so a second window or a direct host record cannot erase
// another writer's rows.
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { appendDiagnosticSync, diagnosticFileAdapter } from './diagnostic-file.mjs'
import { mergeDiagnosticStates, parseDiagnostics, sanitizeDiagnostic } from './diagnostic-store.mjs'

export function createHostDiagnosticLog({
  enabled = false,
  directory,
  adapter = typeof directory === 'string' ? diagnosticFileAdapter(directory) : undefined,
  now = Date.now,
  session = randomUUID().replaceAll('-', '').slice(0, 16),
  canPush = () => false,
  push = () => {},
  dedupeWindowMs = 0,
} = {}) {
  let sequence = 0
  let tail = Promise.resolve()
  const active = enabled === true && typeof directory === 'string' && !/[\p{Cc}\u2028\u2029]/u.test(directory) && path.isAbsolute(directory) && adapter !== undefined
  const dedupeMs = Number.isFinite(dedupeWindowMs) && dedupeWindowMs > 0 ? dedupeWindowMs : 0
  let lastKey = null
  let lastTime = 0
  const makeRow = input => {
    const time = now()
    const row = sanitizeDiagnostic({
      ...input,
      requestId: input?.requestId ?? `diag-${session}-${++sequence}`,
      time: input?.time ?? time,
    }, time)
    return row
  }
  const enqueue = task => {
    const run = tail.then(task)
    tail = run.catch(() => {})
    return run
  }
  async function persist(transform) {
    if (!active) return
    if (typeof adapter.update === 'function') {
      await adapter.update(transform)
      return
    }
    let current = null
    try {
      const raw = await adapter.read()
      if (raw != null) current = parseDiagnostics(raw)
    } catch {
      current = null
    }
    const next = await transform(current)
    await adapter.write(JSON.stringify(next))
  }
  const mergeIncoming = incoming => state => mergeDiagnosticStates(state, incoming)
  return {
    get active() { return active },
    read() {
      if (!active) return Promise.resolve(null)
      return adapter.read()
    },
    async write(raw) {
      if (!active) return { ok: false, error: { code: 'PERMISSION_DENIED' } }
      const incoming = parseDiagnostics(raw)
      await enqueue(() => persist(mergeIncoming(incoming)))
      return { ok: true }
    },
    record(input, { direct = false } = {}) {
      if (!active) return undefined
      const row = makeRow(input)
      if (!row) return undefined
      if (dedupeMs > 0) {
        const key = `${row.component}|${row.code}|${row.severity}|${row.operation ?? ''}`
        if (key === lastKey && row.time >= lastTime && row.time - lastTime <= dedupeMs) {
          return undefined
        }
        lastKey = key
        lastTime = row.time
      }
      if (!direct && canPush()) {
        try { push(row); return row } catch { /* fall through to durable merge */ }
      }
      void enqueue(() => persist(mergeIncoming({ schema: 1, dropped: 0, records: [row] }))).catch(() => {})
      return row
    },
    recordFatalSync(input) {
      if (!active) return false
      const row = makeRow(input)
      if (!row) return false
      try {
        appendDiagnosticSync(directory, row)
        return true
      } catch {
        return false
      }
    },
    flush() { return tail },
  }
}
