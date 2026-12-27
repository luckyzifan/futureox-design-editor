import { MAX_CANVAS_ZOOM, type CanvasCamera } from '../canvas-camera'
import { allowsReducedSampling } from './render-quality'
import { MAX_PREVIEW_SCALE_RATIO, previewCameraScaleWithinLimit } from './tile-preview'

/** Navigation-only timing. A wheel/pinch burst keeps one latest target rather
 * than refining every intermediate camera. Expensive filtered panning may opt
 * into the same preview tier; object edits remain outside it. These are host
 * policy values, not kernel limits or estimates of the device frame rate. */
export const NAVIGATION_ZOOM_SAMPLE_MS = 160
export const NAVIGATION_ZOOM_QUIET_MS = 160
// Sparse wheel input retains the conservative quiet window. Once a dense
// burst has established its cadence, waiting another 160 ms only delays the
// exact final tiles. Three recent input intervals tolerate skipped frames;
// the floor also keeps short irregular gaps within the same gesture.
export const NAVIGATION_ZOOM_DENSE_QUIET_MS = 48
export const NAVIGATION_ZOOM_OCTAVE_RATIO = MAX_PREVIEW_SCALE_RATIO
const CADENCE_INTERVALS = 8
// Require the whole window before inferring dense input; a five-event wheel
// packet is not enough evidence to speculate about the next packet gap.
const CADENCE_REQUIRED_INTERVALS = CADENCE_INTERVALS
const CADENCE_QUIET_MULTIPLIER = 3
// High-rate wheel input still needs at least two 60 Hz frame intervals of
// silence. Keep preview sampling and the filtered-page guard at 48 ms.
const FAST_ZOOM_QUIET_MS = 1000 / 30
/** Filtered native repair adapts for inward/outward dense zoom and pan after zoom-out. */
export type NavigationZoomOptions = {
  adaptiveQuiet?: boolean | 'filtered' | 'camera-dependent'
  adaptiveSample?: boolean
  includeTranslation?: boolean
  sampleOnFrame?: boolean
  settleAtMaximumZoom?: boolean
}
export type NavigationZoomSample = { active: boolean; view: CanvasCamera; sequence: number }
export class NavigationZoom {
  private target: CanvasCamera
  private changedAt = -Infinity
  private sampledAt = -Infinity
  private stableFrames = 0
  private intervals: number[] = []
  private windowsCadence?: number[]
  private resumedBeforeQuiet = false
  private resumeGap = Infinity
  private direction?: 'in' | 'out' | 'pan-after-out'
  private lastZoomDirection?: 'in' | 'out'
  private sampledDirection?: 'in' | 'out'
  private panning = false
  private held = false
  private isolatedWheel = false
  sample: NavigationZoomSample
  constructor(view: CanvasCamera, private readonly options: NavigationZoomOptions = {}) {
    this.target = { ...view }
    this.sample = { active: false, view: { ...view }, sequence: 0 }
  }
  /** Diagnostic snapshot only; never drives scheduling or adds a timer. */
  pendingAge(now: number) {
    return this.active && this.hasUnsampledView() ? Math.max(0, now - this.sampledAt) : 0
  }
  get active() { return this.sample.active }
  get zoom() { return this.target.zoom }
  get pointerHeld() { return this.held }
  finishWheel(view: CanvasCamera, now: number) {
    if (!this.active || this.held || this.panning || this.direction !== 'in' && this.direction !== 'out' ||
        this.target.x !== view.x || this.target.y !== view.y || this.target.zoom !== view.zoom) return
    this.direction = undefined
    this.changedAt = -Infinity
    this.stableFrames = 0
    return this.publish(false, now)
  }
  /** Includes incoming zoom steps before the preview sampling cadence. */
  isZoomingIn(view: CanvasCamera) {
    if (view.zoom !== this.target.zoom) return view.zoom > this.target.zoom
    return this.direction === 'in' && view.x === this.target.x && view.y === this.target.y
  }
  isZoomingOut(view: CanvasCamera) {
    if (view.zoom !== this.target.zoom) return view.zoom < this.target.zoom
    return this.direction === 'out' && view.x === this.target.x && view.y === this.target.y
  }
  isPanningAfterZoomOut(view: CanvasCamera) {
    return this.active && view.zoom === this.target.zoom &&
      (this.direction === 'pan-after-out' ||
       this.direction === 'out' && (view.x !== this.target.x || view.y !== this.target.y))
  }
  inputChanged(view: CanvasCamera) {
    return view.zoom !== this.target.zoom || !!this.options.includeTranslation &&
      (view.x !== this.target.x || view.y !== this.target.y)
  }
  reachedMaximumZoom(view: CanvasCamera, pointerHeld: boolean) {
    return this.options.settleAtMaximumZoom && !pointerHeld &&
      view.zoom === MAX_CANVAS_ZOOM && view.zoom > this.target.zoom
  }
  update(view: CanvasCamera, now: number, pointerHeld = false): NavigationZoomSample {
    const atMaximumZoom = this.reachedMaximumZoom(view, pointerHeld)
    const held = !!this.options.includeTranslation && pointerHeld
    const released = this.held && !held
    const changed = this.inputChanged(view) || held && !this.held
    const translated = view.x !== this.target.x || view.y !== this.target.y
    let reversedZoomDirection = false
    if (view.zoom !== this.target.zoom) {
      const nextDirection = view.zoom < this.target.zoom ? 'out' : 'in'
      reversedZoomDirection = this.active && this.lastZoomDirection !== undefined && this.lastZoomDirection !== nextDirection
      this.direction = nextDirection
      this.lastZoomDirection = nextDirection
      this.panning = false
    } else {
      // A same-scale wheel pan ends inward refinement even when translation
      // does not own previews. Outward-pan quiet still uses the last zoom out.
      if (translated && this.direction === 'in') this.direction = undefined
      if (translated && this.direction === 'out') this.direction = 'pan-after-out'
      if (changed) this.panning = !held && translated
    }
    this.held = held
    this.target = { ...view }
    // Canvas flushes the final pointer position before releasing its gesture.
    // A known release needs no guessed quiet interval before exact refinement.
    // Extra inward wheel events cannot move a camera at the existing zoom
    // endpoint. Start its exact tiles without waiting for gesture silence.
    if (released || atMaximumZoom) {
      this.direction = undefined
      this.changedAt = now; this.stableFrames = 0
      return this.publish(false, now)
    }
    if (changed) {
      // Reset on a second packet, including reversals that clear intervals.
      this.isolatedWheel = !this.active && !held && now - this.changedAt >= NAVIGATION_ZOOM_QUIET_MS
      // A short resume proves that the previous adaptive settle was early.
      // Keep the original quiet window for this entire logical gesture, not
      // merely until a small rolling cadence window forgets the pause. This
      // bounds speculative exact work to one extra frame even when rendering
      // completes faster than the next burst. Only a real quiet gap resets it.
      if (now - this.changedAt >= NAVIGATION_ZOOM_QUIET_MS) this.resumedBeforeQuiet = false
      else if (!this.active) {
        this.resumedBeforeQuiet = true
        this.resumeGap = now - this.changedAt
      }
      this.windowsCadence = undefined
      if (!this.active || reversedZoomDirection) this.intervals = []
      else if (now > this.changedAt) {
        this.intervals.push(now - this.changedAt)
        if (this.intervals.length > CADENCE_INTERVALS) this.intervals.shift()
      }
      this.changedAt = now; this.stableFrames = 0
      if (!this.active) return this.publish(true, now)
    }
    if (!this.options.sampleOnFrame && this.active && this.shouldSample(now)) return this.publish(true, now)
    return this.sample
  }
  denseWheelReady() {
    return this.options.adaptiveQuiet === true && !this.held && !this.resumedBeforeQuiet &&
      this.intervals.length === CADENCE_REQUIRED_INTERVALS && this.intervals.every(dt => dt > 0 && dt <= 12)
  }
  frame(now: number, displayHz?: number, settleHz?: number, windowsOnAc = false, discrete = false): NavigationZoomSample {
    if (!this.active) return this.sample
    // Observe stability during the quiet interval, rather than adding another
    // frame after it. A zoom update resets this counter, including reversals.
    if (now > this.changedAt) this.stableFrames++
    // A wheel pan after zoom-out has one sampling density and can reuse its
    // accepted backing. Let two missing input intervals start native repair.
    // Dense inward/outward zoom bursts allow the same exact phase once input
    // establishes a full cadence window in the current direction. Short
    // reversals keep the outward guard via interval reset; short resumes keep
    // the full guard for the entire logical gesture.
    // Camera-dependent filters have to reraster on each new pixel phase.
    // At high magnification a brief pause can still be a reversal, and
    // starting a full filter graph then would block the returning camera.
    const smallZoom = this.options.adaptiveQuiet === 'camera-dependent' &&
      this.target.zoom <= NAVIGATION_ZOOM_OCTAVE_RATIO
    const filtered = this.options.adaptiveQuiet === 'filtered' || smallZoom
    const outwardPan = this.options.adaptiveQuiet === 'filtered' && this.direction === 'pan-after-out' && this.panning
    const adaptive = this.options.adaptiveQuiet === true || outwardPan ||
      filtered && (this.direction === 'in' || this.direction === 'out')
    let quiet = NAVIGATION_ZOOM_QUIET_MS
    // A single wheel tick on an AC-powered high-refresh Windows host can
    // begin the same exact repair after twelve refresh periods. Never
    // shorten a filtered, held, resumed, reversed or multi-packet gesture.
    if (windowsOnAc && this.isolatedWheel && this.options.adaptiveQuiet === true &&
        !this.options.includeTranslation && !this.panning && !this.resumedBeforeQuiet &&
        (this.direction === 'in' || this.direction === 'out') &&
        displayHz !== undefined && displayHz >= 120 && displayHz <= 1000) {
      quiet = Math.max(64, 12000 / displayHz)
    }
    // Only the unfiltered fast path can re-arm after an independent burst.
    // A short resumption still suppresses speculative work until full quiet.
    const fastHz = this.options.adaptiveQuiet === true && settleHz !== undefined && settleHz > 60 && settleHz <= 1000 &&
      (this.direction === 'in' || this.direction === 'out') ? settleHz : 0
    const rearmed = fastHz > 0 && this.resumeGap >= Math.max(48, 6000 / fastHz)
    if (adaptive && (!this.resumedBeforeQuiet || rearmed) && this.intervals.length >= CADENCE_REQUIRED_INTERVALS) {
      // A 240 Hz host may deliver several callbacks per input packet.
      // Reuse one ordered window until the next changed view. Keep the
      // original arrival order for the final two samples below.
      const orderedWindow = windowsOnAc && displayHz !== undefined && displayHz >= 200 && displayHz <= 1000
        ? this.windowsCadence ??= [...this.intervals].sort((a, b) => a - b)
        : undefined
      const slowest = orderedWindow ? orderedWindow[CADENCE_INTERVALS - 1] : Math.max(...this.intervals)
      const zoom = this.direction === 'in' || this.direction === 'out'
      // For sustained, unfiltered high-rate zoom, wait four missing input
      // intervals. One slower sample immediately restores the usual floor.
      const floor = !filtered && zoom
        ? Math.min(NAVIGATION_ZOOM_DENSE_QUIET_MS, Math.max(FAST_ZOOM_QUIET_MS, slowest * 4))
        : NAVIGATION_ZOOM_DENSE_QUIET_MS
      quiet = Math.min(NAVIGATION_ZOOM_QUIET_MS,
        Math.max(floor, outwardPan ? slowest * 2 + 8 : slowest * CADENCE_QUIET_MULTIPLIER))
      // A single missed callback in an otherwise sustained wheel run used
      // to hold the final camera for three times that gap. Require a full
      // same-direction window and two regular final packets. Leave slow
      // wheels, high-magnification filters, pans and short resumes guarded.
      if (zoom && !this.panning && !this.resumedBeforeQuiet && displayHz !== undefined &&
          displayHz >= 60 && displayHz <= 1000 && slowest <= 72) {
        const ordered = orderedWindow ?? [...this.intervals].sort((a, b) => a - b)
        const cadence = ordered[CADENCE_INTERVALS - 2]
        if (cadence <= 40 && this.intervals[CADENCE_INTERVALS - 2] <= cadence * 1.25 &&
            this.intervals[CADENCE_INTERVALS - 1] <= cadence * 1.25) {
          const displayFrame = 1000 / displayHz
          const missed = 2 * cadence + displayFrame
          quiet = Math.min(quiet, Math.max(floor, missed, slowest + displayFrame))
          // A sustained inward zoom from fit coalesces intermediate focus
          // work. Start the native viewport after a missed packet and two
          // display intervals, retaining the existing filtered timing floor.
          if (this.options.adaptiveQuiet === 'filtered' && this.direction === 'in' &&
              this.target.zoom < 1 && displayHz >= 90 && slowest <= 40)
            quiet = Math.min(quiet, Math.max(floor, slowest + 2 * displayFrame))
        }
      }
      // Account for the actual wheel cadence as well as the display.
      // Starting a speculative native capture between two slower events
      // would force the rest of this burst back to the 160 ms resume guard.
      if (fastHz) {
        const typical = (orderedWindow ?? [...this.intervals].sort((a,b)=>a-b))[CADENCE_INTERVALS/2]
        quiet = Math.min(quiet, Math.max(24, 3000/fastHz, Math.min(80,2*typical)))
      }
    }
    if (!this.held && this.stableFrames >= 2 && now - this.changedAt >= quiet) {
      this.direction = undefined
      return this.publish(false, now)
    }
    // Only sample intermediate zoom at the display callback. The gesture
    // mailbox still owns exactly one target and final refinement wins above.
    // Require actual scale drift so static holds and pans cost nothing.
    // At 240 Hz a 24 ms minimum misses two more display periods. Only
    // advance an unsampled preview after a full same-direction wheel window
    // on AC with an explicit discrete host preference. Integrated and
    // unspecified adapters keep the previous cadence, as do ordinary ticks.
    const denseWindows = windowsOnAc && discrete && displayHz !== undefined && displayHz >= 200 &&
      !this.options.includeTranslation && !this.panning && this.denseWheelReady() &&
      (this.direction === 'in' || this.direction === 'out')
    const pacedZoom = displayHz !== undefined && Number.isFinite(displayHz) && displayHz > 60 && displayHz <= 1000 &&
      now - this.sampledAt >= Math.max(denseWindows ? 1000 / 60 : 24, 4000 / displayHz) &&
      (this.target.zoom > 1.06 * this.sample.view.zoom || this.sample.view.zoom > 1.06 * this.target.zoom)
    if ((this.options.sampleOnFrame || pacedZoom || this.shouldSample(now)) && this.hasUnsampledView())
      return this.publish(true, now)
    return this.sample
  }
  private shouldSample(now: number) {
    if (!this.hasUnsampledView()) return false
    // A genuine reversal publishes as soon as the live target crosses back
    // past the last sampled camera, even inside the forward coalescing guard.
    // The crossing proof keeps an outward reversal from showing a deeper
    // zoom than the last inward sample while the target catches down.
    const reversed =
      this.sampledDirection === 'in' && this.direction === 'out' && this.target.zoom < this.sample.view.zoom ||
      this.sampledDirection === 'out' && this.direction === 'in' && this.target.zoom > this.sample.view.zoom
    if (reversed) return true
    const elapsed = now - this.sampledAt
    if (elapsed >= NAVIGATION_ZOOM_SAMPLE_MS) return true
    if (elapsed < NAVIGATION_ZOOM_DENSE_QUIET_MS) return false
    // An earlier endpoint does not retime camera-dependent moving previews.
    const adaptive = this.options.adaptiveSample ??
      (this.options.adaptiveQuiet === true || this.options.adaptiveQuiet === 'filtered')
    return adaptive && this.target.zoom !== this.sample.view.zoom &&
      !previewCameraScaleWithinLimit(this.sample.view.zoom, this.target.zoom)
  }
  private hasUnsampledView() {
    const a = this.target, b = this.sample.view
    return a.x !== b.x || a.y !== b.y || a.zoom !== b.zoom
  }
  private publish(active: boolean, now: number) {
    this.sampledAt = now
    // Keep the last measured zoom direction through pan-after-zoom-out
    // samples: a following inward step is still a reversal of that zoom.
    this.sampledDirection = active ? this.lastZoomDirection : undefined
    if (!active) this.lastZoomDirection = undefined
    return this.sample = { active, view: { ...this.target }, sequence: this.sample.sequence + 1 }
  }
}

