import { validGpuDisplayBudgetMiB } from '../render-policy'
const MiB = 1024 * 1024
/** Presented-texture ledger admission for interactive display. This bounds
 * resident presenter payloads and clipped replay only; exact exports and
 * readbacks keep their own device limits. 512 MiB is the historical default
 * for every host that does not supply a trusted display budget. */
export const DISPLAY_TEXTURE_BUDGET = 512 * MiB
/** Trusted host display budget in MiB, or the historical default. Invalid
 * values fail closed instead of silently widening presentation admission. */
export function displayTextureBudgetBytes(configuredMiB?: unknown): number {
  if (configuredMiB === undefined) return DISPLAY_TEXTURE_BUDGET
  if (!validGpuDisplayBudgetMiB(configuredMiB)) throw Error('Invalid GPU display budget')
  // Keep Number arithmetic: 2048 MiB is 2^31 bytes and stays exact.
  return configuredMiB * MiB
}
export function isDisplayBudgetError(error: unknown) {
  return /^(?:Error: )?GPU (?:display resident|linear display) budget exceeded(?:$|\s)/.test(String(error))
}
