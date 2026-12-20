export function layerSelection(rows: readonly string[], selection: readonly string[], target: string, anchor: string | null,
  modifiers: { range?: boolean; toggle?: boolean; family?: ReadonlySet<string>; index?: ReadonlyMap<string, number> } = {}): string[] {
  // A supplied index is complete for `rows` (first-wins), so missing ids are -1.
  const end = modifiers.index ? modifiers.index.get(target) ?? -1 : rows.indexOf(target),
    start = anchor ? (modifiers.index ? modifiers.index.get(anchor) ?? -1 : rows.indexOf(anchor)) : -1
  if (modifiers.range && start >= 0 && end >= 0) {
    const range = rows.slice(Math.min(start, end), Math.max(start, end) + 1)
    return modifiers.toggle ? [...new Set([...selection, ...range])] : range
  }
  if (modifiers.toggle) return selection.includes(target)
    ? selection.filter((id) => id !== target)
    : [...selection.filter(id => !modifiers.family?.has(id)), target]
  return [target]
}
