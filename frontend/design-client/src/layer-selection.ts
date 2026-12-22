function stripSelectedDescendants(ids: readonly string[], parents?: ReadonlyMap<string, string>): string[] {
  if (!parents || ids.length < 2) return [...ids]
  const selected = new Set(ids)
  return ids.filter(id => {
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) {
      if (selected.has(parent)) return false
    }
    return true
  })
}

export function layerSelection(rows: readonly string[], selection: readonly string[], target: string, anchor: string | null,
  modifiers: { range?: boolean; toggle?: boolean; family?: ReadonlySet<string>; parents?: ReadonlyMap<string, string>; index?: ReadonlyMap<string, number> } = {}): string[] {
  // A supplied index is complete for `rows` (first-wins), so missing ids are -1.
  const end = modifiers.index ? modifiers.index.get(target) ?? -1 : rows.indexOf(target),
    start = anchor ? (modifiers.index ? modifiers.index.get(anchor) ?? -1 : rows.indexOf(anchor)) : -1
  if (modifiers.range && start >= 0 && end >= 0) {
    const range = rows.slice(Math.min(start, end), Math.max(start, end) + 1)
    const combined = modifiers.toggle ? [...new Set([...selection, ...range])] : range
    return stripSelectedDescendants(combined, modifiers.parents)
  }
  if (modifiers.toggle) return selection.includes(target)
    ? selection.filter((id) => id !== target)
    : [...selection.filter(id => !modifiers.family?.has(id)), target]
  return [target]
}
