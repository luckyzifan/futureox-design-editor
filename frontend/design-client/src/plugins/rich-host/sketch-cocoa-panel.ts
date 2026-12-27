/**
 * Bounded, host-owned Sketch AppKit / WebKit panel bridge (#5303-#5305).
 *
 * Maps the subset of NSPanel/NSWindow/WKWebView used by sketch-module-web-view
 * plugins onto the existing sandboxed plugin UI window (`showUI` + plugin UI
 * message bridge). No native Cocoa execution, filesystem access, or network
 * access is added: panel HTML is read only from the admitted plugin package
 * resources, relative local scripts are inlined within the package budget, and
 * the host UI CSP/network policy continues to apply. Truly unsupported native
 * APIs still fail closed with explicit `unsupported_api` errors.
 */
export const SKETCH_COCOA_PANEL_SHIM = String.raw`
function __installSketchCocoaPanel(options) {
  const host = options.host
  const textOf = options.textOf
  const makeClassToken = options.makeClassToken
  const makeList = options.makeList
  const meta = options.meta && typeof options.meta === 'object' ? options.meta : { name: 'Sketch Plugin', id: 'sketch.plugin' }

  const MAX_PANELS = 8
  const MAX_DYNAMIC_CLASSES = 128
  const MAX_DYNAMIC_METHODS = 64
  const MAX_USER_SCRIPTS = 32
  const MAX_INLINE_SCRIPTS = 8
  const MAX_INLINE_STYLES = 8
  const MAX_PENDING_EVALS = 32
  const MAX_RESOURCE_HTML_CHARS = 2 * 1024 * 1024
  const MAX_RESOURCE_SCRIPT_CHARS = 2 * 1024 * 1024
  const MAX_BRIDGE_BODY_CHARS = 4 * 1024 * 1024
  const MAX_EVAL_SCRIPT_CHARS = 4 * 1024 * 1024
  const MAX_PANEL_URL_CHARS = 1024
  const MAX_FRAME_VALUE = 100000

  const dynamicClasses = new Map()
  const dynamicClassSerial = { value: 0 }
  const panels = Object.create(null)
  let panelSerial = 0
  let evalSerial = 0
  let activePanelCount = 0

  function classNameOf(cls) {
    if (!cls) return ''
    if (typeof cls === 'string') return cls
    if (typeof cls.__sketchClass === 'string') return cls.__sketchClass
    if (typeof cls.name === 'string' && cls.name) return cls.name
    return ''
  }

  function boundedNumber(value, fallback) {
    const num = Number(value)
    if (!Number.isFinite(num)) return fallback
    return Math.max(-MAX_FRAME_VALUE, Math.min(MAX_FRAME_VALUE, num))
  }

  function normalizeRect(rect) {
    if (!rect || typeof rect !== 'object') {
      return { x: 0, y: 0, width: 0, height: 0, origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } }
    }
    const raw = typeof rect === 'function' ? rect() : rect
    const origin = raw && raw.origin ? raw.origin : raw
    const size = raw && raw.size ? raw.size : raw
    const x = boundedNumber(typeof origin.x === 'function' ? origin.x() : origin.x, 0)
    const y = boundedNumber(typeof origin.y === 'function' ? origin.y() : origin.y, 0)
    const width = Math.max(0, boundedNumber(typeof size.width === 'function' ? size.width() : size.width, 0))
    const height = Math.max(0, boundedNumber(typeof size.height === 'function' ? size.height() : size.height, 0))
    return { x: x, y: y, width: width, height: height, origin: { x: x, y: y }, size: { width: width, height: height } }
  }

  function makeObjectValue(className, props) {
    const out = Object.assign({ __sketchClass: className }, props || {})
    out.isKindOfClass = function (cls) {
      const target = classNameOf(cls)
      return target === className || target === 'NSObject'
    }
    out.isMemberOfClass = function (cls) { return classNameOf(cls) === className }
    return out
  }

  // ---- bounded Objective-C dynamic delegate classes (mocha-js-delegate) ----
  function createDynamicClass(name, methods) {
    const selectors = Object.keys(methods)
    return Object.freeze({
      __sketchClass: name,
      __sketchDynamicClassName: name,
      new: function (instanceVariables) {
        const instance = Object.create(null)
        for (let i = 0; i < selectors.length; i++) {
          const selector = selectors[i]
          const handler = methods[selector]
          instance[selector] = function () { return handler.apply(instance, arguments) }
        }
        if (instanceVariables && typeof instanceVariables === 'object' && !Array.isArray(instanceVariables)) {
          Object.keys(instanceVariables).forEach(function (key) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') return
            instance[key] = instanceVariables[key]
          })
        }
        return instance
      },
    })
  }

  globalThis.MOClassDescription = makeClassToken('MOClassDescription', {
    allocateDescriptionForClassWithName_superclass_: function (name, _superclass) {
      const className = String(name == null ? '' : name)
      if (!className || className.length > 160) throw new Error('invalid_value: Dynamic Objective-C class name is invalid')
      const methods = Object.create(null)
      let registered = false
      const addInstanceMethod = function (selector, fn) {
        const key = String(selector == null ? '' : selector)
        if (!key || key.length > 200 || typeof fn !== 'function' || Object.keys(methods).length >= MAX_DYNAMIC_METHODS) {
          throw new Error('plugin_limit: Dynamic Objective-C delegate exceeds host limits')
        }
        methods[key] = fn
      }
      return {
        // cocoascript-class (sketch-module-web-view delegates) uses the
        // trailing-underscore selector form; both spellings take (selector, fn) (#5788).
        addInstanceMethodWithSelector_function: addInstanceMethod,
        addInstanceMethodWithSelector_function_: addInstanceMethod,
        addInstanceVariableWithName_typeEncoding: function (varName, _encoding) {
          const key = String(varName == null ? '' : varName)
          if (!key || key.length > 120) throw new Error('invalid_value: Dynamic Objective-C instance variable is invalid')
        },
        addProperty: function (_description) { return undefined },
        registerClass: function () {
          if (!registered) {
            if (dynamicClasses.size >= MAX_DYNAMIC_CLASSES) throw new Error('plugin_limit: Too many dynamic Objective-C delegate classes')
            dynamicClasses.set(className, createDynamicClass(className, methods))
            registered = true
          }
          // The real Mocha registerClass hands back the registered class; cocoascript-class
          // returns it directly and constructs delegate instances with .new() (#5788).
          return dynamicClasses.get(className)
        },
        // CocoaScript trailing-underscore selector spellings of the same
        // accessors, used by legacy dynamic-delegate builders such as
        // LayerRenamer 1.3 (#5579).
        addInstanceMethodWithSelector_function_: function (selector, fn) { return this.addInstanceMethodWithSelector_function(selector, fn) },
        addInstanceVariableWithName_typeEncoding_: function (varName, encoding) { return this.addInstanceVariableWithName_typeEncoding(varName, encoding) },
      }
    },
  })
  globalThis.MOPropertyDescription = makeClassToken('MOPropertyDescription', {
    new: function () { return { name: '', typeEncoding: '', weak: false, ivarName: '' } },
  })
  globalThis.__mocha__ = Object.assign({}, globalThis.__mocha__ || {}, {
    createBlock_function: function (_encoding, fn) { return typeof fn === 'function' ? fn : function () {} },
  })

  function resolveDynamicClass(name) {
    return dynamicClasses.get(String(name == null ? '' : name)) || null
  }

  // ---- common Cocoa constants / value helpers ----
  Object.assign(globalThis, {
    NSTitledWindowMask: 1,
    NSClosableWindowMask: 2,
    NSMiniaturizableWindowMask: 4,
    NSResizableWindowMask: 8,
    NSTexturedBackgroundWindowMask: 256,
    NSFullSizeContentViewWindowMask: 32768,
    NSFullScreenWindowMask: 16384,
    NSBackingStoreBuffered: 2,
    NSViewWidthSizable: 2,
    NSViewHeightSizable: 16,
    NSWindowTitleHidden: 1,
    NSWindowCollectionBehaviorCanJoinAllSpaces: 1,
    NSWindowCollectionBehaviorStationary: 16,
    NSWindowCollectionBehaviorIgnoresCycle: 64,
    NSWindowCollectionBehaviorFullScreenPrimary: 128,
    NSWindowCollectionBehaviorFullScreenAuxiliary: 256,
    NSWindowAbove: 1,
    NSWindowBelow: -1,
    NSWindowZoomButton: 0,
    NSWindowMiniaturizeButton: 1,
    NSWindowCloseButton: 2,
    NSWindowFullScreenButton: 3,
    NSNormalWindowLevel: 0,
    NSFloatingWindowLevel: 3,
    NSTornOffMenuWindowLevel: 3,
    NSModalPanelWindowLevel: 8,
    NSDockWindowLevel: 20,
    NSMainMenuWindowLevel: 24,
    NSStatusWindowLevel: 25,
    NSPopUpMenuWindowLevel: 101,
    NSScreenSaverWindowLevel: 1000,
    kCGDesktopWindowLevel: -2147483623,
    kCGMaximumWindowLevelKey: 15,
    kCGMinimumWindowLevelKey: 14,
    NSWindowSharingNone: 0,
    NSWindowSharingReadOnly: 1,
    NSInformationalRequest: 10,
    NSKeyValueChangeNewKey: 'NSKeyValueChangeNewKey',
    NSKeyValueObservingOptionNew: 1,
    NSAppearanceNameAqua: 'NSAppearanceNameAqua',
    NSAppearanceNameDarkAqua: 'NSAppearanceNameDarkAqua',
    NSVisualEffectBlendingModeBehindWindow: 0,
    NSVisualEffectStateActive: 1,
    NSVisualEffectMaterialLight: 0,
    NSVisualEffectMaterialAppearanceBased: 1,
    NSVisualEffectMaterialDark: 2,
    NSVisualEffectMaterialTitlebar: 3,
    NSVisualEffectMaterialSelection: 4,
    NSVisualEffectMaterialMenu: 5,
    NSVisualEffectMaterialPopover: 6,
    NSVisualEffectMaterialSidebar: 7,
    NSVisualEffectMaterialMediumLight: 8,
    NSVisualEffectMaterialUltraDark: 9,
    NSLayoutAttributeLeft: 1,
    NSLayoutAttributeRight: 2,
    NSLayoutAttributeTop: 3,
    NSLayoutAttributeBottom: 4,
    NSLayoutRelationEqual: 0,
    NSEventTypeLeftMouseDown: 1,
  })
  globalThis.CGSizeMake = function (width, height) { return { width: boundedNumber(width, 0), height: boundedNumber(height, 0) } }
  globalThis.CGPointMake = function (x, y) { return { x: boundedNumber(x, 0), y: boundedNumber(y, 0) } }
  globalThis.NSMakeRect = function (x, y, width, height) {
    const rect = normalizeRect({ origin: { x: x, y: y }, size: { width: width, height: height } })
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, origin: rect.origin, size: rect.size }
  }
  globalThis.CGWindowLevelForKey = function (key) { return Number(key) === 15 ? 1000000 : -1000000 }

  // ---- NSColor / NSCharacterSet / NSURL / NSURLRequest / NSEvent ----
  function makeNSColor(name, r, g, b, a) {
    const color = makeObjectValue('NSColor', {
      name: name,
      r: boundedNumber(r, 0), g: boundedNumber(g, 0), b: boundedNumber(b, 0), a: boundedNumber(a, 1),
    })
    return color
  }
  globalThis.NSColor = makeClassToken('NSColor', {
    lightGrayColor: function () { return makeNSColor('lightGray', 0.75, 0.75, 0.75, 1) },
    darkGrayColor: function () { return makeNSColor('darkGray', 0.25, 0.25, 0.25, 1) },
    blackColor: function () { return makeNSColor('black', 0, 0, 0, 1) },
    whiteColor: function () { return makeNSColor('white', 1, 1, 1, 1) },
    labelColor: function () { return makeNSColor('label', 0, 0, 0, 1) },
    secondaryLabelColor: function () { return makeNSColor('secondaryLabel', 0.4, 0.4, 0.4, 1) },
    clearColor: function () { return makeNSColor('clear', 0, 0, 0, 0) },
    windowBackgroundColor: function () { return makeNSColor('windowBackground', 1, 1, 1, 1) },
    colorWithSRGBRed_green_blue_alpha: function (r, g, b, a) { return makeNSColor('srgb', r, g, b, a) },
    colorWithCalibratedRed_green_blue_alpha: function (r, g, b, a) { return makeNSColor('calibrated', r, g, b, a) },
    colorWithDeviceRed_green_blue_alpha: function (r, g, b, a) { return makeNSColor('device', r, g, b, a) },
    colorWithRed_green_blue_alpha: function (r, g, b, a) { return makeNSColor('calibrated', r, g, b, a) },
    colorWithWhite_alpha: function (w, a) { return makeNSColor('white', w, w, w, a) },
  })
  const queryAllowedCharacterSet = makeClassToken('NSCharacterSet', { __sketchCharacterSet: 'url-query' })
  globalThis.NSCharacterSet = makeClassToken('NSCharacterSet', {
    URLQueryAllowedCharacterSet: function () { return queryAllowedCharacterSet },
  })

  function decodeFileUrlText(raw) {
    let text = String(raw == null ? '' : raw).trim()
    if (/^file:\/\//i.test(text)) text = text.replace(/^file:\/\//i, '')
    try { text = decodeURIComponent(text) } catch (error) { void error }
    return text
  }
  function makeNSURL(raw) {
    const absolute = String(raw == null ? '' : raw)
    const pathText = decodeFileUrlText(absolute)
    return makeObjectValue('NSURL', {
      absoluteString: function () { return absolute },
      path: function () { return pathText },
      toString: function () { return absolute },
      valueOf: function () { return absolute },
    })
  }
  globalThis.NSURL = makeClassToken('NSURL', {
    URLWithString: function (raw) { return makeNSURL(raw) },
    fileURLWithPath: function (raw) { return makeNSURL('file://' + String(raw == null ? '' : raw)) },
  })
  globalThis.NSURLRequest = makeClassToken('NSURLRequest', {
    requestWithURL: function (url) {
      return makeObjectValue('NSURLRequest', {
        URL: function () { return url },
        URLWithString: function () { return String(url == null ? '' : url) },
      })
    },
  })
  globalThis.NSEvent = makeClassToken('NSEvent', {
    pressedMouseButtons: function () { return 0 },
    mouseLocation: function () { return { x: 0, y: 0 } },
  })
  globalThis.NSLayoutConstraint = makeClassToken('NSLayoutConstraint', {
    constraintWithItem_attribute_relatedBy_toItem_attribute_multiplier_constant: function () { return {} },
  })
  globalThis.NSToolbar = makeClassToken('NSToolbar', {
    alloc: function () {
      return {
        initWithIdentifier: function (identifier) {
          return { identifier: String(identifier == null ? '' : identifier), setShowsBaselineSeparator: function () {} }
        },
      }
    },
  })
  globalThis.NSVisualEffectView = makeClassToken('NSVisualEffectView', {
    alloc: function () {
      return {
        initWithFrame: function (frame) {
          return {
            __sketchClass: 'NSVisualEffectView',
            frame: function () { return normalizeRect(frame) },
            setFrame: function () {},
            setAutoresizingMask: function () {},
            setBlendingMode: function () {},
            setState: function () {},
            setMaterial: function () {},
            removeFromSuperview: function () {},
          }
        },
      }
    },
  })
  globalThis.NSWorkspace = makeClassToken('NSWorkspace', {
    sharedWorkspace: function () {
      return {
        openURL: function () {
          throw new Error('unsupported_api: Native macOS NSWorkspace external URL opening is not supported in this isolated Sketch plugin host')
        },
      }
    },
  })

  // ---- NSApplication / NSApp / NSScreen / MSTheme ----
  const mainAppearance = makeObjectValue('NSAppearance', {
    name: function () { return globalThis.NSAppearanceNameAqua },
    bestMatchFromAppearancesWithNames: function (names) {
      if (Array.isArray(names) && names.length) return String(names[0])
      if (names && typeof names.count === 'function' && names.count() > 0) return String(names.objectAtIndex(0))
      return globalThis.NSAppearanceNameAqua
    },
  })
  const mainWindowStub = {
    makeKeyAndOrderFront: function () {},
    orderBack: function () {},
    currentEvent: function () { return { type: function () { return 0 }, locationInWindow: function () { return { x: 0, y: 0 } } } },
  }
  const sketchApp = {
    activateIgnoringOtherApps: function () {},
    effectiveAppearance: function () { return mainAppearance },
    mainWindow: function () { return mainWindowStub },
    requestUserAttention: function () { return 0 },
    cancelUserAttentionRequest: function () {},
    addObserver_forKeyPath_options_context: function () {},
    removeObserver_forKeyPath: function () {},
    displayDialog_withTitle: function (body, title) {
      const message = String(body == null ? '' : body).slice(0, 400)
      const heading = String(title == null ? '' : title).slice(0, 80)
      const text = heading && message ? heading + ': ' + message : (heading || message)
      if (!text) return
      host('notify', { message: text })
    },
  }
  globalThis.NSApplication = makeClassToken('NSApplication', {
    sharedApplication: function () { return sketchApp },
  })
  globalThis.NSApp = sketchApp
  function makeScreen() {
    const rect = globalThis.CGRectMake(0, 0, 1440, 900)
    return {
      frame: function () { return rect },
      visibleFrame: function () { return rect },
      // Legacy icon code branches on retina scale (Sketch Guides #5773);
      // bounded local panels render at the logical 1x scale.
      backingScaleFactor: function () { return 1 },
    }
  }
  globalThis.NSScreen = makeClassToken('NSScreen', {
    screens: function () { return makeList([makeScreen()]) },
    mainScreen: function () { return makeScreen() },
  })
  globalThis.MSTheme = makeClassToken('MSTheme', {
    sharedTheme: function () { return { isDark: function () { return false } } },
  })

  // ---- resources + panel document packaging ----
  function decodeResourceBytes(base64) {
    const text = typeof base64 === 'string' ? base64 : ''
    const bytes = figma.base64Decode(text)
    if (bytes.byteLength > MAX_RESOURCE_HTML_CHARS) throw new Error('plugin_limit: Sketch panel resource exceeds the host resource budget')
    return bytes
  }

  function resourceMarkerEnd(text) {
    const lower = text.toLowerCase()
    const marker = 'contents/resources/'
    let index = lower.lastIndexOf(marker)
    while (index >= 0) {
      if (index === 0 || text[index - 1] === '/') {
        const prefix = text.slice(0, index)
        if (/(?:^|\/)\.\.(?:\/|$)/.test(prefix) || /(?:^|\/)(?:__MACOSX|\._)/.test(prefix)) {
          throw new Error('invalid_value: Sketch panel resource path leaves Contents/Resources')
        }
        return index + marker.length
      }
      index = lower.lastIndexOf(marker, index - 1)
    }
    return -1
  }

  function decodeResourceReference(raw, label) {
    let text = raw.trim().replace(/\\/g, '/')
    if (!text || text.length > 512 || text.startsWith('//')) return null
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)
    let fileUrl = false
    if (scheme) {
      if (scheme[1].toLowerCase() !== 'file') return null
      fileUrl = true
      text = /^file:\/\//i.test(text) ? text.replace(/^file:\/\//i, '') : text.replace(/^file:/i, '')
    }
    const queryAt = text.search(/[?#]/)
    if (queryAt >= 0) text = text.slice(0, queryAt)
    if (!text) return null
    try { text = decodeURIComponent(text) } catch (error) { void error; throw new Error('invalid_value: ' + label) }
    if (!text || /[\u0000-\u001f\u007f]/.test(text)) return null
    return { text: text, fileUrl: fileUrl }
  }

  function normalizeResourceName(raw) {
    if (typeof raw !== 'string') return null
    const text = raw.trim().replace(/\\/g, '/')
    if (!text || text.length > 512) return null
    if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error('invalid_value: Sketch panel resource path is invalid')
    const out = []
    for (const part of text.split('/')) {
      if (!part || part === '.') continue
      if (part === '..' || part === '__MACOSX' || part.startsWith('._') || part === '__proto__' || part === 'constructor' || part === 'prototype') {
        throw new Error('invalid_value: Sketch panel resource path leaves Contents/Resources')
      }
      out.push(part)
    }
    return out.length ? out.join('/') : null
  }

  function resolvePanelResourceName(location) {
    let raw = ''
    if (typeof location === 'string') raw = location
    else if (location && typeof location === 'object') {
      if (typeof location.path === 'function') raw = location.path()
      else if (typeof location.absoluteString === 'function') raw = location.absoluteString()
      else raw = String(location)
    }
    raw = String(raw == null ? '' : raw).trim()
    if (!raw || raw.length > MAX_PANEL_URL_CHARS || /[\u0000-\u001f\u007f]/.test(raw)) return null
    const decoded = decodeResourceReference(raw, 'Sketch panel resource path is invalid')
    if (!decoded) return null
    let resourcePath = decoded.text
    const markerEnd = resourceMarkerEnd(resourcePath)
    if (markerEnd >= 0) resourcePath = resourcePath.slice(markerEnd)
    else if (decoded.fileUrl || resourcePath.startsWith('/')) return null
    const name = normalizeResourceName(resourcePath)
    if (!name || !/\.html?$/i.test(name)) return null
    return name
  }

  function resolveRelativeResourceName(baseName, reference) {
    const decoded = decodeResourceReference(String(reference == null ? '' : reference), 'Sketch panel resource reference is invalid')
    if (!decoded) return null
    let resourcePath = decoded.text
    let parts
    const markerEnd = resourceMarkerEnd(resourcePath)
    if (markerEnd >= 0) {
      resourcePath = resourcePath.slice(markerEnd)
      parts = []
    } else {
      if (decoded.fileUrl || resourcePath.startsWith('/')) return null
      parts = baseName.split('/').slice(0, -1)
    }
    for (const segment of resourcePath.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        if (!parts.length) throw new Error('invalid_value: Sketch panel resource reference leaves Contents/Resources')
        parts.pop()
        continue
      }
      if (segment === '__MACOSX' || segment.startsWith('._') || segment === '__proto__' || segment === 'constructor' || segment === 'prototype') {
        throw new Error('invalid_value: Sketch panel resource reference is invalid')
      }
      parts.push(segment)
    }
    return parts.length ? parts.join('/') : null
  }

  function readResourceText(name) {
    const normalized = normalizeResourceName(name)
    if (!normalized) throw new Error('invalid_value: Sketch panel resource name is invalid')
    const result = host('sketchResourceRead', { name: normalized })
    const bytes = decodeResourceBytes(result && result.base64)
    if (!bytes.byteLength) throw new Error('invalid_value: Sketch panel resource is empty')
    const text = utf8DecodeBytes(bytes)
    if (text.length > MAX_RESOURCE_HTML_CHARS) throw new Error('plugin_limit: Sketch panel resource exceeds the host resource budget')
    return text
  }

  function inlinePanelLocalScripts(html, resourceName) {
    let count = 0
    let totalChars = 0
    const pattern = /<!--[\s\S]*?(?:-->|$)|<script\b([^>]*?)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')([^>]*)>([\s\S]*?)<\/script\s*>/gi
    return html.replace(pattern, function (match, before, doubleQuoted, singleQuoted, after) {
      if (match.slice(0, 4) === '<!--') return match
      const sourceRef = String(doubleQuoted != null ? doubleQuoted : (singleQuoted != null ? singleQuoted : ''))
      if (count >= MAX_INLINE_SCRIPTS) return match
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(sourceRef)) return match
      let resolved
      try { resolved = resolveRelativeResourceName(resourceName, sourceRef) } catch (error) { throw error }
      if (!resolved) return match
      const code = readResourceText(resolved)
      if (code.length > MAX_RESOURCE_SCRIPT_CHARS) throw new Error('plugin_limit: Sketch panel script exceeds the host resource budget')
      count += 1
      totalChars += code.length
      if (totalChars > MAX_RESOURCE_SCRIPT_CHARS) throw new Error('plugin_limit: Sketch panel scripts exceed the host resource budget')
      const safe = code.replace(/<\/script/gi, '<\\/script')
      return '<script' + before + after + '>' + safe + '</script>'
    })
  }

  function inlinePanelLocalStyles(html, resourceName) {
    let count = 0
    let totalChars = 0
    return html.replace(/<!--[\s\S]*?(?:-->|$)|<link\b([^>]*)>/gi, function (match, attrs) {
      if (match.slice(0, 4) === '<!--') return match
      if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet)(?:\s|$|\/)/i.test(attrs)) return match
      const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      if (!href) return match
      const sourceRef = String(href[1] != null ? href[1] : (href[2] != null ? href[2] : href[3]))
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(sourceRef)) return match
      if (count >= MAX_INLINE_STYLES) return match
      const resolved = resolveRelativeResourceName(resourceName, sourceRef)
      if (!resolved) return match
      const css = readResourceText(resolved)
      if (css.length > MAX_RESOURCE_SCRIPT_CHARS) throw new Error('plugin_limit: Sketch panel stylesheet exceeds the host resource budget')
      count += 1
      totalChars += css.length
      if (totalChars > MAX_RESOURCE_SCRIPT_CHARS) throw new Error('plugin_limit: Sketch panel stylesheets exceed the host resource budget')
      const mediaMatch = /\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      const media = mediaMatch ? String(mediaMatch[1] != null ? mediaMatch[1] : (mediaMatch[2] != null ? mediaMatch[2] : mediaMatch[3])) : ''
      const safe = css.replace(/<\/style/gi, '<\\/style')
      return '<style' + (media ? ' media="' + media.replace(/["<>&]/g, '') + '"' : '') + '>' + safe + '</style>'
    })
  }

  function escapeInlineScript(source) {
    return String(source == null ? '' : source).replace(/<\/script/gi, '<\\/script')
  }

  function buildPanelBootstrap(panelId) {
    return '(function(){' +
      'var panelId=' + JSON.stringify(String(panelId)) + ';' +
      'var hostPost=window.postMessage.bind(window);' +
      'var sent=false;' +
      'function send(payload){try{hostPost({pluginMessage:{__futureoxSketchPanel:payload}},"*")}catch(error){void error}}' +
      'function encodeEvalValue(value){try{var text=JSON.stringify(value);return typeof text==="string"?text:"null"}catch(error){return "null"}}' +
      'function sendEvalResult(id,value){send({panelId:panelId,kind:"evalResult",id:id,value:encodeEvalValue(value)})}' +
      'var bridge={postMessage:function(body){var text=String(body==null?"":body);if(text.length>4194304)return;send({panelId:panelId,kind:"bridge",body:text})}};' +
      'window.webkit=window.webkit||{};window.webkit.messageHandlers=window.webkit.messageHandlers||{};window.webkit.messageHandlers.__skpm_sketchBridge=bridge;' +
      'window.addEventListener("message",function(event){var data=event&&event.data;if(!data||typeof data!=="object"||!data.pluginMessage||typeof data.pluginMessage!=="object")return;' +
      'var msg=data.pluginMessage.__futureoxSketchPanel;if(!msg||typeof msg!=="object"||msg.panelId!==panelId)return;' +
      'if(msg.kind==="eval"){var id=typeof msg.id==="string"?msg.id:"";try{var script=String(msg.script==null?"":msg.script);if(script.length>4194304)throw new Error("plugin_limit");' +
      'var result=(0,eval)(script);if(result&&typeof result.then==="function"){result.then(function(value){sendEvalResult(id,value)},function(error){send({panelId:panelId,kind:"evalError",id:id,message:String(error&&error.message||error).slice(0,500)})})}else{sendEvalResult(id,result)}}' +
      'catch(error){send({panelId:panelId,kind:"evalError",id:id,message:String(error&&error.message||error).slice(0,500)})}}});' +
      'function ready(){if(sent)return;sent=true;send({panelId:panelId,kind:"ready"})}' +
      'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",ready,{once:true});window.addEventListener("load",ready,{once:true})}else{ready()}' +
      '})();'
  }

  function findTagEndOutsideComments(html, tagName) {
    const pattern = new RegExp('<!--[\\s\\S]*?(?:-->|$)|<' + tagName + '\\b[^>]*>', 'gi')
    let match
    while ((match = pattern.exec(html)) !== null) {
      if (match[0].slice(0, 4) === '<!--') continue
      return match.index + match[0].length
    }
    return -1
  }

  function injectPanelHead(html, injections) {
    const headAt = findTagEndOutsideComments(html, 'head')
    if (headAt >= 0) {
      return html.slice(0, headAt) + injections + html.slice(headAt)
    }
    const htmlAt = findTagEndOutsideComments(html, 'html')
    if (htmlAt >= 0) {
      return html.slice(0, htmlAt) + '<head>' + injections + '</head>' + html.slice(htmlAt)
    }
    return '<head>' + injections + '</head>' + html
  }

  function sendPanelToHost(panelId, payload) {
    host('postMessage', { message: { __futureoxSketchPanel: Object.assign({ panelId: panelId }, payload) } })
  }

  // ---- view / webview / panel implementation ----
  function makePanelView(frame, panel) {
    const state = {
      frame: normalizeRect(frame),
      subviews: [],
      autoresizingMask: 0,
      translates: true,
      superview: null,
      panel: panel,
    }
    const view = {
      __sketchClass: 'NSView',
      __sketchPanelViewState: state,
      setFlipped: function () { return view },
      isFlipped: function () { return false },
      setWantsLayer: function () { return view },
      wantsLayer: function () { return false },
      layer: function () { return { setBackgroundColor: function () { return this }, backgroundColor: function () { return null } } },
      setFrame: function (next) { state.frame = normalizeRect(next); return view },
      frame: function () { return state.frame },
      bounds: function () { return normalizeRect(state.frame) },
      addSubview: function (child) {
        if (!child || typeof child !== 'object' || child === view) return view
        if (state.subviews.length >= 16) throw new Error('plugin_limit: Sketch panel view exceeds maximum subviews')
        if (state.subviews.indexOf(child) < 0) state.subviews.push(child)
        if (child.__sketchWebViewState) {
          const owner = state.panel
          child.__sketchWebViewState.panel = owner
          if (owner) owner.__state.webview = child
        }
        return view
      },
      addSubview_positioned_relativeTo: function (child) { return view.addSubview(child) },
      subviews: function () { return makeList(state.subviews) },
      superview: function () { return state.superview },
      setAutoresizingMask: function (mask) { state.autoresizingMask = Number(mask) || 0; return view },
      setTranslatesAutoresizingMaskIntoConstraints: function (value) { state.translates = Boolean(value); return view },
      addConstraint: function () { return view },
      setNextKeyView: function () { return view },
      setNeedsDisplay: function () {},
      convertPoint_fromView: function (point) {
        return { x: Number(point && point.x) || 0, y: Number(point && point.y) || 0 }
      },
      isKindOfClass: function (cls) {
        const target = classNameOf(cls)
        return target === 'NSView' || target === 'NSObject'
      },
      isMemberOfClass: function (cls) { return classNameOf(cls) === 'NSView' },
    }
    return view
  }

  function makeWindowButton() {
    const buttonState = { hidden: false, enabled: true }
    return {
      setHidden: function (value) { buttonState.hidden = Boolean(value); return this },
      isHidden: function () { return buttonState.hidden },
      setEnabled: function (value) { buttonState.enabled = Boolean(value); return this },
      isEnabled: function () { return buttonState.enabled },
      superview: function () {
        return { addSubview_positioned_relative: function () { return this } }
      },
    }
  }

  function closePanel(panel, askFirst) {
    const st = panel.__state
    if (st.closed || st.closing) return
    st.closing = true
    const delegate = st.delegate
    try {
      if (askFirst && delegate && typeof delegate['windowShouldClose:'] === 'function') {
        const shouldClose = delegate['windowShouldClose:'](panel)
        if (!shouldClose) return
      }
      const wasVisible = st.visible
      st.closed = true
      st.visible = false
      st.key = false
      const webState = st.webview && st.webview.__sketchWebViewState
      if (webState && webState.pendingEvals) {
        const pending = webState.pendingEvals
        webState.pendingEvals = Object.create(null)
        Object.keys(pending).forEach(function (id) {
          try { pending[id](undefined, new Error('plugin_closed: Sketch panel is closed')) } catch (error) { void error }
        })
      }
      if (st.panelId && panels[st.panelId]) {
        delete panels[st.panelId]
        activePanelCount = Math.max(0, activePanelCount - 1)
      }
      st.panelId = null
      if (webState) {
        webState.panelId = null
        webState.uiPublished = false
      }
      if (st.uiPublished) {
        st.uiPublished = false
        try { host('uiClose', null) } catch (error) { void error }
      }
      if (wasVisible && delegate && typeof delegate['windowDidResignKey:'] === 'function') {
        delegate['windowDidResignKey:'](panel)
      }
      if (delegate && typeof delegate['windowWillClose:'] === 'function') {
        delegate['windowWillClose:'](panel)
      }
    } finally {
      st.closing = false
    }
  }

  function makePanel(className, contentRect, styleMask) {
    const state = {
      frame: normalizeRect(contentRect),
      styleMask: Number(styleMask) || 0,
      title: String(meta.name || 'Sketch Plugin'),
      visible: false,
      key: false,
      closed: false,
      closing: false,
      level: globalThis.NSNormalWindowLevel,
      collectionBehavior: 0,
      delegate: null,
      uiPublished: false,
      panelId: null,
      webview: null,
      buttons: Object.create(null),
      minSize: { width: 0, height: 0 },
      maxSize: { width: 10000, height: 10000 },
      minimized: false,
      zoomed: false,
      fullscreen: false,
      alpha: 1,
      hasShadow: true,
      movable: true,
      contentView: null,
    }
    const contentView = makePanelView(contentRect, null)
    state.contentView = contentView
    contentView.__sketchPanelViewState.panel = null
    // In AppKit the root contentView's superview is the window theme frame, never
    // null; frameless sketch-module-web-view windows run constraint plumbing
    // (fitSubviewToView) against it (#5788).
    contentView.__sketchPanelViewState.superview = makePanelView(contentRect, null)
    const panel = {
      __sketchClass: className,
      __state: state,
      delegate: function () { return state.delegate || { utils: null } },
      setDelegate: function (delegate) { state.delegate = delegate || null; return panel },
      contentView: function () { return state.contentView },
      frame: function () { return normalizeRect(state.frame) },
      setFrame_display_animate: function (next) {
        state.frame = normalizeRect(next)
        const delegate = state.delegate
        if (delegate && typeof delegate['windowDidMove:'] === 'function') delegate['windowDidMove:'](panel)
      },
      // Two-argument setFrame:display: variant used by legacy floating panels
      // such as Sketch Guides (#5773); animation flags are not applicable to
      // the bounded local panel, so only the frame is applied.
      setFrame_display: function (next) {
        return panel.setFrame_display_animate(next)
      },
      styleMask: function () { return state.styleMask },
      setStyleMask: function (mask) { state.styleMask = Number(mask) || 0; return panel },
      setBackgroundColor: function (color) { state.backgroundColor = color || null; return panel },
      collectionBehavior: function () { return state.collectionBehavior },
      setCollectionBehavior: function (behavior) { state.collectionBehavior = Number(behavior) || 0; return panel },
      level: function () { return state.level },
      setLevel: function (level) { state.level = boundedNumber(level, 0); return panel },
      title: function () { return state.title },
      setTitle: function (title) { state.title = String(title == null ? '' : title).slice(0, 160); return panel },
      isVisible: function () { return state.visible },
      isKeyWindow: function () { return state.key && state.visible },
      isClosable: function () { return (state.styleMask & globalThis.NSClosableWindowMask) !== 0 },
      isMiniaturizable: function () { return (state.styleMask & globalThis.NSMiniaturizableWindowMask) !== 0 },
      isResizable: function () { return (state.styleMask & globalThis.NSResizableWindowMask) !== 0 },
      isZoomed: function () { return state.zoomed },
      isMiniaturized: function () { return state.minimized },
      isMovable: function () { return state.movable },
      setMovable: function (value) { state.movable = Boolean(value); return panel },
      makeKeyAndOrderFront: function () {
        if (state.closed) return panel
        const wasVisible = state.visible
        state.visible = true
        state.key = true
        if (!wasVisible && state.uiPublished) {
          try { host('uiShow', null) } catch (error) { void error }
        }
        return panel
      },
      orderFrontRegardless: function () {
        if (state.closed) return panel
        const wasVisible = state.visible
        state.visible = true
        state.key = false
        if (!wasVisible && state.uiPublished) {
          try { host('uiShow', null) } catch (error) { void error }
        }
        return panel
      },
      orderBack: function () { state.key = false; return panel },
      orderOut: function () {
        const wasVisible = state.visible
        state.visible = false
        state.key = false
        if (wasVisible && state.uiPublished) {
          try { host('uiHide', null) } catch (error) { void error }
        }
        return panel
      },
      close: function () { closePanel(panel, false); return panel },
      performClose: function () { closePanel(panel, true); return panel },
      zoom: function () { state.zoomed = !state.zoomed; return panel },
      miniaturize: function () {
        state.minimized = true
        const delegate = state.delegate
        if (delegate && typeof delegate['windowDidMiniaturize:'] === 'function') delegate['windowDidMiniaturize:'](panel)
        return panel
      },
      deminiaturize: function () {
        state.minimized = false
        const delegate = state.delegate
        if (delegate && typeof delegate['windowDidDeminiaturize:'] === 'function') delegate['windowDidDeminiaturize:'](panel)
        return panel
      },
      toggleFullScreen: function () { state.fullscreen = !state.fullscreen; return panel },
      setAspectRatio: function () { return panel },
      setResizeIncrements: function () { return panel },
      setContentMinSize: function (size) {
        state.minSize = { width: Math.max(0, boundedNumber(size && size.width, 0)), height: Math.max(0, boundedNumber(size && size.height, 0)) }
        return panel
      },
      contentMinSize: function () { return { width: state.minSize.width, height: state.minSize.height } },
      setContentMaxSize: function (size) {
        state.maxSize = { width: Math.max(0, boundedNumber(size && size.width, 10000)), height: Math.max(0, boundedNumber(size && size.height, 10000)) }
        return panel
      },
      contentMaxSize: function () { return { width: state.maxSize.width, height: state.maxSize.height } },
      standardWindowButton: function (which) {
        const key = String(which)
        if (!state.buttons[key]) state.buttons[key] = makeWindowButton()
        return state.buttons[key]
      },
      center: function () { return panel },
      setHasShadow: function (value) { state.hasShadow = Boolean(value); return panel },
      hasShadow: function () { return state.hasShadow },
      setAlphaValue: function (value) { state.alpha = Math.max(0, Math.min(1, boundedNumber(value, 1))); return panel },
      alphaValue: function () { return state.alpha },
      setIgnoresMouseEvents: function () { return panel },
      setSharingType: function () { return panel },
      setDisableAutoHideCursor: function () { return panel },
      setVibrantView: function () { return panel },
      setOpaque: function () { return panel },
      setToolbar: function () { return panel },
      setHidesOnDeactivate: function () { return panel },
      setFrameAutosaveName: function () { return panel },
      frameAutosaveName: function () { return '' },
      setFrameUsingName_force: function () { return panel },
      flushWindow: function () {},
      currentEvent: function () { return { type: function () { return 0 }, locationInWindow: function () { return { x: 0, y: 0 } } } },
      isKindOfClass: function (cls) {
        const target = classNameOf(cls)
        return target === className || target === 'NSWindow' || target === 'NSPanel' || target === 'NSObject'
      },
      isMemberOfClass: function (cls) { return classNameOf(cls) === className },
      titlebarAppearsTransparent: false,
      titleVisibility: 0,
      isMovableByWindowBackground: false,
      backgroundColor: null,
      // Selector-form setters used by legacy floating panel setup code
      // (Sketch Guides #5773); they mirror the plain properties above.
      setTitlebarAppearsTransparent: function (value) { panel.titlebarAppearsTransparent = Boolean(value); return panel },
      setTitleVisibility: function (value) { panel.titleVisibility = Number(value) || 0; return panel },
      setMovableByWindowBackground: function (value) { panel.isMovableByWindowBackground = Boolean(value); return panel },
    }
    state.contentView.__sketchPanelViewState.panel = panel
    return panel
  }

  function makePanelClass(className) {
    return makeClassToken(className, {
      alloc: function () {
        return {
          init: function () { return makePanel(className, null, 0) },
          initWithContentRect_styleMask_backing_defer: function (rect, styleMask) {
            return makePanel(className, rect, styleMask)
          },
        }
      },
      new: function () { return makePanel(className, null, 0) },
    })
  }
  globalThis.NSPanel = makePanelClass('NSPanel')
  globalThis.NSWindow = makePanelClass('NSWindow')

  function makeUserContentController() {
    const scripts = []
    const handlers = Object.create(null)
    return {
      __scripts: scripts,
      __handlers: handlers,
      addUserScript: function (script) {
        if (!script || typeof script !== 'object' || typeof script.__sketchUserScriptSource !== 'string') {
          throw new Error('invalid_value: WKUserScript is invalid')
        }
        if (scripts.length >= MAX_USER_SCRIPTS) throw new Error('plugin_limit: Sketch panel exceeds maximum user scripts')
        scripts.push(script.__sketchUserScriptSource)
      },
      addScriptMessageHandler_name: function (handler, name) {
        const key = String(name == null ? '' : name)
        if (!key || key.length > 80 || !handler || typeof handler !== 'object') throw new Error('invalid_value: WKScriptMessageHandler is invalid')
        if (Object.keys(handlers).length >= 8 && !Object.prototype.hasOwnProperty.call(handlers, key)) {
          throw new Error('plugin_limit: Sketch panel exceeds maximum script message handlers')
        }
        handlers[key] = handler
      },
      handlerFor: function (name) { return handlers[String(name)] || null },
    }
  }
  function makeWebViewConfiguration() {
    const preferences = {
      values: Object.create(null),
      setValue_forKey: function (value, key) { preferences.values[String(key)] = value },
    }
    const controller = makeUserContentController()
    return {
      __sketchUserContentController: controller,
      preferences: function () { return preferences },
      userContentController: function () { return controller },
    }
  }
  globalThis.WKUserContentController = makeClassToken('WKUserContentController', {
    alloc: function () { return { init: makeUserContentController } },
  })
  globalThis.WKWebViewConfiguration = makeClassToken('WKWebViewConfiguration', {
    alloc: function () { return { init: makeWebViewConfiguration } },
  })
  globalThis.WKUserScript = makeClassToken('WKUserScript', {
    alloc: function () {
      return {
        initWithSource_injectionTime_forMainFrameOnly: function (source) {
          const text = String(source == null ? '' : source)
          if (text.length > MAX_BRIDGE_BODY_CHARS) throw new Error('plugin_limit: Sketch panel user script is too large')
          return { __sketchUserScriptSource: text }
        },
      }
    },
  })
  globalThis.WKInspectorWKWebView = makeClassToken('WKInspectorWKWebView')
  globalThis.WKWebView = makeClassToken('WKWebView', {
    alloc: function () {
      return {
        initWithFrame_configuration: function (frame, configuration) {
          const state = {
            frame: normalizeRect(frame),
            config: configuration && configuration.__sketchUserContentController ? configuration : makeWebViewConfiguration(),
            navigationDelegate: null,
            pendingEvals: Object.create(null),
            panel: null,
            resourceName: null,
            panelId: null,
            uiPublished: false,
            ready: false,
            loading: false,
            urlString: 'about:blank',
            title: '',
            self: null,
          }
          if (!state.config || !state.config.__sketchUserContentController) state.config = makeWebViewConfiguration()
          const webview = {
            __sketchClass: 'WKWebView',
            __sketchWebViewState: state,
            configuration: function () { return state.config },
            preferences: function () { return state.config.preferences() },
            userContentController: function () { return state.config.userContentController() },
            setNavigationDelegate: function (delegate) { state.navigationDelegate = delegate || null; return webview },
            navigationDelegate: function () { return state.navigationDelegate },
            setAutoresizingMask: function () { return webview },
            setFrame: function (next) { state.frame = normalizeRect(next); return webview },
            frame: function () { return normalizeRect(state.frame) },
            loadFileURL_allowingReadAccessToURL: function (url, _readAccess) {
              loadPanelDocument(webview, state, url)
              return webview
            },
            loadRequest: function (request) {
              const url = request && typeof request.URL === 'function' ? request.URL() : request
              loadPanelDocument(webview, state, url)
              return webview
            },
            URL: function () { return state.urlString },
            title: function () { return state.title },
            loading: function () { return state.loading },
            stopLoading: function () { state.loading = false },
            reload: function () { reloadPanelDocument(webview, state) },
            reloadFromOrigin: function () { reloadPanelDocument(webview, state) },
            canGoBack: function () { return false },
            canGoForward: function () { return false },
            backForwardList: function () {
              return {
                itemAtIndex: function () { return null },
                backList: function () { return { count: function () { return 0 } } },
                forwardList: function () { return { count: function () { return 0 } } },
              }
            },
            goBack: function () {},
            goForward: function () {},
            customUserAgent: function () { return '' },
            setMagnification: function () {},
            setMagnification_centeredAtPoint: function () {},
            magnification: function () { return 1 },
            setValue_forKey: function () {},
            evaluateJavaScript_completionHandler: function (script, callback) {
              evaluatePanelScript(state, script, callback)
              return undefined
            },
            convertPoint_fromView: function (point) {
              return { x: Number(point && point.x) || 0, y: Number(point && point.y) || 0 }
            },
            isKindOfClass: function (cls) {
              const target = classNameOf(cls)
              return target === 'WKWebView' || target === 'NSObject'
            },
            isMemberOfClass: function (cls) { return classNameOf(cls) === 'WKWebView' },
          }
          state.self = webview
          return webview
        },
      }
    },
    new: function () {
      const alloc = globalThis.WKWebView.alloc()
      return alloc.initWithFrame_configuration({ x: 0, y: 0, width: 800, height: 600 }, makeWebViewConfiguration())
    },
  })

  function closeOldPanelRegistration(state) {
    if (state.panelId && panels[state.panelId]) {
      delete panels[state.panelId]
      activePanelCount = Math.max(0, activePanelCount - 1)
    }
    state.panelId = null
  }

  function loadPanelDocument(webview, state, location) {
    const panel = state.panel
    if (!panel) throw new Error('invalid_value: Sketch panel webview is not attached to an NSPanel')
    const panelState = panel.__state
    if (panelState.closed) throw new Error('plugin_closed: Sketch panel is closed')
    const alreadyRegistered = Boolean(state.panelId && panels[state.panelId])
    if (!alreadyRegistered && activePanelCount >= MAX_PANELS) throw new Error('plugin_limit: Too many open Sketch panels')
    const resourceName = resolvePanelResourceName(location)
    if (!resourceName) throw new Error('unsupported_api: Sketch panel loadURL only supports bundled Contents/Resources HTML files')
    let html = readResourceText(resourceName)
    html = inlinePanelLocalStyles(html, resourceName)
    html = inlinePanelLocalScripts(html, resourceName)
    const panelId = 'sketch-panel-' + String(++panelSerial)
    const scripts = state.config.__sketchUserContentController.__scripts
    if (!Array.isArray(scripts)) throw new Error('invalid_value: Sketch panel configuration is invalid')
    let injections = '<script>' + escapeInlineScript(buildPanelBootstrap(panelId)) + '</script>'
    for (let i = 0; i < scripts.length; i++) {
      injections += '<script>' + escapeInlineScript(scripts[i]) + '</script>'
    }
    const documentHtml = injectPanelHead(html, injections)
    if (documentHtml.length > MAX_RESOURCE_HTML_CHARS) {
      throw new Error('plugin_limit: Sketch panel UI exceeds the local Sketch panel limit of ' + MAX_RESOURCE_HTML_CHARS + ' bytes')
    }
    closeOldPanelRegistration(state)
    state.resourceName = resourceName
    state.panelId = panelId
    state.urlString = 'file:///Contents/Resources/' + resourceName
    state.title = panelState.title
    state.ready = false
    state.loading = true
    state.uiPublished = true
    state.panel = panel
    panelState.uiPublished = true
    panelState.panelId = panelId
    panelState.webview = webview
    panels[panelId] = { panel: panel, webview: webview, state: state }
    activePanelCount += 1
    const frame = normalizeRect(panelState.frame)
    const width = Math.max(80, Math.min(800, Math.round(frame.width || state.frame.width || 300)))
    const height = Math.max(40, Math.min(800, Math.round(frame.height || state.frame.height || 200)))
    try {
      host('showUI', {
        html: documentHtml,
        width: width,
        height: height,
        title: panelState.title,
        visible: panelState.visible,
      })
    } catch (error) {
      delete panels[panelId]
      activePanelCount = Math.max(0, activePanelCount - 1)
      state.panelId = null
      state.uiPublished = false
      panelState.panelId = null
      panelState.uiPublished = false
      throw error
    }
  }

  function reloadPanelDocument(webview, state) {
    if (!state.resourceName) return
    loadPanelDocument(webview, state, 'Contents/Resources/' + state.resourceName)
  }

  function evaluatePanelScript(state, rawScript, callback) {
    const script = textOf(rawScript)
    if (script.length > MAX_EVAL_SCRIPT_CHARS) throw new Error('plugin_limit: Sketch panel script exceeds the host message budget')
    if (!state.panel || !state.panelId || !state.uiPublished) {
      throw new Error('invalid_value: Sketch panel UI is not open')
    }
    const id = 'eval-' + String(++evalSerial)
    if (typeof callback === 'function') {
      if (!state.pendingEvals) state.pendingEvals = Object.create(null)
      if (Object.keys(state.pendingEvals).length >= MAX_PENDING_EVALS) {
        throw new Error('plugin_limit: Sketch panel has too many pending JavaScript evaluations')
      }
      state.pendingEvals[id] = callback
    }
    try {
      sendPanelToHost(state.panelId, { kind: 'eval', id: id, script: script })
    } catch (error) {
      if (typeof callback === 'function') {
        delete state.pendingEvals[id]
        try { callback(undefined, error instanceof Error ? error : new Error(String(error))) } catch (callbackError) { void callbackError }
        return
      }
      throw error
    }
  }

  function deliverPanelBridge(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    const panelId = typeof message.panelId === 'string' ? message.panelId : ''
    if (!panelId || !Object.prototype.hasOwnProperty.call(panels, panelId)) return
    const record = panels[panelId]
    const state = record.state
    if (message.kind === 'ready') {
      if (state.ready) return
      state.ready = true
      state.loading = false
      const nav = state.navigationDelegate
      if (nav && typeof nav['webView:didFinishNavigation:'] === 'function') {
        nav['webView:didFinishNavigation:'](record.webview)
      }
      return
    }
    if (message.kind === 'bridge') {
      const body = typeof message.body === 'string' ? message.body : ''
      if (!body || body.length > MAX_BRIDGE_BODY_CHARS) return
      const handler = state.config.__sketchUserContentController.handlerFor('__skpm_sketchBridge')
      if (!handler || typeof handler['userContentController:didReceiveScriptMessage:'] !== 'function') return
      const scriptMessage = { body: function () { return body } }
      handler['userContentController:didReceiveScriptMessage:'](null, scriptMessage)
      return
    }
    if (message.kind === 'evalResult') {
      const id = typeof message.id === 'string' ? message.id : ''
      const callback = state.pendingEvals && state.pendingEvals[id]
      if (typeof callback !== 'function') return
      delete state.pendingEvals[id]
      let value
      if (typeof message.value === 'string') {
        try { value = JSON.parse(message.value) } catch (error) { void error; value = message.value }
      } else if (Object.prototype.hasOwnProperty.call(message, 'value')) {
        value = message.value
      }
      try { callback(value, null) } catch (error) { void error }
      return
    }
    if (message.kind === 'evalError') {
      // Raw panel exception text can contain paths or user content; never log it.
      const detail = String(message.message == null ? 'Sketch panel script failed' : message.message).slice(0, 500)
      const id = typeof message.id === 'string' ? message.id : ''
      const callback = state.pendingEvals && state.pendingEvals[id]
      if (typeof callback === 'function') {
        delete state.pendingEvals[id]
        try { callback(undefined, new Error(detail)) } catch (error) { void error }
      }
    }
  }

  globalThis.__deliverSketchPanelBridge = deliverPanelBridge

  return {
    resolveDynamicClass: resolveDynamicClass,
  }
}
`
