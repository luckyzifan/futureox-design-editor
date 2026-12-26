/** Optional direct worker presentation for the resident SDR canvas.
 * Never transform a live swapchain via main-thread bitmap reprojection.
 * The shared camera is a coalescing hint, never an authority for pixels. */
import { evaluateRenderGeneration, isOptInFlagEnabled } from '../render-flag-policy'

export type CameraSnapshot = Readonly<{
  sequence: number
  generation: number
  view: Readonly<{ x: number; y: number; zoom: number }>
  width: number
  height: number
  dpr: number
}>

export type CameraReprojectionQuad = Readonly<{
  /** Destination rectangle `[x, y, width, height]` in target physical device pixels. */
  box: readonly [number, number, number, number]
  /** Normalized texture UV rectangle `[u0, v0, uw, vh]`. */
  uv: readonly [number, number, number, number]
}>

/** 64-byte layout:
 * - Int32[0]: seqlock counter (even = quiescent, odd = writer in progress)
 * - Int32[1]: host render generation (non-negative safe integer)
 * - Float64[1..6] (bytes 8..56): x, y, zoom, width, height, dpr
 * - Float64[7] (bytes 56..64): reserved padding to 64-byte CPU cache line */
export const CAMERA_MAILBOX_BYTES = 64
const SEQ_INDEX = 0
const GEN_INDEX = 1
const F64_X = 1
const F64_Y = 2
const F64_ZOOM = 3
const F64_WIDTH = 4
const F64_HEIGHT = 5
const F64_DPR = 6
const MAX_SEQLOCK_SPINS = 64

export function workerOffscreenPresentEnabled(
  env: Readonly<Record<string, unknown>>,
): boolean {
  return isOptInFlagEnabled(env, 'VITE_DESIGN_WORKER_OFFSCREEN_PRESENT')
}

function assertValidCameraInput(input: {
  generation: number
  view: { x: number; y: number; zoom: number }
  width: number
  height: number
  dpr: number
}): void {
  const { generation, view, width, height, dpr } = input
  if (!Number.isSafeInteger(generation) || generation < 0 || generation > 0x7fff_ffff) {
    throw new RangeError('Camera mailbox generation must be a non-negative int32')
  }
  if (
    !Number.isFinite(view.x) ||
    !Number.isFinite(view.y) ||
    !Number.isFinite(view.zoom) ||
    view.zoom <= 0 ||
    view.zoom > 262_144
  ) {
    throw new RangeError('Camera mailbox view coordinates/zoom out of bounds')
  }
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(dpr) ||
    width <= 0 ||
    height <= 0 ||
    dpr <= 0 ||
    width * dpr > 65_536 ||
    height * dpr > 65_536
  ) {
    throw new RangeError('Camera mailbox viewport dimensions out of bounds')
  }
}

/** Lock-free single-writer / single-reader camera mailbox backed by
 * `SharedArrayBuffer` when `crossOriginIsolated` permits, or an in-process
 * `ArrayBuffer` fallback for non-isolated contexts and unit tests. */
export class CameraSeqlockMailbox {
  readonly buffer: SharedArrayBuffer | ArrayBuffer
  readonly shared: boolean
  private readonly i32: Int32Array
  private readonly f64: Float64Array

  constructor(backing?: SharedArrayBuffer | ArrayBuffer) {
    if (backing) {
      if (backing.byteLength < CAMERA_MAILBOX_BYTES) {
        throw new RangeError(`Camera mailbox requires at least ${CAMERA_MAILBOX_BYTES} bytes`)
      }
      this.buffer = backing
      this.shared = typeof SharedArrayBuffer !== 'undefined' && backing instanceof SharedArrayBuffer
    } else if (typeof SharedArrayBuffer !== 'undefined') {
      this.buffer = new SharedArrayBuffer(CAMERA_MAILBOX_BYTES)
      this.shared = true
    } else {
      this.buffer = new ArrayBuffer(CAMERA_MAILBOX_BYTES)
      this.shared = false
    }
    this.i32 = new Int32Array(this.buffer)
    this.f64 = new Float64Array(this.buffer)
  }

