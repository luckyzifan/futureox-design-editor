/** Returns a safe exclusive end index that never splits a UTF-16 surrogate pair. */
export function safeTextEnd(text: string, end: number): number {
  const bounded = Math.max(0, Math.min(end, text.length))
  if (bounded <= 0 || bounded >= text.length) return bounded
  const last = text.charCodeAt(bounded - 1)
  return last >= 0xd800 && last <= 0xdbff ? bounded - 1 : bounded
}

/** Bounds text to at most `maxCodeUnits` without emitting a lone high surrogate. */
export function truncateText(text: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0 || !text) return ''
  if (text.length <= maxCodeUnits) return text
  return text.slice(0, safeTextEnd(text, maxCodeUnits))
}
