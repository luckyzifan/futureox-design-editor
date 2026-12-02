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

/** The base already owns every unchanged value. Build and freeze just the
 * new node records, the copied node table and its document wrapper. */
export function captureImmutableTransforms(before: DesignDocument,
  transforms: readonly [string, Matrix][]): DesignDocument | undefined {
  if (!immutableDocument(before)) return
  const nodes = { ...before.nodes }
  for (const [id, input] of transforms) {
    if (!Object.hasOwn(before.nodes, id)) return
    const transform = captureImmutable(input)
    if (!transform) return
    const node = Object.freeze({ ...before.nodes[id], transform })
    immutable.add(node)
    Object.defineProperty(nodes, id, { value: node, enumerable: true, writable: true, configurable: true })
  }
  Object.freeze(nodes)
  immutable.add(nodes)
  const after = Object.freeze({ ...before, nodes })
  immutable.add(after)
  return after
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

export async function freezeOwnedDocumentInTasks(value: object, current: () => boolean) {
  try {
    const step = prepareFreeze(value, SLICE_BUDGET_MS)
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
  } catch (error) { if (error === unsupported) return false; throw error }
}
