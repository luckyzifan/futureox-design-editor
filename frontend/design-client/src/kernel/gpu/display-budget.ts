export const DISPLAY_TEXTURE_BUDGET = 512 * 1024 * 1024
export function isDisplayBudgetError(error: unknown) {
  return /^(?:Error: )?GPU (?:display resident|linear display) budget exceeded(?:$|\s)/.test(String(error))
}

/** Float-image admission is a separate ledger from surface memory. Wrapped
 * worker text still names the same limit; exact export does not use this. */
export function isFloatImageBudgetError(error: unknown) {
  return /GPU 浮点图片内存预算超限/.test(String(error))
}

