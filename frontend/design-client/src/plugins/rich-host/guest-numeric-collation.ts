/** Guest-only fallback for default-locale Intl.Collator options without Intl collation. */
export const GUEST_NUMERIC_COLLATION = String.raw`
// QuickJS without Intl collation ignores localeCompare option objects.
;(function installDefaultCollation() {
  const compare = String.prototype.localeCompare
  if (compare.call('2', '10', undefined, { numeric: true }) < 0 &&
      compare.call('Color 2', 'Color 10', undefined, { numeric: true, sensitivity: 'base' }) < 0 &&
      compare.call('cafe', 'café', undefined, { sensitivity: 'base' }) === 0 &&
      compare.call('a', 'A', undefined, { sensitivity: 'base' }) === 0) return
  const SENSITIVITIES = { base: true, accent: true, case: true, variant: true }
  const CASE_FIRST = { upper: true, lower: true, false: true }
  const USAGES = { sort: true, search: true }
  const KNOWN = {
    numeric: true, sensitivity: true, caseFirst: true, ignorePunctuation: true, usage: true,
  }
  const MAX_OPTIONS = 64
  const MARKS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g
  const PUNCTUATION = /[\u0000-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u00bf\u2000-\u206f\u3000-\u303f\uff00-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/g
  function codeCompare(a, b) {
    return a === b ? 0 : a < b ? -1 : 1
  }
  function decomposed(value) {
    try {
      return typeof value.normalize === 'function' ? value.normalize('NFD') : value
    } catch (error) {
      return value
    }
  }
  function stripMarks(value) {
    return decomposed(value).replace(MARKS, '')
  }
  function baseKey(value) {
    return stripMarks(value).toLowerCase()
  }
  function accentKey(value) {
    return decomposed(value).toLowerCase()
  }
  function caseKey(value, upperFirst) {
    const text = stripMarks(value)
    let key = ''
    for (const ch of text) {
      const lower = ch.toLowerCase(), upper = ch.toUpperCase()
      if (lower !== upper) {
        if (ch === upper) key += upperFirst ? '0' : '1'
        else if (ch === lower) key += upperFirst ? '1' : '0'
        else key += '2'
        key += lower
      } else {
        key += '2' + ch
      }
    }
    return key
  }
  function numericPart(a, b) {
    const x = a.replace(/^0+(?=[0-9])/, ''), y = b.replace(/^0+(?=[0-9])/, '')
    return x.length - y.length || (x === y ? 0 : x < y ? -1 : 1)
  }
  function compareLevel(left, right, options, level) {
    const count = Math.min(left.length, right.length)
    for (let i = 0; i < count; i++) {
      const x = left[i], y = right[i]
      const bothDigits = options.numeric && /^[0-9]/.test(x) && /^[0-9]/.test(y)
      if (bothDigits) {
        if (level === 0) {
          const numeric = numericPart(x, y)
          if (numeric !== 0) return numeric
        }
        continue
      }
      let result
      if (level === 0) result = codeCompare(baseKey(x), baseKey(y))
      else if (level === 1) result = codeCompare(accentKey(x), accentKey(y))
      else result = codeCompare(caseKey(x, options.caseFirst === 'upper'), caseKey(y, options.caseFirst === 'upper'))
      if (result !== 0) return result
    }
    return level === 0 ? left.length - right.length : 0
  }
  function compareTokens(a, b, options) {
    const left = a.match(/[0-9]+|[^0-9]+/g) || []
    const right = b.match(/[0-9]+|[^0-9]+/g) || []
    const primary = compareLevel(left, right, options, 0)
    if (primary !== 0) return primary
    const sensitivity = options.sensitivity
    if (sensitivity === 'base') return 0
    if (sensitivity === 'case') return compareLevel(left, right, options, 2)
    const secondary = compareLevel(left, right, options, 1)
    if (secondary !== 0 || sensitivity === 'accent') return secondary
    return compareLevel(left, right, options, 2)
  }
  function parseOptions(options) {
    const proto = Object.getPrototypeOf(options)
    if (proto !== null && proto !== Object.prototype) return null
    const keys = Reflect.ownKeys(options)
    if (keys.length > MAX_OPTIONS) return null
    const values = Object.create(null)
    let recognized = false
    for (const key of keys) {
      if (typeof key !== 'string' || !KNOWN[key]) continue
      const descriptor = Object.getOwnPropertyDescriptor(options, key)
      if (!descriptor || !('value' in descriptor)) return null
      values[key] = descriptor.value
      recognized = true
    }
    if (!recognized) return null
    const parsed = {
      numeric: values.numeric === undefined ? false : !!values.numeric,
      sensitivity: 'variant',
      caseFirst: 'false',
      ignorePunctuation: values.ignorePunctuation === undefined ? false : !!values.ignorePunctuation,
    }
    if (values.sensitivity !== undefined) {
      if (typeof values.sensitivity !== 'string' || !SENSITIVITIES[values.sensitivity])
        throw new RangeError('Invalid sensitivity value')
      parsed.sensitivity = values.sensitivity
    }
    if (values.caseFirst !== undefined) {
      if (typeof values.caseFirst !== 'string' || !CASE_FIRST[values.caseFirst])
        throw new RangeError('Invalid caseFirst value')
      parsed.caseFirst = values.caseFirst
    }
    if (values.usage !== undefined && (typeof values.usage !== 'string' || !USAGES[values.usage]))
      throw new RangeError('Invalid usage value')
    return parsed
  }
  function localeCompare(that) {
    'use strict'
    const locales = arguments[1], options = arguments[2]
    if (locales !== undefined || typeof this !== 'string' || typeof that !== 'string' ||
        options === null || typeof options !== 'object')
      return compare.call(this, that, locales, options)
    const parsed = parseOptions(options)
    if (parsed === null) return compare.call(this, that, locales, options)
    let a = this, b = that
    if (parsed.ignorePunctuation) {
      a = a.replace(PUNCTUATION, '')
      b = b.replace(PUNCTUATION, '')
    }
    return compareTokens(a, b, parsed)
  }
  Object.defineProperty(String.prototype, 'localeCompare', { value: localeCompare, configurable: true, writable: true })
})()

`
