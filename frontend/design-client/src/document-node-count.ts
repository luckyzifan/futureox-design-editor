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


/** Union node counts across the scene tables rendered by one preview request. */
export function createSceneNodeTally() {
  const tables: Record<string, unknown>[] = []
  let union: Set<string> | undefined
  return {
    add(table: Record<string, unknown>) {
      if (tables.includes(table)) return
      tables.push(table)
      if (tables.length === 1) return
      if (!union) {
        union = new Set()
        for (const seen of tables) for (const id in seen) if (Object.hasOwn(seen, id)) union.add(id)
      } else {
        for (const id in table) if (Object.hasOwn(table, id)) union.add(id)
      }
    },
    count() {
      return union ? union.size : tables.length ? documentNodeCount(tables[0]!) : 0
    },
  }
}
