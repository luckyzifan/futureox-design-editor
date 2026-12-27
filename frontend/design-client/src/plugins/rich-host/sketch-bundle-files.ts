import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import { normalizeSketchResourceName, SKETCH_RESOURCE_DIRECTORY, SKETCH_RESOURCE_TOKEN_PREFIX } from './sketch-resources'

/** Strict host-owned per-read byte cap for read-only in-bundle Sketch NSData reads (#5053). */
export const SKETCH_BUNDLE_FILE_READ_MAX_BYTES = 256 * 1024

const SKETCH_SCRIPTS_DIRECTORY = 'Contents/Sketch/'
const MAX_BUNDLE_PATH_CHARS = 512

/**
 * Resolve a guest-requested Cocoa file path strictly inside the plugin's own
 * virtual bundle (`Contents/Sketch/...` or `Contents/Resources/...`).
 *
 * Fails closed (`null`) for:
 * - non-strings, empty paths, control/NUL characters, or overlong paths
 * - absolute host paths (`/etc/passwd`, `/Users/...`, `C:\...`), tilde paths (`~/...`)
 * - URL schemes (`file://...`, `http://...`, etc., except `sketch-bundle-resource:`)
 * - `..` traversals that escape the virtual bundle root or leave `Contents/Sketch/` / `Contents/Resources/`
 * - AppleDouble/macOS metadata (`__MACOSX`, `._*`) or prototype-polluting segments
 */
export function resolveSketchBundleFilePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_BUNDLE_PATH_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  const normalized = trimmed.replaceAll('\\', '/')
  if (normalized.startsWith(SKETCH_RESOURCE_TOKEN_PREFIX)) {
    const resource = normalizeSketchResourceName(normalized.slice(SKETCH_RESOURCE_TOKEN_PREFIX.length))
    return resource ? SKETCH_RESOURCE_DIRECTORY + resource : null
  }
  if (normalized.startsWith('/') || normalized.startsWith('~') || normalized.includes(':')) return null
  const parts: string[] = []
  for (const segment of normalized.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    if (
      segment === '__MACOSX' ||
      segment.startsWith('._') ||
      segment === '__proto__' ||
      segment === 'constructor' ||
      segment === 'prototype'
    ) {
      return null
    }
    parts.push(segment)
  }
  if (parts.length < 3 || parts[0] !== 'Contents') return null
  if (parts[1] !== 'Sketch' && parts[1] !== 'Resources') return null
  return parts.join('/')
}

/**
 * Build the host-owned, read-only in-memory virtual file map for the plugin's
 * audited `Contents/Sketch/` contents (real manifest + admitted package files).
 */
export function buildSketchBundleFileMap(
  manifestRaw: unknown,
  scriptFiles: ReadonlyMap<string, string>,
): Map<string, Uint8Array> {
  const encoder = new TextEncoder()
  const files = new Map<string, Uint8Array>()
  const manifestJson = JSON.stringify(manifestRaw)
  const manifestBytes = encoder.encode(manifestJson)
  if (manifestBytes.byteLength > PLUGIN_LIMITS.manifestBytes) {
    throw new PluginApiError('plugin_too_large', 'Sketch manifest exceeds the host manifest limit')
  }
  files.set(SKETCH_SCRIPTS_DIRECTORY + 'manifest.json', manifestBytes)
  for (const [relPath, source] of scriptFiles) {
    const virtualPath = resolveSketchBundleFilePath(SKETCH_SCRIPTS_DIRECTORY + relPath)
    if (!virtualPath || !virtualPath.startsWith(SKETCH_SCRIPTS_DIRECTORY)) continue
    if (virtualPath === SKETCH_SCRIPTS_DIRECTORY + 'manifest.json') continue
    files.set(virtualPath, encoder.encode(source))
  }
  return files
}

/**
 * Guest-side read-only in-bundle `NSData.dataWithContentsOfFile` and
 * `NSJSONSerialization.JSONObjectWithData_options_error` compatibility shim (#5053).
 * Every file read delegates to the host RPC `sketchBundleFileRead`, which
 * enforces virtual bundle containment and the host-owned byte cap.
 */
