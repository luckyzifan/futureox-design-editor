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
const DEFAULT_SHARED_TEXTURE_DRAIN_TIMEOUT_MS = 250

export function nativeAddonEnabled(env = process.env) {
  return env?.CORE_NATIVE_ADDON === '1'
}

export function sharedTextureTransportEnabled(env = process.env, platform = process.platform) {
  if (!nativeAddonEnabled(env) || env?.CORE_FRAME_TRANSPORT !== 'shared-texture') return false
  if (platform === 'darwin') return true
  return (platform === 'win32' || platform === 'linux') && env?.DESIGN_GPU_DIRECT_SURFACE === '1'
}

// Cache the Electron GPU process selection, never data from a frame request.
// A GPU restart or display switch invalidates the selection.
let windowsDevice
function chromiumDevice() {
  if (!windowsDevice) {
    const { app } = createRequire(import.meta.url)('electron')
    const clear = () => {
      windowsDevice = undefined
      app.off('gpu-info-update', clear)
    }
    app.once('gpu-info-update', clear)
    windowsDevice = app.getGPUInfo('complete').then(info => {
      const active = info.gpuDevice?.filter(device => device.active)
      if (active?.length !== 1) return undefined
      const [gpu] = active
      // Vendor/device IDs alone cannot disambiguate two identical boards.
      const matches = info.gpuDevice.filter(d => d.vendorId === gpu.vendorId && d.deviceId === gpu.deviceId)
      return matches.length === 1 ? gpu : undefined
    }, () => { clear() })
  }
  return windowsDevice
}

