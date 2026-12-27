'use strict'
// Electron main process bridge for design-render. Commands are JSON lines.
// FRB1 replies carry correlated metadata and raw RGBA. The host can select
// legacy JSON replies with CORE_NATIVE_RENDER_PROTOCOL=json.
// CORE_FRAME_TRANSPORT=shm (opt-in, experimental, frb1 only) moves frame pixels
// out of stdout into a host-owned slot file; see native-render-shm.mjs.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  NATIVE_RENDER_ADMISSION_MODES,
  NATIVE_RENDER_MAX_DOCUMENT_BYTES,
  NATIVE_RENDER_MAX_PENDING,
  NativeRenderBridgeError,
  NativeRenderFrame,
} from './native-render-frame.mjs'
import {
  NativeAddonRenderBridge,
  loadNativeAddon,
  nativeAddonEnabled,
  resolveNativeAddonPath,
  sharedTextureTransportEnabled,
} from './native-addon.mjs'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { MAX_FRAME_BYTES, hasHostPathOrOsError } from './security.mjs'
import { DOCUMENT_BYTE_LIMIT, documentChildEnvironment } from './document-capacity.mjs'
import { killProcessTree } from './process-tree.mjs'
import { platformFontFallbackSpec } from './font-fallbacks.mjs'
import { DEFAULT_NATIVE_RENDER_TIMEOUT_MS } from './gpu-preference.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
import { parseNativePanicLine } from './lifecycle-watchdog.mjs'

const reportNativeRenderError = createHostErrorReporter()
const utf8Encoder = new TextEncoder()

/** Stream UTF-8 bytes of `text` in exact `chunkBytes` slices using a single
 * bounded scratch buffer (at most `min(totalBytes, chunkBytes)`), eliminating
 * whole-document `Buffer.from(text, 'utf8')` allocations on up-to-512 MiB loads.
 * Every emitted chunk view is bit-for-bit identical to
 * `Buffer.from(text, 'utf8').subarray(offset, offset + chunkBytes)`.
 * Note: the yielded Buffer is reused on the next iteration — consume synchronously. */
export function* streamUtf8Chunks(text, totalBytes, chunkBytes) {
  const chunkSize = Math.min(totalBytes, chunkBytes)
  const chunkBuf = Buffer.allocUnsafe(chunkSize)
  const spill = new Uint8Array(4)
  let spillLen = 0
  let charOffset = 0
  const textLen = text.length
  let sentBytes = 0

  while (sentBytes < totalBytes) {
    const targetLen = Math.min(chunkSize, totalBytes - sentBytes)
    let filled = 0
    if (spillLen > 0) {
      const take = Math.min(spillLen, targetLen)
      chunkBuf.set(spill.subarray(0, take), 0)
      filled = take
      spillLen -= take
      if (spillLen > 0) spill.copyWithin(0, take, take + spillLen)
    }
    while (filled < targetLen && charOffset < textLen) {
      const remain = targetLen - filled
      let sliceEnd = Math.min(textLen, charOffset + remain)
      if (sliceEnd < textLen) {
        const last = text.charCodeAt(sliceEnd - 1)
        if (last >= 0xd800 && last <= 0xdbff) sliceEnd += 1
      }
      const { read, written } = utf8Encoder.encodeInto(
        text.slice(charOffset, sliceEnd),
        chunkBuf.subarray(filled, targetLen),
      )
      charOffset += read
      filled += written
      if (written === 0 && charOffset < textLen) {
        const c0 = text.charCodeAt(charOffset)
        const step =
          c0 >= 0xd800 && c0 <= 0xdbff &&
          charOffset + 1 < textLen &&
          text.charCodeAt(charOffset + 1) >= 0xdc00 &&
          text.charCodeAt(charOffset + 1) <= 0xdfff
            ? 2 : 1
        const { written: charBytes } = utf8Encoder.encodeInto(
          text.slice(charOffset, charOffset + step),
          spill,
        )
        charOffset += step
        const take = Math.min(charBytes, targetLen - filled)
        chunkBuf.set(spill.subarray(0, take), filled)
        filled += take
        spillLen = charBytes - take
        if (spillLen > 0) spill.copyWithin(0, take, charBytes)
      }
    }
    if (filled !== targetLen) {
      throw new Error('Native render UTF-8 chunk stream length mismatch')
    }
    sentBytes += filled
    yield { slice: filled === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, filled), receivedBytes: sentBytes }
  }
}

export {
  NATIVE_RENDER_ADMISSION_MODES,
  NATIVE_RENDER_MAX_DOCUMENT_BYTES,
  NATIVE_RENDER_MAX_PENDING,
  NativeRenderBridgeError,
}
export const NATIVE_RENDER_MAX_PENDING_BYTES = 96 * 1024 * 1024
export const NATIVE_RENDER_MAX_COMPILE_TIMEOUT_MS = 1_800_000
/** Raw UTF-8 chunk size (16 MiB -> ~21.33 MiB base64 JSON frame, safely under 64 MiB MAX_FRAME_BYTES). */
export const NATIVE_RENDER_LOAD_CHUNK_BYTES = 16 * 1024 * 1024
export const NATIVE_RENDER_MAX_LOAD_CHUNK_BYTES = 32 * 1024 * 1024
export const NATIVE_RENDER_CHUNK_PROTOCOL_VERSION = 1
const NATIVE_PROGRESS_TOKEN = 'FUTUREOX_NATIVE_PROGRESS '
// A JSON-mode frame inlines base64 pixels: the maximum RGBA payload (48 MiB)
// encodes to exactly 64 MiB before the JSON wrapper, leaving no room under
// MAX_FRAME_BYTES. Keep the request cap unchanged and allow bounded reply
// metadata headroom instead of tearing the child down on a legal frame.
export const NATIVE_RENDER_RESPONSE_BYTES = MAX_FRAME_BYTES + 2 * 1024 * 1024