export const SKETCH_BUNDLE_DATA_SHIM = String.raw`
function __installSketchBundleDataApis(host, textOf, makeData) {
  const MAX_JSON_BYTES = ${SKETCH_BUNDLE_FILE_READ_MAX_BYTES}
  function makeImmutableData(bytes, text) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(0)
    const str = typeof text === 'string' ? text : utf8DecodeBytes(view)
    return Object.freeze({
      __sketchClass: 'NSData',
      __sketchBytes: view,
      __sketchText: str,
      length: function () { return view.byteLength },
      bytes: function () { return view.slice() },
      toString: function () { return str },
      valueOf: function () { return str },
      isKindOfClass: function (cls) {
        const name = typeof cls === 'string' ? cls : (cls && (cls.__sketchClass || cls.name)) || ''
        return name === 'NSData' || name === 'NSObject'
      },
    })
  }
  function readBundleData(filePath) {
    const path = textOf(filePath)
    const result = host('sketchBundleFileRead', { path: path })
    const base64 = result && typeof result.base64 === 'string' ? result.base64 : ''
    const bytes = figma.base64Decode(base64)
    if (bytes.byteLength > MAX_JSON_BYTES) {
      throw new Error('plugin_limit: Sketch bundle file exceeds the host read limit')
    }
    return makeImmutableData(bytes, utf8DecodeBytes(bytes))
  }
  function readBundleUrl(url) {
    if (url && typeof url === 'object') {
      if (typeof url.__sketchResourcePath === 'string') return readBundleData(url.__sketchResourcePath)
      if (typeof url.path === 'function') return readBundleData(url.path())
    }
    return readBundleData(url)
  }
  globalThis.NSData = Object.assign({}, globalThis.NSData || {}, {
    dataWithContentsOfFile: readBundleData,
    dataWithContentsOfFile_: readBundleData,
    dataWithContentsOfFile_options_error: function (filePath) { return readBundleData(filePath) },
    dataWithContentsOfURL: readBundleUrl,
    dataWithContentsOfURL_: readBundleUrl,
  })
  const jsonDictProto = Object.create(Object.prototype)
  Object.defineProperties(jsonDictProto, {
    objectForKey: {
      value: function (key) {
        const k = textOf(key)
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null
      },
    },
    valueForKey: {
      value: function (key) {
        const k = textOf(key)
        return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null
      },
    },
    allKeys: {
      value: function () { return Object.keys(this) },
    },
  })
  function wrapJsonValue(value, depth) {
    if (depth > 32 || value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) {
      const arr = new Array(value.length)
      for (let i = 0; i < value.length; i++) arr[i] = wrapJsonValue(value[i], depth + 1)
      return arr
    }
    const out = Object.create(jsonDictProto)
    const keys = Object.keys(value)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      out[key] = wrapJsonValue(value[key], depth + 1)
    }
    return out
  }
  function utf8ByteLen(str) {
    let bytes = 0
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i)
      if (code < 0x80) bytes += 1
      else if (code < 0x800) bytes += 2
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4
          i++
        } else {
          bytes += 3
        }
      } else {
        bytes += 3
      }
    }
    return bytes
  }
  function extractJsonText(data) {
    if (data == null) throw new Error('invalid_value: NSJSONSerialization requires NSData input')
    if (data instanceof Uint8Array) {
      if (data.byteLength > MAX_JSON_BYTES) throw new Error('plugin_limit: NSJSONSerialization input exceeds limit')
      return utf8DecodeBytes(data)
    }
    if (typeof data === 'object' && data.__sketchBytes instanceof Uint8Array) {
      if (data.__sketchBytes.byteLength > MAX_JSON_BYTES) throw new Error('plugin_limit: NSJSONSerialization input exceeds limit')
      return typeof data.__sketchText === 'string' ? data.__sketchText : utf8DecodeBytes(data.__sketchBytes)
    }
    if (typeof data === 'object' && typeof data.__sketchText === 'string') {
      if (utf8ByteLen(data.__sketchText) > MAX_JSON_BYTES) throw new Error('plugin_limit: NSJSONSerialization input exceeds limit')
      return data.__sketchText
    }
    if (typeof data === 'string') {
      if (utf8ByteLen(data) > MAX_JSON_BYTES) throw new Error('plugin_limit: NSJSONSerialization input exceeds limit')
      return data
    }
    throw new Error('invalid_value: NSJSONSerialization requires NSData input')
  }
  Object.assign(globalThis, {
    NSJSONReadingMutableContainers: 1,
    NSJSONReadingMutableLeaves: 2,
    NSJSONReadingAllowFragments: 4,
    NSJSONWritingPrettyPrinted: 1,
  })
  globalThis.NSJSONSerialization = Object.freeze({
    __sketchClass: 'NSJSONSerialization',
    JSONObjectWithData_options_error: function (data, _options, _errPtr) {
      const rawText = extractJsonText(data).replace(/^\uFEFF/, '')
      let parsed
      try {
        parsed = JSON.parse(rawText)
      } catch (_error) {
        return null
      }
      return wrapJsonValue(parsed, 0)
    },
    dataWithJSONObject_options_error: function (value, options, _errPtr) {
      let json
      try {
        json = JSON.stringify(value, null, (Number(options) & 1) ? 2 : undefined)
      } catch (_error) {
        return null
      }
      if (typeof json !== 'string') return null
      if (utf8ByteLen(json) > MAX_JSON_BYTES) throw new Error('plugin_limit: NSJSONSerialization output exceeds limit')
      return makeData(json)
    },
  })
  globalThis.NSFileManager = {
    defaultManager: function () {
      return {
        fileExistsAtPath: function (value) {
          const path = textOf(value)
          try { host('sketchBundleFileRead', { path: path, probe: true }); return true } catch (_error) { void _error }
          try { host('sketchResourceRead', { name: path }); return true } catch (_error) { return false }
        },
        contentsOfDirectoryAtPath_error: function () { return [] },
        createDirectoryAtPath_withIntermediateDirectories_attributes_error: function () { return false },
      }
    },
  }
}
`
