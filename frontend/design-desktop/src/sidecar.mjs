import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { MAX_FRAME_BYTES } from './security.mjs'
import { DOCUMENT_TRANSFER_BYTES, documentChildEnvironment, assertDocumentSerialization } from './document-capacity.mjs'
import { documentWrites, DocumentFrameAssembler } from './document-transport.mjs'
import { SQLITE_OFFTHREAD_BYTES } from './workspace-sqlite-worker-host.mjs'
import { MAX_LANE_BYTES } from './transfer-budget.mjs'
import { killProcessTree } from './process-tree.mjs'
import { createNativePanicStderrScanner } from './lifecycle-watchdog.mjs'

function failure(code, message) {
  return Object.assign(new Error(message), { code })
}

/** Bounded NDJSON, no shell, sockets or renderer-selected executable. No automatic write retries. */
export const MAX_PENDING_BYTES = MAX_LANE_BYTES
// Reserve large result envelopes too; this is a wire/admission bound, not a JS RSS limit.
const responseReservations = new Map([
  ['large.scene', 64 * 1024], ['large.sceneRead', 768 * 1024], ['large.canvasLayout', 512 * 1024], ['large.canvasSnapshot', 512 * 1024], ['large.canvasPreview', 512 * 1024], ['large.openingView', 512 * 1024],
  // A 2 MiB JSON fragment is itself a string inside the RPC envelope: reserve
  // its worst-case quote/backslash escaping as well as bounded metadata.
  ['large.read', 4 * 1024 * 1024 + 64 * 1024], ['large.project', 4 * 1024 * 1024 + 64 * 1024], ['large.children', 512 * 1024],
  ['automation.audit.list', 256 * 1024], ['automation.task.list', 512 * 1024],
  ['sketch.inspect',MAX_FRAME_BYTES],['sketch.session.preview',MAX_FRAME_BYTES],
  ['open', DOCUMENT_TRANSFER_BYTES],
  ['recovery.read', DOCUMENT_TRANSFER_BYTES],
  ['workspace.open', DOCUMENT_TRANSFER_BYTES],
  ['workspace.nodes', DOCUMENT_TRANSFER_BYTES],
  ['workspace.openCurrent', DOCUMENT_TRANSFER_BYTES],
  ['workspace.restore', DOCUMENT_TRANSFER_BYTES],
  ['workspace.duplicateRevision', DOCUMENT_TRANSFER_BYTES],
  ['workspace.observe', 16 * 1024 * 1024],
  ['workspace.list', 8 * 1024 * 1024],
  ['workspace.emptyTrash', 2 * 1024 * 1024],
  ['fonts.list', 1024 * 1024],
  ['fonts.read', 32 * 1024 * 1024],
  ['workspace.revisions', 2 * 1024 * 1024],
  ['catalog.list', 32 * 1024 * 1024],
  ['catalog.scan', 2 * 1024 * 1024],
  ['plugin.storage.read', 8 * 1024 * 1024 + 64 * 1024],
])
const responseReservation = (method) => responseReservations.get(method) || 4096
const writeMethods = new Set(['automation.config.set', 'automation.audit.append', 'automation.task.put', 'sketch.session.resizeLegacyContainer', 'sketch.session.setTextOverride', 'sketch.session.setLeafFrame', 'sketch.session.saveAs', 'sketch.session.undo', 'sketch.session.redo', 'sketch.session.open', 'sketch.session.rename', 'sketch.session.close', 'save', 'recovery.write', 'recovery.remove', 'catalog.register', 'catalog.scan', 'workspace.commit', 'workspace.commitDelta', 'workspace.trash', 'workspace.purge', 'workspace.emptyTrash', 'workspace.restore', 'workspace.labelRevision', 'workspace.createMilestone', 'workspace.duplicateRevision'])
writeMethods.add('plugin.storage.write')

for(const method of ['large.open','large.apply','large.commitCanvas','large.sceneCommit','large.undo','large.redo','large.export'])writeMethods.add(method)
// Keep execution deadlines and cooperative cancellation on the same long-job set.
// Chunk reads are bounded control/data transfers, not another scene preparation.
const largeDocumentJobs = new Set(['sketch.session.open','sketch.session.saveAs','sketch.inspect','large.open','large.export','large.project','large.scene','large.canvasLayout','large.canvasSnapshot','large.apply','large.commitCanvas','large.sceneCommit','large.undo','large.redo'])
// Read-only enumeration jobs are safe to time out per request: the result is
// not a durable write, and the backend scan observes cooperative cancellation.
// A timed-out read never stops the sidecar; it gets a structured error and the
// next request proceeds (unless the process itself fails later).
const cancellableReads = new Set(['fonts.list'])

