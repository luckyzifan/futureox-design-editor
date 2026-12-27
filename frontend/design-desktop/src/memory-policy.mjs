// Trusted host-owned desktop memory governance. The renderer working-set
// budget derives only from the same startup memory allowance as the document
// capacity; documents, renderer IPC and callers can never widen it. Every
// sample and signal is content-free: no pids, paths, byte counts or payloads
// leave this module, and the only timer is one bounded interval stopped with
// the window.
const MIB = 1024 * 1024

export const MIN_DESKTOP_MEMORY_BUDGET_MIB = 512
export const MAX_DESKTOP_MEMORY_BUDGET_MIB = 8192
export const MAX_DESKTOP_MEMORY_BUDGET_ABSOLUTE_MIB = 65536
const MAX_DOCUMENT_MEMORY_BYTES = 4 * 1024 * MIB
export function desktopMemoryBudgetCeilingMib({ total, available, constrained } = {}) {
  if (constrained !== undefined && (!Number.isSafeInteger(constrained) || constrained < MIB)) {
    throw new TypeError('Invalid desktop memory constraint')
  }
  const valid = value => Number.isSafeInteger(value) && value > 0
  const samples = [total, available, constrained].filter(valid)
  // With no measurements there is no evidence for an expanded allowance.
  if (!samples.length) return 1024
  const headroom = Math.min(...samples)
  if (headroom < MIB) throw new TypeError('Invalid desktop memory constraint')
  const usableMib = Math.max(1, Math.floor(headroom * 0.75 / MIB))
  const derived = valid(total) ? Math.floor(total / (4 * MIB)) : 0
  return Math.min(usableMib, MAX_DESKTOP_MEMORY_BUDGET_ABSOLUTE_MIB,
    Math.max(MAX_DESKTOP_MEMORY_BUDGET_MIB, derived))
}
export const RENDERER_BUDGET_DOCUMENT_MULTIPLIER = 2
export const ELEVATED_PRESSURE_RATIO = 0.8
export const MIN_MEMORY_SAMPLE_INTERVAL_MS = 15_000
export const MAX_MEMORY_SAMPLE_INTERVAL_MS = 600_000
export const DEFAULT_MEMORY_SAMPLE_INTERVAL_MS = 60_000
export const MIN_MEMORY_SIGNAL_COOLDOWN_MS = 30_000
export const MAX_MEMORY_SIGNAL_COOLDOWN_MS = 900_000
export const DEFAULT_MEMORY_SIGNAL_COOLDOWN_MS = 120_000

export function selectMemoryGovernorPolicy({ documentMemoryBytes, configured, total, available, constrained } = {}) {
  if (!Number.isSafeInteger(documentMemoryBytes) || documentMemoryBytes < MIB || documentMemoryBytes > MAX_DOCUMENT_MEMORY_BYTES)
    throw new TypeError('Invalid trusted document memory allowance')
  const memoryCeilingMib = desktopMemoryBudgetCeilingMib({ total, available, constrained })
  const sampleHeadroom = [total, available, constrained].filter(value => Number.isSafeInteger(value) && value > 0)
  const hostShare = sampleHeadroom.length ? Math.floor(Math.min(...sampleHeadroom) * 0.25) : 0
  const groupCeiling = memoryCeilingMib * MIB
  const ceiling = Math.min(groupCeiling,
    Math.max(MIN_DESKTOP_MEMORY_BUDGET_MIB * MIB, documentMemoryBytes * RENDERER_BUDGET_DOCUMENT_MULTIPLIER, hostShare))
  let budgetBytes = ceiling
  if (configured !== undefined && configured !== '') {
    if (!/^[1-9][0-9]*$/.test(configured))
      throw new TypeError('CORE_DESKTOP_MEMORY_BUDGET_MIB must be a positive decimal integer')
    const mib = Number(configured)
    if (!Number.isSafeInteger(mib) || mib < MIN_DESKTOP_MEMORY_BUDGET_MIB || mib > ceiling / MIB)
      throw new TypeError('CORE_DESKTOP_MEMORY_BUDGET_MIB exceeds the detected desktop memory allowance')
    budgetBytes = mib * MIB
  }
  // Count editor, browser, GPU and preparation utilities as one additional
  // pressure signal. Keep one quarter of measured startup headroom outside
  // it. The renderer-only threshold still applies independently.
  const groupBudgetBytes = Math.min(groupCeiling, Math.floor(1.5 * budgetBytes))
  return Object.freeze({
    rendererBudgetBytes: budgetBytes,
    groupBudgetBytes,
    // Preload admits 1..8. Large host budgets must not widen the opt-in
    // pool beyond that limit or prevent both CPU and GPU windows starting.
    cpuTileWorkers: Math.min(8, Math.max(1, Math.floor(Math.min(budgetBytes, groupBudgetBytes) / (1024 * MIB)))),
    sampleIntervalMs: DEFAULT_MEMORY_SAMPLE_INTERVAL_MS,
    signalCooldownMs: DEFAULT_MEMORY_SIGNAL_COOLDOWN_MS,
  })
}