function buildSharedTextureHandle(platform, rendered) {
  if (platform === 'darwin') return { ioSurface: rendered.ioSurface }
  if (platform === 'win32') return { ntHandle: rendered.ntHandle }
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
      windowsDeviceProvider = chromiumDevice,
      platform = process.platform,
      sharedTextureDrainTimeoutMs = DEFAULT_SHARED_TEXTURE_DRAIN_TIMEOUT_MS,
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
    if (!Number.isSafeInteger(sharedTextureDrainTimeoutMs) || sharedTextureDrainTimeoutMs < 0) {
      throw new Error('Invalid native render shared texture drain timeout')
    }
    this.addon = addon
    this.fontPath = fontPath
    this.backend = backend
    this.cpuOnly = Boolean(cpuOnly)
    this.admission = admission
    this.maxDocumentBytes = Math.min(maxDocumentBytes, DOCUMENT_BYTE_LIMIT)
    this.transferBudget = transferBudget
    this.sharedTextureApi = sharedTextureApi
    this.windowsDeviceProvider = windowsDeviceProvider
    this.platform = platform
    this.sharedTextureDrainTimeoutMs = sharedTextureDrainTimeoutMs
    this.sessionId = undefined
    this.sessionOpening = undefined
    this.pending = undefined
    this.pendingPromise = undefined
    this.queue = []
    this.activeSharedTextures = new Set()
    this.sharedTextureDrainWaiters = new Set()
    this.destroyedSessionIds = new Set()
    this.nextFrameId = 0
    this.closed = false
    this.stopError = undefined
    this.stopping = undefined
  }

  get available() {
    return !this.closed && (this.sessionId !== undefined || this.sessionOpening !== undefined)
  }

  get queueDepth() {
    return this.queue.length + Number(!!this.pending)
  }

  get activeSharedTextureCount() {
    return this.activeSharedTextures.size
  }

  stoppedError() {
    return this.stopError || new Error('Bridge stopped')
  }

  async destroySessionOnce(sessionId) {
    if (sessionId === undefined || this.destroyedSessionIds.has(sessionId)) return
    this.destroyedSessionIds.add(sessionId)
    try {
      await this.addon.destroySession(sessionId)
    } catch {
      // Best-effort teardown on bridge shutdown.
    }
  }

  notifySharedTextureDrained() {
    if (this.sharedTextureDrainWaiters.size === 0) return
    const waiters = [...this.sharedTextureDrainWaiters]
    this.sharedTextureDrainWaiters.clear()
    for (const resolve of waiters) resolve()
  }

  drainActiveSharedTextures() {
    if (this.activeSharedTextures.size === 0 || this.sharedTextureDrainTimeoutMs === 0) {
      return Promise.resolve()
    }
    return new Promise(resolve => {
      let settled = false
      let timer
      const done = () => {
        if (settled) return
        settled = true
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        this.sharedTextureDrainWaiters.delete(done)
        resolve()
      }
      this.sharedTextureDrainWaiters.add(done)
      if (this.activeSharedTextures.size === 0) {
        done()
        return
      }
      timer = setTimeout(done, this.sharedTextureDrainTimeoutMs)
      timer.unref?.()
    })
  }

  async ensureSession() {
    if (this.closed) throw this.stoppedError()
    if (this.sessionId !== undefined) return this.sessionId
    if (!this.sessionOpening) {
      const config = JSON.stringify({
        cpuOnly: this.cpuOnly,
        backend: this.backend,
        ...(this.fontPath ? { fontPath: this.fontPath } : {}),
      })
      this.sessionOpening = Promise.resolve(this.addon.createSession(config)).then(
        async created => {
          this.sessionOpening = undefined
          if (this.closed) {
            await this.destroySessionOnce(created.sessionId)
            throw this.stoppedError()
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
    if (this.closed) return Promise.reject(this.stoppedError())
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
    const run = Promise.resolve()
      .then(() => {
        if (this.closed) throw this.stoppedError()
        return item.taskFn()
      })
      .then(
        value => {
          if (this.pending === item) {
            this.pending = undefined
            this.pendingPromise = undefined
          }
          item.resolve(value)
          this.drain()
        },
        error => {
          if (this.pending === item) {
            this.pending = undefined
            this.pendingPromise = undefined
          }
          item.reject(error)
          this.drain()
        },
      )
    this.pendingPromise = run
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
        if (this.closed || this.sessionId !== id) throw this.stoppedError()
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
      if (this.closed || this.sessionId !== id) throw this.stoppedError()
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
      if (this.closed || this.sessionId !== id) throw this.stoppedError()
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
      if (this.closed || this.sessionId !== id) throw this.stoppedError()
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
        if (this.closed || this.sessionId !== id) throw this.stoppedError()
        const result = await this.addon.renderFrame(id, optionsJson, panStep)
        if (this.closed || this.sessionId !== id) throw this.stoppedError()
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
        if (this.closed || this.sessionId !== id) throw this.stoppedError()
        const rendered = await this.addon.renderSharedTexture(id, optionsJson, panStep)
        let released = false
        const lease = { sessionId: id, handleId: rendered?.handleId }
        const releaseHandle = () => {
          if (released) return
          released = true
          this.activeSharedTextures.delete(lease)
          try {
            if (rendered?.handleId !== undefined) {
              this.addon.releaseSharedTexture(id, rendered.handleId)
            }
          } catch {
            // Session may already have been destroyed cleanly.
          }
          if (this.activeSharedTextures.size === 0) {
            this.notifySharedTextureDrained()
          }
        }
        this.activeSharedTextures.add(lease)
        // Strict close/session guard BEFORE importing raw native handles into
        // Electron (`sharedTexture.importSharedTexture` calls `CFRetain` on raw
        // `IOSurfaceRef` bytes). Never pass a handle from a stopped/superseded
        // session into `importSharedTexture`.
        if (this.closed || this.sessionId !== id) {
          releaseHandle()
          throw this.stoppedError()
        }
        let imported
        try {
          if (this.platform === 'win32') {
            const active = await this.windowsDeviceProvider()
            if (this.closed || this.sessionId !== id) throw this.stoppedError()
            if (!active?.vendorId || !active.deviceId || active.vendorId !== rendered.vendorId ||
                active.deviceId !== rendered.deviceId || !Buffer.isBuffer(rendered.ntHandle) ||
                rendered.ntHandle.length !== 8 || rendered.ntHandle.readBigUInt64LE() === 0n) {
              throw new NativeRenderBridgeError('SHARED_TEXTURE_UNSUPPORTED', 'Windows display and rendering adapters must match')
            }
          }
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
        if (this.closed || this.sessionId !== id) {
          try {
            imported.release()
          } catch {
            releaseHandle()
          }
          throw this.stoppedError()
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
        if (this.closed || this.sessionId !== id) {
          throw this.stoppedError()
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
      if (this.closed || this.sessionId !== id) throw this.stoppedError()
      return (await this.addon.stats(id)) || {}
    })
  }

  stop(error = new Error('Bridge stopped')) {
    if (this.stopping) return this.stopping
    this.closed = true
    this.stopError = error
    const queued = this.queue.splice(0)
    for (const item of queued) item.reject(error)
    const id = this.sessionId
    this.sessionId = undefined
    const opening = this.sessionOpening
    this.sessionOpening = undefined
    const pending = this.pendingPromise
    this.stopping = (async () => {
      if (pending) {
        try {
          await pending
        } catch {
          // In-flight task rejections are already delivered to their callers.
        }
      }
      let resolvedId = id
      if (opening) {
        try {
          const openedId = await opening
          if (resolvedId === undefined) resolvedId = openedId
        } catch {
          // `ensureSession()` destroys any session created after close.
        }
      }
      await this.drainActiveSharedTextures()
      if (resolvedId !== undefined) {
        await this.destroySessionOnce(resolvedId)
      }
    })()
    return this.stopping
  }
}