  publish(input: {
    generation: number
    view: { x: number; y: number; zoom: number }
    width: number
    height: number
    dpr: number
  }): number {
    assertValidCameraInput(input)
    if (this.shared) {
      const prev = Atomics.load(this.i32, SEQ_INDEX)
      const odd = (prev + 1) | 1
      Atomics.store(this.i32, SEQ_INDEX, odd)
      Atomics.store(this.i32, GEN_INDEX, input.generation)
      this.f64[F64_X] = input.view.x
      this.f64[F64_Y] = input.view.y
      this.f64[F64_ZOOM] = input.view.zoom
      this.f64[F64_WIDTH] = input.width
      this.f64[F64_HEIGHT] = input.height
      this.f64[F64_DPR] = input.dpr
      const even = ((odd + 1) & 0x7fff_fffe) || 2
      Atomics.store(this.i32, SEQ_INDEX, even)
      Atomics.notify(this.i32, SEQ_INDEX, 1)
      return even >>> 1
    }
    const nextEven = ((this.i32[SEQ_INDEX] + 2) & 0x7fff_fffe) || 2
    this.i32[GEN_INDEX] = input.generation
    this.f64[F64_X] = input.view.x
    this.f64[F64_Y] = input.view.y
    this.f64[F64_ZOOM] = input.view.zoom
    this.f64[F64_WIDTH] = input.width
    this.f64[F64_HEIGHT] = input.height
    this.f64[F64_DPR] = input.dpr
    this.i32[SEQ_INDEX] = nextEven
    return nextEven >>> 1
  }

  read(activeGeneration: number): CameraSnapshot | null {
    for (let spin = 0; spin < MAX_SEQLOCK_SPINS; spin++) {
      const seq1 = this.shared ? Atomics.load(this.i32, SEQ_INDEX) : this.i32[SEQ_INDEX]
      if (seq1 === 0 || (seq1 & 1) !== 0) continue
      const generation = this.shared ? Atomics.load(this.i32, GEN_INDEX) : this.i32[GEN_INDEX]
      const x = this.f64[F64_X]
      const y = this.f64[F64_Y]
      const zoom = this.f64[F64_ZOOM]
      const width = this.f64[F64_WIDTH]
      const height = this.f64[F64_HEIGHT]
      const dpr = this.f64[F64_DPR]
      const seq2 = this.shared ? Atomics.load(this.i32, SEQ_INDEX) : this.i32[SEQ_INDEX]
      if (seq1 !== seq2) continue
      if (evaluateRenderGeneration(generation, activeGeneration) !== 'current') {
        return null
      }
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(zoom) ||
        zoom <= 0 ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        !Number.isFinite(dpr) ||
        width <= 0 ||
        height <= 0 ||
        dpr <= 0
      ) {
        return null
      }
      return Object.freeze({
        sequence: seq1 >>> 1,
        generation,
        view: Object.freeze({ x, y, zoom }),
        width,
        height,
        dpr,
      })
    }
    return null
  }
}

/** Exact physical-pixel placement of a retained source backing captured at
 * `source` onto a worker-owned `OffscreenCanvas` swapchain at `target`.
 * World point `w` satisfies:
 *   `p_src = (w * src.zoom + src.xy) * src.dpr`
 *   `p_dst = (w * dst.zoom + dst.xy) * dst.dpr`
 * Mapping `[0, srcW * srcDpr] x [0, srcH * srcDpr]` directly into target device
 * pixels eliminates main-thread CSS transform desynchronization completely. */
