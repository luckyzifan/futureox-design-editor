// Published documents have immutable enumerable keys. Keep neither old
// tables nor their nodes alive after the last snapshot is released.
const counts = new WeakMap<object, number>() as WeakMap<object, number> & {
  getOrInsertComputed(key: object, compute: (key: object) => number): number
}
const countKeys = (nodes: object) => Object.keys(nodes).length

function insert(nodes: object) {
  const count = countKeys(nodes)
  counts.set(nodes, count)
  return count
}

/** Use one native lookup on supported runtimes, including for cached zero.
 * The alternate path shares the same store with proven edit counts. */
export const documentNodeCount = typeof counts.getOrInsertComputed === 'function'
  ? (nodes: object) => counts.getOrInsertComputed(nodes, countKeys)
  : (nodes: object) => counts.get(nodes) ?? insert(nodes)

/** Seed a proven count for a freshly built table before publishing it. */
export function rememberDocumentNodeCount(nodes: object, count: number): void {
  counts.set(nodes, count)
}
