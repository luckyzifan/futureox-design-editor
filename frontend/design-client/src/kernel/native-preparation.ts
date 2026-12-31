import type { DesktopBridge } from '../desktop'
import { recordLocalError } from '../local-diagnostics'
import type { PreparationMethod } from './preparation-channel'
import { CancellationPoll } from './cancellation-poll'
import { subscribePowerState } from './power-source'

/** Electron wraps rejected ipcRenderer.invoke calls in a transport-shaped
 * prefix. Never surface that wrapper as a user-visible render error. */
export function sanitizePreparationTransportError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const cleaned = raw
    .replace(/^(?:Error:\s*)*Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    .replace(/^Error:\s*/, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 512)
  return new Error(cleaned || 'Native preparation failed')
}

/** Move exact binary replies; copy a subview once so its backing pool stays
 * with the sender. Cloning a subview would also clone the unrelated pool. */
function exactReply(value: unknown): { value: unknown; transfer: ArrayBuffer[] } {
  if (!ArrayBuffer.isView(value)) return { value, transfer: [] }
  const buffer = value.buffer
  if ((typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer) || !(buffer instanceof ArrayBuffer)) {
    return { value, transfer: [] }
  }
  if (value.byteOffset === 0 && value.byteLength === buffer.byteLength) return { value, transfer: [buffer] }
  const copy = new Uint8Array(buffer, value.byteOffset, value.byteLength).slice()
  const Ctor = value.constructor as { new (buffer: ArrayBuffer): ArrayBufferView }
  return { value: value instanceof DataView ? new DataView(copy.buffer) : new Ctor(copy.buffer), transfer: [copy.buffer] }
}

/** Atomics.waitAsync is ES2024 and this project's lib stops at ES2022, so the
 * slice used here is declared locally and read dynamically: older runtimes lack
 * it. `not-equal` returns synchronously when the location already differs. */
