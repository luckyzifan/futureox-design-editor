/** Guest-only bounded console formatting so logging a host proxy or odd value cannot abort a plugin. */
export const GUEST_CONSOLE_FORMAT = String.raw`
const __consoleFormat = (function () {
  const objectToString = Object.prototype.toString
  const symbolToString = typeof Symbol === 'function' && Symbol.prototype ? Symbol.prototype.toString : null
  const toText = String
  const weakGet = WeakMap.prototype.get
  const weakSet = WeakMap.prototype.set
  const labels = new WeakMap()
  // Mirrors host PLUGIN_LIMITS.logChars; the host slices every message again.
  const MAX_LOG_CHARS = 240

  function label(value, text) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return
    try { weakSet.call(labels, value, text) } catch (error) { return }
  }
  function fallback(value) {
    try {
      const tag = objectToString.call(value)
      return typeof tag === 'string' && tag.length <= 64 ? tag : '[object Object]'
    } catch (error) {
      return '[object Object]'
    }
  }
  function contains(list, value) {
    for (let index = 0; index < list.length; index++) if (list[index] === value) return true
    return false
  }
  // QuickJS aborts when Array.prototype.toString joins a self-referential array.
  function safeArrayString(value, seen, depth) {
    if (depth > 16) return '[object Array]'
    if (contains(seen, value)) return ''
    seen.push(value)
    try {
      const length = value.length
      if (typeof length !== 'number' || !(length >= 0)) return fallback(value)
      let out = ''
      for (let index = 0; index < length && out.length < MAX_LOG_CHARS; index++) {
        if (index > 0) out += ','
        let item
        try { item = value[index] } catch (error) { item = '[unprintable]' }
        out += safeString(item, seen, depth + 1)
      }
      return out.slice(0, MAX_LOG_CHARS)
    } finally {
      seen.pop()
    }
  }
  function safeString(value, seen, depth) {
    if (value === null || value === undefined) return ''
    const type = typeof value
    if (type === 'string') return value
    if (type === 'symbol') {
      try { return symbolToString ? symbolToString.call(value) : 'Symbol()' } catch (error) { return 'Symbol()' }
    }
    if (type === 'number' || type === 'boolean' || type === 'bigint') {
      try { return toText(value) } catch (error) { return '' }
    }
    let registered
    try { registered = weakGet.call(labels, value) } catch (error) { registered = undefined }
    if (typeof registered === 'string' && registered) return '[' + registered + ']'
    let isArray = false
    try { isArray = Array.isArray(value) } catch (error) { isArray = false }
    if (isArray) {
      try { return safeArrayString(value, seen, depth) } catch (error) { return fallback(value) }
    }
    try {
      const converted = toText(value)
      if (typeof converted === 'string') return converted
    } catch (error) {
      return fallback(value)
    }
    return fallback(value)
  }
  function format(args) {
    let message = ''
    for (let index = 0; index < args.length; index++) {
      if (index > 0 && message.length < MAX_LOG_CHARS) message += ' '
      if (message.length >= MAX_LOG_CHARS) continue
      let part
      try { part = safeString(args[index], [], 0) } catch (error) { part = '[unprintable]' }
      if (typeof part !== 'string') part = '[unprintable]'
      if (part) message += part.slice(0, MAX_LOG_CHARS - message.length)
    }
    return message.slice(0, MAX_LOG_CHARS)
  }
  return { label: label, format: format }
})()
`
