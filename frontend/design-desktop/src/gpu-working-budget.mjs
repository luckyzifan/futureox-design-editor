// Launch-only admission ceiling. This does not allocate GPU memory, change
// device limits, or cap the whole application's memory and persistent caches.
// Strictly host-owned: derived only from trusted host env configuration or host
// OS memory telemetry, never from document payloads or caller request fields.
export const MIN_GPU_WORKING_BUDGET_MIB = 256
export const MAX_GPU_WORKING_BUDGET_MIB = 16384
const GiB = 1024 ** 3

export function parseGpuWorkingBudgetMiB(value) {
  if (value === undefined || value === 'auto') return undefined
  const invalid = () => new TypeError(`CORE_GPU_WORKING_BUDGET_MIB must be auto or a decimal integer from ${MIN_GPU_WORKING_BUDGET_MIB} to ${MAX_GPU_WORKING_BUDGET_MIB} MiB`)
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw invalid()
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_GPU_WORKING_BUDGET_MIB || budget > MAX_GPU_WORKING_BUDGET_MIB) throw invalid()
  return budget
}

export function selectGpuWorkingBudgetMiB(value, { platform, arch, total, available, constrained } = {}) {
  const configured = parseGpuWorkingBudgetMiB(value)
  if (configured !== undefined) return configured
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(available) || total <= 0 || available <= 0) return undefined
  const usable = constrained > 0 ? Math.min(available, constrained) : available
  if (platform === 'darwin' && arch === 'arm64') {
    // Apple Silicon reports unified memory. Scale the finite admission ceiling
    // with host physical and reclaimable memory while reserving OS headroom.
    if (total >= 64 * GiB && usable >= 16 * GiB) return 8192
    if (total >= 32 * GiB && usable >= 8 * GiB) return 4096
    if (total >= 16 * GiB && usable >= 4 * GiB) return 2048
    return undefined
  }
  if ((platform === 'win32' || platform === 'linux' || platform === 'darwin') && (arch === 'x64' || arch === 'arm64')) {
    // Host-adaptive bounded ceiling for desktop systems with ample RAM; never
    // suppresses 16+ GiB workstations below the renderer's 1024 MiB default.
    if (total >= 32 * GiB && usable >= 8 * GiB) return 2048
    if (total >= 16 * GiB && usable >= 4 * GiB) return 1024
    return undefined
  }
  return undefined
}
