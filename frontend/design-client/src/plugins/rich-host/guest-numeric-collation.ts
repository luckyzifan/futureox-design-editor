/** Guest-only fallback for the ASCII-digit numeric option with no explicit locale. */
export const GUEST_NUMERIC_COLLATION = String.raw`
// QuickJS without Intl collation ignores the explicit numeric opt-in.
;(function installDefaultNumericCollation() {
  const compare = String.prototype.localeCompare
  if (compare.call('2', '10', undefined, { numeric: true }) < 0) return
  function numericPart(a, b) {
    const x = a.replace(/^0+(?=[0-9])/, ''), y = b.replace(/^0+(?=[0-9])/, '')
    return x.length - y.length || (x === y ? 0 : x < y ? -1 : 1)
  }
  function localeCompare(that) {
    'use strict'
    const locales = arguments[1], options = arguments[2]
    if (locales !== undefined || typeof this !== 'string' || typeof that !== 'string' ||
        options == null || typeof options !== 'object')
      return compare.call(this, that, locales, options)
    const proto = Object.getPrototypeOf(options)
    const numeric = Object.getOwnPropertyDescriptor(options, 'numeric')
    if ((proto !== null && proto !== Object.prototype) || !numeric || numeric.value !== true ||
        Reflect.ownKeys(options).length !== 1)
      return compare.call(this, that, locales, options)
    const a = this, b = that
    const left = a.match(/[0-9]+|[^0-9]+/g) || []
    const right = b.match(/[0-9]+|[^0-9]+/g) || []
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const x = left[i], y = right[i]
      const r = /^[0-9]/.test(x) && /^[0-9]/.test(y) ? numericPart(x, y) : compare.call(x, y)
      if (r !== 0) return r
    }
    return left.length - right.length
  }
  Object.defineProperty(String.prototype, 'localeCompare', { value: localeCompare, configurable: true, writable: true })
})()

`
