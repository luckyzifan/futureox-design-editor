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

/** Float-image admission is a separate ledger from surface memory. Wrapped
 * worker text still names the same limit; exact export does not use this. */
export function isFloatImageBudgetError(error: unknown) {
  return /GPU 浮点图片内存预算超限/.test(String(error))
}