// Host-owned admission. 'coalesce' is the desktop bridge default (`auto` /
// unset): queued interactive previews (`intent === 'preview'`) yield latest-wins
// (`SUPERSEDED`) so stale frames cannot occupy the bridge or turn into an error
// surface, while export/exact/control requests are never dropped. 'reject'
// preserves strict FIFO refusal (`QUEUE_FULL`) for negative-control testing.

export function selectNativeRenderAdmission(value) {
  if (value === undefined || value === 'auto' || value === 'coalesce') return 'coalesce'
  if (value === 'reject') return 'reject'
  throw new TypeError('CORE_NATIVE_RENDER_ADMISSION must be auto, coalesce or reject')
}

let warnedFrameTransport = false

const admissionError = (code, message) => new NativeRenderBridgeError(code, message)

export function nativeRenderPaths(resourcesRoot) {
  return {
    binary: path.join(resourcesRoot, 'bin', `design-render${process.platform === 'win32' ? '.exe' : ''}`),
    font: path.join(resourcesRoot, 'fonts', 'NotoSansSC.ttf'),
  }
}

export class NativeRenderProcess {
  constructor(binaryPath, fontPath, backend, { timeoutMs = DEFAULT_NATIVE_RENDER_TIMEOUT_MS, maxTimeoutMs, spawnProcess = spawn, protocol = 'frb1', platform = process.platform, killTree = killProcessTree, frameTransport = process.env.CORE_FRAME_TRANSPORT, gpuPreference, gpuWorkingBudgetMiB, transferBudget, pipelineCacheDir, admission = 'reject', loadChunkBytes = NATIVE_RENDER_LOAD_CHUNK_BYTES, maxDocumentBytes = Math.min(DOCUMENT_BYTE_LIMIT, NATIVE_RENDER_MAX_DOCUMENT_BYTES), onDiagnostic } = {}) {
    if (protocol !== 'json' && protocol !== 'frb1') throw new Error('Unknown native render protocol')
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid native render request timeout')
    if (maxTimeoutMs !== undefined && (!Number.isSafeInteger(maxTimeoutMs) || maxTimeoutMs < timeoutMs))
      throw new Error('Invalid native render max timeout')
    if (!NATIVE_RENDER_ADMISSION_MODES.includes(admission)) throw new Error('Unknown native render admission policy')
    this.admission = admission
    if (!Number.isSafeInteger(loadChunkBytes) || loadChunkBytes <= 0 || loadChunkBytes > NATIVE_RENDER_MAX_LOAD_CHUNK_BYTES)
      throw new Error('Invalid native render load chunk size')
    if (!Number.isSafeInteger(maxDocumentBytes) || maxDocumentBytes <= 0 || maxDocumentBytes > NATIVE_RENDER_MAX_DOCUMENT_BYTES)
      throw new Error('Invalid native render max document byte limit')
    this.protocol = protocol
    this.loadChunkBytes = loadChunkBytes
    this.maxDocumentBytes = Math.min(maxDocumentBytes, DOCUMENT_BYTE_LIMIT)
    this.waitingForUpload = 0
    this.uploadWaiters = []
    // Host-owned policy: the slot exists only for the correlated frb1 protocol.
    // Any other value, and the json protocol, keep the unchanged stdout path.
    this.frameShm = frameTransport === 'shm' && protocol === 'frb1'
    // Import the file I/O and its parser only for an opted-in session.
    this.slotTransport = this.frameShm ? createRequire(import.meta.url)('./native-render-shm.mjs') : undefined
    if (frameTransport === 'shm' && !this.frameShm && !warnedFrameTransport) {
      warnedFrameTransport = true
      reportNativeRenderError('native-render-transport')
    }
    this.shm = undefined
    this.slotRead = undefined
    this.platform = platform
    this.killTree = killTree
    this.gpuPreference = gpuPreference
    this.gpuWorkingBudgetMiB = gpuWorkingBudgetMiB
    this.transferBudget = transferBudget
    this.pipelineCacheDir = pipelineCacheDir
    this.sessionId = randomUUID()
    this.nextId = 1
    this.binaryFrame = undefined
    this.binaryPath = binaryPath
    this.fontPath = fontPath
    this.backend = backend
    this.proc = undefined
    this.spawn = spawnProcess
    this.timeoutMs = timeoutMs
    // When the sidecar emits bounded shader-compile progress heartbeats, the
    // idle timer resets so cold DX12/FXC compilation is not killed mid-compile,
    // while total wall time remains capped at maxTimeoutMs.
    this.maxTimeoutMs = maxTimeoutMs ?? Math.min(timeoutMs * (platform === 'win32' ? 4 : 2), NATIVE_RENDER_MAX_COMPILE_TIMEOUT_MS)
    this.openingIntelVulkan = undefined
    this.stderrCarry = ''
    this.panicCode = undefined
    this.onDiagnostic = typeof onDiagnostic === 'function' ? onDiagnostic : undefined
    this.parts = []
    this.bufferBytes = 0
    this.pending = undefined
    this.queue = []
    this.pendingBytes = 0
    this.uploadGate = undefined
    this.writeBlocked = false
    this.closed = false
  }

