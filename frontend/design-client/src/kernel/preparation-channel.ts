import type { PreparationStateReceiptV1 } from './preparation-state'
import { KERNEL_ERROR_CODES } from './error-codes'
import { preparationProtocol, type PreparationMethod } from '../../../design-desktop/src/preparation-methods-v1'
export type { PreparationMethod }
export type PreparationProgress = { backendCode: 1 | 2; boundaryCode: number; boundaryDurationMs?: number; bridgeBoundaryAt?: number }
export type PreparationFontPayloadReport = { faces?: unknown; dropped?: unknown; bytes?: unknown }
export type PreparationReply = { progress?: PreparationProgress; bridgeBoundaryAt?: number; id: number; unpackedPoseBytes?: number; packedPoseSplit?: number; value?: unknown; settings?: string; encodedSrgb?: boolean; error?: string; fatal?: string; documentFork?: boolean; compileStats?:Record<string,unknown>; fontPayload?:PreparationFontPayloadReport; stateReceipt?: PreparationStateReceiptV1 | null }

const METHOD_CODES = new Map<PreparationMethod, number>(
  preparationProtocol.methods.map((method, index) => [method.name, index + 1]),
)
const MUTATING_METHODS = new Set<PreparationMethod>([
  'initialize',
  'load_document',
  'load_source_snapshot',
  'apply_document_patch_with_damage',
  'apply_interaction_transforms',
  'derive_document_v1',
  'reset_interaction_document',
])
type Diagnostics = { enabled: () => boolean; owner: () => number; record: (event: string, fields: Record<string, number | boolean>) => void }
type Job = { terminal?:MessagePort; cancellation?: Int32Array<SharedArrayBuffer>; cancellable?: boolean; owner?: number; queuedAt?: number; startedAt?: number; id: number; lane: string; method: PreparationMethod; args: unknown[]; guardedPatch?: boolean;
  resolve: (reply: PreparationReply) => void; reject: (error: Error) => void; cleanup?: () => void; cancelled?: boolean; backendCode?: number; boundaryCode?: number; diagnosticTimer?: ReturnType<typeof setTimeout> }
/** CPU preparation has its own event loop. Keep at most one physical job in
 * flight until its actual reply, including cooperative cancellation. Later packet
 * jobs remain here so superseded consumers can remove them before dispatch.
 * Document mutations, delta sessions and exact outputs are never cancellable.
 * Both physical backends execute one request at a time (the WASM worker chains
 * every message onto one promise queue; the native host forwards a single frame
 * to the Rust child), so a second in-flight job can never run in parallel —
 * with VITE_DESIGN_PARALLEL_TILE_COMPILE='1' a second slot opens only while
 * every in-flight job is a compile_gpu_packet and the queue head is one too.
 * Any other in-flight method (mutations, CPU frames, capability probes) fences
 * the whole queue: a queued compile must never outrun a mutation across
 * separate direct ports, where cross-port delivery order is not guaranteed. */
