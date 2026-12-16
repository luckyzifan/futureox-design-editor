import { Immer, current, isDraft, enablePatches } from 'immer'
// Patch listeners are used only by the authored-document producer below.
enablePatches()
const drafting = new Immer({ autoFreeze: false })
export const produceDraft = drafting.produce
export const produceDraftWithPatches = drafting.produceWithPatches
const objectKeys = Object.keys
const hasOwnProperty = Object.hasOwn
const getPrototypeOf = Object.getPrototypeOf
const defineProperty = Object.defineProperty
const isArray = Array.isArray
const objectPrototype = Object.prototype
const zeroKey = '0'
const fallback = Symbol('cloneValueFallback')
/** Clone the JSON-like authored data graph directly. Unsupported values,
 * non-plain objects, sparse/extra-key arrays and nested drafts fall back to
 * structuredClone for exact native cloning and error behavior. */
function clonePlain(value: unknown, memo: Map<object, unknown>): unknown {
  if (value === null || typeof value !== 'object') {
    const type = typeof value
    return type === 'function' || type === 'symbol' ? fallback : value
  }
  const existing = memo.get(value)
  if (existing !== undefined) return existing
  if (isDraft(value)) return fallback
  if (isArray(value)) {
    const array = value as unknown[],
      length = array.length,
      keys = objectKeys(array)
    if (
      keys.length !== length ||
      (length > 0 && (keys[0] !== zeroKey || keys[length - 1] !== String(length - 1)))
    )
      return fallback
    const result: unknown[] = new Array(length)
    memo.set(array, result)
    for (let i = 0; i < length; i++) {
      const cloned = clonePlain(array[i], memo)
      if (cloned === fallback) return fallback
      result[i] = cloned
    }
    return result
  }
  if (getPrototypeOf(value) !== objectPrototype) return fallback
  if (hasOwnProperty(value, 'callee')) return fallback
  const result: Record<string, unknown> = {}
  memo.set(value, result)
  for (const key in value) {
    if (!hasOwnProperty(value, key)) continue
    const cloned = clonePlain((value as Record<string, unknown>)[key], memo)
    if (cloned === fallback) return fallback
    if (key === '__proto__')
      defineProperty(result, key, {
        value: cloned,
        writable: true,
        enumerable: true,
        configurable: true,
      })
    else result[key] = cloned
  }
  return result
}
export function cloneValue<T>(value: T): T {
  const source = isDraft(value as object) ? current(value as object) : value
  const cloned = clonePlain(source, new Map<object, unknown>())
  return (cloned === fallback ? structuredClone(source) : cloned) as T
}