export class Sidecar extends EventEmitter {
  constructor(executable, recoveryDir, { timeoutMs = 30_000, startupTimeoutMs = 0, queueTimeoutMs = 600_000, spawnProcess = spawn, catalogDb, workspaceDb, pluginStorageDb, maxPendingBytes = MAX_PENDING_BYTES, transferBudget, sqliteCodec = null, platform = process.platform, killTree = killProcessTree } = {}) {
    super()
    this.platform = platform
    this.killTree = killTree
    if (!Number.isSafeInteger(maxPendingBytes) || maxPendingBytes < 1 || maxPendingBytes > MAX_PENDING_BYTES)
      throw new TypeError('Invalid aggregate request byte limit')
    this.queueTimeoutMs = Math.max(timeoutMs, queueTimeoutMs)
    this.timeoutMs = timeoutMs
    // Set only by the host for a newly launched SQLite backend. The first
    // reply or scheduling receipt ends startup for all subsequent requests.
    // A startup timeout fails only the waiting request without killing the
    // child: database recovery can still be making progress, and a later
    // request reuses that same process instead of restarting the work.
    this.startupTimeoutMs = Number.isSafeInteger(startupTimeoutMs) && startupTimeoutMs > 0
      ? Math.min(startupTimeoutMs, 150_000) : 0
    this.startupDeadline = this.startupTimeoutMs > 0
      ? performance.now() + this.startupTimeoutMs : 0
    this.startupPending = this.startupTimeoutMs > 0
    this.startupAwaitingReply = this.startupTimeoutMs > 0
    this.maxPendingBytes = maxPendingBytes
    this.transferBudget = transferBudget
    this.transferLeases = new Set()
    this.pendingBytes = 0
    this.admittedCount = 0
    this.writeQueue = []
    this.writeBlocked = false
    this.closing = false
    this.inputEnded = false
    this.pending = new Map()
    // Correlate late startup receipts without retaining expired request payloads.
    this.expiredStartupIds = new Set()
    this.parts = []
    this.assembler = new DocumentFrameAssembler(DOCUMENT_TRANSFER_BYTES)
    this.bufferBytes = 0
    this.stopped = false
    this.sqliteCodec = sqliteCodec
    this.decoding = undefined
    this.exited = false
    this.closed = false
    this.exitCode = null
    this.signalCode = null
    this.panicCode = undefined
    this.termination = null
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve
    })
    this.child = spawnProcess(executable, ['--recovery-dir', recoveryDir,
      ...(catalogDb ? ['--catalog-db', catalogDb] : []), ...(workspaceDb ? ['--workspace-db', workspaceDb] : []),
      ...(pluginStorageDb ? ['--plugin-storage-db', pluginStorageDb] : [])], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      // Do not pass Electron's node-mode or arbitrary dynamic-loader settings to the backend.
      env: documentChildEnvironment(Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(ELECTRON_|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(key),
        ),
      )),
    })
    this.child.stdout.on('error', () => this.fail(failure('BACKEND_UNAVAILABLE', 'Backend output closed')))
    // stdout already delivers a Buffer; reuse it instead of copying every chunk
    // (a large document response would otherwise be copied once more here).
    this.child.stdout.on('data', (chunk) => this.consume(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    const scanPanic = createNativePanicStderrScanner(({ code }) => { this.panicCode = code })
    this.child.stderr.on('data', scanPanic)
    this.child.stderr.once('end', scanPanic.flush)
    this.child.stderr.once('close', scanPanic.flush)
    this.child.stderr.on('error', () => {})
    this.child.stdin.on('drain', () => { this.writeBlocked = false; this.flushWrites() })
    this.child.stdin.on('error', () =>
      this.fail(failure('BACKEND_UNAVAILABLE', 'Backend input closed')),
    )
    this.child.on('error', () =>
      this.fail(failure('BACKEND_UNAVAILABLE', 'Backend could not start')),
    )
    this.child.on('exit', (code, signal) => {
      this.exited = true
      this.exitCode = code
      this.signalCode = signal
      this.exitDescription = `Backend exited (${code ?? signal})`
      // Wait for close: stdout can still contain the accurate commit response after exit.
    })
    this.child.on('close', () => {
      scanPanic.flush()
      this.closed = true
      this.exited = true
      // A complete reply can still be on the codec worker when EOF arrives.
      const finish = () => {
        // A rejection alone does not retire frames still owned by the child
        // or by its SQLite decode worker. Close is the last such boundary.
        for (const release of this.transferLeases) release()
        this.transferLeases.clear()
        this.resolveExit(true)
        const err = failure('BACKEND_UNAVAILABLE', this.exitDescription || 'Backend closed')
        if (this.exitCode !== null) err.exitCode = this.exitCode
        if (this.signalCode) err.signal = this.signalCode
        if (this.panicCode) err.panicCode = this.panicCode
        this.fail(err)
      }
      if (this.decoding) void this.decoding.then(finish, finish)
      else finish()
    })
  }

  consume(chunk) {
    if (this.stopped) return
    // Inspect each line independently, including a chunk containing several responses.
    let offset = 0
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.length : newline
      const part = chunk.subarray(offset, end)
      if (this.bufferBytes + part.length > MAX_FRAME_BYTES) {
        this.fail(failure('BACKEND_UNAVAILABLE', 'Backend frame exceeded limit'))
        return
      }
      this.parts.push(part)
      this.bufferBytes += part.length
      if (newline < 0) return
      // A complete line contained in one chunk can be decoded directly from its
      // subarray; only a line crossing chunks needs a joined copy.
      const line = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.bufferBytes)
      this.parts = []
      this.bufferBytes = 0
      offset = newline + 1
      this.enqueueLine(line)
    }
  }

  enqueueLine(line) {
    if (this.stopped) return
    // Preserve wire order, even when a control receipt follows a large response
    // in the same stdout read. Pause further reads while the codec owns a frame.
    let task
    try {
      task = this.decoding
        ? this.decoding.then(() => this.decodeLine(line))
        : this.decodeLine(line)
    } catch {
      this.fail(failure('BACKEND_UNAVAILABLE', 'Malformed backend response'))
      return
    }
    if (!task) return
    if (!this.decoding) this.child.stdout.pause?.()
    const current = this.decoding = task.catch(() => {
      this.fail(failure('BACKEND_UNAVAILABLE', 'Malformed backend response'))
    })
    void current.then(() => {
      if (this.decoding !== current) return
      this.decoding = undefined
      if (!this.stopped && !this.closed) this.child.stdout.resume?.()
    })
  }

  decodeLine(line) {
    if (this.stopped) return
    const frame = this.assembler.acceptParts(line)
    if (!frame) return
    const { parts, total } = frame
    if (this.sqliteCodec && total >= SQLITE_OFFTHREAD_BYTES) {
      const payload = parts.length === 1 ? parts[0] : parts
      return this.sqliteCodec.decodeResponse(payload).then(({ response }) => {
        if (!this.stopped) this.applyResponse(response)
      })
    }
    const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts, total)
    this.applyResponse(JSON.parse(bytes.toString('utf8')))
  }

  applyResponse(response) {
    this.startupDeadline = 0
    this.startupPending = false
    this.startupAwaitingReply = false
    if (Object.hasOwn(response, 'desktopScheduling')) {
      const event=response.desktopScheduling, pending=this.pending.get(event?.id)
      if(Object.keys(response).length!==1 || !event || Object.keys(event).length!==2 ||
        (!pending && !this.expiredStartupIds.has(event.id)) ||
        !['queued','running'].includes(event.phase)) throw Error('Invalid scheduling receipt')
      // A read we already timed out and cancelled may still report progress.
      if (!pending || pending.expired) return
      if(event.phase==='queued' && pending.phase!=='submitted' ||
        event.phase==='running' && pending.phase!=='queued') throw Error('Invalid scheduling receipt')
      clearTimeout(pending.timer);pending.phase=event.phase
      pending.timer=setTimeout(()=>{
        // Best-effort cancellation never fails the sidecar if the backend is wedged.
        if (pending.bestEffort) return this.expireControl(pending)
        // Scheduled read-only enumeration keeps the recoverable contract of the
        // unscheduled path; everything else must still fail closed.
        if (cancellableReads.has(pending.method)) return this.expireRead(pending)
        this.fail(failure('BACKEND_TIMEOUT',event.phase==='queued'?'Backend queue wait exceeded its bound':'Backend execution timed out; verify files before retrying'))
      }, event.phase==='queued'?this.queueTimeoutMs:this.executionTimeout(pending.method))
      return
    }
    if (!!response.error === Object.hasOwn(response, 'result')) throw new Error('Invalid response')
    if (this.expiredStartupIds.delete(response.id)) return
    const pending = this.pending.get(response.id)
    if (!pending) throw new Error('Invalid response')
    clearTimeout(pending.timer)
    if (pending.expired) {
      // The caller already received a structured timeout. Consume the late
      // reply so it cannot corrupt correlation and release its admission slot.
      this.pending.delete(response.id)
      pending.completed = true
      this.releaseBytes(pending)
      return
    }
    this.pending.delete(response.id)
    pending.completed = true
    this.releaseBytes(pending)
    if (response.error)
      pending.reject(
        failure(
          response.error.code || 'BACKEND_ERROR',
          response.error.message || 'Backend request failed',
        ),
      )
    else pending.resolve(response.result)
  }

  releaseBytes(pending) {
    if (!this.stopped && pending.completed && pending.written && !pending.released) {
      pending.released = true
      if (pending.release && this.transferLeases.delete(pending.release)) pending.release()
      this.pendingBytes -= pending.bytes
      this.admittedCount--
    }
  }

  hasPendingCancel() {
    for (const p of this.pending.values()) if (p.method === 'cancel') return true
    return false
  }

  flushWrites() {
    if (this.stopped || this.writeBlocked) return
    const stdin = this.child.stdin
    const corked = this.writeQueue.length > 0 && typeof stdin.cork === 'function' && typeof stdin.uncork === 'function'
    if (corked) stdin.cork()
    try {
      while (this.writeQueue.length && !this.writeBlocked && !this.stopped) {
        const queued = this.writeQueue[0]
        const { pending } = queued
        const frame = queued.next.value
        queued.next = queued.frames.next()
        if (queued.next.done) { this.writeQueue.shift(); pending.allQueued = true }
        pending.outstandingWrites++
        pending.sent = true
        try {
          const accepted = stdin.write(frame, (error) => {
            pending.outstandingWrites--
            pending.written = pending.allQueued && pending.outstandingWrites === 0
            this.releaseBytes(pending)
            if (error) this.fail(failure('BACKEND_UNAVAILABLE', 'Backend write failed'))
          })
          if (!accepted) this.writeBlocked = true
        } catch { this.fail(failure('BACKEND_UNAVAILABLE', 'Backend write failed')) }
      }
    } finally {
      if (corked) stdin.uncork()
    }
    if (this.closing && !this.writeQueue.length && !this.writeBlocked && !this.inputEnded) {
      this.inputEnded = true
      stdin.end()
    }
  }

  executionTimeout(method) {
    if (largeDocumentJobs.has(method)) return Math.max(this.timeoutMs, 600_000)
    // PNG bake stays in the renderer. Leave headroom over the Rust FFmpeg
    // timeout (180s) so a slow encode returns a structured error instead of
    // tripping the sidecar deadline and tearing down every pending request.
    if (method === 'video.encode') return Math.max(this.timeoutMs, 190_000)
    return this.timeoutMs
  }
  request(method, params = {}) {
    if (this.stopped || this.closing) return Promise.reject(failure('BACKEND_UNAVAILABLE', 'Backend unavailable'))
    // Prevent stalled/retrying read-only enumerations from stacking up and
    // exhausting the 8-slot admission queue needed by saves and health checks.
    if (cancellableReads.has(method)) {
      for (const existing of this.pending.values()) {
        if (existing.method !== method) continue
        if (existing.expired) {
          return Promise.reject(Object.assign(
            failure('BACKEND_TIMEOUT', 'Previous font catalog scan is still cancelling; wait briefly before retrying'),
            { recoverable: true },
          ))
        }
        return Promise.reject(Object.assign(
          failure('BUSY', 'Font catalog scan already in progress'),
          { recoverable: true },
        ))
      }
    }
    // Reserve one small control request for cancelling already-admitted work.
    // This cannot add a ninth data job or bypass its byte admission.
    const control = method === 'cancel' && typeof params.requestId === 'string' && this.pending.has(params.requestId) && !this.hasPendingCancel()
    if (this.admittedCount >= 8 && !control) return Promise.reject(failure('BUSY', 'Backend queue full'))
    const id = randomUUID()
    let frame, bytes, release
    try {
      const wireBytes = assertDocumentSerialization({ id, method, params, scheduling:true }, DOCUMENT_TRANSFER_BYTES)
      bytes = Math.max(wireBytes, responseReservation(method))
      if (this.pendingBytes + bytes > this.maxPendingBytes + (control ? 4096 : 0))
        return Promise.reject(failure('BUSY', 'Backend aggregate byte budget full'))
      release = this.transferBudget?.reserve(bytes)
      frame = Buffer.from(JSON.stringify({ id, method, params, scheduling:true }))
    } catch (error) {
      release?.()
      if (error?.code === 'BUSY') return Promise.reject(error)
      return Promise.reject(failure(/working-memory/.test(error.message) ? 'TOO_LARGE' : 'INVALID_REQUEST', error.message))
    }
    return this.enqueue(method, id, frame, bytes, { release })
  }

  responseReservation(method) {
    return responseReservation(method)
  }

  // `frame` is the JSON object without its newline. The caller already counted
  // `wireBytes` with the same admission walk the inline path uses.
  requestFrame(method, id, frame, wireBytes) {
    if (this.stopped || this.closing) return Promise.reject(failure('BACKEND_UNAVAILABLE', 'Backend unavailable'))
    if (this.admittedCount >= 8) return Promise.reject(failure('BUSY', 'Backend queue full'))
    if (typeof method !== 'string' || typeof id !== 'string' || id.length < 1 || id.length > 128 || this.pending.has(id) ||
        this.expiredStartupIds.has(id) || !Buffer.isBuffer(frame))
      return Promise.reject(failure('INVALID_REQUEST', 'Invalid prepared SQLite frame'))
    if (!Number.isSafeInteger(wireBytes) || wireBytes < 2 || frame.length > DOCUMENT_TRANSFER_BYTES || wireBytes > DOCUMENT_TRANSFER_BYTES)
      return Promise.reject(failure('TOO_LARGE', 'Document exceeds the available working-memory allowance'))
    const bytes = Math.max(frame.length, wireBytes, responseReservation(method))
    if (this.pendingBytes + bytes > this.maxPendingBytes) return Promise.reject(failure('BUSY', 'Backend aggregate byte budget full'))
    let release
    try { release = this.transferBudget?.reserve(bytes, frame) }
    catch (error) { return Promise.reject(error) }
    return this.enqueue(method, id, frame, bytes, { release })
  }

  enqueue(method, id, frame, bytes, { bestEffort = false, release } = {}) {
    // Bound late-reply correlation even if the child never finishes opening.
    if (this.expiredStartupIds.size + this.pending.size >= 64) {
      release?.()
      return Promise.reject(failure('BUSY', 'Backend startup backlog full'))
    }
    if (release) this.transferLeases.add(release)
    return new Promise((resolve, reject) => {
      const startupRemaining = this.startupPending && this.startupDeadline > 0
        ? Math.max(0, this.startupDeadline - performance.now()) : 0
      const timer = setTimeout(() => {
        if (bestEffort) return this.expireControl(pending)
        if (this.startupPending || this.startupAwaitingReply) return this.expireStartup(pending)
        if (cancellableReads.has(method)) return this.expireRead(pending)
        // A transmitted commit may have reached disk. Never claim rollback or retry it.
        this.fail(failure('BACKEND_TIMEOUT', 'Backend timed out; verify files before retrying'))
      }, Math.max(this.executionTimeout(method), startupRemaining))
      const pending = { id, resolve, reject, timer, bytes, release, method, bestEffort, phase:'submitted', sent: false, written: false, completed: false, allQueued: false, outstandingWrites: 0, expired: false }
      this.pendingBytes += bytes
      this.admittedCount++
      this.pending.set(id, pending)
      const frames = documentWrites(frame, id, MAX_FRAME_BYTES)
      this.writeQueue.push({ frames, next: frames.next(), pending })
      this.flushWrites()
    })
  }

  // The SQLite backend opens its workspace before it can read requests. A
  // slow recovery must not be killed mid-way and restarted from zero on the
  // next retry, so the waiting request gets a recoverable timeout while the
  // process stays alive. Retire the reservation once stdin releases its buffers;
  // only a transmitted id needs to survive until the late reply.
  expireStartup(pending) {
    pending.expired = true
    clearTimeout(pending.timer)
    this.startupDeadline = 0
    this.startupPending = false
    this.pending.delete(pending.id)
    if (pending.sent) {
      this.expiredStartupIds.add(pending.id)
    } else {
      this.writeQueue = this.writeQueue.filter(item => item.pending !== pending)
      pending.written = true
    }
    pending.completed = true
    this.releaseBytes(pending)
    const outcomeUnknown = pending.sent && writeMethods.has(pending.method)
    pending.reject(Object.assign(
      failure('BACKEND_TIMEOUT', 'Backend startup did not finish within the startup window'),
      { recoverable: !outcomeUnknown, ...(outcomeUnknown ? { outcomeUnknown: true } : {}) },
    ))
  }

  // A bounded read-only enumeration that exceeded its deadline fails only that
  // request with a structured recoverable error, asks the backend to cancel the
  // job, and keeps the sidecar serving. The late correlated reply is absorbed
  // in applyResponse so it cannot corrupt correlation or the admission ledger.
  expireRead(pending) {
    pending.expired = true
    clearTimeout(pending.timer)
    pending.reject(Object.assign(
      failure('BACKEND_TIMEOUT', 'Font catalog scan exceeded its bound; refresh the font list to retry'),
      { recoverable: true },
    ))
    this.sendBestEffortCancel(pending.id)
  }

  expireControl(pending) {
    pending.expired = true
    clearTimeout(pending.timer)
    pending.reject(Object.assign(
      failure('BACKEND_TIMEOUT', 'Backend cancellation timed out'),
      { recoverable: true },
    ))
  }

  sendBestEffortCancel(requestId) {
    if (this.stopped || this.closing) return
    if (typeof requestId !== 'string' || !this.pending.has(requestId)) return
    if (this.hasPendingCancel()) return
    const id = randomUUID()
    let frame, bytes
    try {
      const params = { requestId }
      const wireBytes = assertDocumentSerialization({ id, method: 'cancel', params, scheduling: true }, DOCUMENT_TRANSFER_BYTES)
      bytes = Math.max(wireBytes, responseReservation('cancel'))
      if (this.pendingBytes + bytes > this.maxPendingBytes + 4096) return
      frame = JSON.stringify({ id, method: 'cancel', params, scheduling: true })
    } catch { return }
    this.enqueue('cancel', id, Buffer.from(frame), bytes, { bestEffort: true }).catch(() => {})
  }

  async cancelLargeDocument() {
    const jobs = [...this.pending].filter(([, pending]) => largeDocumentJobs.has(pending.method))
    const results = []
    for (const [requestId] of jobs) results.push(await this.request('cancel', { requestId }))
    return { requested: jobs.length, running: results.some(result => result.running), cancelled: results.some(result => result.cancelled) }
  }

  fail(error) {
    if (this.stopped) return
    this.stopped = true
    this.parts = []
    this.bufferBytes = 0
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      const outcomeUnknown = pending.sent && writeMethods.has(pending.method)
      pending.reject(Object.assign(failure(error.code, error.message), {
        outcomeUnknown, ...(error.panicCode ? { panicCode: error.panicCode } : {}),
      }))
      // Prevent late writable callbacks from releasing the cleared ledger twice.
      pending.released = true
    }
    this.pending.clear()
    this.expiredStartupIds.clear()
    this.assembler.clear()
    this.writeQueue = []
    this.pendingBytes = 0
    this.admittedCount = 0
    void this.terminate()
    this.emit('unavailable', error)
  }

  waitForExit(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms)
      this.exitPromise.then(() => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  terminate() {
    if (this.termination) return this.termination
    if (this.closed) return Promise.resolve(true)
    this.termination = (async () => {
      if (this.platform === 'win32' && Number.isInteger(this.child.pid)) {
        if (!this.exited) await this.killTree(this.child.pid)
        if (await this.waitForExit(2_000)) return true
        if (!this.exited) this.child.kill('SIGKILL')
        return await this.waitForExit(2_000)
      }
      if (!this.exited) this.child.kill('SIGTERM')
      let timer
      const exited = await Promise.race([
        this.exitPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), 1_000)
        }),
      ])
      clearTimeout(timer)
      if (exited) return true
      if (!this.exited) this.child.kill('SIGKILL')
      const reaped = await Promise.race([
        this.exitPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), 2_000)
        }),
      ])
      clearTimeout(timer)
      return reaped
    })()
    return this.termination
  }

  async stop() {
    if (this.stopPromise) return this.stopPromise
    this.stopPromise = (async () => {
      if (this.stopped) return this.terminate()
      this.closing = true
      const hadPending = [...this.pending.values()].some(pending => !pending.expired)
      this.flushWrites()
      let timer
      const drained = await Promise.race([
        this.exitPromise,
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), hadPending ? this.timeoutMs : 100) }),
      ])
      clearTimeout(timer)
      if (drained) return true
      this.fail(failure('BACKEND_UNAVAILABLE', 'Backend shutdown interrupted; verify pending writes before retrying'))
      return this.terminate()
    })()
    return this.stopPromise
  }
}
