import type { DesignDocument, Matrix } from './model'

/** Only graphs traversed here can be shared as immutable. A shallow freeze
 * from a caller neither proves the children immutable nor validates a document. */
const immutable = new WeakSet<object>()
const unsupported = Symbol('unsupported publication value')

const SLICE_BUDGET_MS = 12
const SLICE_CHECK_MASK = 511

function assertSupportedObject(value: object) {
  const prototype = Object.getPrototypeOf(value)
  if ((prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) ||
      Object.getOwnPropertySymbols(value).length !== 0) throw unsupported
}

export function immutableDocument(value: object) {
  return immutable.has(value) && Object.isFrozen(value)
}

/** Copy caller-owned additions while preserving already privately frozen branches. */
export function captureImmutable<T>(value: T): T | undefined {
  const copies = new WeakMap<object, object>()
  function copy(input: unknown, depth: number): unknown {
    if (typeof input === 'function' || typeof input === 'symbol') throw unsupported
    if (!input || typeof input !== 'object' || immutable.has(input)) return input
    if (depth > 256) throw unsupported
    const existing = copies.get(input)
    if (existing) return existing
    if (Array.isArray(input)) {
      assertSupportedObject(input)
      const len = input.length
      if (Object.getOwnPropertyNames(input).length !== len + 1) throw unsupported
      const target = new Array(len)
      copies.set(input, target)
      for (let i = 0; i < len; i++) {
        const desc = Object.getOwnPropertyDescriptor(input, i)
        if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
        Object.defineProperty(target, i, {
          value: copy(desc.value, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      Object.freeze(target)
      immutable.add(target)
      return target
    }
    const target = Object.create(Object.getPrototypeOf(input))
    copies.set(input, target)
    assertSupportedObject(input)
    const keys = Object.getOwnPropertyNames(input)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const desc = Object.getOwnPropertyDescriptor(input, key)
      if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
      Object.defineProperty(target, key, {
        value: copy(desc.value, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    Object.freeze(target)
    immutable.add(target)
    return target
  }
  try { return copy(value, 0) as T }
  catch (error) { if (error !== unsupported) throw error }
}

// A transform cannot insert, remove or reorder a key. Reuse the exact own-key
// order across this immutable lineage, without retaining any previous records.
const poseTableKeys = new WeakMap<DesignDocument['nodes'], readonly string[]>()

function copyPoseTable(source: DesignDocument['nodes']) {
  let keys = poseTableKeys.get(source)
  if (!keys) {
    keys = Object.keys(source)
    poseTableKeys.set(source, keys)
  }
  // The null prototype makes even "__proto__" an ordinary own data key.
  // Restore the plain object shape of object spread before publishing.
  const copy: DesignDocument['nodes'] = Object.create(null)
  for (let i = 0; i < keys.length; i++) copy[keys[i]] = source[keys[i]]
  Object.setPrototypeOf(copy, Object.prototype)
  poseTableKeys.set(copy, keys)
  return copy
}

// A worker handoff and the editor can ask for the same pose independently.
// Share only an exact, immutable node table. Each caller still publishes
// its own document and transition proof. No matrix or snapshot is pinned.
const latestPose = new WeakMap<DesignDocument, {
  ids: string[]
  nodes: WeakRef<DesignDocument['nodes']>
}>()

export function captureImmutableTransforms(before: DesignDocument,
  transforms: readonly [string, Matrix][]): DesignDocument | undefined {
  if (!immutableDocument(before)) return
  const prior = latestPose.get(before), shared = prior?.nodes.deref()
  let reuse = !!shared && prior?.ids.length === transforms.length
  const prepared: [string, Matrix][] = []
  for (const [id, input] of transforms) {
    if (!Object.hasOwn(before.nodes, id)) return
    const transform = captureImmutable(input)
    if (!transform) return
    if (reuse && shared && prior) {
      const previous = shared[id]?.transform
      reuse = prior.ids[prepared.length] === id && Array.isArray(previous) && Array.isArray(transform) &&
        previous.length === 6 && transform.length === 6 && Object.keys(transform).length === 6 &&
        Object.keys(previous).length === 6 && transform.every((v, i) => Object.is(v, previous[i]))
    }
    prepared.push([id, transform])
  }
  let nodes = reuse ? shared : undefined
  if (!nodes) {
    nodes = copyPoseTable(before.nodes)
    for (const [id, transform] of prepared) {
      const node = Object.freeze({ ...before.nodes[id], transform })
      immutable.add(node)
      Object.defineProperty(nodes, id, { value: node, enumerable: true, writable: true, configurable: true })
    }
    Object.freeze(nodes)
    immutable.add(nodes)
    if (prepared.length > 0 && prepared.length <= 4096)
      latestPose.set(before, { ids: prepared.map(pair => pair[0]), nodes: new WeakRef(nodes) })
  }
  const after = Object.freeze({ ...before, nodes })
  immutable.add(after)
  return after
}

/** Freeze only changed node records and altered root properties over an already
 * immutable base document, avoiding O(N) Object.defineProperty scans over
 * untouched nodes on scoped edits. */
export function captureImmutableTransition(
  before: DesignDocument,
  after: DesignDocument,
  changedIds: readonly string[],
): DesignDocument | undefined {
  if (!immutableDocument(before)) return
  try {
    assertSupportedObject(after)
    assertSupportedObject(after.nodes)
  } catch (error) {
    if (error === unsupported) return
    throw error
  }
  const rootCopy: Record<string, unknown> = {}
  const afterKeys = Object.getOwnPropertyNames(after)
  for (let i = 0; i < afterKeys.length; i++) {
    const key = afterKeys[i]
    if (key === 'nodes') continue
    const desc = Object.getOwnPropertyDescriptor(after, key)
    if (!desc || !desc.enumerable || !('value' in desc)) return
    const prevVal = (before as unknown as Record<string, unknown>)[key]
    const nextVal = Object.is(prevVal, desc.value) ? prevVal : captureImmutable(desc.value)
    if (nextVal === undefined && desc.value !== undefined) return
    Object.defineProperty(rootCopy, key, {
      value: nextVal,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  let nodes: DesignDocument['nodes']
  if (after.nodes === before.nodes || changedIds.length === 0) {
    if (after.nodes !== before.nodes && Object.keys(after.nodes).length !== Object.keys(before.nodes).length) return
    nodes = before.nodes
  } else {
    const table = { ...before.nodes }
    for (let i = 0; i < changedIds.length; i++) {
      const id = changedIds[i]
      if (!Object.hasOwn(after.nodes, id)) {
        delete table[id]
      } else if (after.nodes[id] !== before.nodes[id]) {
        const frozenNode = captureImmutable(after.nodes[id])
        if (!frozenNode) return
        Object.defineProperty(table, id, {
          value: frozenNode,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
    }
    if (Object.keys(table).length !== Object.keys(after.nodes).length) return
    Object.freeze(table)
    immutable.add(table)
    nodes = table
  }
  Object.defineProperty(rootCopy, 'nodes', {
    value: nodes,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  const frozenDoc = Object.freeze(rootCopy) as unknown as DesignDocument
  immutable.add(frozenDoc)
  return frozenDoc
}

function prepareFreeze(value: object, sliceBudgetMs = SLICE_BUDGET_MS) {
  const pending = [value], ordered: object[] = [], seen = new WeakSet<object>()
  const bounded = Number.isFinite(sliceBudgetMs)
  let scan = true
  return (): boolean => {
    const deadline = bounded ? performance.now() + sliceBudgetMs : Infinity
    let ticks = 0
    for (;;) {
      if (scan) {
        const next = pending.pop()
        if (!next) { scan = false; continue }
        if (immutable.has(next) || seen.has(next)) continue
        seen.add(next)
        ordered.push(next)
        assertSupportedObject(next)
        if (Array.isArray(next)) {
          const len = next.length
          if (Object.getOwnPropertyNames(next).length !== len + 1) throw unsupported
          for (let i = 0; i < len; i++) {
            const desc = Object.getOwnPropertyDescriptor(next, i)
            if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
            const child = desc.value
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        } else {
          const keys = Object.getOwnPropertyNames(next)
          for (let i = 0; i < keys.length; i++) {
            const desc = Object.getOwnPropertyDescriptor(next, keys[i])
            if (!desc || !desc.enumerable || !('value' in desc)) throw unsupported
            const child = desc.value
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        }
      } else {
        const next = ordered.pop()
        if (!next) return true
        Object.freeze(next)
        immutable.add(next)
      }
      if (bounded && (++ticks & SLICE_CHECK_MASK) === 0 && performance.now() >= deadline) return false
    }
  }
}

export function freezeOwnedDocument(value: object) {
  try {
    const step = prepareFreeze(value, Infinity)
    while (!step()) { /* synchronous private ownership transfer */ }
    return true
  } catch (error) { if (error === unsupported) return false; throw error }
}

function prepareTrustedJsonFreeze(value: object, sliceBudgetMs = SLICE_BUDGET_MS) {
  const pending = [value], ordered: object[] = [], seen = new WeakSet<object>()
  const bounded = Number.isFinite(sliceBudgetMs)
  let scan = true
  return (): boolean => {
    const deadline = bounded ? performance.now() + sliceBudgetMs : Infinity
    let ticks = 0
    for (;;) {
      if (scan) {
        const next = pending.pop()
        if (!next) { scan = false; continue }
        if (immutable.has(next) || seen.has(next)) continue
        seen.add(next)
        ordered.push(next)
        const prototype = Object.getPrototypeOf(next)
        if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) throw unsupported
        if (Array.isArray(next)) {
          const len = next.length
          for (let i = 0; i < len; i++) {
            const child = next[i]
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        } else {
          const keys = Object.keys(next)
          for (let i = 0; i < keys.length; i++) {
            const child = (next as Record<string, unknown>)[keys[i]]
            if (typeof child === 'function' || typeof child === 'symbol') throw unsupported
            if (child && typeof child === 'object') pending.push(child)
          }
        }
      } else {
        const next = ordered.pop()
        if (!next) return true
        Object.freeze(next)
        immutable.add(next)
      }
      if (bounded && (++ticks & SLICE_CHECK_MASK) === 0 && performance.now() >= deadline) return false
    }
  }
}

async function runFreezeTasks(step: () => boolean, current: () => boolean) {
  if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
  if (step()) return true
  const channel = typeof MessageChannel === 'function' ? new MessageChannel() : undefined
  try {
    for (;;) {
      await new Promise<void>(resolve => {
        if (channel) {
          channel.port1.onmessage = () => {
            channel.port1.onmessage = null
            resolve()
          }
          channel.port2.postMessage(null)
        } else {
          setTimeout(resolve, 0)
        }
      })
      if (!current()) throw new DOMException('文档准备已过期', 'AbortError')
      if (step()) return true
    }
  } finally {
    if (channel) {
      channel.port1.onmessage = null
      channel.port1.close()
      channel.port2.close()
    }
  }
}

export async function freezeOwnedDocumentInTasks(value: object, current: () => boolean) {
  try {
    return await runFreezeTasks(prepareFreeze(value, SLICE_BUDGET_MS), current)
  } catch (error) { if (error === unsupported) return false; throw error }
}

/** Fast-path deep freeze for documents freshly structured-cloned from an owned
 * preparation/import worker, avoiding millions of descriptor allocations. */
export async function freezeTrustedJsonDocumentInTasks(value: object, current: () => boolean) {
  try {
    return await runFreezeTasks(prepareTrustedJsonFreeze(value, SLICE_BUDGET_MS), current)
  } catch (error) { if (error === unsupported) return false; throw error }
}

/** Only immutable tables may carry this key-order proof. A pose already
 * shares its key list. A newly published scalar edit must prove the order
 * once before the history can rebuild a table from the next projection. */
export function sameHistoryTableOrder(a: DesignDocument['nodes'], b: DesignDocument['nodes']) {
  if (a === b) return true
  if (!immutable.has(a) || !immutable.has(b)) return false
  const keys = poseTableKeys.get(a) ?? Object.keys(a)
  if (keys === poseTableKeys.get(b)) return true
  let index = 0
  for (const key in b) if (Object.hasOwn(b, key) && keys[index++] !== key) return false
  if (index !== keys.length) return false
  poseTableKeys.set(a, keys)
  poseTableKeys.set(b, keys)
  return true
}

/** Restore exact authored rows, including optional nulls and unknown fields.
 * The caller owns a complete inverse for an unchanged table layout. */
export function restoreHistoryRows(base: DesignDocument, rows: ReadonlyMap<string, DesignDocument['nodes'][string]>) {
  if (!immutable.has(base.nodes)) throw Error('Invalid history projection base')
  const nodes = copyPoseTable(base.nodes)
  for (const [id, row] of rows) {
    if (!Object.hasOwn(nodes, id) || !immutable.has(row) || row.id !== id) throw Error('Invalid history projection row')
    nodes[id] = row
  }
  immutable.add(Object.freeze(nodes))
  return nodes
}
