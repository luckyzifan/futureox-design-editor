import { SKETCH_GUEST_FOUNDATION } from './sketch-guest-foundation'
import { SKETCH_RULER_BRIDGE_SOURCE } from './sketch-ruler-bridge'
import { SKETCH_RECTANGLE_SOURCE, SKETCH_SCALE_SOURCE } from './sketch-geometry-runtime'
import { SKETCH_COCOA_SELECTORS_SOURCE } from './sketch-cocoa-selectors'
import { SKETCH_BLENDING_SOURCE } from './sketch-style-blending'
import { SKETCH_STYLE_SOURCE } from './sketch-style-runtime'
import { SKETCH_2026_SOURCE } from './sketch-2026-runtime'
import { SKETCH_SWATCH_SOURCE } from './sketch-swatch-runtime'
import { SKETCH_FIND_SOURCE } from './sketch-find'
import { SKETCH_PATH_SHIM } from './sketch-path-shim'
import { SKETCH_NATIVE_GEOMETRY_SHIM } from './sketch-native-geometry'
import { SKETCH_MODEL_ARCHIVE_SHIM } from './sketch-model-archive'
import { SKETCH_TEXT_BASELINE_SHIM } from './sketch-text-baseline'
import { SKETCH_SYNC_PROMPT_COMPAT_SOURCE } from './sketch-sync-prompt-compat'
import { SKETCH_LEGACY_COCOA_GLOBALS_SOURCE } from './sketch-legacy-cocoa-globals'

