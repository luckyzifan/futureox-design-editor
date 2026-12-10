import { validGpuWorkingBudgetMiB } from '../render-policy'

const MiB = 1024 * 1024
export const DISPLAY_TEXTURE_BUDGET = 512 * MiB
export const MAX_DISPLAY_TEXTURE_BUDGET = 4096 * MiB

/** Host-owned display residency ceiling. Scales proportionally with an explicit
 * host `gpuWorkingBudgetMiB` while staying strictly bounded in [512 MiB, 4 GiB]. */
export function displayTextureBudgetBytes(gpuWorkingBudgetMiB?: number): number {
  if (gpuWorkingBudgetMiB === undefined) return DISPLAY_TEXTURE_BUDGET
  if (!validGpuWorkingBudgetMiB(gpuWorkingBudgetMiB)) {
    throw Error('Invalid GPU working budget for display residency')
  }
  return Math.max(DISPLAY_TEXTURE_BUDGET, Math.min(MAX_DISPLAY_TEXTURE_BUDGET, Math.floor(gpuWorkingBudgetMiB * MiB * 0.5)))
}

export function isDisplayBudgetError(error: unknown) {
  return /^(?:Error: )?GPU (?:display resident|linear display) budget exceeded(?:$|\s)/.test(String(error))
}
