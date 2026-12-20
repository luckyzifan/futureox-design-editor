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

type Completion = Pick<Pending, 'resolve' | 'reject'>
type Pending = {
  id: number
  source: Float32Array
  owned: boolean
  settingsJson: string
  space: DisplayEncodeSpace
  resolve: (half: Uint16Array) => void
  reject: (error: unknown) => void
}

type InFlight = { id: number; current?: Completion; next?: Pending }

/** One channel per device group: the presenters forked from one device share
 * one encode Worker (ColorPresenter keeps it on its shared reference bag and
 * disposes it with the last presenter). Backpressure is strict
 * latest-frame-only per lane. Each lane transfers one request at a time and
 * keeps at most one replacement on the main thread until the worker replies.
 * Superseded requests reject immediately, even if their transfer is already
 * in flight. Requests of other lanes keep their own order and ownership. */
export class DisplayEncodeChannel {
  static create(): DisplayEncodeChannel {
    return new DisplayEncodeChannel(
      new Worker(new URL('./display-encode-worker.ts', import.meta.url), { type: 'module' }),
    )
  }

  private nextId = 0
  private readonly lanes = new Map<DisplayEncodeLane, InFlight>()
  private readonly posted = new Map<number, DisplayEncodeLane>()
  private queuedCount = 0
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
    return new Promise<Uint16Array>((resolve, reject) => {
      const flight = this.lanes.get(lane)
      // Ordinary frame buffers are immutable while queued. Shared backing
      // storage may be rewritten by a producer, so snapshot it on admission.
      const owned = Boolean(flight && !(linear.buffer instanceof ArrayBuffer))
      const source = owned ? linear.slice() : linear
      const pending: Pending = { id: ++this.nextId, source, owned, settingsJson, space, resolve, reject }
      if (!flight) {
        this.send(lane, pending)
        return
      }
      const replaced = flight.next ?? flight.current
      if (!flight.next) this.queuedCount++
      flight.current = undefined
      flight.next = pending
      this.recordDepth()
      if (!replaced) return
      this.counts.droppedFrames++
      replaced.reject(new FloatDisplayError('显示编码帧已被最新帧取代', 'encode-superseded'))
    })
  }

  private recordDepth() {
    this.counts.maxQueueDepth = Math.max(this.counts.maxQueueDepth, this.lanes.size + this.queuedCount)
  }

  private send(lane: DisplayEncodeLane, pending: Pending) {
    try {
      const { id, resolve, reject, settingsJson, space } = pending
      const linear = pending.owned ? pending.source : pending.source.slice()
      const request: DisplayEncodeRequest = { id, linear, settingsJson, space }
      this.lanes.set(lane, { id, current: { resolve, reject } })
      this.posted.set(id, lane)
      this.worker.postMessage(request, { transfer: [request.linear.buffer as ArrayBuffer] })
      this.recordDepth()
    } catch {
      this.lanes.delete(lane)
      this.posted.delete(pending.id)
      pending.reject(new FloatDisplayError('显示编码 Worker 不可用', 'encode-worker-unavailable'))
    }
  }

  private receive(reply: DisplayEncodeReply) {
    const lane = this.posted.get(reply.id)
    if (!lane) return
    const flight = this.lanes.get(lane)
    this.posted.delete(reply.id)
    if (flight?.id !== reply.id) return
    this.lanes.delete(lane)
    if (flight.next) {
      this.queuedCount--
      this.send(lane, flight.next)
    }
    const pending = flight.current
    if (!pending) return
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
    for (const { current, next } of this.lanes.values()) {
      current?.reject(error)
      next?.reject(error)
    }
    this.lanes.clear()
    this.posted.clear()
    this.queuedCount = 0
  }

  releaseLane(lane: DisplayEncodeLane) {
    const flight = this.lanes.get(lane)
    if (!flight) return
    const error = new FloatDisplayError('浮点显示设备已关闭', 'device-lost')
    flight.current?.reject(error)
    if (flight.next) {
      this.queuedCount--
      flight.next.reject(error)
    }
    // Keep the transport slot until its in-flight payload is returned.
    flight.current = undefined
    flight.next = undefined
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
