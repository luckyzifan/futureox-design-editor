// Launch-only admission ceiling. This does not allocate GPU memory, change
// device limits, or cap the whole application's memory and persistent caches.
export const MIN_GPU_WORKING_BUDGET_MIB = 256
export const MAX_GPU_WORKING_BUDGET_MIB = 4096
const MAX_GPU_WORKING_BUDGET_ABSOLUTE_MIB = 65536
const GiB = 1024 ** 3
const MIB = 1024 ** 2

export function maxGpuWorkingBudgetMiB({ platform = process.platform, total, available, constrained } = {}) {
  if (Number.isSafeInteger(constrained) && constrained > 0) {
    total = Number.isSafeInteger(total) && total > 0 ? Math.min(total, constrained) : constrained
  }
  if (!Number.isSafeInteger(total) || total <= 0) return MAX_GPU_WORKING_BUDGET_MIB
  const usable = available === undefined
    ? total
    : (Number.isSafeInteger(available) && available >= 0 ? available : 0)
  const derived = Math.floor(Math.min(total / 4, usable / 2) / MIB)
  // The Windows native sidecar accepts at most 4096 MiB even on large
  // workstations. RAM may narrow that launch limit but cannot widen it.
  const limit = platform === 'win32' ? MAX_GPU_WORKING_BUDGET_MIB : MAX_GPU_WORKING_BUDGET_ABSOLUTE_MIB
  return Math.max(MIN_GPU_WORKING_BUDGET_MIB, Math.min(limit, derived))
}

export function parseGpuWorkingBudgetMiB(value, maxMiB = MAX_GPU_WORKING_BUDGET_MIB) {
  if (value === undefined || value === 'auto') return undefined
  const invalid = () => new TypeError(`CORE_GPU_WORKING_BUDGET_MIB must be auto or a decimal integer from 256 to ${maxMiB} MiB`)
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw invalid()
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_GPU_WORKING_BUDGET_MIB || budget > maxMiB) throw invalid()
  return budget
}

function applyBatteryWorkingBudgetCap(budget, powerSnapshot) {
  if (budget === undefined) return undefined
  if (powerSnapshot?.state !== 'battery' || powerSnapshot?.adaptive !== true) return budget
  const reduced = Math.floor(budget / 2 / MIN_GPU_WORKING_BUDGET_MIB) * MIN_GPU_WORKING_BUDGET_MIB
  return Math.max(MIN_GPU_WORKING_BUDGET_MIB, reduced)
}

export function selectGpuWorkingBudgetMiB(value, { platform, arch, total, available, constrained, viewport, scaleFactor, powerSnapshot } = {}) {
  const configured = parseGpuWorkingBudgetMiB(value, maxGpuWorkingBudgetMiB({ platform, total, available, constrained }))
  if (configured !== undefined) return configured
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(available) || available < 0) return undefined
  const validConstrained = Number.isSafeInteger(constrained) && constrained > 0 ? constrained : undefined
  const usable = validConstrained !== undefined ? Math.min(available, validConstrained) : available
  if (platform === 'darwin' && arch === 'arm64') {
    // macOS reports unified memory. Allow a larger working set only when
    // startup has enough reclaimable memory for both the renderer and the OS.
    const base = total >= 16 * GiB && usable >= 4 * GiB ? 2048 : undefined
    return applyBatteryWorkingBudgetCap(base, powerSnapshot)
  }
  // Linux shares the launch-only surface calculation bounded by the host
  // memory envelope (`maxGpuWorkingBudgetMiB` and `min(total/16, usable/4)`).
  // The preliminary check runs before window placement (`viewport === undefined`).
  const linux = platform === 'linux' && viewport !== undefined
  if ((platform === 'win32' || linux) && (arch === 'x64' || arch === 'arm64')) {
    // Use only the host's launch geometry. A document or an oversized
    // export must never authorize a larger budget. Keep at least 3/4 of the
    // available memory outside this ceiling, rounded down to 256 MiB steps.
    const step = MIN_GPU_WORKING_BUDGET_MIB
    if (total < 16 * GiB || usable < 4 * GiB || !Number.isSafeInteger(usable)) return step
    const ceiling = Math.min(maxGpuWorkingBudgetMiB({ platform, total, available: usable, constrained: validConstrained }),
      Math.floor(Math.min(total / 16, usable / 4) / (step * 1024 ** 2)) * step)
    const { width, height } = viewport ?? {}
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
        !Number.isFinite(scaleFactor) || scaleFactor <= 0) {
      return applyBatteryWorkingBudgetCap(512, powerSnapshot)
    }
    // Allow six simultaneous 16-byte intermediate surfaces at display DPR.
    const pixels = Math.ceil(width * scaleFactor) * Math.ceil(height * scaleFactor)
    if (!Number.isSafeInteger(pixels) || pixels <= 0) {
      return applyBatteryWorkingBudgetCap(512, powerSnapshot)
    }
    const demand = Math.ceil(pixels * 96 / (step * 1024 ** 2)) * step
    return applyBatteryWorkingBudgetCap(Math.min(ceiling, Math.max(512, demand)), powerSnapshot)
  }
  return undefined
}
