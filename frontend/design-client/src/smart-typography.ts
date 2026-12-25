/** Pure smart quotes and typographic symbol replacement for Figma inline text editing. */

const OPENING_BEFORE = /(?:^|[\s(\[{—–\n\r\u2028\u2029])$/

export type SmartTypographyResult = {
  text: string
  caret: number
}

/**
 * Inspects a single typed character insertion and returns the typographically
 * substituted text + caret when smart quotes/symbols apply, or null when no
 * substitution should occur (deletions, multi-char pastes, or non-matching chars).
 */
export function applySmartTypographyEdit(
  previous: string,
  next: string,
  caret: number,
): SmartTypographyResult | null {
  if (next.length !== previous.length + 1) return null
  if (caret <= 0 || caret > next.length) return null
  const insertedIndex = caret - 1
  if (previous.slice(0, insertedIndex) !== next.slice(0, insertedIndex) ||
      previous.slice(insertedIndex) !== next.slice(caret)) {
    return null
  }
  const ch = next[insertedIndex]
  const before = next.slice(0, insertedIndex)
  const after = next.slice(caret)

  if (ch === '"') {
    const replacement = OPENING_BEFORE.test(before) ? '\u201c' : '\u201d'
    return { text: before + replacement + after, caret }
  }
  if (ch === "'") {
    const replacement = OPENING_BEFORE.test(before) ? '\u2018' : '\u2019'
    return { text: before + replacement + after, caret }
  }
  if (ch === '-' && before.endsWith('-')) {
    return { text: before.slice(0, -1) + '\u2014' + after, caret: caret - 1 }
  }
  if (ch === '.' && before.endsWith('..')) {
    return { text: before.slice(0, -2) + '\u2026' + after, caret: caret - 2 }
  }
  return null
}