  get available() {
    return !this.closed && this.proc !== undefined && this.proc.exitCode === null && this.proc.signalCode === null
  }

  /** Requests admitted by the child bridge, including the active one. */
  get queueDepth() {
    return this.queue.length + Number(!!this.pending)
  }

  spawnProcess() {
    const args = ['--serve', '--backend', this.backend, '--serve-protocol', this.protocol]
    if (this.fontPath) args.push('--font', this.fontPath)
    // The slot is host-owned: created and preallocated here, removed on stop.
    // The renderer only opens an existing, correctly sized file.
    if (this.slotTransport) {
      this.shm = this.slotTransport.createFrameSlot()
      args.push('--frame-shm', this.shm.path)
    }
    const fontFallbacks = platformFontFallbackSpec({ platform: this.platform })
    const hostPolicyEnv = {
      ...(this.platform === 'win32' && this.backend === 'auto' && this.gpuPreference === 'integrated'
        ? { FUTUREOX_WINDOWS_STARTUP_GUARD: '1' } : {}),
      ...(fontFallbacks ? { FUTUREOX_FONT_FALLBACKS: fontFallbacks } : {}),
      ...(this.gpuPreference ? { CORE_GPU_PREFERENCE: this.gpuPreference } : {}),
      ...(this.gpuWorkingBudgetMiB !== undefined ? { CORE_GPU_WORKING_BUDGET_MIB: String(this.gpuWorkingBudgetMiB) } : {}),
      ...(this.pipelineCacheDir ? { FUTUREOX_PIPELINE_CACHE_DIR: this.pipelineCacheDir } : {}),
      // Host-owned Windows DX12 compiler selection; the sidecar validates and
      // falls back to FXC for unknown or empty values.
      ...(process.env.FUTUREOX_DX12_COMPILER !== undefined
        ? { FUTUREOX_DX12_COMPILER: process.env.FUTUREOX_DX12_COMPILER }
        : {}),
    }
    // The renderer expands component documents under the same trusted startup
    // budget as the backend/preparation children and receives a sanitized child
    // environment free of dynamic-loader or Electron runtime injection keys.
    const childEnv = {
      ...documentChildEnvironment(process.env),
      ...hostPolicyEnv,
    }
    try {
      this.proc = this.spawn(this.binaryPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(this.platform === 'win32' ? { windowsHide: true } : {}),
        env: childEnv,
      })
    } catch (error) {
      void this.releaseFrameSlot()
      throw error
    }
    const fail = error => { void this.stop(error) }
    this.proc.stdout.on('data', chunk => this.consume(chunk))
    this.proc.stdout.on('error', fail)
    // Drain stderr without buffering arbitrary diagnostics; only recognize the
    // content-free compile progress heartbeat so active shader compilation
    // resets the idle timeout instead of killing the sidecar mid-compile.
    this.proc.stderr.on('data', chunk => this.consumeStderr(chunk))
    this.proc.stderr.on('error', fail)
    this.proc.stdin.on('error', fail)
    this.proc.stdin.on('drain', () => { this.writeBlocked = false; this.flush() })
    this.proc.on('error', fail)
    // stdout can still contain the final reply after exit; settle only on close.
    this.proc.on('close', (code, signal) => {
      if (!this.closed) {
        this.onDiagnostic?.({
          exitCode: code,
          signal: signal ?? undefined,
          ...(this.panicCode ? { panicCode: this.panicCode } : {}),
        })
      }
      const err = Object.assign(
        new Error(`Native render process exited (${code ?? signal ?? 'unknown'})`),
        {
          exitCode: code,
          ...(signal ? { signal } : {}),
          ...(this.panicCode ? { panicCode: this.panicCode } : {}),
        },
      )
      // Only a dead child in the pre-document device-open interval can be
      // retried. Neither protocol errors nor a driver fault in a frame qualify.
      if (!this.closed && this.openingIntelVulkan && !signal && !this.panicCode &&
          (code === -1073741676 || code === 0xc0000094) && this.queueDepth === 1 &&
          this.pending?.kind === 'loaded' && !this.uploadGate && this.nextId === 2) {
        this.startupFailure = err
        err.code = 'NATIVE_RENDER_GPU_STARTUP_DIVIDE'
      }
      fail(err)
    })
  }

  consume(chunk) {
    if (this.closed) return
    if (this.protocol === 'frb1') {
      try {
        if (!this.pending) throw new Error('Unsolicited native render response')
        const transport = this.slotTransport
        // The bridge keeps one request pending, including the active slot read.
        if (transport && this.slotRead) throw new Error('Overlapping native render response')
        this.binaryFrame ||= transport ? new transport.NativeRenderShmFrame() : new NativeRenderFrame()
        if (!this.binaryFrame.append(chunk)) return
        const frame = this.binaryFrame
        this.binaryFrame = undefined
        const identity = { session: this.sessionId, id: this.pending.id, kind: this.pending.kind }
        if (!transport) {
          this.dispatch(frame.decode(identity))
          return
        }
        const { reply, pixels } = frame.decode(identity)
        if (!pixels) { this.dispatch(reply); return }
        const reading = this.readFrameSlot(pixels)
        this.slotRead = reading
        void reading.then(rgba => {
          this.slotRead = undefined
          if (this.closed) return
          try {
            reply.rgba = rgba
            this.dispatch(reply)
          } catch (error) { void this.stop(error) }
        }, error => { this.slotRead = undefined; void this.stop(error) })
      } catch (error) { void this.stop(error) }
      return
    }
    let offset = 0
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.length : newline
      const part = chunk.subarray(offset, end)
      if (this.bufferBytes + part.length > NATIVE_RENDER_RESPONSE_BYTES) {
        void this.stop(new Error('Native render response exceeded limit')); return
      }
      this.parts.push(part); this.bufferBytes += part.length
      if (newline < 0) return
      const line = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.bufferBytes)
      this.parts = []; this.bufferBytes = 0; offset = newline + 1
      if (!line.length) continue
      try { this.dispatch(JSON.parse(line.toString('utf8'))) }
      catch { void this.stop(new Error('Malformed native render response')); return }
      if (this.closed) return
    }
  }

  consumeStderr(chunk) {
    if (this.closed) return
    const text = this.stderrCarry + chunk.toString('utf8')
    const lines = text.split(/\r?\n/)
    this.stderrCarry = (lines.pop() || '').slice(-256)
    for (const line of lines) {
      if (this.platform === 'win32' && this.backend === 'auto' && this.gpuPreference === 'integrated') {
        // Never re-arm after the close marker, even on duplicate lines.
        if (line === 'FUTUREOX_INTEL_VK_OPEN') this.openingIntelVulkan = this.openingIntelVulkan === undefined
        if (line === 'FUTUREOX_INTEL_VK_CLOSED') this.openingIntelVulkan = false
      }
      const panic = parseNativePanicLine(line)
      if (panic) this.panicCode = panic.code
      if (this.pending && line.trimStart().startsWith(NATIVE_PROGRESS_TOKEN)) {
        this.noteProgress()
      }
    }
  }

  armTimers(request) {
    clearTimeout(request.timer)
    clearTimeout(request.hardTimer)
    request.hardDeadline = Date.now() + this.maxTimeoutMs
    request.timer = setTimeout(() => { void this.stop(new Error('Native render timed out')) }, this.timeoutMs)
    request.hardTimer = setTimeout(() => { void this.stop(new Error('Native render timed out')) }, this.maxTimeoutMs)
  }

  noteProgress() {
    const pending = this.pending
    if (this.closed || !pending) return
    const now = Date.now()
    const remainingTotal = pending.hardDeadline - now
    if (remainingTotal <= 0) return
    clearTimeout(pending.timer)
    pending.timer = setTimeout(
      () => { void this.stop(new Error('Native render timed out')) },
      Math.min(this.timeoutMs, remainingTotal),
    )
    // If any queued request already carries a deadline, extend it in lockstep
    // with active progress heartbeats so queued items never kill a live compile.
    for (const queued of this.queue) {
      if (!queued.timer) continue
      const queuedRemaining = queued.hardDeadline - now
      if (queuedRemaining <= 0) continue
      clearTimeout(queued.timer)
      queued.timer = setTimeout(
        () => { void this.stop(new Error('Native render timed out')) },
        Math.min(this.timeoutMs, queuedRemaining),
      )
    }
  }

  settle(request, error, value) {
    clearTimeout(request.timer)
    clearTimeout(request.hardTimer)
    this.pendingBytes -= request.bytes
    if (error) request.reject(error)
    else request.resolve(value)
  }

  flush() {
    if (this.closed || this.pending || this.writeBlocked || !this.queue.length) return
    const request = this.queue.shift()
    this.pending = request
    this.armTimers(request)
    try {
      this.writeBlocked = !this.proc.stdin.write(request.frame, error => {
        if (error) void this.stop(error)
      })
    } catch (error) { void this.stop(error) }
  }

  dispatch(msg) {
    const pending = this.pending
    if (!pending || !msg || (msg.type !== 'error' && msg.type !== pending.kind))
      throw new Error('Unexpected native render response')
    this.pending = undefined
    this.settle(pending, msg.type === 'error' ? new Error(msg.message || 'Native render error') : undefined, msg)
    this.flush()
    if (!this.closed && !this.pending && this.writeBlocked && this.queue.length && !this.queue[0].timer) {
      this.armTimers(this.queue[0])
    }
  }

  enqueueRequest(kind, msg, { supersedable = false, chunkBase64 = undefined } = {}) {
    if (!this.available) throw new Error('Native render process is not running')
    const full = this.queueDepth >= NATIVE_RENDER_MAX_PENDING
    let displaced
    if (this.admission === 'coalesce' && (supersedable || full)) {
      displaced = this.queue.filter(queued => queued.supersedable)
      if (!supersedable && displaced.length > 1) displaced.length = 1
    }
    if (full && !displaced?.length)
      return Promise.reject(admissionError('QUEUE_FULL', 'Native render queue full'))
    if (!Number.isSafeInteger(this.nextId)) return Promise.reject(new Error('Native render sequence exhausted'))
    const id = this.nextId
    const command = this.protocol === 'frb1' ? { ...msg, session: this.sessionId, id } : msg
    let frame
    let bytes
    let buildChunkFrame
    if (chunkBase64 !== undefined) {
      // loadChunk carries a large ASCII base64 payload. Build the exact JSON
      // frame bytes without materializing a second escaped JSON string or
      // re-encoding a multi-megabyte string through stdin.write(string).
      const template = JSON.stringify(command)
      const marker = '"chunk":""'
      const at = template.indexOf(marker)
      if (at < 0) return Promise.reject(new Error('Invalid native render chunk frame'))
      const prefix = Buffer.from(template.slice(0, at + marker.length - 1), 'utf8')
      const suffix = Buffer.from(template.slice(at + marker.length - 1) + '\n', 'utf8')
      bytes = prefix.length + chunkBase64.length + suffix.length
      buildChunkFrame = () => {
        const buffer = Buffer.allocUnsafe(bytes)
        prefix.copy(buffer, 0)
        if (buffer.write(chunkBase64, prefix.length, chunkBase64.length, 'latin1') !== chunkBase64.length)
          throw new Error('Invalid native render chunk frame')
        suffix.copy(buffer, prefix.length + chunkBase64.length)
        return buffer
      }
    } else {
      // Build the JSON line bytes once. A string chunk would be measured and
      // UTF-8-encoded again by Writable.write (Buffer.from(chunk, encoding)).
      // `${}` keeps a non-serializable command on its old `undefined` line.
      const json = `${JSON.stringify(command)}`
      bytes = Buffer.byteLength(json) + 1
      frame = Buffer.allocUnsafe(bytes)
      frame.write(json, 0, bytes - 1, 'utf8')
      frame[bytes - 1] = 10
    }
    if (bytes - 1 > MAX_FRAME_BYTES)
      return Promise.reject(Object.assign(
        new Error('Native render request exceeds the 64 MiB bridge limit; large documents stay on the WASM renderer'),
        { code: 'NATIVE_RENDER_TOO_LARGE' },
      ))
    const releasedBytes = displaced?.reduce((total, queued) => total + queued.bytes, 0) ?? 0
    if (this.pendingBytes - releasedBytes + bytes > NATIVE_RENDER_MAX_PENDING_BYTES)
      return Promise.reject(Object.assign(
        new Error('Native render request byte budget exceeded'),
        { code: 'NATIVE_RENDER_BUSY' },
      ))
    if (buildChunkFrame) {
      try { frame = buildChunkFrame() }
      catch (error) { return Promise.reject(error) }
    }
    // Commit the queue change only after the new request passes every budget.
    this.nextId++
    if (displaced?.length) {
      for (const queued of displaced) {
        this.queue.splice(this.queue.indexOf(queued), 1)
        this.settle(queued, admissionError('SUPERSEDED', 'Native render request superseded'))
      }
    }
    return new Promise((resolve, reject) => {
      this.pendingBytes += bytes
      const request = {
        resolve, reject, kind, frame, bytes,
        timer: undefined, hardTimer: undefined, hardDeadline: 0,
        id, supersedable,
      }
      this.queue.push(request)
      this.flush()
      // Only guard stdin backpressure when nothing is actively pending.
      // Queued requests behind an active pending request start their per-request
      // timeout in flush() once actually dispatched to stdin.
      if (!this.closed && !this.pending && this.writeBlocked && this.queue[0] === request && !request.timer) {
        this.armTimers(request)
      }
    })
  }

  request(kind, msg, options = {}) {
    if (!this.uploadGate) return this.enqueueRequest(kind, msg, options)
    const supersedable = options?.supersedable === true
    const full = this.queueDepth + this.uploadWaiters.length >= NATIVE_RENDER_MAX_PENDING
    let displaced
    if (this.admission === 'coalesce' && (supersedable || full)) {
      displaced = this.uploadWaiters.filter(waiter => waiter.supersedable)
      if (!supersedable && displaced.length > 1) displaced.length = 1
    }
    if (full && !displaced?.length)
      return Promise.reject(admissionError('QUEUE_FULL', 'Native render queue full'))
    if (displaced?.length) {
      for (const stale of displaced) {
        const idx = this.uploadWaiters.indexOf(stale)
        if (idx >= 0) this.uploadWaiters.splice(idx, 1)
        this.waitingForUpload = this.uploadWaiters.length
        stale.settled = true
        stale.reject(admissionError('SUPERSEDED', 'Native render request superseded'))
      }
    }
    return new Promise((resolve, reject) => {
      const waiter = { kind, msg, options, supersedable, settled: false, resolve, reject }
      this.uploadWaiters.push(waiter)
      this.waitingForUpload = this.uploadWaiters.length
      void this.uploadGate.then(() => {
        if (waiter.settled) return
        const idx = this.uploadWaiters.indexOf(waiter)
        if (idx >= 0) this.uploadWaiters.splice(idx, 1)
        this.waitingForUpload = this.uploadWaiters.length
        waiter.settled = true
        if (this.closed) {
          reject(new Error('Bridge stopped'))
          return
        }
        this.enqueueRequest(kind, msg, options).then(resolve, reject)
      })
    })
  }

  async load(documentJson) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (typeof documentJson !== 'string' || !documentJson) throw new Error('Invalid document')
    const totalBytes = Buffer.byteLength(documentJson, 'utf8')
    if (totalBytes > this.maxDocumentBytes) {
      const error = new Error(`NATIVE_RENDER_TOO_LARGE: document (${totalBytes} bytes) exceeds ${this.maxDocumentBytes} byte limit`)
      error.code = 'NATIVE_RENDER_TOO_LARGE'
      throw error
    }
    // A queued upload retains the entire source before the first chunk
    // reaches the native worker. Reserve across the gate and every reply.
    const release = this.transferBudget?.reserve(totalBytes)
    try { return await this.#uploadDocument(documentJson, totalBytes) }
    finally { release?.() }
  }

  async #uploadDocument(documentJson, totalBytes) {
    if (!this.available) {
      // Do not replace an exited child until its stdout/close boundary settles.
      if (this.proc) throw new Error('Native render process is exiting')
      this.spawnProcess()
    }
    // Keep small documents on the single-frame fast path. Only switch to
    // chunked `loadChunk` transport when the document exceeds the safe chunk
    // threshold or its JSON-escaped single frame would exceed MAX_FRAME_BYTES.
    let useSingleFrame = totalBytes <= this.loadChunkBytes
    if (useSingleFrame && totalBytes * 6 + 256 > MAX_FRAME_BYTES) useSingleFrame = false
    if (useSingleFrame) {
      await this.request('loaded', { cmd: 'load', document: documentJson })
      return
    }
    const priorGate = this.uploadGate
    let releaseGate
    const gate = new Promise(resolve => { releaseGate = resolve })
    const chained = priorGate ? priorGate.then(() => gate) : gate
    this.uploadGate = chained
    try {
      if (priorGate) await priorGate
      if (this.closed || !this.available) throw new Error('Native render process is not running')
      const totalChunks = Math.ceil(totalBytes / this.loadChunkBytes)
      const uploadId = randomUUID()
      let index = 0
      for (const { slice, receivedBytes } of streamUtf8Chunks(documentJson, totalBytes, this.loadChunkBytes)) {
        const isLast = index === totalChunks - 1
        const reply = await this.enqueueRequest(isLast ? 'loaded' : 'loadChunkAck', {
          cmd: 'loadChunk',
          uploadId,
          index,
          totalChunks,
          totalBytes,
          chunk: '',
        }, { chunkBase64: slice.toString('base64') })
        if (!isLast) {
          if (reply.uploadId !== uploadId || reply.index !== index || reply.receivedBytes !== receivedBytes) {
            const error = new Error('Native render chunk acknowledgment mismatch')
            void this.stop(error)
            throw error
          }
        }
        index += 1
      }
    } finally {
      releaseGate()
      if (this.uploadGate === chained) this.uploadGate = undefined
    }
  }

  async frame(options, pan = 0, intent = 'exact') {
    // Only an explicit interactive preview is supersedable. Anything else,
    // including an unknown intent, keeps its queued position.
    if (intent !== 'preview' && intent !== 'exact') throw new Error('Invalid native render frame intent')
    const msg = await this.request('frame', { cmd: 'frame', options, pan }, { supersedable: intent === 'preview' })
    return { width: msg.width, height: msg.height, rgba: msg.rgba, stats: msg.stats, ...(this.protocol === 'frb1' ? { encoding: 'rgba8' } : {}) }
  }

  async patch(patchJson) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (typeof patchJson !== 'string' || !patchJson) throw new Error('Invalid document patch')
    const totalBytes = Buffer.byteLength(patchJson, 'utf8')
    if (totalBytes > this.maxDocumentBytes) {
      throw new NativeRenderBridgeError(
        'NATIVE_RENDER_TOO_LARGE',
        `NATIVE_RENDER_TOO_LARGE: patch (${totalBytes} bytes) exceeds ${this.maxDocumentBytes} byte limit`,
      )
    }
    const msg = await this.request('patched', { cmd: 'patch', patch: patchJson })
    return {
      full: Boolean(msg.full),
      bounds: msg.bounds,
      rects: msg.rects,
      translationOnly: msg.translationOnly,
    }
  }

  async applyInteractionTransforms(transforms) {
    if (this.closed) throw new Error('Native render bridge closed')
    if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms)) {
      throw new Error('Invalid interaction transforms')
    }
    const msg = await this.request('interactionTransformsApplied', { cmd: 'interactionTransforms', transforms })
    return { retained: Boolean(msg.retained) }
  }

  async stats() {
    const msg = await this.request('stats', { cmd: 'stats' })
    return msg.stats || {}
  }

  readFrameSlot(bytes) {
    if (!this.shm) return Promise.reject(new Error('Native render frame slot is unavailable'))
    return this.slotTransport.readFrameSlot(this.shm, bytes, () => !this.closed)
  }

  async releaseFrameSlot() {
    const slot = this.shm
    this.shm = undefined
    if (!slot) return
    // Stop rejects the frame first. A queued filesystem read still owns the
    // descriptor until its callback has run.
    if (this.slotRead) await this.slotRead.catch(() => {})
    await this.slotTransport.releaseFrameSlot(slot)
  }

  stop(error = new Error('Bridge stopped')) {
    if (this.stopping) return this.stopping
    this.closed = true
    const child = this.proc
    this.proc = undefined
    this.parts = []; this.bufferBytes = 0; this.binaryFrame = undefined; this.uploadGate = undefined
    if (this.pending) this.settle(this.pending, error)
    this.pending = undefined
    for (const request of this.queue) this.settle(request, error)
    this.queue = []
    for (const waiter of this.uploadWaiters.splice(0)) {
      if (!waiter.settled) {
        waiter.settled = true
        waiter.reject(error)
      }
    }
    this.waitingForUpload = 0
    // The slot waits for the child: Windows refuses to delete an open file and
    // the renderer may still be inside its last flush.
    const release = () => this.releaseFrameSlot()
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.stopping = release()
      return this.stopping
    }
    this.stopping = new Promise(resolve => {
      const useTreeKill = this.platform === 'win32' && Number.isInteger(child.pid) && child.pid > 0
      const force = setTimeout(() => child.kill('SIGKILL'), useTreeKill ? 5000 : 2000)
      force.unref()
      child.once('close', () => { clearTimeout(force); resolve() })
      // Stop is an ownership boundary: do not queue a graceful command behind
      // an expensive frame and leave a closed window's renderer alive.
      if (useTreeKill) {
        void this.killTree(child.pid).catch(() => {})
      } else {
        child.kill('SIGTERM')
      }
    }).then(release)
    return this.stopping
  }
}

