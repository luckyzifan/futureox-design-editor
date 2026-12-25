import type { ReactNode } from 'react'

/** Shared literal match highlighting for command-bar and asset-picker rows.
 * Tokens are matched by index rather than a regular expression so user text
 * (including `[` or `\`) is never interpreted as a pattern. */
export function searchMatchTokens(query: string): string[] {
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const part of query.trim().split(/\s+/)) {
    const token = part.toLocaleLowerCase()
    if (!token || seen.has(token)) continue
    seen.add(token)
    tokens.push(token)
  }
  return tokens.sort((a, b) => b.length - a.length)
}

export function highlightSearchMatch(text: string, query: string, className = 'search-match'): ReactNode {
  const tokens = searchMatchTokens(query)
  if (!tokens.length || !text) return text
  const haystack = text.toLocaleLowerCase()
  const ranges: { start: number; end: number }[] = []
  for (const token of tokens) {
    let from = 0
    while (from <= haystack.length - token.length) {
      const at = haystack.indexOf(token, from)
      if (at < 0) break
      ranges.push({ start: at, end: at + token.length })
      from = at + Math.max(1, token.length)
    }
  }
  if (!ranges.length) return text
  ranges.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: { start: number; end: number }[] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [index, range] of merged.entries()) {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start))
    parts.push(<mark key={index} className={className}>{text.slice(range.start, range.end)}</mark>)
    cursor = range.end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}
