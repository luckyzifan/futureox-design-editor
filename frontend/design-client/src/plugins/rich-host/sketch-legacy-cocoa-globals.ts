/**
 * Legacy Sketch CocoaScript globals block (NSThread/NSUserDefaults/NSDate/Mocha/
 * COScript/AppController/NSImage/NSSavePanel/NSOpenPanel), extracted byte-exactly
 * from sketch-plugin.ts so the shared guest-source file stays under the 3000-line
 * budget across parallel Sketch plugin PRs (#5785 chain). Interpolated at the
 * original position inside the isolated Sketch runtime shim, so runtime closure
 * bindings (host, legacyList, flushAndMaybeClose, __locale) are unchanged.
 */
export const SKETCH_LEGACY_COCOA_GLOBALS_SOURCE = String.raw`const __threadDictionary = Object.create(null)
  // NSMutableDictionary-compatible removal for sketch-module-web-view close handlers (#5788).
  __threadDictionary.removeObjectForKey = function (key) { delete __threadDictionary[String(key == null ? '' : key)] }
  globalThis.NSThread = { mainThread: function () { return { threadDictionary: function () { return __threadDictionary } } } }
  globalThis.NSLocale = {
    currentLocale: function () { return {
      localeIdentifier: function () { return __locale.replace('-', '_') },
      languageCode: function () { return __locale.split('-')[0] || 'en' },
      countryCode: function () { return __locale.split('-')[1] || '' },
    } },
    preferredLanguages: function () { return [__locale] },
  }
  const __defaults = Object.create(null)
  // Narrow local editor preferences, never native system defaults or a plist.
  function __defaultValue(key) {
    if (Object.prototype.hasOwnProperty.call(__defaults, key)) return __defaults[key]
    if (key === 'nudgeDistanceSmall' || key === 'nudgeDistanceBig' || key === 'tryToFitToPixelBounds') {
      return host('sketchNudgeDefaults', {})[key]
    }
    return undefined
  }
  function __defaultsObject() {
    const keyOf = function (key) { return String(key == null ? '' : key) }
    return {
      boolForKey: function (key) { return Boolean(__defaultValue(keyOf(key))) },
      objectForKey: function (key) { const v = __defaultValue(keyOf(key)); return v === undefined ? null : v },
      stringForKey: function (key) { const v = __defaultValue(keyOf(key)); return v == null ? null : String(v) },
      integerForKey: function (key) { const v = Number(__defaultValue(keyOf(key))); return Number.isFinite(v) ? Math.trunc(v) : 0 },
      doubleForKey: function (key) { const v = Number(__defaultValue(keyOf(key))); return Number.isFinite(v) ? v : 0 },
      floatForKey: function (key) { const v = Math.fround(Number(__defaultValue(keyOf(key)))); return Number.isFinite(v) ? v : 0 },
      arrayForKey: function (key) { const v = __defaultValue(keyOf(key)); return Array.isArray(v) ? v : null },
      setObject_forKey: function (value, key) { __defaults[keyOf(key)] = value; return undefined },
      setBool_forKey: function (value, key) { __defaults[keyOf(key)] = Boolean(value); return undefined },
      setInteger_forKey: function (value, key) { __defaults[keyOf(key)] = Math.trunc(Number(value)); return undefined },
      removeObjectForKey: function (key) { delete __defaults[keyOf(key)] },
      // CocoaScript underscore-selector spellings used by legacy plugins (#5579).
      objectForKey_: function (key) { const v = __defaultValue(keyOf(key)); return v === undefined ? null : v },
      setObject_forKey_: function (value, key) { __defaults[keyOf(key)] = value; return undefined },
      removeObjectForKey_: function (key) { delete __defaults[keyOf(key)] },
      synchronize: function () { return true },
    }
  }
  globalThis.NSUserDefaults = { standardUserDefaults: __defaultsObject }
  globalThis.NSDate = { date: function () { const ms = Date.now(); return {
    timeIntervalSince1970: function () { return ms / 1000 },
    timeIntervalSinceReferenceDate: function () { return ms / 1000 - 978307200 },
  } } }
  globalThis.NSMakeRect = function (x, y, width, height) { return { x: Number(x), y: Number(y), width: Number(width), height: Number(height) } }
  globalThis.NSMakeSize = function (width, height) { return { width: Number(width), height: Number(height) } }
  globalThis.NSMakePoint = function (x, y) { return { x: Number(x), y: Number(y) } }
  globalThis.NSHomeDirectory = function () { return '/futureox-home' }
  globalThis.NSClassFromString = function () { return null }
  globalThis.Mocha = { sharedRuntime: function () { return {
    // Native framework loading would execute a platform-specific Mach-O dylib
    // from the plugin package. This host never runs native binaries, so the
    // entry fails closed with a structured diagnosis instead of pretending the
    // framework loaded (#5785).
    loadFrameworkWithName_inDirectory: function (name) {
      throw new Error('unsupported_api: Native framework loading is not supported in this isolated Sketch plugin host; Mocha.sharedRuntime().loadFrameworkWithName_inDirectory("' + String(name == null ? '' : name) + '") was not loaded and its macOS Mach-O binary is never executed here. Reimplement the needed behavior as a restricted local JavaScript adaptation')
    },
  } } }
  let __sketchShouldKeepAround = false
  const __sketchCOScript = {
    setShouldKeepAround: function (value) {
      const next = value === undefined ? true : Boolean(value)
      if (__sketchShouldKeepAround === next) return
      __sketchShouldKeepAround = next
      if (!__sketchShouldKeepAround && typeof flushAndMaybeClose === 'function') flushAndMaybeClose()
    },
  }
  Object.defineProperty(__sketchCOScript, 'shouldKeepAround', {
    enumerable: true,
    get: function () { return __sketchShouldKeepAround },
    set: function (value) { __sketchCOScript.setShouldKeepAround(value) },
  })
  globalThis.COScript = { currentCOScript: function () { return __sketchCOScript } }
  globalThis.AppController = { sharedInstance: function () { return {
    pluginManager: function () { return { plugins: function () { return { objectForKey: function () { return null } } } } },
    librariesController: function () { return { userLibraries: function () { host('readSketchLegacyTextStyles', {}); return legacyList([]) } } },
  } } }
  globalThis.MSApplicationMetadata = { metadata: function () { return { appVersion: '101.0' } } }
  globalThis.BCSketchInfo = { shared: function () { return { metadata: function () { return { appVersion: '101.0' } } } } }
  globalThis.NSOnState = 1
  globalThis.NSOffState = 0
  globalThis.NSImage = {
    alloc: function () { return { initByReferencingFile: function (path) { return { path: String(path) } } } },
    imageNamed: function () { return null },
  }
  globalThis.NSSavePanel = {
    savePanel: function () { return {
      canChooseFiles: true, canChooseDirectories: false, allowsMultipleSelection: false,
      message: '', prompt: '', allowedFileTypes: [], nameFieldStringValue: '',
      runModal: function () { return globalThis.NSModalResponseCancel },
      URL: function () { return { path: function () { return '' } } },
    } },
  }
  function __unsupportedOpenPanel() {
    throw new Error('unsupported_api: Cocoa NSOpenPanel local file chooser is not supported in this isolated Sketch plugin host; use the document Export panel or a restricted local JavaScript adaptation')
  }
  globalThis.NSOpenPanel = Object.freeze({
    openPanel: __unsupportedOpenPanel,
    alloc: __unsupportedOpenPanel,
  })`
