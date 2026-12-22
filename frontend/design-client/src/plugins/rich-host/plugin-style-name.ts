/**
 * Stable style name projection for the Figma plugin snapshot/API.
 * Grouped styles keep their authored "group/name" text verbatim; a missing
 * name never becomes the literal string "undefined". Callers that split a
 * slash group must treat a flat name as its own full label, not append a
 * synthesized undefined group (#4637).
 */
export function pluginStyleName(value: unknown): string {
  if (typeof value !== 'string') return 'Style'
  return value.trim() ? value : 'Style'
}
