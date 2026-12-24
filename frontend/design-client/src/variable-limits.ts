import { MAX_DOCUMENT_VARIABLE_MODES, resourceLimits } from './resource-budget'

/** Editing observes both the document format limit and the host memory budget. */
export const MAX_VARIABLE_MODES = MAX_DOCUMENT_VARIABLE_MODES

export function variableModeLimit() {
  return Math.min(MAX_DOCUMENT_VARIABLE_MODES, resourceLimits().maxVariableModes)
}