export function computeCameraReprojectionQuad(
  source: Pick<CameraSnapshot, 'view' | 'width' | 'height' | 'dpr'>,
  target: Pick<CameraSnapshot, 'view' | 'width' | 'height' | 'dpr'>,
): CameraReprojectionQuad | null {
  if (
    source.view.zoom <= 0 ||
    target.view.zoom <= 0 ||
    source.dpr <= 0 ||
    target.dpr <= 0 ||
    source.width <= 0 ||
    source.height <= 0 ||
    target.width <= 0 ||
    target.height <= 0
  ) {
    return null
  }
  const scaleRatio = (target.view.zoom * target.dpr) / (source.view.zoom * source.dpr)
  if (!Number.isFinite(scaleRatio) || scaleRatio <= 0) return null

  const srcPhysW = source.width * source.dpr
  const srcPhysH = source.height * source.dpr
  const worldLeft = -source.view.x / source.view.zoom
  const worldTop = -source.view.y / source.view.zoom

  const dstX = (worldLeft * target.view.zoom + target.view.x) * target.dpr
  const dstY = (worldTop * target.view.zoom + target.view.y) * target.dpr
  const dstW = srcPhysW * scaleRatio
  const dstH = srcPhysH * scaleRatio
  if (![dstX, dstY, dstW, dstH].every(Number.isFinite) || dstW <= 0 || dstH <= 0) {
    return null
  }
  return Object.freeze({
    box: Object.freeze([dstX, dstY, dstW, dstH] as const),
    uv: Object.freeze([0, 0, 1, 1] as const),
  })
}


type DisplayCamera = Pick<CameraSnapshot, 'view' | 'width' | 'height' | 'dpr'> & {
  panGesture?: boolean; zoomSample?: boolean; interaction?: boolean; terminalQuality?: unknown
}

export function sameDisplayViewport(a: DisplayCamera, b: DisplayCamera) {
  return a.width === b.width && a.height === b.height && a.dpr === b.dpr &&
    a.view.x === b.view.x && a.view.y === b.view.y && a.view.zoom === b.view.zoom
}

export function directWorkerCanvas(canvas: HTMLCanvasElement) {
  return workerOffscreenPresentEnabled(import.meta.env ?? {}) &&
    typeof OffscreenCanvas !== 'undefined' && typeof canvas.transferControlToOffscreen === 'function'
}

export function useAtomicCameraHint(hz?: number) {
  return !!hz && hz > 60 && import.meta.env?.VITE_DESIGN_CANVAS_CAMERA_FREE === '1' &&
    import.meta.env.VITE_DESIGN_CAMERA_CADENCE !== '0'
}

/** One shared clock per canvas attachment. On non-isolated hosts normal
 * ordered frame messages still carry the complete camera and tile list. */
export function newWorkerCamera(atomic: boolean, hz?: number) {
  // The atomic path can reuse the coalescing hint without giving up its
  // immutable basis. This never transfers a canvas or selects a camera.
  if ((atomic ? useAtomicCameraHint(hz)
      : workerOffscreenPresentEnabled(import.meta.env ?? {})) &&
      globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined')
    return new CameraSeqlockMailbox()
}

export function publishWorkerPan(mailbox: CameraSeqlockMailbox | undefined, frame: DisplayCamera) {
  if (!mailbox || (!frame.panGesture && !frame.zoomSample) || frame.interaction || frame.terminalQuality) return
  try { mailbox.publish({ ...frame, generation: 1 }) }
  catch (error) {
    // The full display command retains its own validation and error path.
    if (!(error instanceof RangeError)) throw error
  }
}

/** When the sender has already moved, give the existing coalescer a turn.
 * Never mix a newer transform with old overlay positions or acknowledge an
 * unseen request. If no further command arrives the queued frame still runs. */
export function deferWorkerPan(mailbox: CameraSeqlockMailbox | undefined, frame: DisplayCamera) {
  if (!mailbox || (!frame.panGesture && !frame.zoomSample) || frame.interaction || frame.terminalQuality) return false
  const latest = mailbox.read(1)
  if (!latest || latest.width !== frame.width || latest.height !== frame.height || latest.dpr !== frame.dpr) return false
  if (frame.panGesture && !frame.zoomSample && latest.view.zoom !== frame.view.zoom) return false
  return !sameDisplayViewport(latest, frame)
}
