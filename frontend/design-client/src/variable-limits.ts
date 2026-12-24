import { resourceLimits } from './resource-budget'

/** Official Figma maximum modes per variable collection. */
export const MAX_VARIABLE_MODES = 40

/** Effective product limit: the official 40-mode ceiling, bounded by the
 * trusted host memory budget (whose floor is 40). */
export function variableModeLimit() {
  return Math.min(MAX_VARIABLE_MODES, resourceLimits().maxVariableModes)
}