/**
 * Register the native-render:* IPC handlers. `resourcesRoot` is the directory
 * that holds bin/design-render and fonts/NotoSansSC.ttf (dist in development,
 * process.resourcesPath when packaged). A missing binary is not fatal: the
 * handlers report { ok: false } and the renderer keeps its WASM worker path.
 */
function safeNativeRenderIpcError(error) {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned || hasHostPathOrOsError(cleaned)) return 'Native render request failed'
  if (error instanceof NativeRenderBridgeError) return cleaned.slice(0, 240)
  if (/^(?:Bridge stopped|Native render|Invalid document|Untrusted desktop IPC sender)/i.test(cleaned)) {
    return cleaned.slice(0, 240)
  }
  return 'Native render request failed'
}

function resolveElectronSharedTexture(override) {
  if (override !== undefined) return override
  try {
    const electron = createRequire(import.meta.url)('electron')
    return electron?.sharedTexture
  } catch {
    return undefined
  }
}

export function registerNativeRender(ipcMain, options) {
  const { resourcesRoot, cpuOnly = false, timeoutMs, gpuPreference, pipelineCacheDir, assertSender } = options
  const { binary, font } = nativeRenderPaths(resourcesRoot)
  const binaryPath = existsSync(binary) ? binary : undefined
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const wantAddon = options.nativeAddon !== undefined || nativeAddonEnabled(env)
  let loadedAddon
  if (wantAddon) {
    if (options.nativeAddon !== undefined) {
      loadedAddon = options.nativeAddon
    } else {
      const addonPath = resolveNativeAddonPath(resourcesRoot, env)
      loadedAddon = addonPath ? loadNativeAddon(addonPath) : undefined
    }
    if (!loadedAddon) reportNativeRenderError('native-render-addon')
  }
  if (!binaryPath && !loadedAddon) reportNativeRenderError('native-render-binary')
  const wantSharedTexture = Boolean(
    loadedAddon && (
      options.frameTransport === 'shared-texture' ||
      sharedTextureTransportEnabled(env, platform)
    ),
  )
  const sharedTextureApi = wantSharedTexture
    ? resolveElectronSharedTexture(options.sharedTexture)
    : undefined
  if (wantSharedTexture && !sharedTextureApi) {
    reportNativeRenderError('native-render-shared-texture')
  }
  const fontPath = existsSync(font) ? font : undefined
  const backend = cpuOnly ? 'cpu' : platform === 'darwin' ? 'metal' : 'auto'
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0))
    throw new Error('Invalid native render request timeout')
  let bridge
  let owner
  const retiring = new Set()
  const sharedTextureReceivers = new Set()
  const retire = () => {
    const previous = bridge
    bridge = undefined
    owner = undefined
    if (previous) {
      const done = previous.stop()
      retiring.add(done)
      void done.finally(() => retiring.delete(done))
    }
    return Promise.all([...retiring])
  }
  const owners = new Set()
  const observeOwner = event => {
    const sender = event.sender
    if (owner !== undefined && owner !== sender.id) void retire()
    owner = sender.id
    if (owners.has(sender.id)) return
    owners.add(sender.id)
    sender.once('destroyed', () => {
      owners.delete(sender.id)
      sharedTextureReceivers.delete(sender.id)
      if (owner === sender.id) void retire()
    })
    sender.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace && owner === sender.id) {
        sharedTextureReceivers.delete(sender.id)
        void retire()
      }
    })
  }
  const session = (requestedBackend = backend) => {
    const admission = selectNativeRenderAdmission(env.CORE_NATIVE_RENDER_ADMISSION)
    if (loadedAddon) {
      if (!bridge) bridge = new NativeAddonRenderBridge(loadedAddon, {
        fontPath,
        backend,
        cpuOnly,
        admission,
        transferBudget: options.transferBudget,
        sharedTextureApi,
        platform,
      })
      return bridge
    }
    if (!binaryPath) throw new NativeRenderBridgeError('NATIVE_RENDER_UNAVAILABLE', 'Native render binary is not installed')
    const { gpuWorkingBudgetMiB } = options
    if (!bridge) bridge = new NativeRenderProcess(binaryPath, fontPath, requestedBackend, {
      platform,
      protocol: env.CORE_NATIVE_RENDER_PROTOCOL,
      frameTransport: env.CORE_FRAME_TRANSPORT,
      spawnProcess: options.spawnProcess,
      admission,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(gpuPreference === undefined ? {} : { gpuPreference }),
      ...(gpuWorkingBudgetMiB === undefined ? {} : { gpuWorkingBudgetMiB }),
      transferBudget: options.transferBudget,
      ...(pipelineCacheDir === undefined ? {} : { pipelineCacheDir }),
      ...(typeof options.onDiagnostic === 'function' ? { onDiagnostic: options.onDiagnostic } : {}),
    })
    return bridge
  }
  const handle = (name, action) => {
    ipcMain.handle(`native-render:${name}`, async (event, ...args) => {
      try {
        assertSender?.(event)
        if (bridge?.closed) await retire()
        observeOwner(event)
        return { ok: true, ...(await action(event, ...args)) }
      } catch (error) {
        const code = typeof error?.code === 'string' ? { code: error.code } : {}
        return { ok: false, error: safeNativeRenderIpcError(error), ...code }
      }
    })
  }
  handle('load', async (event, documentJson) => {
    if (typeof documentJson !== 'string' || !documentJson) throw new Error('Invalid document')
    const active = session()
    const started = performance.now()
    try {
      await active.load(documentJson)
      return {}
    } catch (error) {
      if (!(active instanceof NativeRenderProcess) || !error || active.startupFailure !== error ||
          active !== bridge || owner !== event.sender.id) throw error
      // close has already settled all pipes. Do not resurrect an old owner,
      // extend the original idle deadline, or replay any mutation or frame.
      await active.stop()
      const remaining = Math.floor(active.timeoutMs - (performance.now() - started))
      if (remaining <= 0 || bridge !== active || owner !== event.sender.id || event.sender.isDestroyed?.()) throw error
      assertSender?.(event)
      bridge = undefined
      const next = session('dx12')
      const timer = setTimeout(() => { void next.stop(new Error('Native render timed out')) }, remaining)
      try {
        await next.load(documentJson)
        return { recovery: 'dx12-after-intel-vulkan-startup' }
      } finally { clearTimeout(timer) }
    }
  })
  handle('patch', async (_event, patchJson) => {
    if (typeof patchJson !== 'string' || !patchJson) throw new Error('Invalid document patch')
    const result = await session().patch(patchJson)
    return result && typeof result === 'object' ? result : {}
  })
  handle('interaction-transforms', async (_event, transforms) => {
    if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms)) {
      throw new Error('Invalid interaction transforms')
    }
    const result = await session().applyInteractionTransforms(transforms)
    return { retained: Boolean(result?.retained) }
  })
  handle('shared-texture-receiver', async (event, ready) => {
    if (typeof ready !== 'boolean') throw new Error('Invalid native render receiver state')
    if (ready) sharedTextureReceivers.add(event.sender.id)
    else sharedTextureReceivers.delete(event.sender.id)
    return { sharedTextureEnabled: Boolean(sharedTextureApi && loadedAddon) }
  })
  handle('frame', async (event, frameOptions, pan, intent, transport) => {
    const active = session()
    const panStep = typeof pan === 'number' ? pan : 0
    const frameIntent = intent === undefined ? 'exact' : intent
    if (transport !== undefined && transport !== 'rgba8' && transport !== 'shared-texture') {
      throw new NativeRenderBridgeError('INVALID_TRANSPORT', 'Unknown native render transport')
    }
    // The Windows NT-handle producer covers interactive RGBA8 only. Keep
    // automatic exact frames on the existing readback route even after a
    // receiver registers. Reject explicit incompatible transfers.
    const windowsExact = platform === 'win32' && frameIntent !== 'preview'
    if (windowsExact && transport === 'shared-texture') {
      throw new NativeRenderBridgeError('SHARED_TEXTURE_UNSUPPORTED', 'Windows shared textures require preview intent')
    }
    const useSharedTexture = !windowsExact && (
      transport === 'shared-texture' ||
      (transport === undefined && Boolean(sharedTextureApi) && sharedTextureReceivers.has(event.sender.id)))
    if (useSharedTexture) {
      if (!sharedTextureApi || typeof active.frameSharedTexture !== 'function') {
        throw new NativeRenderBridgeError(
          'SHARED_TEXTURE_UNSUPPORTED',
          'Native render shared-texture transport is not enabled on this host',
        )
      }
      const result = await active.frameSharedTexture(frameOptions, panStep, frameIntent, event.senderFrame)
      return { ...result, queueDepth: active.queueDepth }
    }
    const result = await active.frame(frameOptions, panStep, frameIntent)
    // The measured bridge depth lets an interactive caller close its own
    // admission loop without another round trip.
    return { ...result, queueDepth: active.queueDepth }
  })
  handle('stats', async () => ({ stats: await session().stats() }))
  handle('stop', async () => { await retire(); return {} })
  return retire
}
