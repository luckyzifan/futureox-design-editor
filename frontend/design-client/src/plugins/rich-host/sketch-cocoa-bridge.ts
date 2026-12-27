/**
 * Scoped CocoaScript Foundation / AppKit compatibility helpers for the
 * isolated QuickJS Sketch plugin host (#4695, #4701).
 *
 * - Never patches `String.prototype` with `isKindOfClass` or Cocoa methods.
 * - Uses scoped, frozen boxed `NSString` wrappers (interned for short strings
 *   so Objective-C string identity / `!=` comparisons match CocoaScript).
 * - Fails closed with explicit `unsupported_api` errors when out-of-scope
 *   native macOS AppKit / WebKit controls are invoked. Bounded Sketch NSPanel /
 *   WKWebView UI panels are bridged separately by sketch-cocoa-panel.ts (#5303).
 */
export const SKETCH_COCOA_BRIDGE_SHIM = String.raw`
function __installSketchCocoaBridge(options) {
  const host = options.host
  const textOf = options.textOf
  const toArray = options.toArray
  const makeClassToken = options.makeClassToken
  const makeList = options.makeList
  const getCurrentDocument = options.getCurrentDocument
  const getLegacySelection = options.getLegacySelection
  const createFiberFn = options.createFiber

  const unsupportedStringFile = function () {
    throw new Error('unsupported_api: NSString file reads/writes are not available in this isolated Sketch plugin host; use a host-granted palette file picker')
  }
  const NSStringToken = makeClassToken('NSString', {
    class: function () { return NSStringToken },
    isSubclassOfClass_: function (cls) {
      const target = __classNameOf(cls)
      return target === 'NSString' || target === 'NSObject'
    },
    stringWithString: function (value) { return __makeNSString(textOf(value)) },
    stringWithUTF8String: function (value) { return __makeNSString(textOf(value)) },
    stringWithContentsOfFile: unsupportedStringFile,
    stringWithContentsOfFile_encoding_error: unsupportedStringFile,
    alloc: function () {
      return {
        initWithString: function (value) { return __makeNSString(textOf(value)) },
        initWithData_encoding: function (data, encoding) {
          const text = textOf(data)
          if (encoding === globalThis.NSASCIIStringEncoding || encoding === globalThis.NSISOLatin1StringEncoding) {
            let out = ''
            for (let i = 0; i < text.length; i++) {
              const code = text.charCodeAt(i)
              out += code <= 0xff ? text[i] : '?'
            }
            return __makeNSString(out)
          }
          return __makeNSString(text)
        },
      }
    },
  })
  const NSValueToken = makeClassToken('NSValue', {
    valueWithRect: function (rect) { return __makeRectValue(rect) },
  })
  const NSNumberToken = makeClassToken('NSNumber', {
    numberWithInt: function (value) { return Number(value) },
    numberWithDouble: function (value) { return Number(value) },
    numberWithBool: function (value) { return Boolean(value) },
    numberWithLong: function (value) { return Number(value) },
  })
  const NSObjectToken = makeClassToken('NSObject')

  function __classNameOf(cls) {
    if (!cls) return ''
    if (typeof cls === 'string') return cls
    if (typeof cls.__sketchClass === 'string') return cls.__sketchClass
    if (typeof cls.name === 'string' && cls.name) return cls.name
    return ''
  }

  function __makeRectValue(rect) {
    const r = rect && typeof rect === 'object' ? rect : {}
    const x = typeof r.x === 'function' ? Number(r.x()) : Number(r.origin ? r.origin.x : r.x || 0)
    const y = typeof r.y === 'function' ? Number(r.y()) : Number(r.origin ? r.origin.y : r.y || 0)
    const w = typeof r.width === 'function' ? Number(r.width()) : Number(r.size ? r.size.width : r.width || 0)
    const h = typeof r.height === 'function' ? Number(r.height()) : Number(r.size ? r.size.height : r.height || 0)
    const box = { origin: { x: x, y: y }, size: { width: w, height: h } }
    return Object.freeze({
      __sketchClass: 'NSValue',
      origin: box.origin,
      size: box.size,
      rectValue: function () { return { origin: { x: x, y: y }, size: { width: w, height: h } } },
      isKindOfClass: function (cls) {
        const target = __classNameOf(cls)
        return target === 'NSValue' || target === 'NSObject'
      },
      isMemberOfClass: function (cls) { return __classNameOf(cls) === 'NSValue' },
      toString: function () { return x + ',' + y + ',' + w + ',' + h },
    })
  }

  const NS_STRING_INTERN_LIMIT = 2048
  const nsStringCache = new Map()
  const NS_STRING_FORWARDED = [
    'slice', 'substr', 'substring', 'indexOf', 'lastIndexOf', 'split', 'trim',
    'toLowerCase', 'toUpperCase', 'startsWith', 'endsWith', 'includes', 'replace',
    'match', 'charAt', 'charCodeAt', 'concat', 'padStart', 'padEnd',
  ]
  const nsStringProto = Object.create(null)
  Object.defineProperties(nsStringProto, {
    __sketchClass: { value: 'NSString' },
    class: { value: function () { return NSStringToken } },
    isKindOfClass: {
      value: function (cls) {
        const target = __classNameOf(cls)
        return target === 'NSString' || target === 'NSMutableString' || target === 'NSObject'
      },
    },
    isMemberOfClass: {
      value: function (cls) { return __classNameOf(cls) === 'NSString' },
    },
    UTF8String: { value: function () { return this.__sketchText } },
    stringValue: { value: function () { return this.__sketchText } },
    isEqualToString: {
      value: function (other) { return this.__sketchText === textOf(other) },
    },
    isEqual: {
      value: function (other) { return this.__sketchText === textOf(other) },
    },
    toString: { value: function () { return this.__sketchText } },
    valueOf: { value: function () { return this.__sketchText } },
    toJSON: { value: function () { return this.__sketchText } },
    lastPathComponent: {
      value: function () {
        const v = this.__sketchText.replace(/\\/g, '/').replace(/\/+$/, '')
        return __makeNSString(v.slice(v.lastIndexOf('/') + 1))
      },
    },
    stringByAddingPercentEncodingWithAllowedCharacters: {
      value: function () { return __makeNSString(encodeURI(__toWellFormedString(this.__sketchText))) },
    },
    pathExtension: {
      value: function () {
        const name = String(this.lastPathComponent())
        const i = name.lastIndexOf('.')
        return __makeNSString(i > 0 ? name.slice(i + 1) : '')
      },
    },
    stringByDeletingLastPathComponent: {
      value: function () {
        const v = this.__sketchText.replace(/\\/g, '/').replace(/\/+$/, '')
        const i = v.lastIndexOf('/')
        return __makeNSString(i <= 0 ? (i === 0 ? '/' : '') : v.slice(0, i))
      },
    },
    stringByAppendingPathComponent: {
      value: function (child) {
        return __makeNSString(this.__sketchText.replace(/\/+$/, '') + '/' + textOf(child).replace(/^\/+/, ''))
      },
    },
    stringByDeletingPathExtension: {
      value: function () {
        const v = this.__sketchText
        const slash = Math.max(v.lastIndexOf('/'), v.lastIndexOf('\\'))
        const dot = v.lastIndexOf('.')
        return __makeNSString(dot > slash ? v.slice(0, dot) : v)
      },
    },
    stringByExpandingTildeInPath: {
      value: function () {
        const v = this.__sketchText
        if (v === '~') return __makeNSString('/futureox-home')
        if (v.startsWith('~/') || v.startsWith('~\\')) {
          return __makeNSString('/futureox-home/' + v.slice(2).replace(/\\/g, '/'))
        }
        return this
      },
    },
    writeToFile_atomically_encoding_error: {
      value: function () {
        throw new Error('unsupported_api: NSString file reads/writes are not available in this isolated Sketch plugin host; use a host-granted palette file picker')
      },
    },
  })
  nsStringProto[Symbol.toPrimitive] = function () { return this.__sketchText }
  for (let i = 0; i < NS_STRING_FORWARDED.length; i++) {
    const methodName = NS_STRING_FORWARDED[i]
    Object.defineProperty(nsStringProto, methodName, {
      value: function () {
        return String.prototype[methodName].apply(this.__sketchText, arguments)
      },
    })
  }

  function __toWellFormedString(str) {
    if (typeof str.toWellFormed === 'function') return str.toWellFormed()
    let out = ''
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += str[i] + str[i + 1]
          i++
        } else {
          out += '\uFFFD'
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        out += '\uFFFD'
      } else {
        out += str[i]
      }
    }
    return out
  }

  function __makeNSString(raw) {
    if (raw && typeof raw === 'object' && raw.__sketchClass === 'NSString') return raw
    const str = String(raw == null ? '' : raw)
    if (str.length <= 256) {
      const cached = nsStringCache.get(str)
      if (cached) return cached
    }
    const boxed = Object.create(nsStringProto)
    Object.defineProperties(boxed, {
      __sketchText: { value: str },
      length: { value: str.length },
    })
    Object.freeze(boxed)
    if (str.length <= 256 && nsStringCache.size < NS_STRING_INTERN_LIMIT) {
      nsStringCache.set(str, boxed)
    }
    return boxed
  }

  function __boxCocoaValue(value, depth) {
    if (depth > 16 || value === null || value === undefined) return value
    if (typeof value === 'string') return __makeNSString(value)
    if (typeof value !== 'object') return value
    if (value.__sketchClass) return value
    if (Array.isArray(value)) {
      return makeList(value.map(function (item) { return __boxCocoaValue(item, depth + 1) }))
    }
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      return makeDictionary(value, depth + 1)
    }
    return value
  }

  const UNSAFE_DICT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
  const RESERVED_DICT_KEYS = new Set([
    '__proto__', 'constructor', 'prototype',
    '__sketchClass', 'isKindOfClass', 'isMemberOfClass',
    'setValue_forKeyPath', 'setObject_forKey', 'objectForKey',
    'valueForKey', 'removeObjectForKey', 'allKeys',
  ])
  function __assertSafeDictKey(target, key) {
    if (!key || UNSAFE_DICT_KEYS.has(key)) {
      throw new Error('invalid_value: Forbidden dictionary key "' + key + '"')
    }
    if (target && target.__sketchClass === 'NSDictionary' && RESERVED_DICT_KEYS.has(key)) {
      throw new Error('invalid_value: Cannot overwrite dictionary method "' + key + '"')
    }
  }
  function __defineDictEntry(target, key, value) {
    __assertSafeDictKey(target, key)
    Object.defineProperty(target, key, { value: value, writable: true, configurable: true, enumerable: true })
  }

  const dictProto = Object.create(null)
  Object.defineProperties(dictProto, {
    __sketchClass: { value: 'NSDictionary' },
    isKindOfClass: {
      value: function (cls) {
        const target = __classNameOf(cls)
        return target === 'NSDictionary' || target === 'NSMutableDictionary' || target === 'NSObject'
      },
    },
    isMemberOfClass: {
      value: function (cls) {
        const target = __classNameOf(cls)
        return target === 'NSDictionary' || target === 'NSMutableDictionary'
      },
    },
    setValue_forKeyPath: {
      value: function (value, keyPath) {
        const rawPath = textOf(keyPath)
        const parts = rawPath.split('.')
        for (let i = 0; i < parts.length; i++) {
          if (!parts[i] || UNSAFE_DICT_KEYS.has(parts[i])) {
            throw new Error('invalid_value: Forbidden dictionary key "' + parts[i] + '"')
          }
        }
        __assertSafeDictKey(this, parts[0])
        let target = this
        for (let i = 0; i < parts.length - 1; i++) {
          const segment = parts[i]
          __assertSafeDictKey(target, segment)
          const existing = Object.prototype.hasOwnProperty.call(target, segment) ? target[segment] : undefined
          if (!existing || typeof existing !== 'object') {
            __defineDictEntry(target, segment, makeDictionary())
          }
          target = target[segment]
        }
        __defineDictEntry(target, parts[parts.length - 1], value)
        return this
      },
    },
    setObject_forKey: {
      value: function (value, key) {
        __defineDictEntry(this, textOf(key), value)
        return this
      },
    },
    objectForKey: {
      value: function (key) {
        const k = textOf(key)
        if (RESERVED_DICT_KEYS.has(k)) return null
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null
      },
    },
    valueForKey: {
      value: function (key) {
        const k = textOf(key)
        if (RESERVED_DICT_KEYS.has(k)) return null
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null
      },
    },
    removeObjectForKey: {
      value: function (key) {
        const k = textOf(key)
        __assertSafeDictKey(this, k)
        if (Object.prototype.hasOwnProperty.call(this, k)) delete this[k]
        return this
      },
    },
    allKeys: {
      value: function () {
        return makeList(Object.keys(this).map(function (k) { return __makeNSString(k) }))
      },
    },
  })

  function makeDictionary(initial, depth) {
    const dict = Object.create(dictProto)
    if (initial && typeof initial === 'object') {
      const keys = Object.keys(initial)
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]
        if (RESERVED_DICT_KEYS.has(k)) continue
        __defineDictEntry(dict, k, depth !== undefined ? __boxCocoaValue(initial[k], depth) : initial[k])
      }
    }
    return dict
  }

  function __evalKeyPath(item, path) {
    const parts = path.split('.')
    let cur = item
    for (let i = 0; i < parts.length; i++) {
      if (cur == null) return undefined
      const seg = parts[i]
      if (!seg || UNSAFE_DICT_KEYS.has(seg)) return undefined
      const prop = cur[seg]
      cur = typeof prop === 'function' ? prop.call(cur) : prop
    }
    return cur
  }

  function __dedupeKey(value) {
    if (value == null) return 'null:' + String(value)
    if (typeof value === 'object') {
      if (value.__sketchClass === 'NSString') return 'str:' + value.__sketchText
      if (typeof value.objectID === 'function') return 'obj:' + String(value.objectID())
      if (typeof value.rectValue === 'function') {
        const r = value.rectValue()
        return 'rect:' + r.origin.x + ',' + r.origin.y + ',' + r.size.width + ',' + r.size.height
      }
    }
    return typeof value + ':' + String(value)
  }

  function __listValueForKeyPath(list, rawKeyPath) {
    const keyPath = textOf(rawKeyPath)
    if (keyPath.indexOf('@distinctUnionOfObjects.') === 0 || keyPath.indexOf('@unionOfObjects.') === 0) {
      const distinct = keyPath.indexOf('@distinctUnionOfObjects.') === 0
      const subpath = keyPath.slice(keyPath.indexOf('.') + 1)
      const out = []
      const seen = distinct ? new Set() : null
      for (let i = 0; i < list.length; i++) {
        const val = __evalKeyPath(list[i], subpath)
        if (val === undefined || val === null) continue
        if (seen) {
          const dk = __dedupeKey(val)
          if (seen.has(dk)) continue
          seen.add(dk)
        }
        out.push(val)
      }
      return makeList(out)
    }
    const out = []
    for (let i = 0; i < list.length; i++) {
      out.push(__evalKeyPath(list[i], keyPath))
    }
    return makeList(out)
  }

  function __normalizeCompareValue(v) {
    if (v && typeof v === 'object' && typeof v.__sketchText === 'string') return v.__sketchText
    return v
  }

  function __evalPredicateLhs(item, spec) {
    if (spec.lhsPath) return __evalKeyPath(item, spec.lhsPath)
    const fn = spec.lhsFunction
    if (!fn) return undefined
    const receiver = fn.receiverPath ? __evalKeyPath(item, fn.receiverPath) : item
    if (receiver == null) return undefined
    let result
    if (typeof receiver.valueForKeyPath === 'function') result = receiver.valueForKeyPath(fn.keyPath)
    else if (typeof receiver === 'object' && Object.prototype.hasOwnProperty.call(receiver, fn.keyPath)) result = receiver[fn.keyPath]
    else return undefined
    if (!fn.suffixPath) return result
    return __evalKeyPath(result, fn.suffixPath)
  }

  function __tokenizePredicate(format) {
    const tokens = []
    let i = 0
    while (i < format.length) {
      const ch = format[i]
      if (/\s/.test(ch)) { i++; continue }
      if (ch === "'" || ch === '"') {
        const quote = ch
        let value = ''
        let closed = false
        i++
        while (i < format.length) {
          const c = format[i]
          if (c === '\\' && i + 1 < format.length) {
            value += format[i + 1]
            i += 2
            continue
          }
          if (c === quote) {
            closed = true
            i++
            break
          }
          value += c
          i++
        }
        if (!closed) return null
        tokens.push({ type: 'string', value: value })
        continue
      }
      if (ch === '|' && format[i + 1] === '|') { tokens.push({ type: 'or', value: '||' }); i += 2; continue }
      if (ch === '&' && format[i + 1] === '&') { tokens.push({ type: 'and', value: '&&' }); i += 2; continue }
      if (ch === '=' && format[i + 1] === '=') { tokens.push({ type: 'op', value: '==' }); i += 2; continue }
      if (ch === '!' && format[i + 1] === '=') { tokens.push({ type: 'op', value: '!=' }); i += 2; continue }
      if (ch === '=') { tokens.push({ type: 'op', value: '=' }); i += 1; continue }
      if (ch === '(' || ch === ')' || ch === ',') { tokens.push({ type: ch, value: ch }); i += 1; continue }
      if (ch === '%' && format[i + 1] === '@') { tokens.push({ type: 'placeholder', value: '%@' }); i += 2; continue }
      let start = i
      while (i < format.length && !/[\s(),='"!&|]/.test(format[i])) i++
      if (i === start) return null
      tokens.push({ type: 'word', value: format.slice(start, i) })
    }
    return tokens
  }

  function __compilePredicate(rawFormat, args) {
    const format = textOf(rawFormat).trim()
    const tokens = __tokenizePredicate(format)
    let pos = 0
    let argIndex = 0
    const peek = function () { return tokens && pos < tokens.length ? tokens[pos] : null }
    const next = function () { return tokens && pos < tokens.length ? tokens[pos++] : null }
    const isOrTok = function (tok) { return !!tok && (tok.type === 'or' || (tok.type === 'word' && tok.value === 'OR')) }
    const isAndTok = function (tok) { return !!tok && (tok.type === 'and' || (tok.type === 'word' && tok.value === 'AND')) }

    function parseAtom() {
      let lhsPath = null
      let lhsFunction = null
      const first = next()
      if (!first || first.type !== 'word') return null
      if (first.value === 'function' && peek() && peek().type === '(') {
        next()
        const receiver = next()
        const comma1 = next()
        const selector = next()
        const comma2 = next()
        const keyArg = next()
        const close = next()
        if (
          !receiver || receiver.type !== 'word' || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(receiver.value) ||
          !comma1 || comma1.type !== ',' ||
          !selector || selector.type !== 'string' || selector.value !== 'valueForKeyPath:' ||
          !comma2 || comma2.type !== ',' ||
          !keyArg || !close || close.type !== ')'
        ) return null
        let keyPath
        if (keyArg.type === 'placeholder') {
          if (argIndex >= args.length) return null
          keyPath = args[argIndex++]
        } else if (keyArg.type === 'string') {
          keyPath = keyArg.value
        } else {
          return null
        }
        let suffixPath = ''
        if (peek() && peek().type === 'word' && peek().value.startsWith('.')) {
          const suffix = next().value.slice(1)
          if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(suffix)) return null
          suffixPath = suffix
        }
        lhsFunction = { receiverPath: receiver.value, keyPath: keyPath, suffixPath: suffixPath }
      } else {
        if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(first.value)) return null
        lhsPath = first.value
      }
      const opTok = next()
      if (!opTok || opTok.type !== 'op') return null
      const rhsTok = next()
      if (!rhsTok) return null
      let expected
      if (rhsTok.type === 'placeholder') {
        expected = args[argIndex++]
      } else if (rhsTok.type === 'string') {
        expected = rhsTok.value
      } else if (rhsTok.type === 'word') {
        const raw = rhsTok.value
        if (raw === 'true' || raw === 'YES') expected = true
        else if (raw === 'false' || raw === 'NO') expected = false
        else if (raw === 'nil' || raw === 'null') expected = null
        else if (!Number.isNaN(Number(raw))) expected = Number(raw)
        else expected = raw
      } else {
        return null
      }
      return {
        kind: 'cmp',
        lhsPath: lhsPath,
        lhsFunction: lhsFunction,
        op: opTok.value,
        expected: expected,
      }
    }

    function parsePrimary(depth) {
      if (depth > 64) return null
      if (peek() && peek().type === '(') {
        next()
        const inner = parseOr(depth + 1)
        const close = next()
        if (!inner || !close || close.type !== ')') return null
        return inner
      }
      return parseAtom()
    }

    function parseAnd(depth) {
      let left = parsePrimary(depth)
      if (!left) return null
      while (isAndTok(peek())) {
        next()
        const right = parsePrimary(depth)
        if (!right) return null
        left = { kind: 'and', left: left, right: right }
      }
      return left
    }

    function parseOr(depth) {
      let left = parseAnd(depth)
      if (!left) return null
      while (isOrTok(peek())) {
        next()
        const right = parseAnd(depth)
        if (!right) return null
        left = { kind: 'or', left: left, right: right }
      }
      return left
    }

    const ast = tokens && tokens.length > 0 ? parseOr(0) : null
    const validAst = ast && tokens && pos === tokens.length ? ast : null

    function evalAst(node, item) {
      if (!node) return false
      if (node.kind === 'or') return evalAst(node.left, item) || evalAst(node.right, item)
      if (node.kind === 'and') return evalAst(node.left, item) && evalAst(node.right, item)
      const lhs = __normalizeCompareValue(__evalPredicateLhs(item, node))
      const rhs = __normalizeCompareValue(node.expected)
      return node.op === '!=' ? lhs != rhs : lhs == rhs
    }

    return {
      __sketchPredicate: true,
      evaluateWithObject: function (item) {
        return evalAst(validAst, item)
      },
    }
  }

  function __filterListByPredicate(list, predicate) {
    if (!predicate || typeof predicate.evaluateWithObject !== 'function') return makeList([])
    const out = []
    for (let i = 0; i < list.length; i++) {
      if (predicate.evaluateWithObject(list[i])) out.push(list[i])
    }
    return makeList(out)
  }

  function __makeUnsupportedCocoaClass(className, detail) {
    const fail = function () {
      throw new Error('unsupported_api: Native macOS ' + detail + ' "' + className + '" is not supported in this isolated Sketch plugin host')
    }
    return makeClassToken(className, {
      alloc: fail,
      new: fail,
      sharedApplication: fail,
      sharedWorkspace: fail,
      defaultManager: fail,
      sharedSession: fail,
      fileURLWithPath: fail,
      URLWithString: fail,
      requestWithURL: fail,
      // NSPasteboard entry point used by legacy clipboard writers (LayerRenamer
      // #5579): keep the rejection explicit instead of an opaque missing call.
      generalPasteboard: fail,
    })
  }

  globalThis.NSString = NSStringToken
  globalThis.NSValue = NSValueToken
  globalThis.NSNumber = NSNumberToken
  globalThis.NSObject = NSObjectToken
  globalThis.NSDictionary = makeClassToken('NSDictionary', {
    dictionaryWithDictionary: function (value) { return makeDictionary(value, 0) },
    dictionary: function () { return makeDictionary() },
    new: function () { return makeDictionary() },
  })
  globalThis.NSMutableDictionary = makeClassToken('NSMutableDictionary', {
    dictionaryWithDictionary: function (value) { return makeDictionary(value, 0) },
    dictionary: function () { return makeDictionary() },
    new: function () { return makeDictionary() },
    alloc: function () { return { init: function () { return makeDictionary() } } },
  })
  globalThis.NSArray = makeClassToken('NSArray', {
    arrayWithArray: function (value) { return makeList(toArray(value)) },
    array: function () { return makeList([]) },
    arrayWithObject: function (value) { return makeList([value]) },
  })
  globalThis.NSMutableArray = makeClassToken('NSMutableArray', {
    arrayWithArray: function (value) { return makeList(toArray(value)) },
    array: function () { return makeList([]) },
    new: function () { return makeList([]) },
    alloc: function () { return { init: function () { return makeList([]) } } },
  })
  // A bounded, guest-only identity set for legacy Sketch selector commands.
  // No native Foundation instance or new host capability is exposed.
  function makeMutableSet() {
    const values = new Set()
    return {
      addObject: function (value) {
        if (value == null) throw new Error('invalid_value: NSMutableSet does not accept nil')
        if (!values.has(value) && values.size >= 5000) throw new Error('plugin_limit: NSMutableSet entry limit')
        values.add(value)
      },
      allObjects: function () { return makeList(Array.from(values)) },
      count: function () { return values.size },
    }
  }
  globalThis.NSMutableSet = makeClassToken('NSMutableSet', {
    alloc: function () { return { init: makeMutableSet } },
    new: makeMutableSet,
    set: makeMutableSet,
  })
  globalThis.NSPredicate = makeClassToken('NSPredicate', {
    predicateWithFormat: function (format) {
      const rest = Array.prototype.slice.call(arguments, 1)
      return __compilePredicate(format, rest)
    },
  })
  globalThis.CGRectMake = function (x, y, width, height) {
    return { origin: { x: Number(x || 0), y: Number(y || 0) }, size: { width: Number(width || 0), height: Number(height || 0) } }
  }
  globalThis.CGRectUnion = function (a, b) {
    const ra = a && a.origin && a.size ? a : { origin: { x: Number(a && a.x || 0), y: Number(a && a.y || 0) }, size: { width: Number(a && a.width || 0), height: Number(a && a.height || 0) } }
    const rb = b && b.origin && b.size ? b : { origin: { x: Number(b && b.x || 0), y: Number(b && b.y || 0) }, size: { width: Number(b && b.width || 0), height: Number(b && b.height || 0) } }
    const minX = Math.min(ra.origin.x, rb.origin.x)
    const minY = Math.min(ra.origin.y, rb.origin.y)
    const maxX = Math.max(ra.origin.x + ra.size.width, rb.origin.x + rb.size.width)
    const maxY = Math.max(ra.origin.y + ra.size.height, rb.origin.y + rb.size.height)
    return { origin: { x: minX, y: minY }, size: { width: maxX - minX, height: maxY - minY } }
  }
  globalThis.NSWidth = function (rect) {
    if (!rect) return 0
    return rect.size ? Number(rect.size.width || 0) : Number(typeof rect.width === 'function' ? rect.width() : rect.width || 0)
  }
  globalThis.NSHeight = function (rect) {
    if (!rect) return 0
    return rect.size ? Number(rect.size.height || 0) : Number(typeof rect.height === 'function' ? rect.height() : rect.height || 0)
  }
  let uuidSerial = 0
  globalThis.NSUUID = makeClassToken('NSUUID', {
    UUID: function () {
      const id = '00000000-0000-4000-8000-' + String(++uuidSerial).padStart(12, '0')
      return { UUIDString: function () { return __makeNSString(id) } }
    },
  })
  globalThis.NSScreen = makeClassToken('NSScreen', {
    screens: function () {
      return makeList([{ frame: function () { return globalThis.CGRectMake(0, 0, 1440, 900) }, backingScaleFactor: function () { return 1 } }])
    },
    mainScreen: function () {
      return { frame: function () { return globalThis.CGRectMake(0, 0, 1440, 900) }, backingScaleFactor: function () { return 1 } }
    },
  })
  Object.assign(globalThis, {
    NSTitledWindowMask: 1,
    NSClosableWindowMask: 2,
    NSMiniaturizableWindowMask: 4,
    NSResizableWindowMask: 8,
    NSTexturedBackgroundWindowMask: 256,
    NSFullSizeContentViewWindowMask: 32768,
    NSBackingStoreBuffered: 2,
    NSViewWidthSizable: 2,
    NSViewHeightSizable: 16,
    NSWindowTitleHidden: 1,
    kCGDesktopWindowLevel: -2147483623,
    NSWindowCollectionBehaviorCanJoinAllSpaces: 1,
    NSWindowCollectionBehaviorStationary: 16,
    NSWindowCollectionBehaviorIgnoresCycle: 64,
  })

  const threadDict = makeDictionary()
  const threadObj = { threadDictionary: function () { return threadDict } }
  globalThis.NSThread = {
    mainThread: function () { return threadObj },
    currentThread: function () { return threadObj },
  }

  globalThis.MSDocument = makeClassToken('MSDocument', {
    currentDocument: function () {
      const doc = getCurrentDocument()
      return {
        showMessage: function (message) { return doc.showMessage(message) },
        currentPage: function () { return doc.currentPage() },
        documentData: function () { return doc.documentData() },
        selectedLayers: function () {
          return {
            layers: function () { return getLegacySelection() },
            count: function () { return getLegacySelection().count() },
          }
        },
      }
    },
  })

  if (globalThis.NSBundle && typeof globalThis.NSBundle.mainBundle === 'function') {
    const mainBundle = globalThis.NSBundle.mainBundle
    globalThis.NSBundle = Object.assign({}, globalThis.NSBundle, {
      bundleWithURL: function () { return mainBundle() },
    })
  }
  if (globalThis.NSImage && typeof globalThis.NSImage.alloc === 'function') {
    const origAlloc = globalThis.NSImage.alloc
    globalThis.NSImage = Object.assign({}, globalThis.NSImage, {
      alloc: function () {
        const base = origAlloc()
        return Object.assign({}, base, {
          initWithContentsOfFile: function (path) { return { path: textOf(path) } },
          initWithContentsOfURL: function (url) { return { path: textOf(url) } },
        })
      },
    })
  }
  if (globalThis.coscript) {
    globalThis.coscript.createFiber = createFiberFn
    globalThis.coscript.printController = function () {
      return {
        pluginBundle: function () {
          return { url: function () { return __makeNSString('Contents/Resources') } }
        },
      }
    }
  }

  // Out-of-scope AppKit / WebKit classes fail closed with an explicit
  // unsupported_api error until bounded bridges install. Local config dialog
  // controls (NSView, NSComboBox, NSMatrix, NSTextField, NSButton) are bridged
  // via sketch-cocoa-dialog.ts; bounded NSPanel/NSWindow/WKWebView host panels
  // are installed afterwards by sketch-cocoa-panel.ts (#5303-#5305).
  for (const name of ['NSPanel', 'NSWindow', 'WKWebView', 'WKWebViewConfiguration', 'WKUserContentController']) {
    globalThis[name] = __makeUnsupportedCocoaClass(name, 'AppKit/WebKit panel class')
  }
  for (const name of ['NSPopUpButton', 'NSMenuItem', 'NSSlider', 'NSTextView']) {
    globalThis[name] = __makeUnsupportedCocoaClass(name, 'AppKit dialog control')
  }
  for (const name of ['NSURL', 'NSURLRequest', 'NSURLSession', 'NSURLConnection', 'NSWorkspace', 'NSApplication', 'NSFileHandle', 'NSPasteboard']) {
    globalThis[name] = __makeUnsupportedCocoaClass(name, 'native Cocoa/telemetry class')
  }

  return {
    makeNSString: __makeNSString,
    makeRectValue: __makeRectValue,
    listValueForKeyPath: __listValueForKeyPath,
    filterListByPredicate: __filterListByPredicate,
    classNameOf: __classNameOf,
  }
}
`