type WaitAsync = (flag: Int32Array, index: number, expected: number) => { async: false; value: 'not-equal' } | { async: true; value: Promise<'ok' | 'timed-out'> }
const waitAsync = () => (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync

type NativeMessage = {
  id: number
  lane: string
  method: PreparationMethod
  args: unknown[]
  diagnostics?: { originChannelId: number; requestId: number }
  cancellable?: boolean
  cancellation?: SharedArrayBuffer
  cancel?: number
  terminalTransportFailed?: boolean
}

/** Transport only: the preload sends jobs to a host Node worker + Rust child.
 * Browser builds retain their WASM preparation worker. GPU objects stay local. */
export function connectNativePreparation(
  bridge: NonNullable<DesktopBridge['preparation']>,
  port: MessagePort,
  onFailure?: (error: Error) => void,
  record?: (fields: Record<string, number>) => void,
  options?: { interactivePorts?: boolean; takeDocumentSource?: (id: number) => string | undefined },
) {
  let closed = false
  const active = new Map<number, { cancel: () => void; settle: () => void }>()
  // Armed shared-flag polls re-time themselves on a host power transition;
  // nothing polls while no cancellable job waits for its reply.
  const polls = new Set<CancellationPoll>()
  const stopPower = subscribePowerState(() => { for (const poll of polls) poll.rearm() })
  const failed = (error: unknown) => {
    if (closed) return
    const failure = sanitizePreparationTransportError(error)
    port.postMessage({ fatal: failure.message })
    onFailure?.(failure)
  }
  const session = bridge.open()
  let sessionOwner: string | undefined
  session.then(owner => { sessionOwner = owner }, () => {})
  session.catch(failed)
  const interactivePorts = options?.interactivePorts !== false
  if (interactivePorts && bridge.terminalPortV1) void session.then(owner => {
    if (closed) return
    const direct = new MessageChannel()
    try {
      window.postMessage({ type:'futureox-terminal-port-v1', session:owner }, window.location.origin, [direct.port1])
      port.postMessage({ terminalPort:direct.port2 }, [direct.port2])
    } catch { direct.port1.close(); direct.port2.close() }
  }, () => {})
  if (interactivePorts && import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && bridge.canvasPatchPortV1) void session.then(owner => {
    if (closed) return
    const direct = new MessageChannel()
    try {
      window.postMessage({ type: 'futureox-canvas-patch-port-v1', session: owner }, window.location.origin, [direct.port1])
      port.postMessage({ canvasPatchPort: direct.port2 }, [direct.port2])
    } catch { direct.port1.close(); direct.port2.close() }
  }, () => {})
  if (interactivePorts && import.meta.env.VITE_DESIGN_CANVAS_COMPILE_PORT !== '0' && bridge.canvasCompilePortV1) void session.then(owner => {
    if (closed) return
    const direct = new MessageChannel()
    try {
      window.postMessage({ type: 'futureox-canvas-compile-port-v1', session: owner }, window.location.origin, [direct.port1])
      port.postMessage({ canvasCompilePort: direct.port2 }, [direct.port2])
    } catch { direct.port1.close(); direct.port2.close() }
  }, () => {})
  // Resolve one-shot references in a synchronous frame. A local source
  // string in the async handler can outlive its block through the next await.
  const documentArgs = (lane: string, args: unknown[]) => {
    if (typeof args[0] === 'string') return args
    const ref = args[0] as { documentSource: number; units: number } | null
    if (lane !== 'canvas' || args.length !== 1 || !ref || Object.keys(ref).length !== 2 ||
        !Number.isSafeInteger(ref.documentSource) || !Number.isSafeInteger(ref.units))
      throw Error('Invalid native document source reference')
    const source = options?.takeDocumentSource?.(ref.documentSource)
    if (source === undefined || source.length !== ref.units) throw Error('Stale native document source reference')
    return [source]
  }
  port.onmessage = async (event: MessageEvent<NativeMessage> | null) => {
    if (!event) return
    if (event.data?.terminalTransportFailed) { failed(Error('Terminal preparation transport closed')); return }
    if (event.data.cancel) { active.get(event.data.cancel)?.cancel(); return }
    const { id, lane, method, diagnostics, cancellable, cancellation } = event.data
    let args: unknown[] | undefined = event.data.args
    // The event also owns the wire args, even after resolving a reference.
    event = null
    let cancellationPoll: CancellationPoll | undefined
    let owner: string | undefined, cancelled = false, notified = false, settled = false
    const cancellationId = cancellable && (method === 'compile_gpu_packet' || method === 'render_cpu_frame') ? id : undefined
    const flag = typeof SharedArrayBuffer !== 'undefined' && cancellation instanceof SharedArrayBuffer && cancellation.byteLength === 4 ? new Int32Array(cancellation) : undefined
    // The {cancel} control message wakes this handler directly, so cancellable
    // jobs without a shared flag keep no timer at all while they wait. A shared
    // cancellation flag (present only where SharedArrayBuffer is exposed) is
    // watched through Atomics.waitAsync: the writer stores 1 and then notifies,
    // and the waiter resolves on that notify only, never on the value change by
    // itself. waitAsync compares the value and registers the waiter as one
    // atomic step, so a cancel that landed earlier reads back as 'not-equal'
    // rather than being lost. The 4ms poll remains only as the fallback for a
    // missing, throwing or rejecting waitAsync. The fence is unchanged: the
    // request is registered before any cancel reaches the bridge, and the real
    // reply still retires the job.
    const notifyCancel = () => {
      if (!cancelled || notified || settled || closed || cancellationId === undefined || owner === undefined) return
      notified = true
      void bridge.cancel?.(owner, cancellationId).catch(failed)
    }
    const settle = () => {
      if (settled) return
      settled = true
      if (cancellationPoll) polls.delete(cancellationPoll)
      cancellationPoll?.stop()
      cancellationPoll = undefined
    }
    active.set(id, { cancel: () => { cancelled = true; notifyCancel() }, settle })
    const receivedAt = diagnostics ? performance.now() : 0
    const boundary = (boundaryCode: number) => {
      const bridgeBoundaryAt = performance.timeOrigin + performance.now()
      if (diagnostics && !closed) {
        try { record?.({ originChannelId: diagnostics.originChannelId, requestId: diagnostics.requestId, preparationId: id,
          channel: lane === 'interaction' ? 1 : 0, phase: 5, backendCode: 2, boundaryCode, bridgeBoundaryAt }) } catch { /* Diagnostics never fail transport. */ }
      }
      return bridgeBoundaryAt
    }
    const progress = (boundaryCode: number) => {
      if (!diagnostics || closed) return
      const bridgeBoundaryAt = boundary(boundaryCode), elapsed = performance.now() - receivedAt
      if (diagnostics && !closed) port.postMessage({ id, progress: { backendCode: 2, boundaryCode, bridgeBoundaryAt, ...(elapsed <= 120000 ? { boundaryDurationMs: elapsed } : {}) } })
    }
    progress(1)
    try {
      owner = await session
      if (closed) return
      if (method === 'load_document') args = documentArgs(lane, args)
      progress(5)
      const poll = () => {
        if (flag && !cancelled && Atomics.load(flag, 0)) {
          cancelled = true
          notifyCancel()
        }
      }
      const pending = bridge.request(owner, { lane, method, args, ...(cancellationId === undefined ? {} : { cancellationId }), ...(diagnostics ? { diagnostics: { originChannelId: diagnostics.originChannelId, requestId: diagnostics.requestId, preparationId: id } } : {}) })
      // The IPC call has its own request. Drop the local reference before
      // suspending on the native job, without mutating the bridge's array.
      args = undefined
      // The host matches cancels only against already-registered pending jobs,
      // so the request must be issued before any cancel. Everything from the
      // await above to the reply is synchronous: a cancel that arrived while
      // the session opened is flushed here, later ones via active.get(...).cancel.
      notifyCancel()
      if (cancellationId !== undefined && flag) {
        const startPolling = () => {
          if (settled || cancelled || cancellationPoll) return
          cancellationPoll = new CancellationPoll()
          polls.add(cancellationPoll)
          cancellationPoll.arm(poll)
          poll()
        }
        const wake = (waiter: WaitAsync): void => {
          if (settled || cancelled) return
          let wait: ReturnType<WaitAsync>
          try { wait = waiter(flag, 0, 0) } catch { return startPolling() }
          // 'not-equal' is the only synchronous outcome: the flag was set first.
          if (!wait.async) { cancelled = true; notifyCancel(); return }
          void wait.value.then(() => {
            if (settled || cancelled) return
            // A wake reports the writer's notify, never the value: re-read the
            // flag. Re-arming returns before waiting again, so a spurious wake
            // cannot spin.
            if (Atomics.load(flag, 0)) { cancelled = true; notifyCancel() } else wake(waiter)
          }, startPolling)
        }
        const waiter = waitAsync()
        if (waiter) wake(waiter); else startPolling()
      }
      const reply = await pending
      progress(6)
      if (closed) return
      const exact = exactReply(reply.value)
      const bridgeBoundaryAt = diagnostics ? boundary(13) : undefined
      port.postMessage({ ...reply, id, value: exact.value, ...(bridgeBoundaryAt === undefined ? {} : { bridgeBoundaryAt }) }, exact.transfer)
      if (diagnostics) boundary(14)
    } catch (error) {
      // Application errors arrive as replies. An IPC rejection means the
      // transport failed: retire the session without replaying this job.
      if (method === 'preparation_capabilities_v1') port.postMessage({ id, error: 'DERIVATION_UNSUPPORTED' })
      else failed(error)
    } finally { settle(); active.delete(id) }
  }
  port.start()
  const close = () => {
    if (closed) return
    closed = true; port.close()
    stopPower()
    // In-flight jobs must not keep waking the thread or fire late cancels.
    for (const pending of active.values()) pending.settle()
    for (const poll of polls) poll.stop()
    polls.clear()
    // Release an admitted host session in this cleanup turn. Deferring the
    // close to session.then(...) let a replacement surface open its session
    // first on the same React commit, transiently exceeding the host's
    // four-session budget and stranding the new surface with a blank canvas.
    if (sessionOwner !== undefined) {
      void Promise.resolve(bridge.close(sessionOwner)).catch(error => recordLocalError('runtime', error, 'OPERATION_FAILED'))
      return
    }
    void session.then(owner => bridge.close(owner)).catch(error => recordLocalError('runtime', error, 'OPERATION_FAILED'))
  }
  const serialize = async (value: unknown): Promise<string> => {
    const owner = await session.catch(error => {
      const failure = sanitizePreparationTransportError(error)
      failed(failure)
      throw failure
    })
    if (closed) throw Error('Native preparation closed')
    const pending = bridge.request(owner, { lane: 'canvas', method: 'serialize', args: [value] }).catch(error => {
      const failure = sanitizePreparationTransportError(error)
      failed(failure)
      throw failure
    })
    // As above, keep the pending reply without pinning the document graph.
    value = undefined
    const reply = await pending
    if (reply.error) throw Error(reply.error)
    if (typeof reply.value !== 'string') throw Error('Invalid native serialization response')
    return reply.value
  }
  return { close, serialize }
}
