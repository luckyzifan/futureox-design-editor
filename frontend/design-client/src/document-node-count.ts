// Published documents are immutable snapshots, so a node table's own
// enumerable string-key count is stable for its lifetime. Keying by table
// identity retains neither old documents nor node records.
const counts = new WeakMap<object, number>()

/** Exact Object.keys(nodes).length, computed once per node-table identity. */
export function documentNodeCount(nodes: object): number {
  const cached = counts.get(nodes)
  if (cached !== undefined) return cached
  const count = Object.keys(nodes).length
  counts.set(nodes, count)
  return count
}

/** Seed a proven count for a freshly built table before publishing it. */
export function rememberDocumentNodeCount(nodes: object, count: number): void {
  counts.set(nodes, count)
}
