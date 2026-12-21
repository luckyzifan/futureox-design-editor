const STALE_OVERRIDE_DETAIL = /^Sketch stale override ignored \(retained for export\): instance "(.*)" \(([^()]+)\) -> `([^`]+)` \(target layer `([^`]+)` not in symbol tree\)\.$/s
const MISSING_SWAP = /^Sketch nested replacement ([A-Fa-f0-9-]{36}) is missing\. The original symbol is used and the override retained for export\.$/
const STALE_OVERRIDE_SUMMARY = /^Sketch stale overrides: (\d+) additional historical override records across (\d+) instances did not take effect and remain preserved on their parent instances\.$/

export function isStaleOverrideWarning(message: string): boolean {
  return MISSING_SWAP.test(message) || STALE_OVERRIDE_DETAIL.test(message) || STALE_OVERRIDE_SUMMARY.test(message)
}

const ROUTINE_COMPATIBILITY_WARNINGS = [
  'Sketch: operand boolean flags remain source metadata',
  'Sketch: zero-sized layers use a minimum selection box',
]

/** Keep notices about visual changes, editing limits and export settings visible. */
export function isActionableImportWarning(message: string): boolean {
  const trimmed = message.trim()
  if (!trimmed) return false
  return !ROUTINE_COMPATIBILITY_WARNINGS.some(prefix => trimmed.startsWith(prefix))
}

export function actionableImportWarnings(warnings: readonly string[]): string[] {
  return warnings.filter(isActionableImportWarning)
}
