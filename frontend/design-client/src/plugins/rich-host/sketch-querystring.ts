/**
 * Pure-JS, zero-authority, bounded `querystring` / `node:querystring` shim
 * for isolated Sketch plugins (#5410). Only string parsing and serialization;
 * no Node, filesystem, process, network, or host access.
 */
export const SKETCH_QUERYSTRING_SHIM = String.raw`
function __createSketchQuerystring() {
  const MAX_INPUT_CHARS = 1024 * 1024
  const MAX_OUTPUT_CHARS = 1024 * 1024
  const MAX_DEFAULT_KEYS = 1000
  const MAX_HARD_KEYS = 4096
  const MAX_PART_CHARS = 256 * 1024

  function assertBoundedString(value, label, max) {
    const text = String(value == null ? '' : value)
    if (text.length > max) throw new Error('plugin_limit: querystring ' + label + ' exceeds host limit')
    return text
  }

  function encodePart(value) {
    const text = String(value)
    try {
      return encodeURIComponent(text)
    } catch (_error) {
      let out = ''
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
          if (next >= 0xdc00 && next <= 0xdfff) {
            out += encodeURIComponent(text.slice(i, i + 2))
            i++
            continue
          }
          out += '%EF%BF%BD'
          continue
        }
        if (code >= 0xdc00 && code <= 0xdfff) {
          out += '%EF%BF%BD'
          continue
        }
        out += encodeURIComponent(text.charAt(i))
      }
      return out
    }
  }

  function decodePart(value, decode, plusAsSpace) {
    let text = String(value)
    if (plusAsSpace !== false) text = text.replace(/\+/g, ' ')
    if (typeof decode === 'function') return String(decode(text))
    try {
      return decodeURIComponent(text)
    } catch (_error) {
      return text
    }
  }

  function resolveMaxKeys(options, fallback) {
    if (!options || typeof options !== 'object') return fallback
    const raw = Number(options.maxKeys)
    if (!Number.isFinite(raw)) return fallback
    const max = Math.floor(raw)
    if (max <= 0) return MAX_HARD_KEYS
    return Math.min(max, MAX_HARD_KEYS)
  }

  function parse(raw, sep, eq, options) {
    if (typeof raw !== 'string' || raw.length === 0) return Object.create(null)
    assertBoundedString(raw, 'input', MAX_INPUT_CHARS)
    let resolveSep = sep
    let resolveEq = eq
    let resolveOptions = options
    if (sep && typeof sep === 'object') {
      resolveOptions = sep
      resolveSep = undefined
      resolveEq = undefined
    } else if (eq && typeof eq === 'object') {
      resolveOptions = eq
      resolveEq = undefined
    }
    const separator = resolveSep === undefined || resolveSep === null || String(resolveSep) === '' ? '&' : String(resolveSep)
    const equal = resolveEq === undefined || resolveEq === null || String(resolveEq) === '' ? '=' : String(resolveEq)
    const decode = resolveOptions && typeof resolveOptions === 'object' && typeof resolveOptions.decodeURIComponent === 'function'
      ? resolveOptions.decodeURIComponent
      : null
    const maxKeys = resolveMaxKeys(resolveOptions, MAX_DEFAULT_KEYS)
    const out = Object.create(null)
    let count = 0
    const parts = raw.split(separator)
    for (let i = 0; i < parts.length && count < maxKeys; i++) {
      const part = parts[i]
      if (!part) continue
      const index = part.indexOf(equal)
      const rawKey = index < 0 ? part : part.slice(0, index)
      const rawValue = index < 0 ? '' : part.slice(index + equal.length)
      const key = assertBoundedString(decodePart(rawKey, decode), 'key', MAX_PART_CHARS)
      const value = assertBoundedString(decodePart(rawValue, decode), 'value', MAX_PART_CHARS)
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        const current = out[key]
        if (Array.isArray(current)) current.push(value)
        else out[key] = [current, value]
      } else {
        out[key] = value
      }
      count++
    }
    return out
  }

  function stringifyPrimitive(value, encode) {
    if (typeof value === 'string') return assertBoundedString(encode(value), 'value', MAX_PART_CHARS)
    if (typeof value === 'boolean') return assertBoundedString(encode(value ? 'true' : 'false'), 'value', MAX_PART_CHARS)
    if (typeof value === 'number') {
      return Number.isFinite(value) ? assertBoundedString(encode(String(value)), 'value', MAX_PART_CHARS) : ''
    }
    if (typeof value === 'bigint') return assertBoundedString(encode(String(value)), 'value', MAX_PART_CHARS)
    return ''
  }

  function stringify(raw, sep, eq, options) {
    if (!raw || typeof raw !== 'object') return ''
    let resolveSep = sep
    let resolveEq = eq
    let resolveOptions = options
    if (sep && typeof sep === 'object') {
      resolveOptions = sep
      resolveSep = undefined
      resolveEq = undefined
    } else if (eq && typeof eq === 'object') {
      resolveOptions = eq
      resolveEq = undefined
    }
    const separator = resolveSep === undefined || resolveSep === null || String(resolveSep) === '' ? '&' : String(resolveSep)
    const equal = resolveEq === undefined || resolveEq === null || String(resolveEq) === '' ? '=' : String(resolveEq)
    const encode = resolveOptions && typeof resolveOptions === 'object' && typeof resolveOptions.encodeURIComponent === 'function'
      ? resolveOptions.encodeURIComponent
      : encodePart
    const maxKeys = resolveMaxKeys(resolveOptions, MAX_HARD_KEYS)
    const keys = Object.keys(raw)
    let out = ''
    let count = 0
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const value = raw[key]
      const keyText = assertBoundedString(encode(key), 'key', MAX_PART_CHARS)
      if (Array.isArray(value)) {
        for (let j = 0; j < value.length; j++) {
          if (count >= maxKeys) throw new Error('plugin_limit: querystring object exceeds host limit')
          const valueText = stringifyPrimitive(value[j], encode)
          const pair = keyText + equal + valueText
          if (out.length + pair.length + (out ? separator.length : 0) > MAX_OUTPUT_CHARS) {
            throw new Error('plugin_limit: querystring output exceeds host limit')
          }
          out += (out ? separator : '') + pair
          count++
        }
        continue
      }
      if (count >= maxKeys) throw new Error('plugin_limit: querystring object exceeds host limit')
      const valueText = stringifyPrimitive(value, encode)
      const pair = keyText + equal + valueText
      if (out.length + pair.length + (out ? separator.length : 0) > MAX_OUTPUT_CHARS) {
        throw new Error('plugin_limit: querystring output exceeds host limit')
      }
      out += (out ? separator : '') + pair
      count++
    }
    return out
  }

  function escapeString(value) {
    return encodePart(value)
  }

  function unescapeString(value) {
    const text = String(value == null ? '' : value)
    assertBoundedString(text, 'input', MAX_INPUT_CHARS)
    return decodePart(text, null, true)
  }

  return Object.freeze({
    parse: parse,
    decode: parse,
    stringify: stringify,
    encode: stringify,
    escape: escapeString,
    unescape: unescapeString,
  })
}
`
