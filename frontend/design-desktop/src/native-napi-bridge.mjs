/**
 * Opt-in in-process native Rust Node-API v8 kernel bridge for Electron host.
 *
 * Host-owned policy (`AGENTS.md` Rules 2 & 3):
 * - Strictly opt-in via `FUTUREOX_NATIVE_NAPI=1` (default-off negative control
 *   preserves the existing stdio sidecar and utility-process prepare lane).
 * - Binary path is resolved exclusively from trusted host locations or trusted
 *   host environment override (`FUTUREOX_NATIVE_NAPI_ADDON`), never from
 *   document payloads or renderer IPC arguments.
 */
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

const REQUIRED_EXPORTS = Object.freeze([
  'addonInfo',
  'createSession',
  'destroySession',
  'loadDocument',
  'applyDocumentPatch',
  'applyInteractionTransforms',
  'compileGpuPacket',
  'renderRgba',
])

const ALLOWED_EXTENSIONS = new Set(['.node', '.dylib', '.so', '.dll'])

export function isNativeNapiEnabled(env = process.env) {
  return env?.FUTUREOX_NATIVE_NAPI === '1'
}

export function resolveNativeNapiAddonPath({ env = process.env, resourcesPath = '', baseDir = '' } = {}) {
  const hostOverride = typeof env?.FUTUREOX_NATIVE_NAPI_ADDON === 'string'
    ? env.FUTUREOX_NATIVE_NAPI_ADDON.trim()
    : ''
  if (hostOverride) {
    if (!path.isAbsolute(hostOverride)) {
      return { ok: false, reason: 'untrusted-relative-addon-path', addonPath: null }
    }
    const ext = path.extname(hostOverride).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return { ok: false, reason: 'invalid-addon-extension', addonPath: null }
    }
    if (!existsSync(hostOverride) || !statSync(hostOverride).isFile()) {
      return { ok: false, reason: 'addon-not-found', addonPath: null }
    }
    return { ok: true, reason: 'host-override', addonPath: hostOverride }
  }

  const candidates = []
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'bin', 'futureox-design-native-napi.node'))
  }
  if (baseDir) {
    candidates.push(path.join(baseDir, 'bin', 'futureox-design-native-napi.node'))
  }
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return { ok: true, reason: 'bundled', addonPath: candidate }
    }
  }
  return { ok: false, reason: 'addon-not-installed', addonPath: null }
}

export function loadNativeNapiAddon({ env = process.env, resourcesPath = '', baseDir = '', dlopen = process.dlopen } = {}) {
  if (!isNativeNapiEnabled(env)) {
    return { enabled: false, loaded: false, mode: 'stdio-fallback', reason: 'disabled-by-default', addon: null }
  }
  const resolved = resolveNativeNapiAddonPath({ env, resourcesPath, baseDir })
  if (!resolved.ok || !resolved.addonPath) {
    return { enabled: true, loaded: false, mode: 'stdio-fallback', reason: resolved.reason, addon: null }
  }
  const moduleObj = { exports: {} }
  dlopen(moduleObj, resolved.addonPath)
  const addon = moduleObj.exports
  for (const fn of REQUIRED_EXPORTS) {
    if (typeof addon?.[fn] !== 'function') {
      throw new Error(`NATIVE_NAPI_ABI_MISMATCH: missing export ${fn}`)
    }
  }
  const info = JSON.parse(addon.addonInfo())
  if (info?.abiVersion !== 8) {
    throw new Error(`NATIVE_NAPI_ABI_MISMATCH: unsupported abiVersion ${info?.abiVersion}`)
  }
  return { enabled: true, loaded: true, mode: 'in-process-napi', reason: resolved.reason, info, addon }
}

export function createInProcessKernelHost(options = {}) {
  const state = loadNativeNapiAddon(options)
  if (!state.loaded || !state.addon) {
    return {
      mode: state.mode,
      reason: state.reason,
      loaded: false,
      close() {},
    }
  }
  const { addon, info } = state
  const activeSessions = new Set()
  return {
    mode: state.mode,
    reason: state.reason,
    loaded: true,
    info,
    createSession() {
      const handle = addon.createSession()
      activeSessions.add(handle)
      return handle
    },
    destroySession(handle) {
      activeSessions.delete(handle)
      return addon.destroySession(handle)
    },
    loadDefaultFont(handle, bytes) {
      if (typeof addon.loadDefaultFont !== 'function') {
        throw new Error('NATIVE_NAPI_ABI_MISMATCH: default font registration unavailable')
      }
      const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes
      if (!(view instanceof Uint8Array) || !(view.buffer instanceof ArrayBuffer) ||
          view.byteLength === 0 || view.byteLength > 256 * 1024 * 1024) {
        throw new TypeError('Expected bounded non-shared default font bytes')
      }
      // A pooled Buffer may contain other bytes. Copy just its view when
      // needed; an exact regular ArrayBuffer is borrowed by the synchronous addon.
      const buffer = view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
        ? view.buffer : new Uint8Array(view).buffer
      return Boolean(addon.loadDefaultFont(handle, buffer))
    },
    loadDocument(handle, docOrJson) {
      const text = typeof docOrJson === 'string' ? docOrJson : JSON.stringify(docOrJson)
      return JSON.parse(addon.loadDocument(handle, text))
    },
    applyDocumentPatch(handle, patchOrJson) {
      const text = typeof patchOrJson === 'string' ? patchOrJson : JSON.stringify(patchOrJson)
      return JSON.parse(addon.applyDocumentPatch(handle, text))
    },
    applyInteractionTransforms(handle, transformsOrJson) {
      const text = typeof transformsOrJson === 'string' ? transformsOrJson : JSON.stringify(transformsOrJson)
      return Boolean(addon.applyInteractionTransforms(handle, text))
    },
    compileGpuPacket(handle, renderOptions) {
      const text = typeof renderOptions === 'string' ? renderOptions : JSON.stringify(renderOptions)
      return addon.compileGpuPacket(handle, text)
    },
    renderRgba(handle, renderOptions) {
      const text = typeof renderOptions === 'string' ? renderOptions : JSON.stringify(renderOptions)
      return addon.renderRgba(handle, text)
    },
    close() {
      for (const handle of [...activeSessions]) {
        try { addon.destroySession(handle) } catch { /* ignore shutdown errors */ }
      }
      activeSessions.clear()
    },
  }
}
