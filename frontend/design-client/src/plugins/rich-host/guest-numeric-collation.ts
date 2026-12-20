/**
 * QuickJS guest ECMA-402 numeric collation shim for String.prototype.localeCompare.
 *
 * QuickJS omits Intl / ECMA-402 collation options, so plugins such as Sort It
 * calling `a.localeCompare(b, undefined, { numeric: true })` previously fell
 * back to code-unit lexical ordering ("layer 10" < "layer 2").
 */
export const GUEST_NUMERIC_COLLATION_SCRIPT = String.raw`
(function () {
  const nativeLocaleCompare = String.prototype.localeCompare
  const VALID_SENSITIVITY = { base: 1, accent: 1, case: 1, variant: 1 }
  const VALID_CASE_FIRST = { upper: 1, lower: 1, false: 1 }

  function isAsciiDigit(code) {
    return code >= 48 && code <= 57
  }

  function tokenizeNumeric(text) {
    const parts = []
    let i = 0
    while (i < text.length) {
      const digit = isAsciiDigit(text.charCodeAt(i))
      let j = i + 1
      while (j < text.length && isAsciiDigit(text.charCodeAt(j)) === digit) j++
      parts.push({ digit: digit, raw: text.slice(i, j) })
      i = j
    }
    return parts
  }

  function stripLeadingZeros(digits) {
    let i = 0
    while (i + 1 < digits.length && digits.charCodeAt(i) === 48) i++
    return digits.slice(i)
  }

  function compareDigitMagnitude(a, b) {
    const na = stripLeadingZeros(a)
    const nb = stripLeadingZeros(b)
    if (na.length !== nb.length) return na.length < nb.length ? -1 : 1
    if (na !== nb) return na < nb ? -1 : 1
    return 0
  }

  function normalizeText(text, sensitivity, ignorePunctuation) {
    let out = text
    if (ignorePunctuation) out = out.replace(/[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/g, '')
    if (sensitivity === 'base' || sensitivity === 'case') {
      if (typeof out.normalize === 'function') out = out.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    }
    if (sensitivity === 'base' || sensitivity === 'accent' || sensitivity === 'variant') {
      out = out.toLowerCase()
    }
    return out
  }

  function compareTextChunk(a, b, sensitivity, ignorePunctuation) {
    const na = normalizeText(a, sensitivity, ignorePunctuation)
    const nb = normalizeText(b, sensitivity, ignorePunctuation)
    if (na !== nb) return na < nb ? -1 : 1
    return 0
  }

  function compareCaseTie(a, b, caseFirst) {
    const len = Math.min(a.length, b.length)
    for (let i = 0; i < len; i++) {
      const ca = a.charAt(i)
      const cb = b.charAt(i)
      if (ca === cb) continue
      const la = ca.toLowerCase()
      const lb = cb.toLowerCase()
      if (la === lb) {
        const aIsUpper = ca !== la
        const bIsUpper = cb !== lb
        if (aIsUpper !== bIsUpper) {
          if (caseFirst === 'upper') return aIsUpper ? -1 : 1
          return aIsUpper ? 1 : -1
        }
      }
      return ca < cb ? -1 : 1
    }
    if (a.length !== b.length) return a.length < b.length ? -1 : 1
    return 0
  }

  function compareNumericStrings(a, b, options) {
    const sensitivity = options.sensitivity === undefined ? 'variant' : String(options.sensitivity)
    if (!Object.prototype.hasOwnProperty.call(VALID_SENSITIVITY, sensitivity)) {
      throw new RangeError('Invalid sensitivity option: ' + sensitivity)
    }
    const caseFirst = options.caseFirst === undefined ? 'false' : String(options.caseFirst)
    if (!Object.prototype.hasOwnProperty.call(VALID_CASE_FIRST, caseFirst)) {
      throw new RangeError('Invalid caseFirst option: ' + caseFirst)
    }
    const ignorePunctuation = Boolean(options.ignorePunctuation)
    const pa = tokenizeNumeric(a)
    const pb = tokenizeNumeric(b)
    const count = Math.min(pa.length, pb.length)
    let digitZeroTie = 0
    for (let i = 0; i < count; i++) {
      const ca = pa[i]
      const cb = pb[i]
      if (ca.digit && cb.digit) {
        const mag = compareDigitMagnitude(ca.raw, cb.raw)
        if (mag !== 0) return mag
        if (digitZeroTie === 0 && ca.raw.length !== cb.raw.length) {
          digitZeroTie = ca.raw.length < cb.raw.length ? -1 : 1
        }
      } else {
        const cmp = compareTextChunk(ca.raw, cb.raw, sensitivity, ignorePunctuation)
        if (cmp !== 0) return cmp
      }
    }
    if (pa.length !== pb.length) return pa.length < pb.length ? -1 : 1
    if (sensitivity === 'variant' || sensitivity === 'accent') {
      if (a.toLowerCase() !== b.toLowerCase()) return a.toLowerCase() < b.toLowerCase() ? -1 : 1
    }
    if (sensitivity === 'variant' || sensitivity === 'case') {
      const caseTie = compareCaseTie(a, b, caseFirst)
      if (caseTie !== 0) return caseTie
    }
    if (digitZeroTie !== 0) return digitZeroTie
    return 0
  }

  Object.defineProperty(String.prototype, 'localeCompare', {
    configurable: true,
    writable: true,
    value: function localeCompare(that, locales, options) {
      if (this === null || this === undefined) {
        throw new TypeError('String.prototype.localeCompare called on null or undefined')
      }
      const left = String(this)
      const right = String(that)
      if (options !== undefined && options !== null && typeof options === 'object' && options.numeric) {
        return compareNumericStrings(left, right, options)
      }
      return nativeLocaleCompare.call(left, right, locales, options)
    },
  })
})()
`