export const SKETCH_RUNTIME_SHIM = String.raw`${SKETCH_GUEST_FOUNDATION}
${SKETCH_RULER_BRIDGE_SOURCE}
${SKETCH_SYNC_PROMPT_COMPAT_SOURCE}
function __createSketchRuntime(figma, onApiActivity, meta) {
  const __touchApi = typeof onApiActivity === 'function' ? onApiActivity : function () {}
  __installSketchNativeTask(host)
  if (typeof Intl === 'undefined') {
    const prototype = Date.prototype
    const getTime = prototype.getTime
    const getOffset = prototype.getTimezoneOffset
    const validKeys = { date: ['year', 'month', 'day'], time: ['hour12', 'hour', 'minute', 'second'] }
    for (const [name, kind] of [['toLocaleDateString', 'date'], ['toLocaleTimeString', 'time']]) {
      const fallback = prototype[name]
      Object.defineProperty(prototype, name, { value: function (locale, options) {
        const shape = options === undefined ? {} : options
        if ((locale !== undefined && typeof locale !== 'string') || !shape || typeof shape !== 'object' ||
            Object.keys(shape).some(key => validKeys[kind].indexOf(key) < 0)) {
          return fallback.call(this, locale, options)
        }
        const epoch = getTime.call(this)
        if (!Number.isFinite(epoch)) return fallback.call(this, locale, options)
        return host('sketchFormatDate', { kind: kind, epoch: epoch, offset: getOffset.call(this), locale: locale, options: shape })
      }, configurable: true, writable: true })
    }
  }
  const __locale = (function () {
    const raw = typeof __pluginMeta === 'object' && __pluginMeta && typeof __pluginMeta.locale === 'string' ? __pluginMeta.locale.trim() : ''
    const value = raw.replace(/_/g, '-')
    return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})+$/.test(value) ? value : 'en-US'
  })()
  ${SKETCH_LEGACY_COCOA_GLOBALS_SOURCE}
  globalThis.nil = null
  const SVG_NAMED_COLORS = {
    transparent: { r: 0, g: 0, b: 0, a: 0 },
    black: { r: 0, g: 0, b: 0, a: 1 },
    white: { r: 1, g: 1, b: 1, a: 1 },
    red: { r: 1, g: 0, b: 0, a: 1 },
    green: { r: 0, g: 128 / 255, b: 0, a: 1 },
    lime: { r: 0, g: 1, b: 0, a: 1 },
    blue: { r: 0, g: 0, b: 1, a: 1 },
    yellow: { r: 1, g: 1, b: 0, a: 1 },
    cyan: { r: 0, g: 1, b: 1, a: 1 },
    magenta: { r: 1, g: 0, b: 1, a: 1 },
    gray: { r: 128 / 255, g: 128 / 255, b: 128 / 255, a: 1 },
    grey: { r: 128 / 255, g: 128 / 255, b: 128 / 255, a: 1 },
    orange: { r: 1, g: 165 / 255, b: 0, a: 1 },
    purple: { r: 128 / 255, g: 0, b: 128 / 255, a: 1 },
  }
  function parseSketchSvgColor(input) {
    if (typeof input !== 'string') return null
    const raw = input.trim()
    if (!raw) return null
    const lower = raw.toLowerCase()
    if (Object.prototype.hasOwnProperty.call(SVG_NAMED_COLORS, lower)) {
      const c = SVG_NAMED_COLORS[lower]
      return { r: c.r, g: c.g, b: c.b, a: c.a }
    }
    const hex = raw.replace(/^#/, '')
    if (/^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{4}$/.test(hex) || /^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
      return parseSketchColor(raw)
    }
    const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?|\.\d+))?\s*\)$/i.exec(raw)
    if (rgbMatch) {
      return {
        r: Math.max(0, Math.min(1, Number(rgbMatch[1]) / 255)),
        g: Math.max(0, Math.min(1, Number(rgbMatch[2]) / 255)),
        b: Math.max(0, Math.min(1, Number(rgbMatch[3]) / 255)),
        a: rgbMatch[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(rgbMatch[4]))),
      }
    }
    return null
  }
  function __makeMSColor(r, g, b, a) {
    const clampChannel = function (value, fallback) {
      const num = Number(value)
      if (!Number.isFinite(num)) return num === Infinity ? 1 : num === -Infinity ? 0 : fallback
      return Math.max(0, Math.min(1, num))
    }
    const cr = clampChannel(r, 0)
    const cg = clampChannel(g, 0)
    const cb = clampChannel(b, 0)
    const ca = a === undefined ? 1 : clampChannel(a, 1)
    return {
      r: cr, g: cg, b: cb, a: ca,
      red: function () { return cr },
      green: function () { return cg },
      blue: function () { return cb },
      alpha: function () { return ca },
      newMutableCounterpart: function () { return __makeMSColor(cr, cg, cb, ca) },
      immutableModelObject: function () { return __makeMSColor(cr, cg, cb, ca) },
      fuzzyIsEqual: function (other) {
        if (!other || typeof other !== 'object') return false
        const or = typeof other.red === 'function' ? Number(other.red()) : Number(other.r)
        const og = typeof other.green === 'function' ? Number(other.green()) : Number(other.g)
        const ob = typeof other.blue === 'function' ? Number(other.blue()) : Number(other.b)
        const oa = typeof other.alpha === 'function' ? Number(other.alpha()) : (typeof other.a === 'number' ? Number(other.a) : 1)
        if (!Number.isFinite(or) || !Number.isFinite(og) || !Number.isFinite(ob) || !Number.isFinite(oa)) return false
        return Math.abs(cr - or) < 0.01 && Math.abs(cg - og) < 0.01 && Math.abs(cb - ob) < 0.01 && Math.abs(ca - oa) < 0.01
      },
    }
  }
  function __msColorWithSVGString(value) {
    const parsed = parseSketchSvgColor(value)
    if (!parsed) throw new Error('invalid_value: Invalid Sketch SVG color string "' + String(value) + '"')
    return __makeMSColor(parsed.r, parsed.g, parsed.b, parsed.a)
  }
  globalThis.MSColor = Object.freeze({
    colorWithRed_green_blue_alpha: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithRGBA: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithSVGString: __msColorWithSVGString,
  })
  globalThis.MSImmutableColor = Object.freeze({
    colorWithRed_green_blue_alpha: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithRGBA: function (r, g, b, a) { return __makeMSColor(r, g, b, a) },
    colorWithSVGString: __msColorWithSVGString,
  })
  globalThis.MSDefaultStyle = Object.freeze({
    defaultStyle: function () {
      return { fills: [{ fillType: 'Color', enabled: true, color: '#d8d8d8ff' }], borders: [] }
    },
  })
  function __makeNativeRect(x, y, width, height) {
    const state = { x: Number(x || 0), y: Number(y || 0), width: Number(width || 0), height: Number(height || 0) }
    const methods = {
      setX: function (value) { state.x = Number(value); return this },
      setY: function (value) { state.y = Number(value); return this },
      setWidth: function (value) { state.width = Number(value); return this },
      setHeight: function (value) { state.height = Number(value); return this },
      minX: function () { return state.x },
      maxX: function () { return state.x + state.width },
      minY: function () { return state.y },
      maxY: function () { return state.y + state.height },
      origin: function () { return { x: state.x, y: state.y } },
      size: function () { return { width: state.width, height: state.height } },
      setRectByIgnoringProportions: function (rect) { state.x = Number(rect.x || 0); state.y = Number(rect.y || 0); state.width = Number(rect.width || 0); state.height = Number(rect.height || 0); return this },
    }
    return new Proxy(state, {
      get: function (target, prop) {
        if (prop in methods) return methods[prop]
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height')
          return function () { return target[prop] }
        if (prop === 'setX' || prop === 'setY' || prop === 'setWidth' || prop === 'setHeight')
          return methods[prop]
        return target[prop]
      },
      set: function (target, prop, value) {
        if (prop === 'x' || prop === 'y' || prop === 'width' || prop === 'height') { target[prop] = Number(value); return true }
        target[prop] = value
        return true
      },
    })
  }
  function __rectFactory() {
    function rectFrom(value) {
      if (!value) return null
      const x = typeof value.x === 'function' ? value.x() : Number(value.x || value.origin && value.origin.x || 0)
      const y = typeof value.y === 'function' ? value.y() : Number(value.y || value.origin && value.origin.y || 0)
      const width = typeof value.width === 'function' ? value.width() : Number(value.width || value.size && value.size.width || 0)
      const height = typeof value.height === 'function' ? value.height() : Number(value.height || value.size && value.size.height || 0)
      return __makeNativeRect(x, y, width, height)
    }
    function unionRects(rects) {
      const list = __sketchToArray(rects).map(rectFrom).filter(Boolean)
      if (!list.length) return __makeNativeRect(0, 0, 0, 0)
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const r of list) { const x = r.x(), y = r.y(), w = r.width(), h = r.height(); minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h) }
      return __makeNativeRect(minX, minY, maxX - minX, maxY - minY)
    }
    return { rectWithRect: rectFrom, rectWithUnionOfRects: unionRects }
  }
  globalThis.MSRect = __rectFactory()
  function __makeClassToken(name, statics) {
    return Object.freeze(Object.assign({ __sketchClass: name, toString: function () { return name } }, statics || {}))
  }
  for (const name of ['MSArtboardGroup', 'MSPage', 'MSSymbolInstance', 'MSSymbolMaster', 'MSTextLayer', 'MSSliceLayer', 'MSShapePathLayer', 'MSBitmapLayer', 'MSOverrideValue'])
    globalThis[name] = __makeClassToken(name)
  // CocoaScript NSString selectors used by package-resource paths.
  for (const [name, fn] of Object.entries({
    lastPathComponent: function () { const v = String(this).replace(/\\/g, '/').replace(/\/+$/, ''); return v.slice(v.lastIndexOf('/') + 1) },
    pathExtension: function () { const name = this.lastPathComponent(); const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1) : '' },
    stringByDeletingLastPathComponent: function () { const v = String(this).replace(/\\/g, '/').replace(/\/+$/, ''); const i = v.lastIndexOf('/'); return i <= 0 ? (i === 0 ? '/' : '') : v.slice(0, i) },
    stringByAppendingPathComponent: function (child) { return String(this).replace(/\/+$/, '') + '/' + String(child).replace(/^\/+/, '') },
    stringByDeletingPathExtension: function () { const v = String(this); const slash = Math.max(v.lastIndexOf('/'), v.lastIndexOf('\\')); const dot = v.lastIndexOf('.'); return dot > slash ? v.slice(0, dot) : v },
    stringByExpandingTildeInPath: function () { const v = String(this); return v === '~' ? '/futureox-home' : (v.startsWith('~/') || v.startsWith('~\\')) ? '/futureox-home/' + v.slice(2).replace(/\\/g, '/') : v },
  })) {
    if (!Object.prototype.hasOwnProperty.call(String.prototype, name))
      Object.defineProperty(String.prototype, name, { configurable: true, writable: true, value: fn })
  }
  const appSettings = Object.create(null)
  const sketchArtboardIds = Object.create(null)
  const selectionLayerNodes = new WeakMap()
  const coordinatePageNodes = new WeakMap()
  const frameProxies = new WeakMap()
  const pendingSettingWrites = []
  const SETTING_PREFIX = 'sketchSetting:'
  let pendingPrompts = 0
  let usedPrompt = false
  let promptDrainScheduled = false
  const activeTimeouts = new Set()
  let onDrain = null
  let onDrainReject = null
  let drainError = null

  function hasPendingWork() {
    return keepAliveCount > 0 || pendingPrompts > 0 || activeTimeouts.size > 0 || __sketchShouldKeepAround
  }

  function isPluginClosedError(error) {
    return String(error && error.message || error).indexOf('__futureox_plugin_closed__') >= 0
  }

  function isPromptSuspendError(error) {
    return String(error && error.message || error).indexOf('__futureox_prompt_suspend__') >= 0
  }

  function flushAndMaybeClose(error) {
    if (error !== undefined && drainError === null) drainError = error
    if (hasPendingWork()) return
    const writes = pendingSettingWrites.splice(0)
    const settle = function () {
      if (hasPendingWork()) return
      const cb = onDrain, fail = onDrainReject, failure = drainError
      onDrain = null
      onDrainReject = null
      drainError = null
      if (failure !== null) { if (fail) fail(failure) }
      else if (cb) cb()
    }
    // A callback may resolve a detached Promise chain whose later jobs issue
    // another prompt. Use the existing bounded timer queue to wait until the
    // current guest microtask queue drains, not an arbitrary Promise depth.
    const settleAfterPrompt = function () {
      if (!usedPrompt || typeof origSetTimeout !== 'function') { settle(); return }
      if (promptDrainScheduled) return
      promptDrainScheduled = true
      origSetTimeout(function () { promptDrainScheduled = false; settle() }, 0)
    }
    if (!writes.length) {
      if (usedPrompt) settleAfterPrompt()
      else Promise.resolve().then(settle)
      return
    }
    Promise.all(writes).then(settleAfterPrompt, settleAfterPrompt)
  }

  // Track one-shot timers (including skpm/core-js setImmediate -> setTimeout(fn, 0)
  // used by async/await Sketch bundles) so Sketch commands do not close prematurely.
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  if (typeof origSetTimeout === 'function' && typeof origClearTimeout === 'function') {
    globalThis.setTimeout = function (callback, delay) {
      if (typeof callback !== 'function') throw new Error('invalid_value: Plugin timers require a function')
      const extra = Array.prototype.slice.call(arguments, 2)
      let timerId
      const wrapped = function () {
        activeTimeouts.delete(timerId)
        try {
          return callback.apply(undefined, extra)
        } catch (error) {
          if (!isPluginClosedError(error) && !isPromptSuspendError(error)) flushAndMaybeClose(error)
          throw error
        } finally {
          flushAndMaybeClose()
        }
      }
      timerId = origSetTimeout(wrapped, delay)
      activeTimeouts.add(timerId)
      return timerId
    }
    globalThis.clearTimeout = function (id) {
      activeTimeouts.delete(Number(id))
      origClearTimeout(id)
      flushAndMaybeClose()
    }
    // Keep immediates in the existing bounded Sketch timer/command lifetime.
    globalThis.setImmediate = function (callback, ...args) {
      return globalThis.setTimeout(callback, 0, ...args)
    }
    globalThis.clearImmediate = function (id) { globalThis.clearTimeout(id) }
  }

  async function hydrateSettings() {
    if (!figma.clientStorage || typeof figma.clientStorage.keysAsync !== 'function') return
    const keys = await figma.clientStorage.keysAsync()
    for (let i = 0; i < keys.length; i++) {
      const fullKey = keys[i]
      if (typeof fullKey === 'string' && fullKey.indexOf(SETTING_PREFIX) === 0) {
        const shortKey = fullKey.slice(SETTING_PREFIX.length)
        appSettings[shortKey] = await figma.clientStorage.getAsync(fullKey)
      }
    }
  }

  function parseSketchColor(input) {
    if (!input) return { r: 0, g: 0, b: 0, a: 1 }
    if (typeof input === 'object' && typeof input.r === 'number') {
      return {
        r: Math.max(0, Math.min(1, input.r)),
        g: Math.max(0, Math.min(1, input.g)),
        b: Math.max(0, Math.min(1, input.b)),
        a: typeof input.a === 'number' ? Math.max(0, Math.min(1, input.a)) : 1,
      }
    }
    const raw = String(input).trim().replace(/^#/, '')
    if (/^[0-9a-fA-F]{3}$/.test(raw)) {
      return {
        r: parseInt(raw[0] + raw[0], 16) / 255,
        g: parseInt(raw[1] + raw[1], 16) / 255,
        b: parseInt(raw[2] + raw[2], 16) / 255,
        a: 1,
      }
    }
    if (/^[0-9a-fA-F]{4}$/.test(raw)) {
      return {
        r: parseInt(raw[0] + raw[0], 16) / 255,
        g: parseInt(raw[1] + raw[1], 16) / 255,
        b: parseInt(raw[2] + raw[2], 16) / 255,
        a: parseInt(raw[3] + raw[3], 16) / 255,
      }
    }
    if (/^[0-9a-fA-F]{6}$/.test(raw)) {
      return {
        r: parseInt(raw.slice(0, 2), 16) / 255,
        g: parseInt(raw.slice(2, 4), 16) / 255,
        b: parseInt(raw.slice(4, 6), 16) / 255,
        a: 1,
      }
    }
    if (/^[0-9a-fA-F]{8}$/.test(raw)) {
      return {
        r: parseInt(raw.slice(0, 2), 16) / 255,
        g: parseInt(raw.slice(2, 4), 16) / 255,
        b: parseInt(raw.slice(4, 6), 16) / 255,
        a: parseInt(raw.slice(6, 8), 16) / 255,
      }
    }
    return { r: 0, g: 0, b: 0, a: 1 }
  }

  function rgbaToSketchHex(color, opacity) {
    const c = color || { r: 0, g: 0, b: 0 }
    const a = typeof opacity === 'number' ? opacity : 1
    const hex2 = function (v) {
      const n = Math.round(Math.max(0, Math.min(1, v)) * 255)
      return (n < 16 ? '0' : '') + n.toString(16)
    }
    return '#' + hex2(c.r) + hex2(c.g) + hex2(c.b) + hex2(a)
  }

  function resolveSketchImageHash(src) {
    if (!src) return null
    if (typeof src === 'string') {
      const trimmed = src.trim()
      if (trimmed.indexOf('sketch-bundle-resource:') === 0 || trimmed.indexOf('Contents/Resources/') === 0 || trimmed.indexOf('/Contents/Resources/') === 0)
        return host('sketchResourceImage', { name: trimmed }).hash
      if (/^[0-9a-f]{40}$/i.test(trimmed)) {
        const existing = figma.getImageByHash(trimmed)
        return existing ? existing.hash : trimmed
      }
      const dataMatch = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed)
      if (dataMatch) {
        return figma.createImage(figma.base64Decode(dataMatch[1])).hash
      }
      return null
    }
    if (typeof src === 'object') {
      if (typeof src.__sketchResourcePath === 'string' && src.__sketchResourcePath)
        return resolveSketchImageHash(src.__sketchResourcePath)
      if (typeof src.path === 'function') {
        const value = src.path()
        if (typeof value === 'string' && value) return resolveSketchImageHash(value)
      }
      if (typeof src.toString === 'function' && src.toString !== Object.prototype.toString) {
        const value = String(src)
        if (value && value.length <= 512 && value !== '[object Object]') {
          const resolved = resolveSketchImageHash(value)
          if (resolved) return resolved
        }
      }
      if (typeof src.hash === 'string' && src.hash) return src.hash
      if (typeof src.imageHash === 'string' && src.imageHash) return src.imageHash
      if (typeof src.dataUrl === 'string') return resolveSketchImageHash(src.dataUrl)
      if (typeof src.base64 === 'string' && src.base64) {
        return figma.createImage(figma.base64Decode(src.base64)).hash
      }
      if (src.bytes && typeof src.bytes.length === 'number') {
        return figma.createImage(src.bytes).hash
      }
      if (typeof src.length === 'number') {
        return figma.createImage(src).hash
      }
    }
    return null
  }

  function sketchGradientSize(value) {
    var width = Array.isArray(value) ? Number(value[0]) : value && typeof value === 'object' ? Number(value.width) : NaN
    var height = Array.isArray(value) ? Number(value[1]) : value && typeof value === 'object' ? Number(value.height) : NaN
    if (!Number.isFinite(width) || width <= 1e-6) width = 1
    if (!Number.isFinite(height) || height <= 1e-6) height = 1
    return [width, height]
  }
  function sketchNodeSize(node) {
    try { return sketchGradientSize([Number(node.width), Number(node.height)]) } catch (_e) { return [1, 1] }
  }
  function sketchGradientMatrix(value) {
    if (!Array.isArray(value) || value.length < 2 || !Array.isArray(value[0]) || !Array.isArray(value[1]) || value[0].length < 3 || value[1].length < 3) return null
    var matrix = [Number(value[0][0]), Number(value[1][0]), Number(value[0][1]), Number(value[1][1]), Number(value[0][2]), Number(value[1][2])]
    return matrix.every(function (entry) { return Number.isFinite(entry) }) ? matrix : null
  }
  function sketchMatrixToFigma(matrix) {
    return [[matrix[0], matrix[2], matrix[4]], [matrix[1], matrix[3], matrix[5]]]
  }
  function sketchMatrixInverse(matrix) {
    if (!matrix) return null
    var a = matrix[0], b = matrix[1], c = matrix[2], d = matrix[3], tx = matrix[4], ty = matrix[5]
    var det = a * d - b * c
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
    return [d / det, -b / det, -c / det, a / det, (c * ty - d * tx) / det, (b * tx - a * ty) / det]
  }
  function sketchMatrixPoint(matrix, x, y) {
    return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]
  }
  function sketchParsePoint(value) {
    if (!value) return null
    if (Array.isArray(value) && value.length >= 2) {
      var ax = Number(value[0]), ay = Number(value[1])
      return Number.isFinite(ax) && Number.isFinite(ay) ? { x: ax, y: ay } : null
    }
    if (typeof value === 'string') {
      var raw = value.trim()
      if (raw.charAt(0) === '{' && raw.charAt(raw.length - 1) === '}') raw = raw.slice(1, -1)
      var parts = raw.split(',')
      if (parts.length !== 2) return null
      var sx = Number(parts[0].trim()), sy = Number(parts[1].trim())
      return Number.isFinite(sx) && Number.isFinite(sy) ? { x: sx, y: sy } : null
    }
    if (typeof value === 'object') {
      var ox = Number(value.x), oy = Number(value.y)
      return Number.isFinite(ox) && Number.isFinite(oy) ? { x: ox, y: oy } : null
    }
    return null
  }
  function sketchSnapGradientNumber(value) {
    if (!Number.isFinite(value)) return value
    if (Math.abs(value) < 1e-12) return 0
    if (Math.abs(value - 0.5) < 1e-12) return 0.5
    if (Math.abs(value - 1) < 1e-12) return 1
    if (Math.abs(value + 1) < 1e-12) return -1
    return value
  }
  function sketchGradientPoint(x, y) {
    return { x: sketchSnapGradientNumber(x), y: sketchSnapGradientNumber(y) }
  }
  function sketchLinearGradientEndpoints(matrix, size) {
    var inverse = sketchMatrixInverse(matrix)
    if (!inverse) return { from: { x: 0.5, y: 0 }, to: { x: 0.5, y: 1 } }
    var a = inverse[0], b = inverse[2], c = inverse[4]
    var wh = sketchGradientSize(size), w = wh[0], h = wh[1]
    var dx, dy
    var gx = a / w, gy = b / h
    var normPx = gx * gx + gy * gy
    if (Number.isFinite(normPx) && normPx > 0) {
      dx = gx / (normPx * w)
      dy = gy / (normPx * h)
    } else {
      var norm = a * a + b * b
      if (!(norm > 0) || !Number.isFinite(norm)) return { from: { x: 0.5, y: 0 }, to: { x: 0.5, y: 1 } }
      dx = a / norm
      dy = b / norm
    }
    var t = (a + b) * 0.5 + c
    var px = 0.5 - t * dx
    var py = 0.5 - t * dy
    return { from: sketchGradientPoint(px, py), to: sketchGradientPoint(px + dx, py + dy) }
  }
  function sketchLinearAngleEndpoints(angle, size) {
    var radians = (Number.isFinite(angle) ? angle : 90) * Math.PI / 180
    var sin = Math.sin(radians), cos = Math.cos(radians)
    var norm = Math.max(Math.abs(cos) + Math.abs(sin), 1e-12)
    var matrix = [
      norm * cos, norm * sin, -norm * sin, norm * cos,
      0.5 - 0.5 * norm * (cos - sin),
      0.5 - 0.5 * norm * (sin + cos),
    ]
    return sketchLinearGradientEndpoints(matrix, size)
  }
  function sketchLinearTransformFromEndpoints(from, to, size) {
    var x = from.x, y = from.y
    var dx = to.x - x, dy = to.y - y
    if (dx === 0 && dy !== 0 && Math.abs(x) > 1e7) x = 0
    if (dy === 0 && dx !== 0 && Math.abs(y) > 1e7) y = 0
    if (!(dx * dx + dy * dy > 1e-12)) return null
    var wh = sketchGradientSize(size), w = wh[0], h = wh[1]
    var u, v
    if (dx !== 0 && dy !== 0 && w > 1e-6 && h > 1e-6) {
      u = -dy * Math.max(1e-6, Math.min(1e6, h / w))
      v = dx * Math.max(1e-6, Math.min(1e6, w / h))
    } else {
      u = -dy
      v = dx
    }
    var matrix = [dx, dy, u, v, x - u * 0.5, y - v * 0.5]
    if (!matrix.every(function (entry) { return Number.isFinite(entry) && Math.abs(entry) <= 1e7 })) return null
    return sketchMatrixInverse(matrix) ? matrix : null
  }
  function sketchRadialGradientEndpoints(matrix, size) {
    var source = matrix || [1, 0, 0, 1, 0, 0]
    var center = sketchMatrixPoint(source, 0.5, 0.5)
    var edge = sketchMatrixPoint(source, 1, 0.5)
    var wh = sketchGradientSize(size), w = wh[0], h = wh[1]
    var primary = Math.hypot(source[0] * w, source[1] * h)
    var perpendicular = Math.hypot(source[2] * w, source[3] * h)
    var ratio = primary > 0 && Number.isFinite(perpendicular / primary) && perpendicular / primary > 0 ? perpendicular / primary : 1
    return { from: sketchGradientPoint(center[0], center[1]), to: sketchGradientPoint(edge[0], edge[1]), elipseLength: sketchSnapGradientNumber(ratio) }
  }
  function sketchRadialTransformFromEndpoints(from, to, size, elipseLength) {
    var x = from.x, y = from.y
    var dx = to.x - x, dy = to.y - y
    if (!(dx * dx + dy * dy > 1e-12)) return null
    var wh = sketchGradientSize(size), w = wh[0], h = wh[1]
    var ratio = typeof elipseLength === 'number' && Number.isFinite(elipseLength) && elipseLength > 0 ? elipseLength : 1
    var aspectYx = w > 1e-6 && h > 1e-6 ? Math.max(1e-6, Math.min(1e6, h / w)) : 1
    var aspectXy = w > 1e-6 && h > 1e-6 ? Math.max(1e-6, Math.min(1e6, w / h)) : 1
    var crossX = -dy * aspectYx * ratio
    var crossY = dx * aspectXy * ratio
    var matrix = [2 * dx, 2 * dy, 2 * crossX, 2 * crossY, x - dx - crossX, y - dy - crossY]
    if (!matrix.every(function (entry) { return Number.isFinite(entry) && Math.abs(entry) <= 1e7 })) return null
    return sketchMatrixInverse(matrix) ? matrix : null
  }
  function sketchImplicitGradientAngle(fill) {
    var matrix = sketchGradientMatrix(fill && fill.gradientTransform)
    if (!matrix) return 90
    var angle = Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI
    if (!Number.isFinite(angle)) return 90
    angle = ((angle % 360) + 360) % 360
    var rounded = Math.round(angle)
    if (Math.abs(angle - rounded) < 1e-9) angle = rounded
    return angle
  }
  function sketchLinearAngleModelMatrix(angle) {
    var degrees = Number.isFinite(angle) ? angle : 90
    var radians = degrees * Math.PI / 180
    var sin = Math.sin(radians), cos = Math.cos(radians)
    var quarter = Math.round(degrees / 90)
    if (Math.abs(degrees - quarter * 90) < 1e-9) {
      var turn = ((quarter % 4) + 4) % 4
      cos = [1, 0, -1, 0][turn]
      sin = [0, 1, 0, -1][turn]
    }
    var norm = Math.max(Math.abs(cos) + Math.abs(sin), 1e-12)
    var nodeToGradient = [
      cos / norm, -sin / norm, sin / norm, cos / norm,
      0.5 - 0.5 * (cos + sin) / norm,
      0.5 - 0.5 * (cos - sin) / norm,
    ]
    return sketchMatrixInverse(nodeToGradient) || [1, 0, 0, 1, 0, 0]
  }
  function sketchGradientPointsEqual(a, b) {
    if (!a || !b) return false
    return Math.abs(a.x - b.x) <= 1e-9 && Math.abs(a.y - b.y) <= 1e-9
  }
  const sketchGradientMetaKey = typeof Symbol === 'function' ? Symbol('sketchGradientMeta') : '__sketchGradientMeta'
  function sketchPaintIsImplicitGradient(fill) {
    try {
      return typeof nodePaintOrigin === 'symbol' && typeof fill[nodePaintOrigin] === 'string'
    } catch (_e) { return false }
  }
  function sketchFillToFigma(item, size) {
    if (typeof item === 'string') {
      var c = parseSketchColor(item)
      return { type: 'SOLID', visible: true, opacity: c.a, color: { r: c.r, g: c.g, b: c.b } }
    }
    if (!item || typeof item !== 'object') {
      return { type: 'SOLID', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0 } }
    }
    var enabled = item.enabled !== false
    if (item.fillType === 'Pattern' || item.fill === 'Pattern' || item.pattern) {
      var pat = item.pattern && typeof item.pattern === 'object' ? item.pattern : {}
      var imageHash = resolveSketchImageHash(pat.image || item.image || pat.imageHash || item.imageHash)
      if (!imageHash) {
        throw new Error('unsupported_pattern_fill: Sketch Pattern fill requires image bytes, base64, dataUrl, or imageHash; silent fallback to solid black is disabled')
      }
      var rawType = String(pat.patternFillType || item.patternFillType || 'Fill').toLowerCase()
      var scaleMode = rawType === 'fit' ? 'FIT' : rawType === 'stretch' ? 'STRETCH' : rawType === 'tile' ? 'TILE' : 'FILL'
      var patternOpacity = typeof item.opacity === 'number' ? Math.max(0, Math.min(1, item.opacity)) : 1
      return {
        type: 'IMAGE',
        visible: enabled,
        opacity: patternOpacity,
        scaleMode: scaleMode,
        imageHash: imageHash,
      }
    }
    if (item.fillType === 'Gradient' || item.fill === 'Gradient' || item.gradient) {
      var g = item.gradient && typeof item.gradient === 'object' ? item.gradient : {}
      if (!Array.isArray(g.stops) || g.stops.length < 2) {
        throw new Error('invalid_value: Sketch Gradient fill requires at least two gradient stops')
      }
      var gTypeName = String(g.gradientType || g.type || 'Linear').toLowerCase()
      var gType = gTypeName === 'radial' ? 'GRADIENT_RADIAL' : gTypeName === 'angular' ? 'GRADIENT_ANGULAR' : gTypeName === 'diamond' ? 'GRADIENT_DIAMOND' : 'GRADIENT_LINEAR'
      var rawStops = g.stops
      var gradientSize = sketchGradientSize(size)
      var matrix = null
      var fromPoint = sketchParsePoint(g.from)
      var toPoint = sketchParsePoint(g.to)
      var gradientMeta = g[sketchGradientMetaKey]
      if (gradientMeta && fromPoint && toPoint && gradientMeta.kind === gType.slice(9).toLowerCase() &&
          sketchGradientPointsEqual(fromPoint, gradientMeta.from) && sketchGradientPointsEqual(toPoint, gradientMeta.to)) {
        if (gradientMeta.kind === 'linear' && gradientMeta.implicit && Number.isFinite(gradientMeta.angle)) {
          matrix = sketchLinearAngleModelMatrix(gradientMeta.angle)
        } else if (Array.isArray(gradientMeta.matrix)) {
          matrix = gradientMeta.matrix.slice()
        }
      }
      if (!matrix && fromPoint && toPoint) {
        if (gType === 'GRADIENT_RADIAL') matrix = sketchRadialTransformFromEndpoints(fromPoint, toPoint, gradientSize, g.elipseLength)
        else if (gType === 'GRADIENT_ANGULAR' || gType === 'GRADIENT_DIAMOND') {
          var angle = Math.atan2(toPoint.y - fromPoint.y, toPoint.x - fromPoint.x) * 180 / Math.PI
          var angleRadians = (Number.isFinite(angle) ? angle : 90) * Math.PI / 180
          var ac = Math.cos(angleRadians), as = Math.sin(angleRadians)
          var candidate = [ac, as, -as, ac, 0, 0]
          matrix = sketchMatrixInverse(candidate) ? candidate : null
        } else {
          matrix = sketchLinearTransformFromEndpoints(fromPoint, toPoint, gradientSize)
        }
      }
      if (!matrix) {
        var storedTransform = typeof sketchGradientTransforms === 'object' ? sketchGradientTransforms.get(item) : null
        var parsedStored = sketchGradientMatrix(storedTransform)
        if (parsedStored) matrix = parsedStored
      }
      if (!matrix) matrix = [1, 0, 0, 1, 0, 0]
      return {
        type: gType,
        visible: enabled,
        opacity: typeof item.opacity === 'number' ? Math.max(0, Math.min(1, item.opacity)) : 1,
        gradientTransform: sketchMatrixToFigma(matrix),
        gradientStops: rawStops.map(function (s, idx) {
          var sc = parseSketchColor(s && s.color ? s.color : '#000000ff')
          return {
            position: s && typeof s.position === 'number' ? Math.max(0, Math.min(1, s.position)) : idx / Math.max(1, rawStops.length - 1),
            color: { r: sc.r, g: sc.g, b: sc.b, a: sc.a },
          }
        }),
      }
    }
    var swatchId = sketchFillSwatchId(item)
    var solidColor = parseSketchColor(sketchFillColorInput(item))
    var solid = { type: 'SOLID', visible: enabled, opacity: solidColor.a, color: { r: solidColor.r, g: solidColor.g, b: solidColor.b } }
    if (swatchId) solid.boundVariables = { color: { type: 'VARIABLE_ALIAS', id: swatchId } }
    return solid
  }

  const sketchGradientTransforms = new WeakMap()
  function figmaFillsToSketch(fills, size) {
    if (!Array.isArray(fills)) return []
    var gradientSize = sketchGradientSize(size)
    return fills.map(function (f) {
      if (f.type === 'IMAGE') {
        var modeMap = { FILL: 'Fill', FIT: 'Fit', STRETCH: 'Stretch', TILE: 'Tile' }
        return {
          fillType: 'Pattern',
          enabled: f.visible !== false,
          opacity: typeof f.opacity === 'number' ? f.opacity : 1,
          pattern: {
            patternFillType: modeMap[f.scaleMode] || 'Fill',
            image: f.imageHash ? { hash: f.imageHash } : null,
          },
        }
      }
      if (f.type && f.type.indexOf('GRADIENT_') === 0) {
        var gradientType = f.type === 'GRADIENT_RADIAL' || f.type === 'GRADIENT_DIAMOND' ? 'Radial' : f.type === 'GRADIENT_ANGULAR' ? 'Angular' : 'Linear'
        var stops = Array.isArray(f.gradientStops) ? f.gradientStops : []
        var rawMatrix = sketchGradientMatrix(f.gradientTransform)
        var implicit = sketchPaintIsImplicitGradient(f)
        var endpoints
        var gradient = { gradientType: gradientType }
        if (f.type === 'GRADIENT_RADIAL') {
          endpoints = sketchRadialGradientEndpoints(implicit ? [1, 0, 0, 1, 0, 0] : (rawMatrix || [1, 0, 0, 1, 0, 0]), gradientSize)
          gradient.from = endpoints.from
          gradient.to = endpoints.to
          gradient.elipseLength = endpoints.elipseLength
        } else if (f.type === 'GRADIENT_ANGULAR' || f.type === 'GRADIENT_DIAMOND') {
          var sourceMatrix = implicit ? [1, 0, 0, 1, 0, 0] : (rawMatrix || [1, 0, 0, 1, 0, 0])
          var center = sketchMatrixPoint(sourceMatrix, 0.5, 0.5)
          var angleDegrees = implicit ? sketchImplicitGradientAngle(f) : (rawMatrix ? Math.atan2(rawMatrix[1], rawMatrix[0]) * 180 / Math.PI : 90)
          var angleRadians = (Number.isFinite(angleDegrees) ? angleDegrees : 90) * Math.PI / 180
          var edge = sketchMatrixPoint(sourceMatrix, 0.5 + 0.5 * Math.cos(angleRadians), 0.5 + 0.5 * Math.sin(angleRadians))
          gradient.from = sketchGradientPoint(center[0], center[1])
          gradient.to = sketchGradientPoint(edge[0], edge[1])
        } else {
          endpoints = implicit
            ? sketchLinearAngleEndpoints(sketchImplicitGradientAngle(f), gradientSize)
            : sketchLinearGradientEndpoints(rawMatrix || [1, 0, 0, 1, 0, 0], gradientSize)
          gradient.from = endpoints.from
          gradient.to = endpoints.to
        }
        gradient.stops = stops.map(function (s, idx) {
          var sc = s && s.color && typeof s.color === 'object' ? s.color : { r: 0, g: 0, b: 0, a: 1 }
          return {
            position: s && typeof s.position === 'number' ? Math.max(0, Math.min(1, s.position)) : idx / Math.max(1, stops.length - 1),
            color: rgbaToSketchHex(sc, typeof sc.a === 'number' ? sc.a : 1),
          }
        })
        var gradientMeta = {
          kind: f.type === 'GRADIENT_RADIAL' ? 'radial' : f.type === 'GRADIENT_ANGULAR' ? 'angular' : f.type === 'GRADIENT_DIAMOND' ? 'diamond' : 'linear',
          implicit: implicit,
          from: { x: gradient.from.x, y: gradient.from.y },
          to: { x: gradient.to.x, y: gradient.to.y },
          matrix: implicit ? null : (rawMatrix ? rawMatrix.slice() : [1, 0, 0, 1, 0, 0]),
        }
        if (implicit) gradientMeta.angle = f.type === 'GRADIENT_LINEAR' ? sketchImplicitGradientAngle(f) : (rawMatrix ? Math.atan2(rawMatrix[1], rawMatrix[0]) * 180 / Math.PI : 90)
        try {
          Object.defineProperty(gradient, sketchGradientMetaKey, { value: gradientMeta, enumerable: true, configurable: true, writable: true })
        } catch (_e) {}
        var item = {
          fillType: 'Gradient',
          enabled: f.visible !== false,
          opacity: typeof f.opacity === 'number' ? f.opacity : 1,
          gradient: gradient,
        }
        if (Array.isArray(f.gradientTransform)) sketchGradientTransforms.set(item, f.gradientTransform)
        return item
      }
      return {
        fillType: 'Color',
        enabled: f.visible !== false,
        color: rgbaToSketchHex(f.color, f.opacity),
      }
    })
  }

${SKETCH_RECTANGLE_SOURCE}${SKETCH_BLENDING_SOURCE}${SKETCH_STYLE_SOURCE}${SKETCH_2026_SOURCE}${SKETCH_COCOA_SELECTORS_SOURCE}${SKETCH_SWATCH_SOURCE}    function unwrapParent(parent) {
    if (!parent) return figma.currentPage
    if (parent._figmaNode) return parent._figmaNode
    if (parent.id) return figma.getNodeById(parent.id) || figma.currentPage
    return figma.currentPage
  }

  const SCALE_ORIGIN_AXES = {
    topleft: [0, 0],
    top: [0.5, 0],
    topright: [1, 0],
    left: [0, 0.5],
    center: [0.5, 0.5],
    centre: [0.5, 0.5],
    right: [1, 0.5],
    bottomleft: [0, 1],
    bottom: [0.5, 1],
    bottomright: [1, 1],
  }

${SKETCH_SCALE_SOURCE}  function sketchTypeOf(node) {
    if (!node) return 'Layer'
    if (node.type === 'PAGE') return 'Page'
    if (node.type === 'TEXT') return 'Text'
    if (node.type === 'COMPONENT') return 'SymbolMaster'
    if (node.type === 'INSTANCE') return 'SymbolInstance'
    if (node.type === 'GROUP' || node.type === 'SECTION' || node.type === 'COMPONENT_SET') return 'Group'
    if (node.type === 'SLICE') return 'Slice'
    if (node.type === 'RECTANGLE' && node.sketchSourceBitmap === true) return 'Image'
    if (node.type === 'FRAME') {
      if (node.sketchOrdinaryGroup === true) return 'Group'
      try { if (typeof node.getPluginData === 'function' && node.getPluginData('sketch:layerType') === 'Group') return 'Group' } catch (_e) {}
      if (sketchArtboardIds[node.id]) return 'Artboard'
      const p = node.parent
      return p && p.type === 'PAGE' ? 'Artboard' : 'Group'
    }
    return 'ShapePath'
  }

  function makeLayerList(owner, children) {
    const list = children.slice()
    Object.defineProperties(list, {
      push: {
        configurable: true,
        value: function () {
          for (let i = 0; i < arguments.length; i++) {
            const layer = arguments[i]
            const raw = layer && layer._figmaNode ? layer._figmaNode : layer
            if (!raw || !raw.id || raw.type === 'PAGE' || raw.type === 'DOCUMENT') {
              throw new Error('invalid_value: Sketch layer list requires live layers')
            }
            detachedLegacyNodes.delete(raw.id)
            host('move', { id: raw.id, parentId: owner.id })
            Array.prototype.push.call(list, layer)
          }
          return list.length
        },
      },
    })
    return list
  }

  function makeLayerSketchObject(node) {
    const obj = {
      multiplyBy: function (factor) {
        const value = Number(factor)
        if (!Number.isFinite(value) || value <= 0) throw new Error('invalid_value: Layer.sketchObject.multiplyBy requires a positive finite factor')
        wrapLayer(node).scale(value)
        return this
      },
      get hasClippingMask() { return host('readSketchMask', { id: node.id }).masksSiblings },
      set hasClippingMask(value) { host('writeSketchMask', { id: node.id, masksSiblings: Boolean(value) }) },
      setHasClippingMask: function (value) { host('writeSketchMask', { id: node.id, masksSiblings: Boolean(value) }) },
      setNameIsFixed: function (value) {
        if (node.type !== 'TEXT' || (value !== 0 && value !== 1 && value !== false && value !== true)) throw new Error('invalid_value: setNameIsFixed requires a text layer and boolean or 0/1')
        __touchApi()
        __sketch2026Call('setLayerFlag', { id: node.id, flag: 'nameIsFixed', value: Boolean(value) })
      },
      isClippingMask: function () { return host('readSketchMask', { id: node.id }).masksSiblings },
      ...(node.type === 'TEXT' ? {
        attributeForKey: function (key) { return __sketchAttributeForKey(node, key) },
        paragraphStyle: function () { return __makeSketchParagraphStyle(node) },
        setParagraphStyle: function (value) { __sketchApplyParagraphStyle(node, value); return obj },
        addAttribute_value: function (key, value) { __sketchAddAttributeValue(node, key, value) },
      } : {}),
      styleAttributes: function () { return __sketchTextStyleAttributes(node) },
      addAttribute_value_forRange: function (name, value, range) { __sketchAddAttributeForRange(node, name, value, range) },
      immutableModelObject: function () { return __makeLocalSketchModelObject(node, 'layer') },
      children: function () { return legacyLayer(node).children() },
      parentPage: function () {
        if (detachedLegacyNodes.has(node.id)) return null
        let cur = node
        let guard = 0
        while (cur && guard++ < 64) {
          if (cur.type === 'PAGE') return legacyLayer(cur)
          if (detachedLegacyNodes.has(cur.id)) return null
          cur = cur.parent
        }
        return null
      },
    }
    // Automate Sketch's selected-mask command invokes the native Cocoa getter
    // as a method. Keep the existing property getter/setter for other guests.
    if (figma.pluginId === 'com.ashung.hung.automate_sketch' && figma.command === 'toggle_mask_for_selected_layers') {
      Object.defineProperty(obj, 'hasClippingMask', {
        value: function () { return host('readSketchMask', { id: node.id }).masksSiblings },
        configurable: true,
      })
    }
    return __augmentSketchNativeLayer(obj, node, true)
  }

  function wrapPage(pageNode) {
    const layer = {
      _figmaNode: pageNode,
      get id() { return pageNode.id },
      get type() { return 'Page' },
      get name() { return pageNode.name },
      set name(v) { pageNode.name = String(v) },
      get layers() { return makeLayerList(pageNode, (pageNode.children || []).filter(c => !detachedLegacyNodes.has(c.id)).map(wrapLayer)) },
      set layers(value) {
        __touchApi()
        if (!Array.isArray(value)) throw new TypeError('Page.layers must be an array of layers')
        const ids = []
        for (let i = 0; i < value.length; i++) {
          const raw = value[i] && value[i]._figmaNode ? value[i]._figmaNode : value[i]
          if (!raw || typeof raw.id !== 'string' || raw.type === 'PAGE' || raw.type === 'DOCUMENT') {
            throw new TypeError('Page.layers requires live Sketch layers')
          }
          detachedLegacyNodes.delete(raw.id)
          ids.push(raw.id)
        }
        host('setSketchPageLayers', { id: pageNode.id, ids: ids })
      },
      get sketchObject() { return legacyLayer(pageNode) },
      get selectedLayers() { return makeSelection(pageNode) },
      get canvasLevelFrames() {
        // Reuse the Artboard classification without including nested Artboards in this Page query.
        return (pageNode.children || []).filter(node => !detachedLegacyNodes.has(node.id) && sketchTypeOf(node) === 'Artboard').map(wrapLayer)
      },
      get selected() { return figma.currentPage.id === pageNode.id },
      set selected(v) { if (v) figma.currentPage = pageNode },
      remove: function () {
        __touchApi()
        host('removePage', { id: pageNode.id })
        return this
      },
      duplicate: function () {
        __touchApi()
        const created = host('clonePage', { id: pageNode.id })
        if (!created || typeof created.id !== 'string') throw new Error('plugin_failed: Sketch Page.duplicate did not return a page id')
        const node = figma.getNodeById(created.id) || (figma.root.children || []).find(page => page.id === created.id)
        if (!node) throw new Error('plugin_failed: Sketch Page.duplicate page is unavailable')
        return wrapPage(node)
      },
    }
    registerSketchPageCoordinateSpace(layer, pageNode)
    return layer
  }

  function wrapLayer(node) {
    if (!node) return null
    if (node.type === 'PAGE') return wrapPage(node)
    const readLocalSharedStyle = function () {
      return host('readSketchSharedStyle', { id: node.id }) || undefined
    }
    const layer = {
      _figmaNode: node,
      get id() { return node.id },
      get type() { return sketchTypeOf(node) },
      get isSection() { return __sketch2026IsSection(node) },
      get name() { return node.name },
      set name(v) {
        if (node.type === 'INSTANCE' && v === undefined) throw new Error('invalid_value: Sketch symbol instance name must be defined')
        node.name = String(v)
      },
      get master() {
        if (node.type !== 'INSTANCE') return undefined
        const reference = node.mainComponent
        const master = reference && figma.getNodeById(reference.id)
        return master && master.type === 'COMPONENT' ? wrapLayer(master) : undefined
      },
      get hidden() { return !node.visible },
      set hidden(v) { node.visible = !v },
      get exportFormats() {
        const raw = Array.isArray(node.exportSettings) ? node.exportSettings : []
        return raw.map(function (row) {
          const fmt = typeof row.format === 'string' ? row.format.toLowerCase() : 'png'
          const c = row.constraint && typeof row.constraint === 'object' ? row.constraint : null
          const size = c && Number.isFinite(Number(c.value)) && Number(c.value) > 0
            ? String(c.value) + (c.type === 'WIDTH' ? 'w' : c.type === 'HEIGHT' ? 'h' : 'x')
            : '1x'
          return {
            type: 'ExportFormat',
            fileFormat: fmt === 'jpeg' ? 'jpg' : fmt,
            size: size,
            prefix: '',
            suffix: typeof row.suffix === 'string' ? row.suffix : '',
          }
        })
      },
      set exportFormats(value) {
        if (!Array.isArray(value)) throw new Error('invalid_value: exportFormats must be an array')
        node.exportSettings = value.map(function (item) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid_value: expected an ExportFormat object')
          const rawFmt = typeof item.fileFormat === 'string' ? item.fileFormat.trim().toUpperCase() : 'PNG'
          const format = rawFmt === 'JPEG' ? 'JPG' : rawFmt
          const rawSize = item.size === undefined ? '1x' : String(item.size).trim()
          const match = /^(\d+(?:\.\d*)?|\.\d+)([xwh]?)$/i.exec(rawSize)
          const numeric = match ? Number(match[1]) : NaN
          const unit = match ? match[2].toLowerCase() : ''
          if (!Number.isFinite(numeric) || numeric <= 0) throw new Error('invalid_value: exportFormat size must be positive')
          const row = {
            format: format,
            suffix: typeof item.suffix === 'string' ? item.suffix : '',
            contentsOnly: true,
          }
          if (format === 'PNG' || format === 'JPG') {
            row.constraint = { type: unit === 'w' ? 'WIDTH' : unit === 'h' ? 'HEIGHT' : 'SCALE', value: numeric }
          }
          return row
        })
      },
      get locked() { return !!node.locked },
      set locked(v) { node.locked = !!v },
      get masksSiblings() { return host('readSketchMask', { id: node.id }).masksSiblings },
      set masksSiblings(v) { host('writeSketchMask', { id: node.id, masksSiblings: v }) },
      get maskMode() { return host('readSketchMask', { id: node.id }).maskMode },
      set maskMode(v) { host('writeSketchMask', { id: node.id, maskMode: v }) },
      get breaksMaskChain() { return host('readSketchMask', { id: node.id }).breaksMaskChain },
      set breaksMaskChain(v) { host('writeSketchMask', { id: node.id, breaksMaskChain: v }) },
      closestMaskingLayer: function () {
        const maskId = host('readSketchMask', { id: node.id }).closestMaskingLayerId
        if (!maskId) return undefined
        const found = figma.getNodeById(maskId)
        return found ? wrapLayer(found) : undefined
      },
      get selected() {
        const sel = figma.currentPage.selection || []
        for (let i = 0; i < sel.length; i++) if (sel[i].id === node.id) return true
        return false
      },
      set selected(v) {
        const cur = (figma.currentPage.selection || []).slice()
        const filtered = cur.filter(function (s) { return s.id !== node.id })
        if (v) filtered.push(node)
        figma.currentPage.selection = filtered
      },
      get frame() { return makeFrameProxy(node) },
      set frame(v) { applyFrame(node, v) },
      get transform() {
        return {
          get rotation() {
            const value = Number(host('sketchNativeGeometry', { action: 'rotation', id: node.id }))
            return Math.abs(value) < 1e-9 ? 0 : value
          },
          set rotation(value) {
            const degrees = Number(value)
            if (!Number.isFinite(degrees) || Math.abs(degrees) > 1e6) {
              throw new Error('invalid_value: Sketch transform.rotation must be a finite number')
            }
            host('sketchNativeGeometry', { action: 'setRotation', id: node.id, degrees })
          },
        }
      },
      get style() { return makeStyleProxy(node) },
      set style(v) { applyStyleObject(node, v) },
      get sharedStyleId() { return readLocalSharedStyle()?.id ?? null },
      set sharedStyleId(value) { host('writeSketchSharedStyleId', { id: node.id, styleId: value }) },
      get sharedStyle() {
        const info = readLocalSharedStyle()
        return info ? Object.freeze(info) : undefined
      },
      get sketchObject() { return makeLayerSketchObject(node) },
      immutableModelObject: function () { return __makeLocalSketchModelObject(node, 'layer') },
      get parent() { return detachedLegacyNodes.has(node.id) ? null : (node.parent ? wrapLayer(node.parent) : null) },
      set parent(p) {
        const target = unwrapParent(p)
        if (target && typeof target.appendChild === 'function') {
          detachedLegacyNodes.delete(node.id)
          target.appendChild(node)
        }
      },
      getParentArtboard: function () {
        if (detachedLegacyNodes.has(node.id)) return undefined
        for (let cur = node; cur && cur.type !== 'PAGE' && cur.type !== 'DOCUMENT'; cur = cur.parent) {
          if (detachedLegacyNodes.has(cur.id)) return undefined
          if (sketchTypeOf(cur) === 'Artboard' || sketchTypeOf(cur) === 'SymbolMaster') return wrapLayer(cur)
        }
      },
      getParentPage: function () {
        if (detachedLegacyNodes.has(node.id)) return undefined
        for (let cur = node; cur && cur.type !== 'DOCUMENT'; cur = cur.parent) {
          if (cur.type === 'PAGE') return wrapPage(cur)
          if (detachedLegacyNodes.has(cur.id)) return undefined
        }
      },
      get index() { return host('readSketchLayerIndex', { id: node.id }) },
      set index(index) { host('setSketchLayerIndex', { id: node.id, index: index }) },
      moveToFront: function () { host('moveSketchLayer', { id: node.id, direction: 'front' }); return this },
      moveToBack: function () { host('moveSketchLayer', { id: node.id, direction: 'back' }); return this },
      moveForward: function () { host('moveSketchLayer', { id: node.id, direction: 'forward' }); return this },
      moveBackward: function () { host('moveSketchLayer', { id: node.id, direction: 'backward' }); return this },
      get layers() { return makeLayerList(node, Array.isArray(node.children) ? node.children.filter(c => !detachedLegacyNodes.has(c.id)).map(wrapLayer) : []) },
      get fragments() {
        if (node.type !== 'TEXT') return undefined
        return host('readSketchTextFragments', { id: node.id }).map(function (fragment) {
          return { rect: new Rectangle(fragment.rect), baselineOffset: fragment.baselineOffset,
            range: fragment.range, text: fragment.text }
        })
      },
      localRectToParentRect: function (rect) {
        const b = new Rectangle(rect)
        const m = node.relativeTransform
        const corners = [[b.x,b.y],[b.x+b.width,b.y],[b.x,b.y+b.height],[b.x+b.width,b.y+b.height]]
        const xs = corners.map(function (p) { return m[0][0]*p[0]+m[0][1]*p[1]+m[0][2] })
        const ys = corners.map(function (p) { return m[1][0]*p[0]+m[1][1]*p[1]+m[1][2] })
        const x = Math.min.apply(null,xs), y = Math.min.apply(null,ys)
        return new Rectangle(x,y,Math.max.apply(null,xs)-x,Math.max.apply(null,ys)-y)
      },
      get lineSpacing() { return node.type === 'TEXT' ? host('readSketchTextSpacing', { id: node.id }) : undefined },
      set lineSpacing(value) {
        if (node.type !== 'TEXT') throw new Error('invalid_kind: Sketch typesetter requires a text layer')
        host('writeSketchTextSpacing', { id: node.id, mode: value })
      },
      get text() { return node.type === 'TEXT' ? node.characters : undefined },
      set text(v) {
        if (node.type === 'TEXT') {
          node.characters = String(v)
        }
      },
      get symbolId() { return node.type === 'COMPONENT' ? node.id : node.mainComponent ? node.mainComponent.id : undefined },
      get overrides() {
        if (node.type === 'COMPONENT') {
          return host('listSketchSourceOverrides', { id: node.id }).map(function (row) {
            return {
              id: row.id, path: row.path, property: row.property,
              textOverride: row.property === 'stringValue',
              imageOverride: row.property === 'image',
              symbolOverride: row.property === 'symbolID',
              colorOverride: row.property === 'fillColor' || row.property === 'tintColor',
              get editable() { return row.editable },
              set editable(value) {
                host('writeSketchSourceOverrideEditable', { id: node.id, overrideId: row.id, editable: value })
                row.editable = value
              },
            }
          })
        }
        if (node.type === 'INSTANCE') {
          return host('listSketchInstanceOverrides', { id: node.id }).map(function (row) {
            return {
              id: row.id,
              path: row.path,
              property: row.property,
              get editable() { return row.editable },
              get isDefault() { return row.isDefault },
              textOverride: row.property === 'stringValue',
              imageOverride: row.property === 'image',
              symbolOverride: row.property === 'symbolID',
              colorOverride: row.property === 'colorVariable',
              get value() { return row.value },
              set value(next) {
                const str = String(next == null ? '' : next)
                host('writeSketchInstanceOverride', { id: node.id, overrideId: row.id, value: str })
                row.value = str
                row.isDefault = false
              },
              reset: function () {
                const fresh = host('sketch2026Host', { action: 'resetOverride', instanceId: node.id, overrideId: row.id })
                if (fresh && fresh.row) {
                  row.value = fresh.row.value
                  row.isDefault = fresh.row.isDefault
                  row.editable = fresh.row.editable
                }
              },
              get affectedLayer() {
                const found = figma.getNodeById(row.affectedLayerId)
                return found ? wrapLayer(found) : { id: row.affectedLayerId, name: row.affectedLayerName }
              },
            }
          })
        }
        return undefined
      },
      setOverrideValue: function (override, value) {
        if (node.type !== 'INSTANCE') throw new Error('invalid_kind: setOverrideValue requires a SymbolInstance')
        const overrideId = typeof override === 'string' ? override : override && typeof override.id === 'string' ? override.id : ''
        if (!overrideId) throw new Error('invalid_value: setOverrideValue requires a valid override')
        const str = String(value == null ? '' : value)
        host('writeSketchInstanceOverride', { id: node.id, overrideId: overrideId, value: str })
        return this
      },
      getLibrary: function () { return undefined },
      createNewInstance: function () {
        if (node.type !== 'COMPONENT') throw new Error('createNewInstance requires a SymbolMaster')
        return wrapLayer(node.createInstance())
      },
      adjustToFit: function () {
        const kind = sketchTypeOf(node)
        if (node.type === 'TEXT') host('fitSketchText', { id: node.id })
        else if (node.type !== 'SECTION' && (kind === 'Group' || kind === 'Artboard')) host('fitSketchGroup', { id: node.id })
        return this
      },
      scale: function (factor, options) {
        if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
          throw new Error('invalid_value: Layer.scale factor must be a finite number greater than 0')
        }
        if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
          throw new Error('invalid_value: Layer.scale options must be an object')
        }
        const rawOrigin = options && typeof options === 'object' ? options.origin : undefined
        const origin = normalizeScaleOrigin(rawOrigin)
        if (factor === 1) return this
        const plan = []
        collectSketchScalePlan(node, factor, true, origin, 0, plan)
        applySketchScalePlan(plan)
        return this
      },
      duplicate: function () { return wrapLayer(node.clone()) },
      remove: function () { node.remove(); return this },
      getAllInstances: function () {
        if (node.type !== 'COMPONENT') return []
        const out = []
        const pages = figma.root.children || []
        for (let i = 0; i < pages.length; i++) {
          const instances = pages[i].findAllWithCriteria({ types: ['INSTANCE'] })
          for (let j = 0; j < instances.length; j++) {
            const inst = instances[j]
            if (inst && inst.mainComponent && inst.mainComponent.id === node.id) out.push(wrapLayer(inst))
          }
        }
        return out
      },
    }
    __sketch2026InstallLayer(layer, node)
    selectionLayerNodes.set(layer, node)
    return layer
  }

  function makeSelection(page) {
    const readSelectedLayers = function () {
      const ids = host('readSketchSelectedLayerIds', { pageId: page.id })
      return ids.map(function (id) { return figma.getNodeById(id) }).filter(Boolean).map(wrapLayer)
    }
    return {
      get layers() { return readSelectedLayers() },
      set layers(layers) {
        if (!Array.isArray(layers)) throw new TypeError('Selection.layers must be an array of layers')
        const ids = []
        for (let i = 0; i < layers.length; i++) {
          const node = selectionLayerNodes.get(layers[i])
          if (!node) throw new TypeError('Selection.layers requires layers from this Sketch plugin document')
          ids.push(node.id)
        }
        host('setSketchSelection', { ids: ids, pageId: page.id })
      },
      get length() { return readSelectedLayers().length },
      get isEmpty() { return readSelectedLayers().length === 0 },
      get nativeLayers() {
        throw new Error('unsupported_api: Selection.nativeLayers (native macOS Sketch Objective-C layers) is not supported in Futureox Design; use Selection.layers instead')
      },
      clear: function () { host('setSketchSelection', { ids: [], pageId: page.id }); return this },
      forEach: function (fn) {
        const list = this.layers
        for (let i = 0; i < list.length; i++) fn(list[i], i, list)
      },
      map: function (fn) {
        const list = this.layers
        const out = []
        for (let i = 0; i < list.length; i++) out.push(fn(list[i], i, list))
        return out
      },
    }
  }

  const legacyLayerCache = new Map()
  function legacyClassName(node) {
    if (!node) return 'MSLayer'
    const kind = sketchTypeOf(node)
    if (kind === 'Page') return 'MSPage'
    if (kind === 'Artboard') return 'MSArtboardGroup'
    if (kind === 'Group') return 'MSLayerGroup'
    if (kind === 'SymbolMaster') return 'MSSymbolMaster'
    if (kind === 'SymbolInstance') return 'MSSymbolInstance'
    if (kind === 'Text') return 'MSTextLayer'
    if (kind === 'Slice') return 'MSSliceLayer'
    if (kind === 'Image') return 'MSBitmapLayer'
    return 'MSShapeGroup'
  }
  function legacyClassToken(node) {
    return globalThis[legacyClassName(node)] || globalThis.MSLayer
  }
  function legacyList(items) {
    const list = items.slice()
    const readAt = function (index) {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= list.length) {
        throw new RangeError('invalid_value: NSArray.objectAtIndex(' + String(index) + ') is out of bounds for length ' + list.length)
      }
      return list[index]
    }
    Object.defineProperties(list, {
      __sketchClass: { value: 'NSArray' },
      isKindOfClass: {
        value: function (cls) {
          const target = __cocoaBridge.classNameOf(cls)
          return target === 'NSArray' || target === 'NSMutableArray' || target === 'NSObject'
        },
      },
      isMemberOfClass: { value: function (cls) { return __cocoaBridge.classNameOf(cls) === 'NSArray' } },
      count: { value: function () { return list.length } },
      firstObject: { value: function () { return list[0] || null } },
      lastObject: { value: function () { return list[list.length - 1] || null } },
      objectAtIndex: { value: readAt },
      objectAtIndexedSubscript: { value: readAt },
      indexOfObject: {
        value: function (item) {
          const idx = list.indexOf(item)
          if (idx >= 0) return idx
          const wantedId = item && typeof item.objectID === 'function' ? item.objectID() : null
          if (!wantedId) return -1
          return list.findIndex(function (entry) { return entry && typeof entry.objectID === 'function' && entry.objectID() === wantedId })
        },
      },
      objectEnumerator: {
        value: function () {
          let index = 0
          return {
            nextObject: function () { return index < list.length ? list[index++] : null },
            allObjects: function () { return legacyList(list.slice(index)) },
          }
        },
      },
      reverseObjectEnumerator: {
        value: function () {
          const rev = list.slice().reverse()
          let index = 0
          return {
            nextObject: function () { return index < rev.length ? rev[index++] : null },
            allObjects: function () { return legacyList(rev.slice(index)) },
          }
        },
      },
      valueForKeyPath: { value: function (keyPath) { return __cocoaBridge.listValueForKeyPath(list, keyPath) } },
      filteredArrayUsingPredicate: { value: function (predicate) { return __cocoaBridge.filterListByPredicate(list, predicate) } },
      mutableCopy: { value: function () { return legacyList(list.slice()) } },
      copy: { value: function () { return legacyList(list.slice()) } },
    })
    return list
  }
  function makeLegacyAbsoluteRect(node) {
    function readAbs() {
      const box = node.absoluteBoundingBox
      if (box && typeof box.x === 'number' && typeof box.y === 'number') {
        return { x: box.x, y: box.y, width: box.width, height: box.height }
      }
      return {
        x: typeof node.x === 'number' ? node.x : 0,
        y: typeof node.y === 'number' ? node.y : 0,
        width: typeof node.width === 'number' ? node.width : 0,
        height: typeof node.height === 'number' ? node.height : 0,
      }
    }
    function setAbsX(value) {
      const next = Number(value)
      if (!Number.isFinite(next)) throw new Error('invalid_value: absoluteRect.rulerX must be a finite number')
      const parent = node.parent
      if (!parent || parent.type === 'PAGE' || parent.type === 'DOCUMENT') {
        node.x = next
      } else {
        const cur = readAbs()
        node.x = Number(node.x || 0) + (next - cur.x)
      }
    }
    function setAbsY(value) {
      const next = Number(value)
      if (!Number.isFinite(next)) throw new Error('invalid_value: absoluteRect.rulerY must be a finite number')
      const parent = node.parent
      if (!parent || parent.type === 'PAGE' || parent.type === 'DOCUMENT') {
        node.y = next
      } else {
        const cur = readAbs()
        node.y = Number(node.y || 0) + (next - cur.y)
      }
    }
    const methods = {
      setRulerX: function (v) { setAbsX(v); return proxy },
      setRulerY: function (v) { setAbsY(v); return proxy },
      setX: function (v) { setAbsX(v); return proxy },
      setY: function (v) { setAbsY(v); return proxy },
      setWidth: function (v) { node.resize(Math.max(0.01, Number(v)), node.height); return proxy },
      setHeight: function (v) { node.resize(node.width, Math.max(0.01, Number(v))); return proxy },
      minX: function () { return readAbs().x },
      midX: function () { const r = readAbs(); return r.x + r.width / 2 },
      maxX: function () { const r = readAbs(); return r.x + r.width },
      minY: function () { return readAbs().y },
      midY: function () { const r = readAbs(); return r.y + r.height / 2 },
      maxY: function () { const r = readAbs(); return r.y + r.height },
      origin: function () { const r = readAbs(); return { x: r.x, y: r.y } },
      size: function () { const r = readAbs(); return { width: r.width, height: r.height } },
    }
    const proxy = new Proxy({}, {
      get: function (_t, prop) {
        if (prop in methods) return methods[prop]
        if (prop === 'rulerX' || prop === 'x') return function () { return readAbs().x }
        if (prop === 'rulerY' || prop === 'y') return function () { return readAbs().y }
        if (prop === 'width') return function () { return readAbs().width }
        if (prop === 'height') return function () { return readAbs().height }
        return undefined
      },
      set: function (_t, prop, value) {
        if (prop === 'rulerX' || prop === 'x') { setAbsX(value); return true }
        if (prop === 'rulerY' || prop === 'y') { setAbsY(value); return true }
        if (prop === 'width') { node.resize(Math.max(0.01, Number(value)), node.height); return true }
        if (prop === 'height') { node.resize(node.width, Math.max(0.01, Number(value))); return true }
        return true
      },
    })
    return proxy
  }
  function colorFromMsColor(c) {
    const r = typeof c.red === 'function' ? c.red() : Number(c.r || 0)
    const g = typeof c.green === 'function' ? c.green() : Number(c.g || 0)
    const b = typeof c.blue === 'function' ? c.blue() : Number(c.b || 0)
    const a = typeof c.alpha === 'function' ? c.alpha() : (typeof c.a === 'number' ? c.a : 1)
    return {
      r: Math.max(0, Math.min(1, Number(r))),
      g: Math.max(0, Math.min(1, Number(g))),
      b: Math.max(0, Math.min(1, Number(b))),
      a: Math.max(0, Math.min(1, Number(a))),
    }
  }
  function makeLegacyPaintList(node, field) {
    const rawList = Array.isArray(node[field]) ? node[field] : []
    return rawList.map(function (_paint, index) {
      const readPaint = function () {
        const cur = Array.isArray(node[field]) ? node[field] : []
        return cur[index] || null
      }
      const updatePaint = function (mutator) {
        const cur = (Array.isArray(node[field]) ? node[field] : []).map(function (item) { return Object.assign({}, item) })
        if (!cur[index]) return
        mutator(cur[index])
        node[field] = cur
      }
      const wrapper = {
        gradient: function () {
          const p = readPaint()
          const stops = p && Array.isArray(p.gradientStops) ? p.gradientStops : []
          return {
            stops: function () {
              return stops.map(function (_s, sIdx) {
                const stopWrapper = {}
                Object.defineProperty(stopWrapper, 'color', {
                  configurable: true,
                  get: function () {
                    return function () {
                      const latest = readPaint()
                      const st = latest && Array.isArray(latest.gradientStops) ? latest.gradientStops[sIdx] : null
                      const sc = st && st.color ? st.color : { r: 0, g: 0, b: 0, a: 1 }
                      return __makeMSColor(sc.r, sc.g, sc.b, sc.a)
                    }
                  },
                  set: function (val) {
                    if (!val) return
                    const rgba = colorFromMsColor(val)
                    updatePaint(function (item) {
                      if (!Array.isArray(item.gradientStops) || !item.gradientStops[sIdx]) return
                      item.gradientStops = item.gradientStops.map(function (st, j) {
                        return j === sIdx ? Object.assign({}, st, { color: rgba }) : st
                      })
                    })
                  },
                })
                return stopWrapper
              })
            },
          }
        },
      }
      Object.defineProperty(wrapper, 'color', {
        configurable: true,
        get: function () {
          return function () {
            const p = readPaint()
            const c = p && p.color ? p.color : { r: 0, g: 0, b: 0 }
            const a = p && typeof p.opacity === 'number' ? p.opacity : 1
            return __makeMSColor(c.r, c.g, c.b, a)
          }
        },
        set: function (val) {
          if (!val) return
          const rgba = colorFromMsColor(val)
          updatePaint(function (item) {
            if (item.type !== 'SOLID') return
            item.color = { r: rgba.r, g: rgba.g, b: rgba.b }
            item.opacity = rgba.a
          })
        },
      })
      return wrapper
    })
  }
  function makeLegacyStyle(node) {
    const style = { fills: function () { return makeLegacyPaintList(node, 'fills') }, borders: function () { return makeLegacyPaintList(node, 'strokes') }, immutableModelObject: function () { return __makeLocalSketchModelObject(node, 'style') } }
    Object.defineProperty(style, '__sketchStyleNode', { value: node && typeof node.id === 'string' ? node.id : undefined, enumerable: false })
    return style
  }
  function selectLegacyNode(node, select, expand) {
    if (!node || node.type === 'PAGE' || node.type === 'DOCUMENT') return
    const cur = (figma.currentPage.selection || []).slice()
    if (select) {
      if (expand) {
        if (!cur.some(function (item) { return item.id === node.id })) cur.push(node)
        figma.currentPage.selection = cur
      } else {
        figma.currentPage.selection = [node]
      }
    } else {
      const next = cur.filter(function (item) { return item.id !== node.id })
      figma.currentPage.selection = next
    }
  }
  let transientLayerSerial = 0
  // Tracks temporary MSLayer.alloc().init() placeholders inserted into containers
  // without mutating the authored FD document (#4566).
  const virtualChildOrder = new Map()
  function syncVirtualChildren(parentNode) {
    const realChildren = Array.isArray(parentNode.children) ? parentNode.children : []
    const realIds = realChildren.map(function (c) { return c.id })
    const saved = virtualChildOrder.get(parentNode.id)
    if (!saved) return realIds.map(function (id) { return { transient: false, id: id } })
    const realSet = new Set(realIds)
    const seenReal = new Set()
    const reconciled = []
    for (let i = 0; i < saved.length; i++) {
      const entry = saved[i]
      if (entry.transient) {
        reconciled.push(entry)
      } else if (realSet.has(entry.id) && !seenReal.has(entry.id)) {
        seenReal.add(entry.id)
        reconciled.push(entry)
      }
    }
    for (let i = 0; i < realIds.length; i++) {
      if (!seenReal.has(realIds[i])) reconciled.push({ transient: false, id: realIds[i] })
    }
    return reconciled
  }
  function saveVirtualChildren(parentId, entries) {
    if (entries.some(function (entry) { return entry.transient })) virtualChildOrder.set(parentId, entries)
    else virtualChildOrder.delete(parentId)
  }
  function detachTransientLayer(transient) {
    const owner = transient.__transientParent
    if (!owner) return
    const saved = virtualChildOrder.get(owner.id)
    if (saved) {
      const next = saved.filter(function (entry) { return !entry.transient || entry.id !== transient.__transientId })
      saveVirtualChildren(owner.id, next)
    }
    transient.__transientParent = null
  }
  function findVirtualEntryIndex(entries, layer) {
    if (layer == null) return entries.length
    if (layer.__transient) {
      return entries.findIndex(function (entry) { return entry.transient && entry.id === layer.__transientId })
    }
    const target = layer._figmaNode || layer
    if (!target || !target.id) return -1
    return entries.findIndex(function (entry) { return !entry.transient && entry.id === target.id })
  }
  function moveOrInsertLayerBefore(parentNode, child, beforeLayer) {
    if (!parentNode || typeof parentNode.insertChild !== 'function') {
      throw new Error('invalid_value: Target parent is not a container layer')
    }
    if (!child) throw new Error('invalid_value: Layer cannot be null or undefined')
    const entries = syncVirtualChildren(parentNode)
    const beforeIndex = findVirtualEntryIndex(entries, beforeLayer)
    if (beforeIndex < 0) {
      throw new Error('invalid_value: beforeLayer is not a child of target parent')
    }
    if (child.__transient) {
      if (child.__transientParent && child.__transientParent.id !== parentNode.id) {
        detachTransientLayer(child)
      }
      const currentIndex = entries.findIndex(function (e) { return e.transient && e.id === child.__transientId })
      let insertAt = beforeIndex
      if (currentIndex >= 0) {
        entries.splice(currentIndex, 1)
        if (currentIndex < insertAt) insertAt -= 1
      }
      entries.splice(insertAt, 0, { transient: true, id: child.__transientId, layer: child })
      child.__transientParent = parentNode
      saveVirtualChildren(parentNode.id, entries)
      return
    }
    const target = child._figmaNode || child
    if (!target || !target.id || target.removed) {
      throw new Error('invalid_value: Layer is not a live scene node')
    }
    detachedLegacyNodes.delete(target.id)
    if (target.id === parentNode.id) {
      throw new Error('invalid_value: Cannot move a layer into itself')
    }
    if (beforeLayer && !beforeLayer.__transient && (beforeLayer._figmaNode || beforeLayer).id === target.id) {
      return
    }
    let realSlot = 0
    for (let i = 0; i < beforeIndex; i++) {
      if (!entries[i].transient) realSlot += 1
    }
    const oldParent = target.parent
    if (oldParent && oldParent.id !== parentNode.id && virtualChildOrder.has(oldParent.id)) {
      const oldEntries = syncVirtualChildren(oldParent).filter(function (e) { return e.transient || e.id !== target.id })
      saveVirtualChildren(oldParent.id, oldEntries)
    }
    parentNode.insertChild(realSlot, target)
    if (virtualChildOrder.has(parentNode.id)) {
      const existingIdx = entries.findIndex(function (e) { return !e.transient && e.id === target.id })
      let insertAt = beforeIndex
      if (existingIdx >= 0) {
        entries.splice(existingIdx, 1)
        if (existingIdx < insertAt) insertAt -= 1
      }
      entries.splice(insertAt, 0, { transient: false, id: target.id })
      saveVirtualChildren(parentNode.id, entries)
    }
  }
  function makeTransientLegacyLayer() {
    const transientId = '__transient_' + (++transientLayerSerial)
    const state = { name: '', rect: __makeNativeRect(0, 0, 0, 0) }
    const obj = {
      __transient: true,
      __transientId: transientId,
      __transientParent: null,
      objectID: function () { return transientId },
      id: function () { return transientId },
      type: function () { return 'Layer' },
      class: function () { return globalThis.MSLayer },
      className: function () { return 'MSLayer' },
      isMemberOfClass: function (cls) { return cls === globalThis.MSLayer || cls === 'MSLayer' || (cls && cls.__sketchClass === 'MSLayer') },
      setName: function (v) { state.name = String(v); return obj },
      frame: function () { return state.rect },
      frameForTransforms: function () { return { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 }, x: function () { return 0 }, y: function () { return 0 }, width: function () { return 0 }, height: function () { return 0 } } },
      parentGroup: function () { return obj.__transientParent ? legacyLayer(obj.__transientParent) : null },
      layers: function () { return legacyList([]) },
      moveToLayer_beforeLayer: function (parent, beforeLayer) {
        const parentNode = parent && parent._figmaNode ? parent._figmaNode : parent
        moveOrInsertLayerBefore(parentNode, obj, beforeLayer)
      },
      select_byExpandingSelection: function () {},
      select_byExtendingSelection: function () {},
      removeFromParent: function () { detachTransientLayer(obj) },
      remove: function () { detachTransientLayer(obj) },
      layerDidEndResize: function () {},
      isVisible: function () { return true },
    }
    Object.defineProperty(obj, 'name', {
      configurable: true,
      get: function () { return function () { return state.name } },
      set: function (v) { state.name = String(v) },
    })
    return obj
  }

  // Sketch legacy removeFromParent() detaches a layer without destroying it so
  // callers can re-insert it via insertLayer_atIndex / addLayer in the same run.
  // Any layer still detached when the command finishes is removed before close.
  const detachedLegacyNodes = new Map()
  function flushDetachedLegacyNodes() {
    if (!detachedLegacyNodes.size) return
    const pending = Array.from(detachedLegacyNodes.values())
    detachedLegacyNodes.clear()
    for (let i = 0; i < pending.length; i++) {
      if (pending[i] && !pending[i].removed) pending[i].remove()
    }
  }

  function legacyLayer(node) {
    if (!node) return null
    if (legacyLayerCache.has(node.id)) return legacyLayerCache.get(node.id)
    const obj = {
      _figmaNode: node,
      get sketchObject() { return makeLayerSketchObject(node) },
      immutableModelObject: function () { return __makeLocalSketchModelObject(node, 'layer') },
      setName: function (value) { node.name = String(value); return obj },
      id: function () { return node.id },
      objectID: function () { return node.id },
      type: function () { return sketchTypeOf(node) },
      className: function () { return legacyClassName(node) },
      class: function () { return legacyClassToken(node) },
      isMemberOfClass: function (cls) {
        if (!cls) return false
        const name = legacyClassName(node)
        const target = typeof cls === 'string' ? cls : cls.__sketchClass
        return target === name
      },
      isKindOfClass: function (cls) {
        const target = __cocoaBridge.classNameOf(cls)
        if (!target) return false
        const name = legacyClassName(node)
        if (target === name || target === 'NSObject' || target === 'MSLayer') return true
        if (name === 'MSSymbolMaster') return target === 'MSArtboardGroup' || target === 'MSLayerGroup'
        if (name === 'MSArtboardGroup' || name === 'MSPage') return target === 'MSLayerGroup'
        if (name === 'MSShapePathLayer') return target === 'MSShapeGroup'
        return false
      },
      pathInFrameWithTransforms: function () { return __sketchPathFromLayer(node) },
      setStyle: function (style) { __sketchApplyLegacyStyle(node, style); return obj },
      changeSelectionBySelectingLayers: function (layers) { return __sketchChangeSelection(node, layers) },
      duplicate: function () {
        if (node.type === 'PAGE' || node.type === 'DOCUMENT' || typeof node.clone !== 'function') {
          throw new Error('unsupported_api: duplicate() requires a scene layer')
        }
        const cloned = node.clone()
        const parent = node.parent
        if (parent && typeof parent.insertChild === 'function' && Array.isArray(parent.children)) {
          const idx = parent.children.findIndex(function (child) { return child && child.id === node.id })
          if (idx >= 0) parent.insertChild(idx + 1, cloned)
        }
        return legacyLayer(cloned)
      },
      copy: function () {
        if (node.type === 'PAGE' || node.type === 'DOCUMENT' || typeof node.clone !== 'function') {
          throw new Error('unsupported_api: copy() requires a scene layer')
        }
        return legacyLayer(node.clone())
      },
      rect: function () {
        return __cocoaBridge.makeRectValue({
          x: typeof node.x === 'number' ? node.x : 0,
          y: typeof node.y === 'number' ? node.y : 0,
          width: typeof node.width === 'number' ? node.width : 0,
          height: typeof node.height === 'number' ? node.height : 0,
        })
      },
      parentGroup: function () {
        if (detachedLegacyNodes.has(node.id)) return null
        const p = node.parent
        if (!p || p.type === 'DOCUMENT') return null
        return legacyLayer(p)
      },
      // Native parentArtboard() is local to the current authored page and returns
      // the nearest Sketch-classified artboard, not an arbitrary Figma frame.
      parentArtboard: function () {
        if (detachedLegacyNodes.has(node.id)) return null
        let cur = node.parent
        let guard = 0
        while (cur && cur.type !== 'PAGE' && cur.type !== 'DOCUMENT' && guard++ < 64) {
          if (detachedLegacyNodes.has(cur.id)) return null
          if (sketchTypeOf(cur) === 'Artboard') return legacyLayer(cur)
          cur = cur.parent
        }
        return null
      },
      // Legacy Sketch children() visits all descendants; layers() stays shallow.
      children: function () {
        const pending = obj.layers().reverse()
        const seen = new Set([obj])
        const descendants = []
        while (pending.length) {
          const layer = pending.pop()
          if (seen.has(layer)) continue
          seen.add(layer)
          descendants.push(layer)
          const nested = layer.layers()
          for (let i = nested.length - 1; i >= 0; i--) pending.push(nested[i])
        }
        return legacyList(descendants)
      },
      layers: function () {
        if (!virtualChildOrder.has(node.id)) {
          return legacyList((Array.isArray(node.children) ? node.children : []).filter(function (c) { return !detachedLegacyNodes.has(c.id) }).map(legacyLayer))
        }
        const entries = syncVirtualChildren(node)
        const realById = new Map()
        const children = Array.isArray(node.children) ? node.children : []
        for (let i = 0; i < children.length; i++) realById.set(children[i].id, children[i])
        const out = []
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].transient) out.push(entries[i].layer)
          else {
            const childNode = realById.get(entries[i].id)
            if (childNode && !detachedLegacyNodes.has(childNode.id)) out.push(legacyLayer(childNode))
          }
        }
        return legacyList(out)
      },
      cachedArtboards: function () {
        if (node.type !== 'PAGE') return legacyList([])
        return legacyList((node.children || []).filter(function (c) { return !detachedLegacyNodes.has(c.id) && sketchTypeOf(c) === 'Artboard' }).map(legacyLayer))
      },
      artboards: function () {
        if (node.type !== 'PAGE') return legacyList([])
        return legacyList((node.children || []).filter(function (c) { return !detachedLegacyNodes.has(c.id) && sketchTypeOf(c) === 'Artboard' }).map(legacyLayer))
      },
      frame: function () { return makeLegacyLiveFrame(node) },
      setWidthRespectingProportions: function (width) { setLegacyLayerWidthRespectingProportions(node, width) },
      setHeightRespectingProportions: function (height) { setLegacyLayerHeightRespectingProportions(node, height) },
      absoluteRect: function () { return makeLegacyAbsoluteRect(node) },
      frameForTransforms: function () {
        const x = typeof node.x === 'number' ? node.x : 0
        const y = typeof node.y === 'number' ? node.y : 0
        const w = typeof node.width === 'number' ? node.width : 0
        const h = typeof node.height === 'number' ? node.height : 0
        return {
          origin: { x: x, y: y },
          size: { width: w, height: h },
          x: function () { return x },
          y: function () { return y },
          width: function () { return w },
          height: function () { return h },
        }
      },
      isVisible: function () { return node.visible !== false },
      setIsVisible: function (value) {
        if (node.type === 'PAGE' || node.type === 'DOCUMENT') throw new Error('unsupported_api: setIsVisible requires a scene layer')
        node.visible = Boolean(value)
        return obj
      },
      isLocked: function () { return !!node.locked },
      isSelected: function () { return (figma.currentPage.selection || []).some(function (item) { return item && item.id === node.id }) },
      containsLayers: function () {
        // A container's ability to hold layers is distinct from having any.
        // Respect the visible legacy child list, including transient ordering
        // and detach operations, without materializing wrappers on the normal path.
        if (virtualChildOrder.has(node.id)) return obj.layers().length > 0
        return Array.isArray(node.children) && node.children.some(function (child) {
          return !detachedLegacyNodes.has(child.id)
        })
      },
      // Read-only legacy export preset collection used by Sketch commands.
      // Reuse the same safe snapshot projection as the modern JS API.
      exportOptions: function () {
        return { exportFormats: function () { return legacyList(wrapLayer(node).exportFormats || []) } }
      },
      sharedStyleID: function () { return host('readSketchSharedStyle', { id: node.id })?.id || null },
      stringValue: function () { return node.type === 'TEXT' ? node.characters : '' },
      ...(node.type === 'TEXT' ? { adjustFrameToFit: function () { host('sketchAdjustTextFrameToFit', { id: node.id }); return obj } } : {}),
      isEditingText: function () { return node.type === 'TEXT' && host('sketchActiveTextRange', { id: node.id }) !== null },
      editingDelegate: function () {
        if (node.type !== 'TEXT') throw new Error('invalid_value: editingDelegate requires a text layer')
        return { textView: function () { return { selectedRange: function () {
          const range = host('sketchActiveTextRange', { id: node.id })
          if (!range) throw new Error('invalid_value: text layer has no active edit range')
          return range
        } } } }
      },
      textBehaviour: function () { return host('sketchTextBehaviour', { id: node.id }) },
      setTextBehaviour: function (value) { host('sketchSetTextBehaviour', { id: node.id, value: value }) },
      ...(node.type === 'TEXT' ? {
        attributeForKey: function (key) { return __sketchAttributeForKey(node, key) },
        paragraphStyle: function () { return __makeSketchParagraphStyle(node) },
        setParagraphStyle: function (value) { __sketchApplyParagraphStyle(node, value); return obj },
        addAttribute_value: function (key, value) { __sketchAddAttributeValue(node, key, value) },
        addAttribute_value_forRange: function (name, value, range) { __sketchAddAttributeForRange(node, name, value, range) },
      } : {}),
      insertLayer_atIndex: function (child, index) {
        if (!child || child.__transient) return
        const target = child._figmaNode || child
        if (target && typeof node.insertChild === 'function') {
          detachedLegacyNodes.delete(target.id)
          const allChildren = Array.isArray(node.children) ? node.children : []
          const attachedOthers = allChildren.filter(function (item) {
            return item && item.id !== target.id && !detachedLegacyNodes.has(item.id)
          })
          const requested = Math.max(0, Math.min(attachedOthers.length, Math.trunc(Number(index || 0))))
          let slot
          if (requested >= attachedOthers.length) {
            slot = allChildren.length
          } else {
            const anchorId = attachedOthers[requested].id
            slot = allChildren.findIndex(function (item) { return item && item.id === anchorId })
            if (slot < 0) slot = allChildren.length
          }
          node.insertChild(slot, target)
        }
      },
      insertLayers_beforeLayer: function (layers, beforeLayer) {
        const list = __sketchToArray(layers)
        for (let i = 0; i < list.length; i++) moveOrInsertLayerBefore(node, list[i], beforeLayer)
      },
      insertLayers_afterLayer: function (layers, afterLayer) {
        const list = __sketchToArray(layers)
        if (!list.length) return
        const entries = syncVirtualChildren(node)
        const afterIdx = findVirtualEntryIndex(entries, afterLayer)
        if (afterIdx < 0) {
          throw new Error('invalid_value: afterLayer is not a child of target parent')
        }
        const movingIds = new Set(list.map(function (item) {
          if (!item) return ''
          if (item.__transient) return 't:' + item.__transientId
          const raw = item._figmaNode || item
          return raw && raw.id ? 'n:' + raw.id : ''
        }))
        let anchor = null
        for (let i = afterIdx + 1; i < entries.length; i++) {
          const entry = entries[i]
          const key = entry.transient ? 't:' + entry.id : 'n:' + entry.id
          if (!movingIds.has(key)) {
            anchor = entry.transient ? entry.layer : legacyLayer(figma.getNodeById(entry.id))
            break
          }
        }
        for (let i = 0; i < list.length; i++) moveOrInsertLayerBefore(node, list[i], anchor)
      },
      insertLayer_beforeLayer: function (child, beforeLayer) {
        moveOrInsertLayerBefore(node, child, beforeLayer)
      },
      moveToLayer_beforeLayer: function (parent, beforeLayer) {
        const parentNode = parent && parent._figmaNode ? parent._figmaNode : parent
        moveOrInsertLayerBefore(parentNode, obj, beforeLayer)
      },
      addLayer: function (child) {
        if (!child || child.__transient) return
        if (child.__pathLayer) { __sketchMaterializePathLayer(child, node); return }
        const target = child._figmaNode || child
        if (target && typeof node.appendChild === 'function') {
          detachedLegacyNodes.delete(target.id)
          node.appendChild(target)
        }
      },
      addLayers: function (children) {
        const list = __sketchToArray(children)
        for (let i = 0; i < list.length; i++) obj.addLayer(list[i])
      },
      removeFromParent: function () {
        if (!node || node.type === 'PAGE' || node.type === 'DOCUMENT' || node.removed) return
        detachedLegacyNodes.set(node.id, node)
      },
      remove: function () {
        detachedLegacyNodes.delete(node.id)
        node.remove()
      },
      layerDidEndResize: function () {
        if (node.type !== 'PAGE' && node.type !== 'SECTION' && sketchTypeOf(node) === 'Group') {
          try { host('fitSketchGroup', { id: node.id }) } catch (_e) {}
        }
      },
      fixGeometryWithOptions: function () {
        if (node.type !== 'PAGE' && node.type !== 'SECTION' && sketchTypeOf(node) === 'Group') {
          try { host('fitSketchGroup', { id: node.id }) } catch (_e) {}
        }
      },
      select_byExpandingSelection: function (select, expand) { selectLegacyNode(node, Boolean(select), Boolean(expand)) },
      select_byExtendingSelection_: function (select, extend) { selectLegacyNode(node, Boolean(select), Boolean(extend)) },
      indexOfLayer_: function (child) {
        __touchApi()
        const id = child && child._figmaNode ? child._figmaNode.id : child && child.id
        const index = typeof id === 'string' && id ? obj.layers().findIndex(function (item) { return (typeof item.id === 'function' ? item.id() : item.id) === id }) : -1
        if (index < 0) throw new Error('invalid_value: indexOfLayer_ target is not a child of this layer')
        return index
      },
      select_byExtendingSelection: function (select, extend) { selectLegacyNode(node, Boolean(select), Boolean(extend)) },
      hasBackgroundColor: function () {
        const fills = Array.isArray(node.fills) ? node.fills : []
        return fills.some(function (f) { return f && f.visible !== false && f.type === 'SOLID' }) ? 1 : 0
      },
    }
    Object.defineProperty(obj, 'name', {
      configurable: true,
      get: function () { return function () { return node.name } },
      set: function (value) { node.name = String(value) },
    })
    Object.defineProperty(obj, 'style', {
      configurable: true,
      get: function () { return function () { return makeLegacyStyle(node) } },
      set: function (value) { if (value && typeof value === 'object') applyStyleObject(node, value) },
    })
    Object.defineProperty(obj, 'textColor', {
      configurable: true,
      get: function () {
        return function () {
          const fills = Array.isArray(node.fills) ? node.fills : []
          const first = fills[0]
          const c = first && first.color ? first.color : { r: 0, g: 0, b: 0 }
          const a = first && typeof first.opacity === 'number' ? first.opacity : 1
          return __makeMSColor(c.r, c.g, c.b, a)
        }
      },
      set: function (val) {
        if (!val || node.type !== 'TEXT') return
        const rgba = colorFromMsColor(val)
        node.fills = [{ type: 'SOLID', visible: true, opacity: rgba.a, color: { r: rgba.r, g: rgba.g, b: rgba.b } }]
      },
    })
    Object.defineProperty(obj, 'backgroundColor', {
      configurable: true,
      get: function () {
        return function () {
          const fills = Array.isArray(node.fills) ? node.fills : []
          const first = fills.find(function (f) { return f && f.type === 'SOLID' }) || fills[0]
          const c = first && first.color ? first.color : { r: 1, g: 1, b: 1 }
          const a = first && typeof first.opacity === 'number' ? first.opacity : 1
          return __makeMSColor(c.r, c.g, c.b, a)
        }
      },
      set: function (val) {
        if (!val) return
        const rgba = colorFromMsColor(val)
        node.fills = [{ type: 'SOLID', visible: true, opacity: rgba.a, color: { r: rgba.r, g: rgba.g, b: rgba.b } }]
      },
    })
    if (node.type === 'PAGE') {
      obj.deselectAllLayers = function () {
        if (figma.currentPage.id === node.id) figma.currentPage.selection = []
      }
      obj.removeLayer = function (layer) { __touchApi(); const target = layer && layer._figmaNode; if (!target || target.removed || !(node.children || []).some(function (child) { return child.id === target.id })) throw new Error('invalid_value: Sketch Page.removeLayer requires a live child layer'); detachedLegacyNodes.set(target.id, target); return layer }
      obj.exportableLayers = function () {
        const ids = host('readSketchExportableLayers', { id: node.id })
        return legacyList(ids.map(function (id) { return figma.getNodeById(id) }).filter(Boolean).map(legacyLayer))
      }
      obj.selectedLayers = function () {
        const readSelection = function () {
          return figma.currentPage.id === node.id ? legacySelection() : legacyList([])
        }
        // Modern Sketch returns a directly enumerable selection; retain the
        // older selectedLayers().layers() accessor for legacy commands.
        const selection = readSelection()
        Object.defineProperty(selection, 'layers', { value: readSelection })
        return selection
      }
    }
    __installSketchRulerSurface(obj, node, __touchApi, figma, legacyLayer, __cocoaBridge.makeRectValue)
    __legacyCompat.installLayer(obj, node)
    legacyLayerCache.set(node.id, obj)
    return __augmentSketchNativeLayer(obj, node, false)
  }

  globalThis.MSShapeGroup = __makeClassToken('MSShapeGroup', {
    layerWithPath: function (path) { __touchApi(); return __sketchShapeGroupWithPath(path) },
    shapeWithRect: function (rect) {
      __touchApi()
      const r = figma.createRectangle()
      r.name = 'Shape'
      if (rect) {
        const x = typeof rect.x === 'function' ? rect.x() : Number(rect.x || 0)
        const y = typeof rect.y === 'function' ? rect.y() : Number(rect.y || 0)
        const w = typeof rect.width === 'function' ? rect.width() : Number(rect.width || 100)
        const h = typeof rect.height === 'function' ? rect.height() : Number(rect.height || 100)
        r.x = Number.isFinite(x) ? x : 0
        r.y = Number.isFinite(y) ? y : 0
        r.resize(Math.max(0.01, Number.isFinite(w) ? w : 100), Math.max(0.01, Number.isFinite(h) ? h : 100))
      }
      return legacyLayer(r)
    },
  })
  globalThis.MSLayerGroup = __makeClassToken('MSLayerGroup', {
    new: function () {
      __touchApi()
      const g = Group({ name: 'Group' })
      return legacyLayer(g._figmaNode)
    },
  })
  globalThis.MSLayer = __makeClassToken('MSLayer', {
    alloc: function () { return { init: makeTransientLegacyLayer } },
    layerWithPath: function (path) { __touchApi(); return __sketchLayerWithPath(path) },
  })
  globalThis.MSSymbolCreator = Object.freeze({
    createSymbolFromLayers_withName_onSymbolsPage: function (rawLayers, rawName, sendToSymbolsPage) {
      __touchApi()
      const items = __sketchToArray(rawLayers)
      if (!items.length) throw new Error('invalid_value: MSSymbolCreator requires at least one layer')
      const layerIds = items.map(function (item) {
        const raw = item && item._figmaNode ? item._figmaNode : item
        if (!raw || typeof raw.id !== 'string' || !raw.id || raw.removed) {
          throw new Error('invalid_value: MSSymbolCreator requires live attached layers')
        }
        return raw.id
      })
      const created = host('sketchCreateSymbolFromLayers', {
        layerIds: layerIds,
        name: rawName == null ? '' : String(rawName),
        sendToSymbolsPage: Boolean(sendToSymbolsPage),
      })
      return legacyLayer(wrap(created.instanceId))
    },
  })

  function legacySelection() { __touchApi(); return legacyList((figma.currentPage.selection || []).map(legacyLayer)) }

  function makeCanvasView() {
    return {
      get zoomValue() { __touchApi(); return figma.viewport.zoom },
      set zoomValue(value) { __touchApi(); host('sketchCanvasZoom', { zoom: value }) },
      setZoomValue: function (value) { __touchApi(); host('sketchCanvasZoom', { zoom: value }) },
    }
  }

  function makeActionsController() {
    __touchApi()
    return {
      actionForID: function (actionId) {
        const id = String(actionId == null ? '' : actionId)
        if (id === 'MSMaskWithShapeAction') {
          const perform = function () {
            const selectedIds = (figma.currentPage.selection || []).map(function (n) { return n.id })
            if (!selectedIds.length) throw new Error('invalid_selection: Select at least one layer to mask')
            host('sketchMaskWithShapeAction', { ids: selectedIds })
          }
          return Object.freeze({ performAction: perform, doPerformAction: perform })
        }
        if (id === 'MSZoomToFitAction') {
          const perform = function () {
            const targets = figma.currentPage.children || []
            if (targets.length) figma.viewport.scrollAndZoomIntoView(targets)
          }
          return Object.freeze({ performAction: perform, doPerformAction: perform })
        }
        throw new Error('unsupported_api: Sketch legacy action "' + id + '" is not supported in Futureox Design')
      },
    }
  }

  function makeDocumentData() {
    __touchApi()
    return {
      __sketchLegacyDocumentData: true,
      objectID: function () { return figma.root.id || 'local-document' },
      layerTextStyles: function () { return __legacyCompat.layerTextStyles() },
      foreignTextStyles: function () { host('readSketchLegacyTextStyles', {}); return legacyList([]) },
      selectedOverrides: function () { return legacyList(host('readSketchSelectedOverrides', {})) },
      layerWithID: function (id) {
        const found = figma.getNodeById(String(id))
        return found ? wrapLayer(found) : undefined
      },
    }
  }

  function makeDocument() {
    return __sketch2026InstallDocument({
      _figmaNode: figma.root,
      get id() { return figma.root.id || 'local-document' },
      get type() { return 'Document' },
      hash: function () { return figma.root.id || 'local-document' },
      showMessage: function (message) { __touchApi(); figma.notify(String(message == null ? '' : message)); return true },
      reloadInspector: function () {},
      canvasView: makeCanvasView,
      actionsController: makeActionsController,
      currentPage: function () { __touchApi(); return legacyLayer(figma.currentPage) },
      get sketchObject() {
        return {
          reloadInspector: function () {},
          canvasView: makeCanvasView,
          pages: function () { __touchApi(); return legacyList((figma.root.children || []).map(legacyLayer)) },
          documentData: makeDocumentData,
          undoManager: __sketchDocumentUndoManager,
          actionsController: makeActionsController,
        }
      },
      get pages() { __touchApi(); return (figma.root.children || []).map(wrapPage) },
      get selectedPage() { __touchApi(); return wrapPage(figma.currentPage) },
      set selectedPage(p) { __touchApi(); if (p && p._figmaNode) figma.currentPage = p._figmaNode },
      get selectedLayers() { __touchApi(); return makeSelection(figma.currentPage) },
      set selectedLayers(value) { __touchApi(); makeSelection(figma.currentPage).layers = Array.isArray(value) ? value : value && value.layers },
      askForUserInput_initialValue: function () { __touchApi(); throw new Error('unsupported_api: Document.askForUserInput_initialValue is a synchronous CocoaScript prompt; use sketch/ui UI.getInputFromUser in this host') },
      askForUserInput: function () { __touchApi(); throw new Error('unsupported_api: Document.askForUserInput is a synchronous CocoaScript prompt; use sketch/ui UI.getInputFromUser in this host') },
      centerOnLayer: function (layer) { __touchApi(); const node = selectionLayerNodes.get(layer); if (!node || node.removed) return; const box = node.absoluteBoundingBox; if (box) figma.viewport.center = { x: box.x + box.width / 2, y: box.y + box.height / 2 } },
      getLayerWithID: function (id) { __touchApi(); const found = figma.getNodeById(String(id)); return found ? wrapLayer(found) : undefined },
      documentData: makeDocumentData,
      getLayersNamed: function (name) {
        __touchApi()
        const targetName = String(name)
        const out = []
        const pages = figma.root.children || []
        for (let i = 0; i < pages.length; i++) {
          const matches = pages[i].findAll(function (n) { return n.name === targetName })
          for (let j = 0; j < matches.length; j++) out.push(wrapLayer(matches[j]))
        }
        return out
      },
      getSymbols: function () {
        __touchApi()
        const out = []
        const pages = figma.root.children || []
        for (let i = 0; i < pages.length; i++) {
          const comps = pages[i].findAllWithCriteria({ types: ['COMPONENT'] })
          for (let j = 0; j < comps.length; j++) out.push(wrapLayer(comps[j]))
        }
        return out
      },
      get sharedLayerStyles() { __touchApi(); return makeSketchSharedStyles(host('readSketchSharedStyles', {}).layerStyles) },
      get sharedTextStyles() { __touchApi(); return makeSketchSharedStyles(host('readSketchSharedStyles', {}).textStyles) },
      get swatches() { __touchApi(); return makeSketchSwatches() },
      set swatches(value) { __touchApi(); throw new Error('unsupported_api: Sketch document.swatches array assignment is not supported in this local host') },
    })
  }

  // Command context.document represents Sketch's legacy MSDocument where pages()
  // is a callable NSArray getter, while modern Document.pages remains a plain Array.
  function makeContextDocument() {
    const doc = makeDocument()
    Object.defineProperty(doc, 'pages', {
      configurable: true,
      enumerable: true,
      value: function () {
        __touchApi()
        return legacyList((figma.root.children || []).map(legacyLayer))
      },
    })
    return doc
  }

  function attachCommon(node, opts) {
    if (!opts || typeof opts !== 'object') return wrapLayer(node)
    if (opts.parent) {
      const p = unwrapParent(opts.parent)
      if (p && typeof p.appendChild === 'function') p.appendChild(node)
    }
    if (typeof opts.name === 'string') node.name = opts.name
    if (opts.frame) applyFrame(node, opts.frame)
    if (typeof opts.hidden === 'boolean') node.visible = !opts.hidden
    if (opts.style) applyStyleObject(node, opts.style)
    if (opts.masksSiblings !== undefined || opts.maskMode !== undefined || opts.breaksMaskChain !== undefined) {
      const maskPayload = { id: node.id }
      if (opts.masksSiblings !== undefined) maskPayload.masksSiblings = opts.masksSiblings
      if (opts.maskMode !== undefined) maskPayload.maskMode = opts.maskMode
      if (opts.breaksMaskChain !== undefined) maskPayload.breaksMaskChain = opts.breaksMaskChain
      host('writeSketchMask', maskPayload)
    }
    if (Array.isArray(opts.layers)) {
      for (let i = 0; i < opts.layers.length; i++) {
        const child = opts.layers[i]
        if (child && child._figmaNode && typeof node.appendChild === 'function') {
          node.appendChild(child._figmaNode)
        }
      }
    }
    if (typeof opts.locked === 'boolean') node.locked = opts.locked
    if (opts.selected) {
      const cur = (figma.currentPage.selection || []).slice()
      cur.push(node)
      figma.currentPage.selection = cur
    }
    return wrapLayer(node)
  }

  function Page(opts) { __touchApi(); const p = figma.createPage()
    if (opts && typeof opts.name === 'string') p.name = opts.name
    if (opts && opts.selected) figma.currentPage = p
    return wrapPage(p)
  }

  // Sketch's lookup respects the document convention and never inserts a page.
  Page.getSymbolsPage = function (document) {
    const pages = document && document.pages
    return Array.isArray(pages)
      ? pages.find(page => coordinatePageNodes.has(page) && page.name === 'Symbols')
      : undefined
  }

  function Artboard(opts) { __touchApi(); const f = figma.createFrame()
    sketchArtboardIds[f.id] = true
    f.name = opts && opts.name ? String(opts.name) : 'Artboard'
    if (opts && opts.background && opts.background.color) {
      f.fills = opts.background.enabled === false ? [] : [sketchFillToFigma(opts.background.color)]
    }
    return attachCommon(f, opts)
  }

  function Group(opts) { __touchApi()
    // Admit image descriptors before staging the group so an unsupported
    // bundled image cannot leave a blank group in the document.
    const descriptors = Array.isArray(opts && opts.layers) ? opts.layers.map(function (child) {
      if (!child || child._figmaNode || child.type !== 'Image') return null
      return requiredImageHash(child.image)
    }) : []
    const f = figma.getNodeById(host('createSketchOrdinaryGroup', {}).id)
    f.name = opts && opts.name ? String(opts.name) : 'Group'
    f.fills = []
    f.clipsContent = false
    if (!descriptors.some(Boolean)) return attachCommon(f, opts)
    const group = attachCommon(f, opts && { ...opts, layers: undefined })
    if (Array.isArray(opts && opts.layers)) {
      for (let i = 0; i < opts.layers.length; i++) {
        const child = opts.layers[i]
        if (child && child._figmaNode) f.appendChild(child._figmaNode)
        else if (descriptors[i]) makeSketchImage(Object.assign({}, child, { parent: group }), descriptors[i])
      }
    }
    return group
  }

  Group.Frame = function Frame(opts) { __touchApi(); const frame = figma.createFrame()
    frame.name = 'Frame'
    frame.fills = []
    frame.clipsContent = !!(opts && opts.clipsContents === true)
    return attachCommon(frame, opts)
  }

  // Unlike createFrame, constructing a Section must not write to the page.
  Group.Section = function Section(opts) {
    let live = null
    let name = opts && typeof opts.name === 'string' ? opts.name : 'Section'
    const children = opts && Array.isArray(opts.layers) ? opts.layers.slice() : []
    const result = {
      get _figmaNode() { return live && live._figmaNode },
      get id() { return live ? live.id : null },
      get type() { return 'Group' },
      get isSection() { return true },
      get name() { return live ? live.name : name },
      set name(value) { if (live) live.name = value; else name = String(value) },
      get layers() { return live ? live.layers : children.slice() },
      get parent() { return live ? live.parent : null },
      set parent(value) {
        if (live) throw new Error('unsupported_api: moving an attached Section is not supported')
        const parent = value && value._figmaNode
        if (!parent || (parent.type !== 'PAGE' && parent.type !== 'SECTION')) {
          throw new Error('invalid_value: Section parent must be an attached Page or Section')
        }
        const layerIds = children.map(function (layer) {
          if (!layer || !layer._figmaNode || !layer.id) throw new Error('invalid_value: Section layers must be attached layers')
          return layer.id
        })
        const created = host('sketchSectionAttach', { parentId: parent.id, name: name, layerIds: layerIds })
        live = wrapLayer(figma.getNodeById(created.id))
      },
    }
    if (opts && opts.parent != null) result.parent = opts.parent
    return result
  }
  Group.VariantSet = function VariantSet(opts) { __touchApi(); return __sketch2026VariantSetConstructor(opts) }

  function ShapePath(opts) { __touchApi(); const st = opts && opts.shapeType ? String(opts.shapeType) : 'Rectangle'
    let n
    if (st === 'Oval') n = figma.createEllipse()
    else if (st === 'Triangle' || st === 'Polygon') {
      n = figma.createPolygon()
      if (opts && typeof opts.pointCount === 'number') n.pointCount = opts.pointCount; else if (st === 'Polygon') n.pointCount = 5
    } else if (st === 'Star') {
      n = figma.createStar()
      if (opts && typeof opts.pointCount === 'number') n.pointCount = opts.pointCount
    } else {
      n = figma.createRectangle()
    }
    if (!opts || !opts.style || !opts.style.fills) {
      n.fills = [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.85, g: 0.85, b: 0.85 } }]
    }
    return attachCommon(n, opts)
  }
  ShapePath.ShapeType = {
    Rectangle: 'Rectangle',
    Oval: 'Oval',
    Triangle: 'Triangle',
    Polygon: 'Polygon',
    Star: 'Star',
    Custom: 'Custom',
  }

  function Shape(opts) { return ShapePath(opts) }

  function Text(opts) { __touchApi(); const t = figma.createText()
    t.characters = opts && opts.text !== undefined ? String(opts.text) : 'Type something'
    if (opts && opts.alignment) {
      const map = { left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFIED' }
      const key = String(opts.alignment).toLowerCase()
      const m = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined
      if (m) t.textAlignHorizontal = m
    }
    if (opts && opts.fixedWidth === false) {
      t.textAutoResize = 'WIDTH_AND_HEIGHT'
    }
    return attachCommon(t, opts)
  }
  Text.LineSpacing = { variable: 'variable', constantBaseline: 'constantBaseline' }
  Text.Alignment = { left: 'left', center: 'center', right: 'right', justify: 'justify' }

  function Slice(opts) { __touchApi(); const s = figma.createSlice()
    s.name = opts && opts.name ? String(opts.name) : 'Slice'
    return attachCommon(s, opts)
  }

  function requiredImageHash(input) {
    const hash = resolveSketchImageHash(input)
    if (!hash)
      throw new Error('unsupported_pattern_fill: Sketch Image layer requires image bytes, base64, dataUrl, or imageHash')
    return hash
  }

  function Image(opts) { __touchApi(); return makeSketchImage(opts, requiredImageHash(opts && opts.image)) }

  function makeSketchImage(opts, hash) {
    const r = figma.createRectangle()
    r.name = opts && opts.name ? String(opts.name) : 'Image'
    r.fills = [{ type: 'IMAGE', visible: true, opacity: 1, scaleMode: 'FILL', imageHash: hash }]
    const layer = attachCommon(r, opts)
    host('sketchNativeGeometry', { action: 'markBitmap', id: r.id })
    return layer
  }

  function SymbolMaster(opts) { __touchApi(); const c = figma.createComponent()
    c.name = opts && opts.name ? String(opts.name) : 'Symbol'
    return attachCommon(c, opts)
  }

  SymbolMaster.fromArtboard = function (artboard) {
    __touchApi()
    const source = artboard && artboard._figmaNode ? artboard._figmaNode : artboard
    if (!source || source.removed || detachedLegacyNodes.has(source.id) ||
        source.type !== 'FRAME' || sketchTypeOf(source) !== 'Artboard' ||
        typeof source.clone !== 'function' || !Array.isArray(source.children)) {
      throw new Error('invalid_value: SymbolMaster.fromArtboard requires an Artboard')
    }
    let ownerPage = null
    for (let cur = source.parent; cur && cur.type !== 'DOCUMENT'; cur = cur.parent) {
      if (cur.type === 'PAGE') { ownerPage = cur; break }
    }
    const prevPage = figma.currentPage
    let switched = false
    if (ownerPage && prevPage && ownerPage.id !== prevPage.id) {
      figma.currentPage = ownerPage
      switched = true
    }
    let master
    try {
      master = figma.createComponentFromNode(source)
    } finally {
      if (switched) figma.currentPage = prevPage
    }
    delete sketchArtboardIds[source.id]
    return wrapLayer(master)
  }

  function SymbolInstance(opts) { __touchApi(); const master = opts && (opts.master || (opts.symbolId ? figma.getNodeById(opts.symbolId) : null))
    const rawMaster = master && master._figmaNode ? master._figmaNode : master
    if (!rawMaster || typeof rawMaster.createInstance !== 'function') {
      throw new Error('SymbolInstance requires a master SymbolMaster')
    }
    const inst = rawMaster.createInstance()
    return attachCommon(inst, opts)
  }

  const Style = {
    FillType: { Color: 'Color', Gradient: 'Gradient', Pattern: 'Pattern' },
    GradientType: { Linear: 'Linear', Radial: 'Radial', Angular: 'Angular' },
    PatternFillType: { Fill: 'Fill', Fit: 'Fit', Stretch: 'Stretch', Tile: 'Tile' },
    BlendingMode: SKETCH_BLENDING_MODE_ENUM,
    CornerStyle: Object.freeze({ Auto: 'Auto', Rounded: 'Rounded', Smooth: 'Smooth', Angled: 'Angled', InsideSquare: 'InsideSquare', InsideArc: 'InsideArc' }),
  }

  const ScaleOrigin = {
    TopLeft: 'TopLeft',
    TopRight: 'TopRight',
    BottomLeft: 'BottomLeft',
    BottomRight: 'BottomRight',
    Top: 'Top',
    Left: 'Left',
    Right: 'Right',
    Bottom: 'Bottom',
    Center: 'Center',
  }

  const UI = {
    // Legacy synchronous prompt through the bounded replay bridge in sketch-sync-prompt-compat (#5787).
    getStringFromUser: function (msg, initialValue) { __touchApi(); return __sketchGetStringFromUserBridge(isPromptSuspendError, msg, initialValue) },
    INPUT_TYPE: { string: 'string', selection: 'selection' },
    getTheme: function () { __touchApi(); return host('sketchTheme', {}) === 'dark' ? 'dark' : 'light' },
    message: function (msg) { __touchApi(); figma.notify(String(msg ?? '')) },
    alert: function (title, msg) {
      __touchApi()
      const text = msg !== undefined ? String(title) + ': ' + String(msg) : String(title)
      figma.notify(text)
    },
    getSelectionFromUser: function (msg, opts, cb) {
      __touchApi()
      const callback = typeof opts === 'function' ? opts : cb
      const raw = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}
      const options = Object.assign({}, raw, { type: raw.type || 'selection' })
      return UI.getInputFromUser(msg, options, callback)
    },
    getInputFromUser: function (msg, opts, cb) {
      __touchApi()
      usedPrompt = true
      const callback = typeof opts === 'function' ? opts : cb
      const options = opts && typeof opts === 'object' ? opts : {}
      const message = String(msg ?? '')
      let syncResult = null
      try {
        syncResult = host('promptInputSync', { message: message, options: options })
      } catch (error) {
        if (isPromptSuspendError(error)) throw error
        if (typeof callback === 'function') { callback(error, undefined); return undefined }
        throw error
      }
      if (syncResult && syncResult.resolved) {
        const outcome = syncResult.outcome
        if (outcome && outcome.ok) {
          if (typeof callback === 'function') {
            callback(null, outcome.value)
            return undefined
          }
          return Promise.resolve(outcome.value)
        }
        const err = new Error(((outcome && outcome.code) || 'user_cancelled') + ': ' + ((outcome && outcome.message) || 'User cancelled input prompt'))
        if (typeof callback === 'function') {
          callback(err, undefined)
          return undefined
        }
        return Promise.reject(err)
      }
      if (typeof globalThis.__sketchPromptInput !== 'function') {
        const err = new Error('ui_input_unavailable: Interactive UI.getInputFromUser prompt is not available in this host')
        if (typeof callback === 'function') { callback(err, undefined); return undefined }
        throw err
      }
      pendingPrompts += 1
      return globalThis.__sketchPromptInput(message, options).then(function (value) {
        pendingPrompts = Math.max(0, pendingPrompts - 1)
        if (typeof callback === 'function') {
          try { callback(null, value) }
          catch (error) {
            if (isPluginClosedError(error)) { flushAndMaybeClose(); return value }
            flushAndMaybeClose(error)
            throw error
          }
        }
        flushAndMaybeClose()
        return value
      }, function (err) {
        pendingPrompts = Math.max(0, pendingPrompts - 1)
        if (typeof callback === 'function') {
          try { callback(err, undefined) }
          catch (error) {
            if (isPluginClosedError(error)) { flushAndMaybeClose(); return undefined }
            flushAndMaybeClose(error)
            throw error
          }
          flushAndMaybeClose()
          return undefined
        }
        flushAndMaybeClose()
        throw err
      })
    },
  }

  const Settings = {
    version: { sketch: '101.0', api: '1.0.0' },
    setLayerSettingForKey: function (layer, key, value) { __touchApi(); const raw = layer && layer._figmaNode ? layer._figmaNode : layer; if (raw && typeof raw.setPluginData === 'function') raw.setPluginData('sketch:' + String(key), value === undefined ? '' : JSON.stringify(value)) },
    layerSettingForKey: function (layer, key) { __touchApi(); const raw = layer && layer._figmaNode ? layer._figmaNode : layer; if (!raw || typeof raw.getPluginData !== 'function') return undefined; const stored = raw.getPluginData('sketch:' + String(key)); if (!stored) return undefined; try { return JSON.parse(stored) } catch (_e) { return stored } },
    setDocumentSettingForKey: function (_doc, key, value) { __touchApi(); figma.root.setPluginData('sketchDoc:' + String(key), value === undefined ? '' : JSON.stringify(value)) },
    documentSettingForKey: function (_doc, key) { __touchApi(); const stored = figma.root.getPluginData('sketchDoc:' + String(key)); if (!stored) return undefined; try { return JSON.parse(stored) } catch (_e) { return stored } },
    setSettingForKey: function (key, value) { __touchApi(); const k = String(key); if (value === undefined) { delete appSettings[k]; if (figma.clientStorage && typeof figma.clientStorage.deleteAsync === 'function') pendingSettingWrites.push(figma.clientStorage.deleteAsync(SETTING_PREFIX + k)) } else { appSettings[k] = value; if (figma.clientStorage && typeof figma.clientStorage.setAsync === 'function') pendingSettingWrites.push(figma.clientStorage.setAsync(SETTING_PREFIX + k, value)) } },
    settingForKey: function (key) { __touchApi(); return appSettings[String(key)] },
    setSessionVariable: function (key, value) { __touchApi(); const k = String(key); if (value === undefined) host('sketchSessionVariableDelete', { key: k }); else host('sketchSessionVariableSet', { key: k, value: value }) },
    sessionVariable: function (key) { __touchApi(); const stored = host('sketchSessionVariableGet', { key: String(key) }); return stored && stored.found ? stored.value : undefined },
    getSessionVariable: function (key) { __touchApi(); const stored = host('sketchSessionVariableGet', { key: String(key) }); return stored && stored.found ? stored.value : undefined },
  }

  let keepAliveCount = 0
  const Async = {
    createFiber: function () {
      keepAliveCount += 1
      let cleaned = false
      const cleanupCallbacks = []
      return {
        cleanup: function () {
          if (cleaned) return
          cleaned = true
          keepAliveCount = Math.max(0, keepAliveCount - 1)
          const callbacks = cleanupCallbacks.splice(0)
          let firstError = null
          for (let i = 0; i < callbacks.length; i++) {
            try { callbacks[i]() } catch (error) { if (!firstError) firstError = error }
          }
          flushAndMaybeClose()
          if (firstError) throw firstError
        },
        onCleanup: function (fn) {
          if (typeof fn === 'function' && !cleaned) cleanupCallbacks.push(fn)
        },
      }
    },
    hasActiveFibers: function () { return hasPendingWork() },
  }

${SKETCH_FIND_SOURCE}
  function findLayers(query, container) {
    __touchApi()
    const q = String(query || '').trim()
    const root = container && container._figmaNode ? container._figmaNode : figma.currentPage
    const pages = root.type === 'DOCUMENT' ? (figma.root.children || []) : [root]
    const parsed = sketchFindParseSelector(q)
    if (!parsed) return []
    const out = []
    for (let i = 0; i < pages.length; i++) {
      const matches = pages[i].findAll(function (node) {
        return sketchFindNodeMatches(node, parsed)
      })
      for (let j = 0; j < matches.length; j++) out.push(wrapLayer(matches[j]))
    }
    return out
  }

  function exportLayers(layers, opts) {
    __touchApi()
    const options = opts == null ? {} : opts
    if (typeof options !== 'object' || Array.isArray(options)) throw new Error('invalid_value: sketch.export options must be an object')
    if (options.output !== false) throw new Error('unsupported_api: sketch.export requires output: false; direct file export is unavailable in this isolated host, use the document Export panel or output: false for in-memory bytes')
    const list = Array.isArray(layers) ? layers : [layers]
    function single(value, fallback, field) {
      if (value === undefined) return fallback
      const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value]
      if (entries.length === 0) return fallback
      if (entries.length !== 1) throw new Error('unsupported_api: sketch.export only supports a single ' + field + ' in memory')
      return entries[0]
    }
    let selectedFormat, size
    const presets = options.exportFormats
    if (presets !== undefined && !Array.isArray(presets)) throw new Error('invalid_value: exportFormats must be an array')
    if (presets && presets.length) {
      const preset = single(presets, null, 'export preset')
      if (!preset || typeof preset !== 'object' || Array.isArray(preset)) throw new Error('invalid_value: expected a Sketch export preset')
      selectedFormat = preset.fileFormat === undefined ? 'png' : preset.fileFormat
      size = preset.size === undefined ? 1 : preset.size
    } else {
      selectedFormat = single(options.formats, 'png', 'format')
      size = single(options.scales, 1, 'size')
    }
    if (typeof selectedFormat !== 'string') throw new Error('invalid_value: sketch.export format must be a string')
    let format = selectedFormat.trim().toUpperCase()
    if (format === 'JPEG') format = 'JPG'
    if (format !== 'PNG' && format !== 'JPG' && format !== 'PDF' && format !== 'SVG' && format !== 'TIFF') {
      throw new Error('unsupported_api: sketch.export supports PNG, JPG, PDF, SVG and bounded TIFF in memory')
    }
    const match = typeof size === 'string' ? /^(\d+(?:\.\d*)?|\.\d+)([xwh]?)$/i.exec(size.trim()) : null
    const value = match ? Number(match[1]) : typeof size === 'number' ? size : NaN
    if (!Number.isFinite(value) || value <= 0) throw new Error('invalid_value: sketch.export needs a positive finite size')
    const unit = match ? match[2].toLowerCase() : ''
    const settings = { format: format, constraint: { type: unit === 'w' ? 'WIDTH' : unit === 'h' ? 'HEIGHT' : 'SCALE', value: value } }
    const objects = list.map(function (item) {
      const raw = item && item._figmaNode ? item._figmaNode : item
      if (!raw || typeof raw.exportAsync !== 'function') throw new Error('invalid_value: sketch.export requires layer objects')
      return raw
    })
    if (format === 'TIFF') {
      const bytes = objects.map(function (raw) {
        const scale = settings.constraint.type === 'WIDTH' ? value / raw.width : settings.constraint.type === 'HEIGHT' ? value / raw.height : value
        return Buffer.from(host('sketchSmallTiff', { id: raw.id, scale: scale }), 'base64')
      })
      return Array.isArray(layers) ? bytes : bytes[0]
    }
    // Sketch's sketch.export() is synchronous when output:false, and plugins
    // such as color-blindless read the Buffer immediately (#6077). Serve
    // simple resource-free layers from the bounded local CPU raster; fall back
    // to the deferred worker for complex artwork so #5365's fail-closed
    // synchronous read guard still protects the truly asynchronous path.
    if (format === 'PNG') {
      try {
        const bytes = objects.map(function (raw) {
          const scale = settings.constraint.type === 'WIDTH' ? value / raw.width : settings.constraint.type === 'HEIGHT' ? value / raw.height : value
          return Buffer.from(host('sketchSmallPng', { id: raw.id, scale: scale }), 'base64')
        })
        return Array.isArray(layers) ? bytes : bytes[0]
      } catch (_error) { /* Not a simple local layer or exceeds the bounded sync raster. */ }
    }
    const results = objects.map(function (raw) { return deferredExport(raw.exportAsync(settings)) })
    return Array.isArray(layers) ? Promise.all(results) : results[0]
  }

  // Sketch hands back a Buffer synchronously for output: false, but PNG, JPG and PDF bytes only
  // exist once the product CPU worker has rendered them, after this call has returned (#5365).
  // The pending export therefore resolves to a real Sketch Buffer, and reading it as one
  // synchronously fails closed instead of embedding "[object Promise]" in a data URL.
  function deferredExport(pending) {
    const result = pending.then(function (bytes) {
      // Export bytes are already admitted by the host-owned transport cap; expose them as a
      // Buffer view without a second guest allocation or the shim's allocation limit.
      return bytes instanceof Uint8Array ? Object.setPrototypeOf(bytes, Buffer.prototype) : bytes
    })
    Object.defineProperty(result, 'toString', {
      configurable: true,
      writable: true,
      value: function () {
        throw new Error('unsupported_api: sketch.export does not return a Buffer synchronously in this host; await the returned value before calling Buffer methods')
      },
    })
    return result
  }


  const Layer = {
    MaskMode: Object.freeze({ Outline: 'outline', Alpha: 'alpha' }),
  }
  ShapePath.MaskMode = Layer.MaskMode
  Shape.MaskMode = Layer.MaskMode
  Group.MaskMode = Layer.MaskMode

  const Document = {
    getSelectedDocument: makeDocument,
    getDocuments: function () { return [makeDocument()] },
    fromNative: function (nativeObj) {
      if (!nativeObj || nativeObj.type === 'Document') return makeDocument()
      return dom.fromNative(nativeObj)
    },
  }

  const dom = {
    // Some released Sketch scripts access the same compatibility version via sketch/dom.
    version: { sketch: '101.0', api: '1.0.0' },
    Document: Document,
    Layer: Layer,
    Page: Page,
    Artboard: Artboard,
    Group: Group,
    Shape: Shape,
    ShapePath: ShapePath,
    Rectangle: Rectangle,
    Slice: Slice,
    Image: Image,
    Text: Text,
    SymbolMaster: SymbolMaster,
    SymbolInstance: SymbolInstance,
    Style: Style,
    Library: Library,
    Swatch: makeSketchSwatchConstructor(),
    ScaleOrigin: ScaleOrigin,
    find: findLayers,
    export: exportLayers,
    createLayerFromData: function (data, type) {
      __touchApi()
      if (String(type == null ? '' : type).trim().toLowerCase() !== 'svg') {
        throw new Error('unsupported_api: sketch.createLayerFromData only supports bundled SVG strings in this isolated host')
      }
      if (typeof data !== 'string' || !data.trim() || data.length > 1_000_000 || !/<svg[\s>]/i.test(data)) {
        throw new Error('invalid_value: sketch.createLayerFromData requires a bounded SVG string')
      }
      const imported = figma.createNodeFromSvg(data)
      return wrapLayer(figma.getNodeById(imported.id) || imported)
    },
    getSelectedDocument: makeDocument,
    // Sketch exposes these names through both sketch and sketch/dom. The
    // presence of a type name does not admit the corresponding native API.
    Types: Object.freeze(Object.fromEntries([
      'Group', 'Page', 'Artboard', 'Shape', 'Style', 'Blur', 'Border',
      'BorderOptions', 'BorderSides', 'Fill', 'Gradient', 'GradientStop',
      'Shadow', 'Image', 'Text', 'Document', 'Library', 'StackLayout',
      'SymbolMaster', 'SymbolInstance', 'Override', 'ImageData', 'Flow',
      'HotSpot', 'ImportableObject', 'SharedStyle', 'DataOverride',
      'ShapePath', 'Slice', 'ExportFormat', 'CurvePoint', 'ColorAsset',
      'GradientAsset', 'Swatch', 'VariantProperty',
    ].map(function (type) { return [type, type] }))),
    fromNative: function (nativeObj) {
      if (!nativeObj) return makeDocument()
      if (nativeObj.type === 'Document') return nativeObj
      if (nativeObj._figmaNode) return wrapLayer(nativeObj._figmaNode)
      if (nativeObj.id) return wrapLayer(figma.getNodeById(nativeObj.id) || nativeObj)
      return makeDocument()
    },
  }

  const DataSupplier = {
    registerDataSupplier: function () {},
    deregisterDataSuppliers: function () {},
  }

  const sketch = Object.assign({}, dom, {
    dom: dom,
    UI: UI,
    Settings: Settings,
    async: Async,
    DataSupplier: DataSupplier,
    find: findLayers,
    export: exportLayers,
    getLibraries: function (document) { return Library.getLibraries(document) },
    getStringFromUser: UI.getStringFromUser,
    version: dom.version,
  })
  // Legacy Sketch API 1.x property (context.api().selectedDocument), used by
  // released plugins such as Groupie (#4249). Defined as a getter so every read
  // sees the current active document facade.
  Object.defineProperty(sketch, 'selectedDocument', { enumerable: true, get: makeDocument })
  // CocoaScript context.api() historically returns nil when a modal is cancelled
  // (Paddy 1.0.7 checks it explicitly). Keep the separate Sketch JS UI default
  // semantics for require('sketch') / require('sketch/ui').
  const legacyContextApi = Object.create(Object.getPrototypeOf(sketch), Object.getOwnPropertyDescriptors(sketch))
  legacyContextApi.getStringFromUser = function (msg, initialValue) {
    __touchApi()
    return __sketchGetStringFromUserBridge(isPromptSuspendError, msg, initialValue, true)
  }


  const __cocoaTextOf = function (value) {
    if (value && typeof value === 'object' && typeof value.__sketchText === 'string') return value.__sketchText
    return String(value == null ? '' : value)
  }
  const __cocoaBridge = __installSketchCocoaBridge({
    host: host,
    textOf: __cocoaTextOf,
    toArray: __sketchToArray,
    makeClassToken: __makeClassToken,
    makeList: legacyList,
    getCurrentDocument: makeDocument,
    getLegacySelection: legacySelection,
    createFiber: Async.createFiber,
  })
  if (globalThis.coscript && typeof Object.defineProperty === 'function') {
    Object.defineProperty(globalThis.coscript, 'shouldKeepAround', {
      configurable: true,
      enumerable: true,
      get: function () { return __sketchShouldKeepAround },
      set: function (value) { __sketchCOScript.setShouldKeepAround(value) },
    })
    Object.defineProperty(globalThis.coscript, 'setShouldKeepAround', { configurable: true, enumerable: false, value: function (value) { __sketchCOScript.setShouldKeepAround(value === undefined ? true : Boolean(value)) } })
  }
  __installSketchCocoaDialog({
    host: host,
    textOf: __cocoaTextOf,
    toArray: __sketchToArray,
    makeClassToken: __makeClassToken,
    makeList: legacyList,
    notify: UI.message,
    isPromptSuspendError: isPromptSuspendError,
  })
  const __cocoaPanel = __installSketchCocoaPanel({
    host: host,
    textOf: __cocoaTextOf,
    makeClassToken: __makeClassToken,
    makeList: legacyList,
    meta: meta,
  })
  const __legacyCompat = __installSketchLegacyCommandCompat({
    host: host,
    textOf: __cocoaTextOf,
    makeClassToken: __makeClassToken,
    makeList: legacyList,
    meta: meta,
    figma: figma,
    legacyLayer: legacyLayer,
    makeNSString: __cocoaBridge.makeNSString,
  })

${SKETCH_MODEL_ARCHIVE_SHIM}${SKETCH_TEXT_BASELINE_SHIM}${SKETCH_PATH_SHIM}${SKETCH_NATIVE_GEOMETRY_SHIM}
  const palette = __createSketchPaletteApi(host, __touchApi)
  return {
    sketch: sketch,
    legacyContextApi: legacyContextApi,
    dom: dom,
    ui: UI,
    settings: Settings,
    async: Async,
    palette: palette,
    makeContextDocument: makeContextDocument,
    flushDetachedLegacyNodes: flushDetachedLegacyNodes,
    legacySelection: legacySelection,
    makeList: legacyList,
    makeNSString: __cocoaBridge.makeNSString,
    legacyCommandMethods: __legacyCompat.commandMethods,
    cocoaSendSelector: __sketchCocoaSend,
    resolveDynamicClass: function (name) { return __resolveSketchNativeClass(name) || __cocoaPanel.resolveDynamicClass(name) },
    hydrateSettings: hydrateSettings,
    waitUntilDone: function () {
      return new Promise(function (resolve, reject) {
        if (drainError !== null) {
          const error = drainError
          drainError = null
          reject(error)
          return
        }
        if (!usedPrompt && !hasPendingWork() && !pendingSettingWrites.length) { resolve(); return }
        onDrain = resolve
        onDrainReject = reject
        flushAndMaybeClose()
      })
    },
  }
}
`
