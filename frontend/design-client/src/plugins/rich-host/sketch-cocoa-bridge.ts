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
      value: function () { return __makeNSString(encodeURI(this.__sketchText)) },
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
      writable: true,
      configurable: true,
      value: function (value, keyPath) {
        const parts = textOf(keyPath).split('.')
        let target = this
        for (let i = 0; i < parts.length - 1; i++) {
          const segment = parts[i]
          if (!target[segment] || typeof target[segment] !== 'object') target[segment] = makeDictionary()
          target = target[segment]
        }
        target[parts[parts.length - 1]] = value
        return this
      },
    },
    setObject_forKey: {
      writable: true,
      configurable: true,
      value: function (value, key) {
        this[textOf(key)] = value
        return this
      },
    },
    objectForKey: {
      writable: true,
      configurable: true,
      value: function (key) {
        const k = textOf(key)
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null
      },
    },
    valueForKey: {
      writable: true,
      configurable: true,
      value: function (key) {
        const k = textOf(key)
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null
      },
    },
    removeObjectForKey: {
      writable: true,
      configurable: true,
      value: function (key) {
        delete this[textOf(key)]
        return this
      },
    },
    allKeys: {
      writable: true,
      configurable: true,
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
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
        dict[k] = depth !== undefined ? __boxCocoaValue(initial[k], depth) : initial[k]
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

  function __compilePredicate(rawFormat, args) {
    const format = textOf(rawFormat).trim()
    let argIndex = 0
    // Pre-bind %@ placeholders in left-to-right order so repeated calls stay pure.
    const orParts = format.split(/\s*(?:\|\||\bOR\b)\s*/).map(function (orClause) {
      return orClause.split(/\s*(?:&&|\bAND\b)\s*/).map(function (atom) {
        const trimmed = atom.trim()
        const match = /^(.*?)\s*(==|!=|=)\s*(.+)$/.exec(trimmed)
        if (!match) return null
        const lhsRaw = match[1].trim()
        const rhsRaw = match[3].trim()
        const hasPlaceholder = rhsRaw === '%@'
        const boundArg = hasPlaceholder ? args[argIndex++] : undefined
        let lhsPath = null
        let lhsFunction = null
        if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(lhsRaw)) {
          lhsPath = lhsRaw
        } else {
          const fnMatch = /^function\(\s*([A-Za-z_][A-Za-z0-9_.]*)\s*,\s*['"]valueForKeyPath:['"]\s*,\s*(%@|'[^']*'|"[^"]*")\s*\)(?:\.([A-Za-z_][A-Za-z0-9_.]*))?$/.exec(lhsRaw)
          if (!fnMatch) return null
          const rawArg = fnMatch[2]
          let keyPath
          if (rawArg === '%@') {
            if (argIndex >= args.length) return null
            keyPath = args[argIndex++]
          } else {
            keyPath = rawArg.slice(1, -1)
          }
          lhsFunction = {
            receiverPath: fnMatch[1],
            keyPath: keyPath,
            suffixPath: fnMatch[3] || '',
          }
        }
        return {
          lhsPath: lhsPath,
          lhsFunction: lhsFunction,
          op: match[2],
          rhsRaw: rhsRaw,
          hasPlaceholder: hasPlaceholder,
          boundArg: boundArg,
        }
      })
    })
    return {
      __sketchPredicate: true,
      evaluateWithObject: function (item) {
        for (let i = 0; i < orParts.length; i++) {
          const andParts = orParts[i]
          let allMatch = true
          for (let j = 0; j < andParts.length; j++) {
            const spec = andParts[j]
            if (!spec) { allMatch = false; break }
            let expected
            if (spec.hasPlaceholder) expected = spec.boundArg
            else if ((spec.rhsRaw.startsWith("'") && spec.rhsRaw.endsWith("'")) || (spec.rhsRaw.startsWith('"') && spec.rhsRaw.endsWith('"'))) {
              expected = spec.rhsRaw.slice(1, -1)
            } else if (spec.rhsRaw === 'true' || spec.rhsRaw === 'YES') expected = true
            else if (spec.rhsRaw === 'false' || spec.rhsRaw === 'NO') expected = false
            else if (spec.rhsRaw === 'nil' || spec.rhsRaw === 'null') expected = null
            else if (!Number.isNaN(Number(spec.rhsRaw))) expected = Number(spec.rhsRaw)
            else expected = spec.rhsRaw
            const lhs = __normalizeCompareValue(__evalPredicateLhs(item, spec))
            const rhs = __normalizeCompareValue(expected)
            const ok = spec.op === '!=' ? lhs != rhs : lhs == rhs
            if (!ok) { allMatch = false; break }
          }
          if (allMatch) return true
        }
        return false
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