/** Normal-zoom camera previews use physical DPR. Overview/continuity captures
 * without a camera keep their bounded tier. Final/export rules are unchanged. */
/** A fit bitmap more than the preview ratio behind the live camera is the
 * stretched low-resolution picture. Continuous zoom then spends the only
 * raster channel on another whole-viewport capture of that same camera and
 * the closer tiles never get a turn. Detail replaces that capture; the final
 * native density is unchanged. Below 100% the existing preview capture stays. */
export function zoomDetailInsteadOfViewportPreview(input: {
  navigating: boolean
  displayedZoom?: number
  requestedZoom: number
}) {
  const displayed = input.displayedZoom
  if (!input.navigating || !(input.requestedZoom >= 1) || displayed === undefined || !(displayed > 0)) return false
  return input.requestedZoom > displayed && !previewCameraScaleWithinLimit(displayed, input.requestedZoom)
}

/** Ratio passed to an undelivered viewport capture's zoom-in cancel.
 * The ordinary preview ratio keeps a capture that can still land as a usable
 * picture. Once the bitmap already on screen is past that ratio, a capture
 * that is merely closer than the live camera still occupies the only raster
 * channel, and the current-density tiles never start. Any undelivered capture
 * behind the live zoom yields; a capture of the live zoom stays. */
export function inFlightPreviewCancelRatio(input: {
  navigating: boolean
  displayedZoom?: number
  requestedZoom: number
}) {
  return zoomDetailInsteadOfViewportPreview(input) ? 1 : MAX_PREVIEW_SCALE_RATIO
}

export function navigationPreviewDensity(dpr: number, width: number, height: number, native = false, zoom?: number) {
  // Existing viewport/device/working-set admission still runs in the
  // client/kernel/driver; a rejected native request is never relabelled 1x.
  // Normal-zoom navigation uses the physical display lattice too. The small
  // continuity tier remains available for overviews and callers without a
  // camera, but must not turn Retina wheel input into a permanent 1x image.
  if (native || zoom !== undefined && !allowsReducedSampling(zoom)) return dpr
  return Math.min(dpr, 1, Math.sqrt(1_048_576 / Math.max(1, width * height)), 2048 / Math.max(1, width, height))
}