export class PreparationChannel {
  private sequence = 0
  private operationSequence = 0
  private receipts = new Map<string, PreparationStateReceiptV1>()
  private capability?: Promise<{ emptyDeltaDerivation: boolean; guardedPatchReceiptV1: boolean; nativeSourceSnapshot: boolean; bitmapRotationPatch: boolean }>
  private static readonly parallelCompiles = import.meta.env.VITE_DESIGN_PARALLEL_TILE_COMPILE === '1'
  private static readonly maxInFlight = 2
  private static mutates(method: PreparationMethod) {
    return MUTATING_METHODS.has(method)
  }
  private queuedCount() { return this.queued.length - this.queuedHead }
  private hasInFlightOnPort(port: MessagePort) {
    for (const job of this.inFlight.values()) if (job.terminal === port) return true
    return false
  }
  get idle(){return !this.closed&&!this.inFlight.size&&this.queuedHead>=this.queued.length}
  currentReceipt(lane: string): PreparationStateReceiptV1 | undefined {
    if (this.closed) return undefined
    for (const job of this.inFlight.values()) {
      if (job && MUTATING_METHODS.has(job.method) && job.lane === lane) return undefined
    }
    for (let i = this.queuedHead; i < this.queued.length; i++) {
      const job = this.queued[i]
      if (job && MUTATING_METHODS.has(job.method) && job.lane === lane) return undefined
    }
    return this.receipts.get(lane)
  }
  private capabilities() {
    if (this.capability) return this.capability
    const pending = this.request('canvas', 'preparation_capabilities_v1').then(reply => {
      const value = reply.value as { protocol?: unknown; emptyDeltaDerivation?: unknown; guardedPatchReceiptV1?: unknown;
        nativeSourceSnapshot?:unknown; bitmapRotationPatch?:unknown } | undefined
      return { emptyDeltaDerivation: value?.protocol === 1 && value.emptyDeltaDerivation === true,
        guardedPatchReceiptV1: value?.protocol === 1 && value.guardedPatchReceiptV1 === true,
        nativeSourceSnapshot:value?.protocol===1&&value.nativeSourceSnapshot===true,
        bitmapRotationPatch:value?.protocol===1&&value.bitmapRotationPatch===true }
    }, error => {
      const message = error instanceof Error ? error.message : String(error)
      if (!/DERIVATION_UNSUPPORTED|Unknown.*preparation method/i.test(message) && this.capability === pending) {
        this.capability = undefined
      }
      return { emptyDeltaDerivation: false, guardedPatchReceiptV1: false, nativeSourceSnapshot:false, bitmapRotationPatch:false }
    })
    this.capability = pending
    return pending
  }
  supportsDerivation(): Promise<boolean> { return this.capabilities().then(value => value.emptyDeltaDerivation) }
  supportsGuardedPatch(): Promise<boolean> { return this.capabilities().then(value => value.guardedPatchReceiptV1) }
  supportsNativeSource(): Promise<boolean> { return this.capabilities().then(value => value.nativeSourceSnapshot) }
  supportsBitmapRotationPatch(): Promise<boolean> { return this.capabilities().then(value => value.bitmapRotationPatch) }
  private static guardedPatch(job: Pick<Job, 'method' | 'args'>) {
    if (job.method !== 'apply_document_patch_with_damage' || job.args.length !== 2) return false
    const options = job.args[1]
    return !!options && typeof options === 'object' && !Array.isArray(options) &&
      Object.hasOwn(options, 'expectedBaseReceipt') &&
      (options as { expectedBaseReceipt?: unknown }).expectedBaseReceipt !== undefined
  }
  nextDerivationOperation() { return ++this.operationSequence }
  private readonly originChannelId = (() => { const words = crypto.getRandomValues(new Uint32Array(2)); return (words[0] & 0xffff) * 0x100000000 + words[1] })()
  private observedBackendCode = 0
  get diagnosticBackendCode() { return this.observedBackendCode }
  private closed?: Error
  private inFlight = new Map<number, Job>()
  private overlappedPreparations = 0
  private queued: (Job | undefined)[] = []
  private queuedHead = 0
  private terminalPort?: MessagePort
  private terminalReady=false
  private terminalDepth=0
  private canvasPatchPort?: MessagePort
  private canvasPatchReady=false
  private canvasCompilePort?: MessagePort
  private canvasCompileReady=false
  // The GPU work queue owns this pose. PreparationChannel dispatches one
  // physical call at a time across both ports (flag-gated second slot aside),
  // including aborted packets.
  async withPoseTransport<T>(work:()=>Promise<T>):Promise<T> {
    this.terminalDepth++
    try {return await work()} finally {this.terminalDepth--}
  }
  constructor(private port: MessagePort, private diagnostics?: Diagnostics, readonly hostFonts = false) {
    const receive=(event:MessageEvent,source:MessagePort)=>{
      if (!event?.data || typeof event.data !== 'object') return
      if(source===port && event.data.terminalPort instanceof MessagePort && !this.terminalPort){
        const direct:MessagePort=event.data.terminalPort;this.terminalPort=direct
        direct.onmessage=e=>{if(e.data?.terminalReady===true)this.terminalReady=true;else receive(e,direct)}
        const lost=()=>{
          this.terminalReady=false
          if(!this.closed && this.hasInFlightOnPort(direct)){
            this.port.postMessage({terminalTransportFailed:true})
            this.close(Error('Terminal preparation transport closed'))
          }
        }
        direct.addEventListener('close',lost);direct.onmessageerror=lost;direct.start();return
      }
      if(source===port && event.data?.canvasPatchPort instanceof MessagePort && !this.canvasPatchPort){
        const direct:MessagePort=event.data.canvasPatchPort;this.canvasPatchPort=direct
        direct.onmessage=e=>{if(e.data?.canvasPatchReady===true)this.canvasPatchReady=true;else receive(e,direct)}
        const lost=()=>{
          this.canvasPatchReady=false
          if(!this.closed && this.hasInFlightOnPort(direct)){
            this.port.postMessage({terminalTransportFailed:true})
            this.close(Error('Canvas patch preparation transport closed'))
          }
        }
        direct.addEventListener('close',lost);direct.onmessageerror=lost;direct.start();return
      }
      if(source===port && event.data?.canvasCompilePort instanceof MessagePort && !this.canvasCompilePort){
        const direct:MessagePort=event.data.canvasCompilePort;this.canvasCompilePort=direct
        direct.onmessage=e=>{if(e.data?.canvasCompileReady===true)this.canvasCompileReady=true;else receive(e,direct)}
        const lost=()=>{
          this.canvasCompileReady=false
          if(!this.closed && this.hasInFlightOnPort(direct)){
            this.port.postMessage({terminalTransportFailed:true})
            this.close(Error('Canvas compile preparation transport closed'))
          }
        }
        direct.addEventListener('close',lost);direct.onmessageerror=lost;direct.start();return
      }
      const reply = event.data as PreparationReply
      if (reply.fatal) {
        if(source===this.terminalPort || source===this.canvasPatchPort || source===this.canvasCompilePort)this.port.postMessage({terminalTransportFailed:true})
        this.close(new Error(reply.fatal));return
      }
      const job = this.inFlight.get(reply.id)
      if (!job || source!==(job.terminal??port)) return
      // Clocks carry their performance time origin: retain sender time separately
      // from this worker's receive timestamp. This is delivery/event-loop delay,
      // not Rust execution time. Invalid or clock-discontinuous ages are omitted.
      const bridgeTiming = (sentAt: unknown) => {
        if (typeof sentAt !== 'number' || !Number.isFinite(sentAt) || sentAt < 0 || sentAt > 1e15) return {}
        const age = performance.timeOrigin + performance.now() - sentAt
        return { bridgeBoundaryAt: sentAt, ...(age >= 0 && age <= 120000 ? { bridgeDeliveryMs: age } : {}) }
      }
      // Progress never completes the physical job, even after consumer cancellation.
      if ('progress' in reply) {
        const p = reply.progress
        if (p && (p.backendCode === 1 || p.backendCode === 2) && Number.isInteger(p.boundaryCode) && p.boundaryCode >= 1 && p.boundaryCode <= 16 &&
          (p.boundaryDurationMs === undefined || (Number.isFinite(p.boundaryDurationMs) && p.boundaryDurationMs >= 0 && p.boundaryDurationMs <= 120000))) {
          this.observedBackendCode = p.backendCode
          job.backendCode = p.backendCode; job.boundaryCode = p.boundaryCode
          if (this.diagnostics?.enabled())
            this.trace(job, 5, { ...bridgeTiming(p.bridgeBoundaryAt), backendCode: p.backendCode, boundaryCode: p.boundaryCode, ...(p.boundaryDurationMs === undefined ? {} : { boundaryDurationMs: p.boundaryDurationMs }) })
        }
        return
      }
      clearTimeout(job.diagnosticTimer)
      // Bounded, content-free host font transfer accounting. A dropped face
      // means the host fallback set did not fit its byte budget.
      const fontPayload = reply.fontPayload
      if (this.diagnostics?.enabled() && fontPayload && Number.isSafeInteger(fontPayload.faces) && Number.isSafeInteger(fontPayload.dropped) &&
          (fontPayload.faces as number) >= 0 && (fontPayload.faces as number) <= 64 &&
          (fontPayload.dropped as number) >= 0 && (fontPayload.dropped as number) <= 64)
        this.diagnostics?.record('preparation', { count: fontPayload.faces as number, dropped: fontPayload.dropped as number })
      if (this.diagnostics?.enabled()) {
        const geometry = reply.compileStats?.nativeGeometryMs, encode = reply.compileStats?.nativeEncodeMs
        this.trace(job, 4, {
          ...bridgeTiming(reply.bridgeBoundaryAt),
          durationMs: performance.now() - (job.startedAt ?? performance.now()),
          documentFork: reply.documentFork === true,
          ...(typeof geometry === 'number' && typeof encode === 'number' && reply.value instanceof Uint8Array ?
            {nativeGeometryMs: geometry, nativeEncodeMs: encode, scenePacketBytes: reply.value.byteLength} : {}),
        })
      }
      this.inFlight.delete(job.id)
      if (PreparationChannel.mutates(job.method)) {
        if (!reply.error && reply.stateReceipt) this.receipts.set(job.lane, reply.stateReceipt)
        else if (!(job.method === 'derive_document_v1' && reply.error) &&
          !(job.guardedPatch && (reply.error === 'STALE_BASE' || reply.error === 'PATCH_GUARD_SCHEMA'))) this.receipts.delete(job.lane)
      }
      job.cleanup?.()
      // A late packet owns only CPU bytes, never a GPU resource. Do not
      // publish it or admit it to a cache after the consumer was cancelled.
      if (!job.cancelled) {
        if (reply.error) job.reject(new Error(reply.error)); else job.resolve(reply)
      }
      this.dispatch()
    }
    port.onmessage=event=>receive(event,port)
    port.onmessageerror = () => this.close(new Error('CPU preparation response could not be decoded'))
    port.start()
  }
  request(lane: string, method: PreparationMethod, args: unknown[] = [], signal?: AbortSignal): Promise<PreparationReply> {
    if (this.closed) return Promise.reject(this.closed)
    if (signal && method !== 'compile_gpu_packet' && method !== 'render_cpu_frame') return Promise.reject(new Error('Only stateless packet preparation and CPU frame rendering can be cancelled'))
    if (signal?.aborted) return Promise.reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
    if (this.queuedCount() + this.inFlight.size >= 128) return Promise.reject(new Error('CPU preparation request budget exceeded'))
    return new Promise((resolve, reject) => {
      const job: Job = { id: ++this.sequence, lane, method, args, resolve, reject, cancellable: !!signal }
      job.guardedPatch = PreparationChannel.guardedPatch(job)
      if(this.terminalDepth && this.terminalReady && lane==='interaction' &&
          (method==='apply_interaction_transforms'||method==='compile_gpu_packet'||
           method==='apply_document_patch_with_damage'&&args.length===1))job.terminal=this.terminalPort
      else if(import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && this.canvasPatchReady &&
          lane==='canvas' && method==='apply_document_patch_with_damage')job.terminal=this.canvasPatchPort
      else if(import.meta.env.VITE_DESIGN_CANVAS_COMPILE_PORT !== '0' && this.canvasCompileReady &&
          lane==='canvas' && method==='compile_gpu_packet' &&
          (args.length===1 || (args.length===2 && (args[1]===2 || args[1]===3))))job.terminal=this.canvasCompilePort
      if (signal && !job.terminal && typeof SharedArrayBuffer !== 'undefined') job.cancellation = new Int32Array(new SharedArrayBuffer(4))
      if (this.diagnostics?.enabled()) { job.owner = this.diagnostics.owner(); job.queuedAt = performance.now() }
      this.trace(job, 1)
      if (signal) {
        const cancel = () => {
          job.cancelled = true
          // The store is the cancel for every flag reader; the notify wakes the
          // host's Atomics.waitAsync waiter, which resolves on notify only.
          if (job.cancellation) { Atomics.store(job.cancellation, 0, 1); Atomics.notify(job.cancellation, 0) }
          else if (this.inFlight.get(job.id) === job) (job.terminal??this.port).postMessage({ cancel: job.id })
          this.trace(job, 3)
          const index = this.queued.indexOf(job, this.queuedHead)
          if (index >= 0) {
            this.queued.splice(index, 1)
            if (this.queuedHead >= this.queued.length) { this.queued.length = 0; this.queuedHead = 0 }
          }
          job.cleanup?.()
          reject(new Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
          // Keep an active job as the transport fence until its actual reply.
        }
        signal.addEventListener('abort', cancel, { once: true })
        job.cleanup = () => signal.removeEventListener('abort', cancel)
      }
      if (PreparationChannel.mutates(method) && method !== 'derive_document_v1' && !job.guardedPatch) {
        this.receipts.delete(lane)
      }
      this.queued.push(job)
      this.dispatch()
    })
  }
  private trace(job: Job, phase: number, extra: Record<string, number | boolean> = {}) {
    if (!this.diagnostics?.enabled()) return
    this.diagnostics.record('preparation', { originChannelId: this.originChannelId, requestId: job.owner ?? 0, preparationId: job.id, methodCode: METHOD_CODES.get(job.method) ?? 0, phase, channel: job.lane === 'interaction' ? 1 : 0, queueDepth: this.queuedCount(), activePreparationId: this.inFlight.values().next().value?.id ?? 0, overlappedPreparations: this.overlappedPreparations, superseded: job.cancelled === true, backendCode: job.backendCode ?? 0, boundaryCode: job.boundaryCode ?? 0, ...extra })
  }
  private watch(job: Job, sample = 0) {
    if (!this.diagnostics?.enabled() || sample >= 8) return
    job.diagnosticTimer = setTimeout(() => {
      if (this.inFlight.get(job.id) !== job || this.closed) return
      this.trace(job, 6, { durationMs: performance.now() - (job.startedAt ?? performance.now()), count: sample + 1 })
      this.watch(job, sample + 1)
    }, 1000 * 2 ** sample)
    ;(job.diagnosticTimer as unknown as { unref?: () => void }).unref?.()
  }
  private dispatch() {
    if (this.closed) return
    const job = this.queuedHead < this.queued.length ? this.queued[this.queuedHead] : undefined
    if (!job) return
    const overlapped = this.inFlight.size > 0
    // Overlap is only ever compile-over-compile. Any other in-flight method
    // (mutations, CPU frames, capability probes) fences the queue head, so a
    // queued compile can never be dispatched onto a different direct port
    // than an in-flight mutation and execute ahead of it on the backend.
    if (overlapped) {
      if (!PreparationChannel.parallelCompiles || job.method !== 'compile_gpu_packet' ||
          this.inFlight.size >= PreparationChannel.maxInFlight) return
      for (const inFlightJob of this.inFlight.values()) {
        if (inFlightJob.method !== 'compile_gpu_packet') return
      }
    }
    this.queued[this.queuedHead++] = undefined
    if (this.queuedHead === this.queued.length) {
      this.queued.length = 0
      this.queuedHead = 0
    } else if (this.queuedHead >= 32 && this.queuedHead * 2 >= this.queued.length) {
      this.queued = this.queued.slice(this.queuedHead)
      this.queuedHead = 0
    }
    if (overlapped) this.overlappedPreparations++
    // All direct native ports (pose terminalPort, canvasCompilePort,
    // canvasPatchPort) are single-flight on the host and reject a second
    // concurrent request with an error, so an overlapped compile targeting an
    // already-busy direct port falls back to the generic port whose host queue
    // accepts it (both backends still execute one compile at a time).
    if (overlapped && job.terminal && this.hasInFlightOnPort(job.terminal)) job.terminal = undefined
    this.inFlight.set(job.id, job)
    if (this.diagnostics?.enabled()) {
      job.startedAt = performance.now()
      this.trace(job, 2, { waitMs: (job.startedAt ?? 0) - (job.queuedAt ?? 0) })
    }
    this.watch(job)
    if((job.terminal===this.terminalPort && !this.terminalReady) ||
        (job.terminal===this.canvasPatchPort && !this.canvasPatchReady) ||
        (job.terminal===this.canvasCompilePort && !this.canvasCompileReady))job.terminal=undefined
    try {
      (job.terminal??this.port).postMessage({ id: job.id, lane: job.lane, method: job.method, args: job.args, ...(job.cancellable ? { cancellable: true, cancellation: job.cancellation?.buffer } : {}), ...(this.diagnostics?.enabled() ? { diagnostics: { originChannelId: this.originChannelId, requestId: job.owner ?? 0 } } : {}) })
      // Structured clone already captured the payload. Release these references
      // so a long or cancelled physical call cannot pin document/JSON copies.
      job.args = []
    }
    catch (error) {
      clearTimeout(job.diagnosticTimer); this.trace(job, 7, { reasonCode: 1 }); this.inFlight.delete(job.id); job.cleanup?.(); job.reject(error as Error); this.dispatch()
    }
  }
  close(error = new Error('CPU preparation closed')) {
    this.closed = error
    this.receipts.clear()
    this.terminalReady=false;this.terminalPort?.close()
    this.canvasPatchReady=false;this.canvasPatchPort?.close()
    this.canvasCompileReady=false;this.canvasCompilePort?.close()
    this.port.close()
    for (const job of this.inFlight.values()) { clearTimeout(job.diagnosticTimer); this.trace(job, 7, { reasonCode: 2 }); job.cleanup?.(); job.reject(error) }
    for (let i = this.queuedHead; i < this.queued.length; i++) {
      const job = this.queued[i]
      if (!job) continue
      clearTimeout(job.diagnosticTimer); this.trace(job, 7, { reasonCode: 2 }); job.cleanup?.(); job.reject(error)
    }
    this.inFlight.clear(); this.queued = []; this.queuedHead = 0
  }
}
