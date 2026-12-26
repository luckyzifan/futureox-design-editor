'use strict'
// Host opt-in in-process Rust Node-API native render bridge (`design-desktop-napi.node`).
//
// Activated ONLY when trusted host configuration sets `CORE_NATIVE_ADDON=1`
// (default off keeps the `design-render` subprocess path 100% untouched).
// When `CORE_FRAME_TRANSPORT=shared-texture` is ALSO set on macOS and
// Electron 44 `sharedTexture` is present, frames blit directly to a pooled
// Metal `IOSurface` and transfer to the renderer as a `VideoFrame` with zero
// `map_async` CPU readback and zero multi-megabyte IPC buffer copies.
import { lstatSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { DOCUMENT_BYTE_LIMIT } from './document-capacity.mjs'
import {
  NATIVE_RENDER_ADMISSION_MODES,
  NATIVE_RENDER_MAX_DOCUMENT_BYTES,
  NATIVE_RENDER_MAX_PENDING,
  NativeRenderBridgeError,
} from './native-render-frame.mjs'

const REQUIRED_EXPORTS = [
  'addonInfo',
  'createSession',
  'loadDocument',
  'renderFrame',
  'renderSharedTexture',
  'releaseSharedTexture',
  'stats',
  'destroySession',
]

const admissionError = (code, message) => new NativeRenderBridgeError(code, message)

export function nativeAddonEnabled(env = process.env) {
  return env?.CORE_NATIVE_ADDON === '1'
}

export function sharedTextureTransportEnabled(env = process.env, platform = process.platform) {
  if (!nativeAddonEnabled(env) || env?.CORE_FRAME_TRANSPORT !== 'shared-texture') return false
  if (platform === 'darwin') return true
  return (platform === 'win32' || platform === 'linux') && env?.DESIGN_GPU_DIRECT_SURFACE === '1'
}

function buildSharedTextureHandle(platform, rendered) {
  if (platform === 'darwin') return { ioSurface: rendered.ioSurface }
  if (platform === 'win32') return { ntHandle: rendered.ntHandle ?? rendered.ioSurface }
  if (platform === 'linux' && rendered.nativePixmap) return { nativePixmap: rendered.nativePixmap }
  throw new NativeRenderBridgeError('SHARED_TEXTURE_UNSUPPORTED', `Unsupported shared texture platform: ${platform}`)
}

function isRegularAddonFile(candidate) {
  if (typeof candidate !== 'string' || !candidate || candidate.includes('\0')) return false
  if (!path.isAbsolute(candidate) || !candidate.endsWith('.node')) return false
  try {
    const info = lstatSync(candidate)
    return info.isFile() && !info.isSymbolicLink()
  } catch {
    return false
  }
}

/** Resolve the native addon binary from host resources or a trusted host env override. */
export function resolveNativeAddonPath(resourcesRoot, env = process.env) {
  const override = env?.CORE_NATIVE_ADDON_PATH
  if (typeof override === 'string' && override.length > 0) {
    return isRegularAddonFile(override) ? override : undefined
  }
  if (typeof resourcesRoot !== 'string' || !resourcesRoot) return undefined
  const bundled = path.join(resourcesRoot, 'bin', 'design-desktop-napi.node')
  return isRegularAddonFile(bundled) ? bundled : undefined
}

/** Dynamically load and validate `design-desktop-napi.node`. Returns undefined on failure. */
export function loadNativeAddon(addonPath) {
  if (!isRegularAddonFile(addonPath)) return undefined
  try {
    const requireAddon = createRequire(import.meta.url)
    const mod = requireAddon(addonPath)
    if (!mod || typeof mod !== 'object') return undefined
    for (const name of REQUIRED_EXPORTS) {
      if (typeof mod[name] !== 'function') return undefined
    }
    return mod
  } catch {
    return undefined
  }
}

export class NativeAddonRenderBridge {
  constructor(
    addon,
    {
      fontPath,
      backend = 'auto',
      cpuOnly = false,
      admission = 'reject',
      maxDocumentBytes = Math.min(DOCUMENT_BYTE_LIMIT, NATIVE_RENDER_MAX_DOCUMENT_BYTES),
      transferBudget,
      sharedTextureApi,
      platform = process.platform,
    } = {},
  ) {
    if (!addon || typeof addon.createSession !== 'function') {
      throw new Error('Invalid native render addon')
    }
    if (!NATIVE_RENDER_ADMISSION_MODES.includes(admission)) {
      throw new Error('Unknown native render admission policy')
    }
    if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes <= 0 || maxDocumentBytes > NATIVE_RENDER_MAX_DOCUMENT_BYTES) {
      throw new Error('Invalid native render max document byte limit')
    }
    this.addon = addon
    this.fontPath = fontPath
    this.backend = backend
    this.cpuOnly = Boolean(cpuOnly)
    this.admission = admission
    this.maxDocumentBytes = Math.min(maxDocumentBytes, DOCUMENT_BYTE_LIMIT)
    this.transferBudget = transferBudget
    this.sharedTextureApi = sharedTextureApi
    this.platform = platform
    this.sessionId = undefined
    this.sessionOpening = undefined
    this.pending = undefined
    this.queue = []
    this.nextFrameId = 0
    this.surfaceLeases = new Set()
    this.closed = false
    this.stopping = undefined
  }

  get available() {
    return !this.closed && (this.sessionId !== undefined || this.sessionOpening !== undefined)
  }

  get queueDepth() {
    return this.queue.length + Number(!!this.pending)
  }

  async ensureSession() {
    if (this.closed) throw new Error('Bridge stopped')
    if (this.sessionId !== undefined) return this.sessionId
    if (!this.sessionOpening) {
      const config = JSON.stringify({
        cpuOnly: this.cpuOnly,
        backend: this.backend,
        ...(this.fontPath ? { fontPath: this.fontPath } : {}),
      })
      this.sessionOpening = Promise.resolve(this.addon.createSession(config)).then(
        created => {
          this.sessionOpening = undefined
          if (this.closed) {
            void Promise.resolve(this.addon.destroySession(created.sessionId)).catch(() => {})
            throw new Error('Bridge stopped')
          }
          this.sessionId = created.sessionId
          return this.sessionId
        },
        error => {
          this.sessionOpening = undefined
          throw error
        },
      )
    }
    return this.sessionOpening
  }

  enqueue(taskFn, { supersedable = false } = {}) {
    if (this.closed) return Promise.reject(new Error('Bridge stopped'))
    const full = this.queueDepth >= NATIVE_RENDER_MAX_PENDING
    let displaced
    if (this.admission === 'coalesce' && (supersedable || full)) {
      displaced = this.queue.filter(queued => queued.supersedable)
      if (!supersedable && displaced.length > 1) displaced.length = 1
    }
    if (full && !displaced?.length) {
      return Promise.reject(admissionError('QUEUE_FULL', 'Native render queue full'))
    }
    if (displaced?.length) {
      for (const queued of displaced) {
        const idx = this.queue.indexOf(queued)
        if (idx >= 0) this.queue.splice(idx, 1)
        queued.reject(admissionError('SUPERSEDED', 'Native render request superseded'))
      }
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ taskFn, supersedable, resolve, reject })
      this.drain()
    })
  }

  drain() {
    if (this.closed || this.pending || !this.queue.length) return
    const item = this.queue.shift()
    this.pending = item
    void Promise.resolve()
      .then(() => item.taskFn())
      .then(
        value => {
          if (this.pending === item) this.pending = undefined
          item.resolve(value)
          this.drain()
        },
        error => {
          if (this.pending === item) this.pending = undefined
          item.reject(error)
          this.drain()
        },
      )
  }

  async load(documentJson) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (typeof documentJson !== 'string' || !documentJson) throw new Error('Invalid document')
    const totalBytes = Buffer.byteLength(documentJson, 'utf8')
    if (totalBytes > this.maxDocumentBytes) {
      throw new NativeRenderBridgeError(
        'NATIVE_RENDER_TOO_LARGE',
        `NATIVE_RENDER_TOO_LARGE: document (${totalBytes} bytes) exceeds ${this.maxDocumentBytes} byte limit`,
      )
    }
    const release = this.transferBudget?.reserve(totalBytes)
    try {
      await this.enqueue(async () => {
        const id = await this.ensureSession()
        await this.addon.loadDocument(id, documentJson)
      })
    } finally {
      release?.()
    }
  }

  async patch(patchJson) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (typeof patchJson !== 'string' || !patchJson) throw new Error('Invalid document patch')
    if (typeof this.addon.applyDocumentPatch !== 'function') {
      throw new NativeRenderBridgeError('PATCH_UNSUPPORTED', 'Native render addon does not export applyDocumentPatch')
    }
    const totalBytes = Buffer.byteLength(patchJson, 'utf8')
    if (totalBytes > this.maxDocumentBytes) {
      throw new NativeRenderBridgeError(
        'NATIVE_RENDER_TOO_LARGE',
        `NATIVE_RENDER_TOO_LARGE: patch (${totalBytes} bytes) exceeds ${this.maxDocumentBytes} byte limit`,
      )
    }
    return this.enqueue(async () => {
      const id = await this.ensureSession()
      return this.addon.applyDocumentPatch(id, patchJson)
    })
  }

  async applyInteractionTransforms(transforms) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms)) {
      throw new Error('Invalid interaction transforms')
    }
    const entries = Object.entries(transforms)
    if (entries.length === 0 || entries.length > 4096) {
      throw new Error('Invalid interaction transform count')
    }
    const hasBinary = typeof this.addon.applyInteractionTransformsBinary === 'function'
    const hasJson = typeof this.addon.applyInteractionTransforms === 'function'
    if (!hasBinary && !hasJson) {
      throw new NativeRenderBridgeError('INTERACTION_TRANSFORMS_UNSUPPORTED', 'Native render addon does not export applyInteractionTransforms')
    }
    const ids = new Array(entries.length)
    const matrices = new Float64Array(entries.length * 6)
    for (let i = 0; i < entries.length; i += 1) {
      const [nodeId, mat] = entries[i]
      if (typeof nodeId !== 'string' || !nodeId || nodeId.length > 256 || nodeId.includes('\n')) {
        throw new Error('Invalid interaction node id')
      }
      if (!Array.isArray(mat) || mat.length !== 6 || !mat.every(v => typeof v === 'number' && Number.isFinite(v))) {
        throw new Error('Invalid interaction transform matrix')
      }
      ids[i] = nodeId
      const base = i * 6
      for (let j = 0; j < 6; j += 1) matrices[base + j] = mat[j]
    }
    return this.enqueue(async () => {
      const id = await this.ensureSession()
      if (hasBinary) {
        return this.addon.applyInteractionTransformsBinary(id, ids.join('\n'), matrices)
      }
      return this.addon.applyInteractionTransforms(id, JSON.stringify(transforms))
    })
  }

  async compileGpuPacket(options) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (typeof this.addon.compileGpuPacket !== 'function') {
      throw new NativeRenderBridgeError('GPU_PACKET_UNSUPPORTED', 'Native render addon does not export compileGpuPacket')
    }
    const optionsJson = JSON.stringify(options)
    if (typeof optionsJson !== 'string') throw new Error('Invalid native render options')
    return this.enqueue(async () => {
      const id = await this.ensureSession()
      const buf = await this.addon.compileGpuPacket(id, optionsJson)
      return buf instanceof Uint8Array ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(0)
    })
  }

  async frame(options, pan = 0, intent = 'exact') {
    if (intent !== 'preview' && intent !== 'exact') throw new Error('Invalid native render frame intent')
    const optionsJson = JSON.stringify(options)
    if (typeof optionsJson !== 'string') throw new Error('Invalid native render options')
    const panStep = typeof pan === 'number' && Number.isFinite(pan) ? pan : 0
    return this.enqueue(
      async () => {
        const id = await this.ensureSession()
        const result = await this.addon.renderFrame(id, optionsJson, panStep)
        const buf = result.rgba
        const rgba = buf instanceof Uint8Array
          ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
          : new Uint8Array(0)
        return {
          width: result.width,
          height: result.height,
          rgba,
          encoding: 'rgba8',
          transport: 'napi-rgba8',
          stats: result.stats || {},
        }
      },
      { supersedable: intent === 'preview' },
    )
  }

  async frameSharedTexture(options, pan = 0, intent = 'exact', senderFrame) {
    if (intent !== 'preview' && intent !== 'exact') throw new Error('Invalid native render frame intent')
    if (!this.sharedTextureApi || typeof this.sharedTextureApi.importSharedTexture !== 'function' ||
        typeof this.sharedTextureApi.sendSharedTexture !== 'function') {
      throw new NativeRenderBridgeError('SHARED_TEXTURE_UNSUPPORTED', 'Electron sharedTexture API is unavailable')
    }
    if (!senderFrame) {
      throw new NativeRenderBridgeError('SHARED_TEXTURE_UNSUPPORTED', 'Missing renderer frame for shared texture transfer')
    }
    const optionsJson = JSON.stringify(options)
    if (typeof optionsJson !== 'string') throw new Error('Invalid native render options')
    const panStep = typeof pan === 'number' && Number.isFinite(pan) ? pan : 0
    return this.enqueue(
      async () => {
        const id = await this.ensureSession()
        // Keep the producing session alive from dispatch through Chromium's
        // final reference. A returned IOSurface pointer becomes invalid once
        // destroySession clears the slot pool, even before the import begins.
        if (this.closed || id !== this.sessionId) throw admissionError('SUPERSEDED', 'Native session retired')
        let settle
        const lease = new Promise(resolve => { settle = resolve })
        this.surfaceLeases.add(lease)
        const retire = () => { this.surfaceLeases.delete(lease); settle() }
        let rendered
        try {
          rendered = await this.addon.renderSharedTexture(id, optionsJson, panStep)
        } catch (error) {
          retire()
          throw error
        }
        let released = false
        const releaseHandle = () => {
          if (released) return
          released = true
          try {
            this.addon.releaseSharedTexture(id, rendered.handleId)
          } catch {
            // The native session also owns any unreleased slot at teardown.
          } finally {
            retire()
          }
        }
        let imported
        try {
          if (this.closed || this.sessionId !== id || senderFrame.detached || senderFrame.isDestroyed?.())
            throw admissionError('SUPERSEDED', 'Native surface owner retired')
          imported = this.sharedTextureApi.importSharedTexture({
            textureInfo: {
              pixelFormat: rendered.pixelFormat,
              codedSize: { width: rendered.width, height: rendered.height },
              visibleRect: { x: 0, y: 0, width: rendered.width, height: rendered.height },
              handle: buildSharedTextureHandle(this.platform, rendered),
            },
            allReferencesReleased: releaseHandle,
          })
        } catch (error) {
          releaseHandle()
          throw error
        }
        const frameId = ++this.nextFrameId
        const metadata = {
          frameId,
          width: rendered.width,
          height: rendered.height,
          stats: rendered.stats || {},
        }
        try {
          await this.sharedTextureApi.sendSharedTexture(
            { frame: senderFrame, importedSharedTexture: imported },
            metadata,
          )
        } finally {
          // Release main-process ownership after transfer (or on error).
          // Electron invokes `allReferencesReleased` once Chromium GPU and the
          // renderer's received VideoFrame reference are both finished.
          try {
            imported.release()
          } catch {
            releaseHandle()
          }
        }
        return {
          transport: 'shared-texture',
          frameId,
          width: rendered.width,
          height: rendered.height,
          stats: rendered.stats || {},
        }
      },
      { supersedable: intent === 'preview' },
    )
  }

  async stats() {
    return this.enqueue(async () => {
      const id = await this.ensureSession()
      return (await this.addon.stats(id)) || {}
    })
  }

  stop(error = new Error('Bridge stopped')) {
    if (this.stopping) return this.stopping
    this.closed = true
    const queued = this.queue.splice(0)
    for (const item of queued) item.reject(error)
    const id = this.sessionId
    this.sessionId = undefined
    const opening = this.sessionOpening
    this.sessionOpening = undefined
    this.stopping = (async () => {
      let resolvedId = id
      if (opening) {
        try {
          resolvedId = await opening
        } catch {
          resolvedId = undefined
        }
      }
      if (this.surfaceLeases.size) await Promise.all(this.surfaceLeases)
      if (resolvedId !== undefined) {
        try {
          await this.addon.destroySession(resolvedId)
        } catch {
          // Best-effort teardown on bridge shutdown.
        }
      }
    })()
    return this.stopping
  }
}
