/** Pure smart quotes and typographic symbol replacement for Figma inline text editing. */

const OPENING_BEFORE = /(?:^|[\s(\[{—–\u201c\u2018\uFF08\u3010\u300C\u300E\u300A\u3008\u3014\uFF5B\uFF3B\n\r\u2028\u2029])$/

export type SmartTypographyResult = {
  text: string
  caret: number
}

/**
 * Inspects a single typed character insertion (or single-character selection
 * replacement) and returns the typographically substituted text + caret when
 * smart quotes/symbols apply, or null when no substitution should occur
 * (deletions, multi-char pastes, or non-matching chars).
 */
export function applySmartTypographyEdit(
  previous: string,
  next: string,
  caret: number,
  replacedRange?: readonly [number, number] | null,
): SmartTypographyResult | null {
  if (caret <= 0 || caret > next.length) return null
  if (next.length > previous.length + 1) return null
  const insertedIndex = caret - 1
  const before = next.slice(0, insertedIndex)
  const after = next.slice(caret)
  const tailStart = previous.length - after.length
  if (tailStart < insertedIndex) return null
  if (previous.slice(0, insertedIndex) !== before || previous.slice(tailStart) !== after) {
    return null
  }
  const ch = next[insertedIndex]
  if (replacedRange) {
    const rStart = Math.min(replacedRange[0], replacedRange[1])
    const rEnd = Math.max(replacedRange[0], replacedRange[1])
    if (insertedIndex !== rStart || tailStart !== rEnd) return null
  } else if (next.length <= previous.length) {
    // Without an explicit pre-edit selection range, distinguish replacing a
    // selection with one typed char from a pure deletion at caret (where the
    // char immediately before caret was already unchanged in `previous`).
    if (previous[insertedIndex] === ch) return null
  }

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
