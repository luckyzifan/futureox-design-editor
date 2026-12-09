// Trusted host-owned desktop memory governance. The renderer working-set
// budget derives only from the same startup memory allowance as the document
// capacity; documents, renderer IPC and callers can never widen it. Every
// sample and signal is content-free: no pids, paths, byte counts or payloads
// leave this module, and the only timer is one bounded interval stopped with
// the window.
const MIB = 1024 * 1024

export const MIN_DESKTOP_MEMORY_BUDGET_MIB = 512
export const MAX_DESKTOP_MEMORY_BUDGET_MIB = 8192
// Matches the trusted document allowance ceiling (see document-capacity.mjs).
const MAX_DOCUMENT_MEMORY_BYTES = 4 * 1024 * MIB
export const RENDERER_BUDGET_DOCUMENT_MULTIPLIER = 2
export const ELEVATED_PRESSURE_RATIO = 0.8
export const MIN_MEMORY_SAMPLE_INTERVAL_MS = 15_000
export const MAX_MEMORY_SAMPLE_INTERVAL_MS = 600_000
export const DEFAULT_MEMORY_SAMPLE_INTERVAL_MS = 60_000
export const MIN_MEMORY_SIGNAL_COOLDOWN_MS = 30_000
export const MAX_MEMORY_SIGNAL_COOLDOWN_MS = 900_000
export const DEFAULT_MEMORY_SIGNAL_COOLDOWN_MS = 120_000
export const MEMORY_PRESSURE_LEVELS = Object.freeze(['elevated', 'over'])

// The renderer keeps roughly the working set the document allowance admitted
// plus derived caches, so two times that allowance is the ceiling on hosts
// with little reclaimable memory, and an explicit narrowing is accepted below
// it. Unreadable build input or invalid configuration fails closed.
export function selectMemoryGovernorPolicy({ documentMemoryBytes, configured } = {}) {
  if (!Number.isSafeInteger(documentMemoryBytes) || documentMemoryBytes < MIB || documentMemoryBytes > MAX_DOCUMENT_MEMORY_BYTES)
    throw new TypeError('Invalid trusted document memory allowance')
  const ceiling = Math.min(MAX_DESKTOP_MEMORY_BUDGET_MIB * MIB,
    Math.max(MIN_DESKTOP_MEMORY_BUDGET_MIB * MIB, documentMemoryBytes * RENDERER_BUDGET_DOCUMENT_MULTIPLIER))
  let budgetBytes = ceiling
  if (configured !== undefined && configured !== '') {
    if (!/^[1-9][0-9]*$/.test(configured))
      throw new TypeError('CORE_DESKTOP_MEMORY_BUDGET_MIB must be a positive decimal integer')
    const mib = Number(configured)
    if (!Number.isSafeInteger(mib) || mib < MIN_DESKTOP_MEMORY_BUDGET_MIB || mib > ceiling / MIB)
      throw new TypeError('CORE_DESKTOP_MEMORY_BUDGET_MIB exceeds the detected desktop memory allowance')
    budgetBytes = mib * MIB
  }
  return Object.freeze({
    rendererBudgetBytes: budgetBytes,
    sampleIntervalMs: DEFAULT_MEMORY_SAMPLE_INTERVAL_MS,
    signalCooldownMs: DEFAULT_MEMORY_SIGNAL_COOLDOWN_MS,
  })
}

// app.getAppMetrics() reports memory.workingSetSize in kilobytes. Only the
// exact editor renderer process counts: plugin/prototype windows and the GPU
// or utility processes have no renderer-side trim API, so attributing them
// would emit pressure the renderer cannot relieve. Missing or malformed
// metrics fail closed as "no signal" instead of guessing.
export function rendererWorkingSetBytes(metrics, processId) {
  if (!Array.isArray(metrics) || metrics.length > 512) return undefined
  if (!Number.isSafeInteger(processId) || processId <= 0) return undefined
  let bytes = 0
  for (const metric of metrics) {
    if (!metric || typeof metric !== 'object' || metric.pid !== processId || metric.type !== 'Tab') continue
    const kilobytes = metric.memory?.workingSetSize
    if (!Number.isSafeInteger(kilobytes) || kilobytes <= 0 || kilobytes > Number.MAX_SAFE_INTEGER / 1024) return undefined
    bytes += kilobytes * 1024
  }
  return bytes > 0 ? bytes : undefined
}

function validateInterval(value, min, max, message) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TypeError(message)
}

// Bounded sampler. `metrics`, `processId`, `notify` and `now` are injected so
// tests exercise the exact production logic without Electron. `notify` receives
// only { level }, at most once per cooldown for an unchanged level; a level
// change may send immediately, so alternating samples stay bounded by the
// sample interval and repeated samples by the cooldown.
export function createMemoryGovernor({ policy, metrics, processId, notify, now = Date.now } = {}) {
  const budgetBytes = policy?.rendererBudgetBytes
  const sampleIntervalMs = policy?.sampleIntervalMs
  const signalCooldownMs = policy?.signalCooldownMs
  validateInterval(budgetBytes, MIN_DESKTOP_MEMORY_BUDGET_MIB * MIB, MAX_DESKTOP_MEMORY_BUDGET_MIB * MIB,
    'Invalid desktop renderer memory budget')
  validateInterval(sampleIntervalMs, MIN_MEMORY_SAMPLE_INTERVAL_MS, MAX_MEMORY_SAMPLE_INTERVAL_MS,
    'Invalid desktop memory sample interval')
  validateInterval(signalCooldownMs, MIN_MEMORY_SIGNAL_COOLDOWN_MS, MAX_MEMORY_SIGNAL_COOLDOWN_MS,
    'Invalid desktop memory signal cooldown')
  if (typeof metrics !== 'function' || typeof processId !== 'function' || typeof notify !== 'function' || typeof now !== 'function')
    throw new TypeError('Desktop memory governor requires metrics, processId, notify and now callbacks')
  const elevatedBytes = Math.ceil(budgetBytes * ELEVATED_PRESSURE_RATIO)
  let timer, samples = 0, signals = 0, lastLevel, lastSignalAt = -Infinity
  const sample = () => {
    let bytes
    try { bytes = rendererWorkingSetBytes(metrics(), processId()) } catch { return undefined }
    if (bytes === undefined) return undefined
    samples++
    const level = bytes >= budgetBytes ? 'over' : bytes >= elevatedBytes ? 'elevated' : undefined
    if (!level) { lastLevel = undefined; return undefined }
    const at = now()
    if (lastLevel === level && at - lastSignalAt < signalCooldownMs) return undefined
    try { notify(Object.freeze({ level })) } catch { return undefined }
    lastLevel = level
    lastSignalAt = at
    signals++
    return level
  }
  return {
    sample,
    start() {
      if (timer) return false
      timer = setInterval(sample, sampleIntervalMs)
      timer?.unref?.()
      return true
    },
    stop() {
      if (!timer) return false
      clearInterval(timer)
      timer = undefined
      return true
    },
    // Content-free in-memory counters only. Never logged by this module.
    status() { return Object.freeze({ samples, signals, level: lastLevel ?? 'none' }) }
  }
}