export function rendererWorkingSetBytes(metrics, processId) {
  if (!Array.isArray(metrics) || metrics.length > 512) return undefined
  if (!Number.isSafeInteger(processId) || processId <= 0) return undefined
  let bytes = 0
  for (const metric of metrics) {
    if (!metric || typeof metric !== 'object' || metric.pid !== processId || metric.type !== 'Tab') continue
    const kilobytes = metric.memory?.workingSetSize
    if (!Number.isSafeInteger(kilobytes) || kilobytes <= 0 || kilobytes > Number.MAX_SAFE_INTEGER / 1024) return undefined
    bytes += kilobytes * 1024
    if (!Number.isSafeInteger(bytes)) return undefined
  }
  return bytes > 0 ? bytes : undefined
}

function desktopWorkingSetBytes(metrics, editor, rendererBytes) {
  let total = rendererBytes
  const counted = new Set([editor])
  for (const metric of metrics) {
    if (!Number.isSafeInteger(metric?.pid) || metric.pid <= 0 || counted.has(metric.pid)) continue
    if (!(metric.type === 'Browser' && metric.pid === process.pid) &&
        metric.type !== 'GPU' && !(metric.type === 'Utility' && metric.name === 'design-prepare')) continue
    const kb = metric.memory?.workingSetSize
    if (!Number.isSafeInteger(kb) || kb <= 0 || !Number.isSafeInteger(total + kb * 1024)) continue
    counted.add(metric.pid)
    total += kb * 1024
  }
  return total
}

function validateInterval(value, min, max, message) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TypeError(message)
}

export function createMemoryGovernor({ policy, metrics, processId, notify, onLevel, now = Date.now } = {}) {
  const budgetBytes = policy?.rendererBudgetBytes
  const groupBudget = policy?.groupBudgetBytes
  if (groupBudget !== undefined) validateInterval(groupBudget, MIB,
    MAX_DESKTOP_MEMORY_BUDGET_ABSOLUTE_MIB * MIB, 'Invalid desktop aggregate budget')
  const sampleIntervalMs = policy?.sampleIntervalMs
  const signalCooldownMs = policy?.signalCooldownMs
  // The 512 MiB minimum applies to configuration. A measured hard constraint
  // may force a smaller pressure threshold, never a wider one.
  validateInterval(budgetBytes, groupBudget === undefined ? MIN_DESKTOP_MEMORY_BUDGET_MIB * MIB : MIB,
    groupBudget ?? MAX_DESKTOP_MEMORY_BUDGET_ABSOLUTE_MIB * MIB,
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
    let level
    try {
      const snapshot = metrics(), editor = processId()
      const bytes = rendererWorkingSetBytes(snapshot, editor)
      if (bytes === undefined) return undefined
      const aggregate = groupBudget === undefined ? 0 : desktopWorkingSetBytes(snapshot, editor, bytes)
      if (bytes >= budgetBytes || groupBudget !== undefined && aggregate >= groupBudget) level = 'over'
      else if (bytes >= elevatedBytes || groupBudget !== undefined && aggregate >= groupBudget * ELEVATED_PRESSURE_RATIO) level = 'elevated'
      onLevel?.(level ?? 'none')
    } catch { return undefined }
    samples++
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
    status() { return Object.freeze({ samples, signals, level: lastLevel ?? 'none' }) }
  }
}

// The governor outlives individual transfers. Closing a window retires its
// sampler without resetting reservations still held by a terminating child.
export function startDesktopMemoryGovernor(app, window, policy, transfers, largeDocuments) {
  const governor = createMemoryGovernor({
    policy,
    metrics: () => app.getAppMetrics?.(),
    processId: () => window.webContents.getOSProcessId?.(),
    onLevel: level => transfers.pressure(level),
    notify: ({ level }) => {
      largeDocuments.clearRememberedScenes()
      if (!window.isDestroyed()) window.webContents.send('design-desktop:memory-pressure', { level })
    },
  })
  governor.start()
  return governor
}
