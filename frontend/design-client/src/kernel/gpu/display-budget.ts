import { workingSetBudget } from './working-set-budget'

// The launch budget includes host-measured physical window demand. Share
// at most half with retained textures, bounded by the native surface ceiling.
export function displayTextureBudget(configuredMiB?: number) {
  const working = workingSetBudget(0, 0, false, 0, configuredMiB)
  return Math.min(512 * 1024 ** 2, Math.floor(working / 2))
}
export const DISPLAY_TEXTURE_BUDGET = displayTextureBudget()
export function isDisplayBudgetError(error: unknown) {
  return /^(?:Error: )?GPU (?:display resident|linear display) budget exceeded(?:$|\s)/.test(String(error))
}
