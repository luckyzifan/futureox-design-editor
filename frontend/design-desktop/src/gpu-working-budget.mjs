// Host-owned GPU working-budget policy. Unconfigured, 'auto', 'unlimited', and '0'
// impose no artificial static ceiling so the GPU can use full hardware capacity while
// host/Electron active memory reclamation cleans idle resources. Explicit positive
// integer MiB values (>= 256) still enforce a strict host cap with fail-closed validation.
export const MIN_GPU_WORKING_BUDGET_MIB = 256
export const UNLIMITED_GPU_WORKING_BUDGET_MIB = 0
export const MAX_GPU_WORKING_BUDGET_MIB = Math.floor(Number.MAX_SAFE_INTEGER / (1024 * 1024))

export function parseGpuWorkingBudgetMiB(value) {
  if (value === undefined || value === 'auto') return undefined
  if (value === 'unlimited' || value === '0') return UNLIMITED_GPU_WORKING_BUDGET_MIB
  const invalid = () => new TypeError('CORE_GPU_WORKING_BUDGET_MIB must be auto, unlimited, 0, or a decimal integer >= 256 MiB')
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) throw invalid()
  const budget = Number(value)
  if (!Number.isSafeInteger(budget) || String(budget) !== value || budget < MIN_GPU_WORKING_BUDGET_MIB || budget > MAX_GPU_WORKING_BUDGET_MIB) throw invalid()
  return budget
}

export function selectGpuWorkingBudgetMiB(value, _memory = {}) {
  // Never impose platform-specific 512 MiB / 2048 MiB static clamps on GPU usage.
  // When absent or 'auto', return undefined so both WebGPU and native wgpu run uncapped
  // by default; explicit host values (including 'unlimited' / '0' or >= 256 MiB) are honored.
  return parseGpuWorkingBudgetMiB(value)
}
