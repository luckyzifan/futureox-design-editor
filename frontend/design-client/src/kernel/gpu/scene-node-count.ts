// Published scene node tables keep a stable own enumerable string-key set for
// their lifetime. Builder-owned scratch copies may replace existing node values
// between poses, never add or remove keys. Keying by table identity retains
// neither old scenes nor node records.
const counts = new WeakMap<object, number>()

/** Exact Object.keys(nodes).length, computed once per scene node-table identity. */
export function sceneNodeCount(nodes: object): number {
  const cached = counts.get(nodes)
  if (cached !== undefined) return cached
  const count = Object.keys(nodes).length
  counts.set(nodes, count)
  return count
}
