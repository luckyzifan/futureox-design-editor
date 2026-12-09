import type { DisplayEncodeReply, DisplayEncodeRequest, DisplayEncodeSpace } from './display-encode'
import { FloatDisplayError } from './float-canvas-configuration'

/** Content-free, bounded counters for an encode channel (diagnostic rule 4:
 * numbers only — never document, node, path, payload or raw error text). */
export type DisplayEncodeCounters = Readonly<{
  encodedFrames: number
  droppedFrames: number
  maxQueueDepth: number
}>

/** Identity of one presenter's serial present stream on the shared worker.
 * The progressive surface forks one presenter per tile and presents those
 * tiles concurrently, so backpressure is scoped to a lane: a frame only ever
 * supersedes an older unsettled frame of the same presenter. */
export type DisplayEncodeLane = object

type Pending = {
  lane: DisplayEncodeLane
  resolve: (half: Uint16Array) => void
  reject: (error: unknown) => void
  settled: boolean
}

/** One channel per device group: the presenters forked from one device share
 * one encode Worker (ColorPresenter keeps it on its shared reference bag and
 * disposes it with the last presenter). Backpressure is strict
 * latest-frame-only per lane: a newer `encode` supersedes every older
 * unsettled request of the same lane, which is rejected with a structured
 * 'encode-superseded' FloatDisplayError — never resolved with pixels that
 * must not be written. Requests of other lanes stay pending; the worker holds
 * at most one frame per presenter. Worker failures (message failure, worker
 * error, dispose) reject outstanding and future requests through the existing
 * FloatDisplayError semantics, so presentation fails closed to the exact SDR
 * byte path instead of ever showing wrong colours. */
export class DisplayEncodeChannel {
  static create(): DisplayEncodeChannel {
    return new DisplayEncodeChannel(
      new Worker(new URL('./display-encode-worker.ts', import.meta.url), { type: 'module' }),
    )
  }

  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private readonly counts = { encodedFrames: 0, droppedFrames: 0, maxQueueDepth: 0 }
  private dead: FloatDisplayError | undefined

  private constructor(private readonly worker: Worker) {
    worker.onmessage = (event: MessageEvent) => this.receive(event.data as DisplayEncodeReply)
    worker.onerror = () =>
      this.fail(new FloatDisplayError('显示编码 Worker 失败', 'encode-worker-error'))
  }

  encode(
    lane: DisplayEncodeLane,
    linear: Float32Array,
    settingsJson: string,
    space: DisplayEncodeSpace,
  ): Promise<Uint16Array> {
    if (this.dead) return Promise.reject(this.dead)
    for (const [id, pending] of this.pending)
      if (pending.lane === lane) this.supersede(id, pending)
    const id = ++this.nextId
    return new Promise<Uint16Array>((resolve, reject) => {
      this.pending.set(id, { lane, resolve, reject, settled: false })
      this.counts.maxQueueDepth = Math.max(this.counts.maxQueueDepth, this.pending.size)
      // A private copy keeps caller-owned buffers usable (a tile's linear
      // bytes can be presented again); the copy's ownership transfers to the
      // worker, so the main thread does not hold linear bytes during encode.
      const copy = linear.slice()
      const request: DisplayEncodeRequest = { id, linear: copy, settingsJson, space }
      try {
        this.worker.postMessage(request, { transfer: [copy.buffer as ArrayBuffer] })
      } catch {
        this.pending.delete(id)
        reject(new FloatDisplayError('显示编码 Worker 不可用', 'encode-worker-unavailable'))
      }
    })
  }

  private supersede(id: number, pending: Pending) {
    this.pending.delete(id)
    pending.settled = true
    this.counts.droppedFrames++
    pending.reject(new FloatDisplayError('显示编码帧已被最新帧取代', 'encode-superseded'))
  }

  private receive(reply: DisplayEncodeReply) {
    const pending = this.pending.get(reply.id)
    if (!pending || pending.settled) return // superseded or stale reply: release the payload
    this.pending.delete(reply.id)
    pending.settled = true
    const half = reply.half
    if (!reply.failure && half) {
      this.counts.encodedFrames++
      pending.resolve(half)
    } else {
      pending.reject(new FloatDisplayError('显示编码失败', reply.failure ?? 'encode-failed'))
    }
  }

  private fail(error: FloatDisplayError) {
    this.dead = error
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      pending.settled = true
      pending.reject(error)
    }
  }

  counters(): DisplayEncodeCounters {
    return { ...this.counts }
  }

  dispose() {
    this.fail(new FloatDisplayError('浮点显示设备已关闭', 'device-lost'))
    this.worker.onmessage = null
    this.worker.onerror = null
    this.worker.terminate()
  }
}
