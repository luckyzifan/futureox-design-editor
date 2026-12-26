/** Opt-in, content-free frame-cadence store for the small on-screen HUD.
 * `FrameMeasurements` emits `frame-window` sink records every second while the
 * host render-diagnostics switch is on; this module narrows each record to
 * bounded software observations (UI rAF Hz, rAF interval P95 and
 * input-to-submit and input-to-canvas P95) and drops every other key. Nothing here is a physical
 * display or photon measurement, and no document/node identifier, coordinate,
 * path or raw error text can cross this boundary. Default off: the store is
 * inert until the same host switch enables the frame measurements. */
export type FrameHudSample = Readonly<{
  /** Software rAF cadence, not the display's physical refresh rate. */
  uiRafHz?: number
  uiIntervalP95Ms?: number
  /** Absent until at least one correlated input-to-submit sample exists. */
  inputToSubmitP95Ms?: number
  inputToCanvasP95Ms?: number
}>

/** Histogram buckets cap at 120 s and UI rAF cannot meaningfully exceed four
 * digits of frames per window; both bounds keep every rendered value finite. */
export const MAX_FRAME_HUD_RATE = 1000
export const MAX_FRAME_HUD_INTERVAL_MS = 120000

const listeners = new Set<() => void>()
let latest: FrameHudSample | undefined

function bounded(value: unknown, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(value, max)
    : undefined
}

/** Narrow a `frame-window` sink record to the HUD numbers. Every other field
 * (counters, correlation codes, unknown keys) is dropped here, so HUD state is
 * bounded by construction rather than by the emitting record's shape. */
export function publishFrameHudWindow(fields: Record<string, number>): void {
  const uiRafHz = fields.uiFrames > 0 ? bounded(fields.uiRafHz, MAX_FRAME_HUD_RATE) : undefined
  const uiIntervalP95Ms = fields.uiIntervalCount > 0 ? bounded(fields.uiIntervalP95Ms, MAX_FRAME_HUD_INTERVAL_MS) : undefined
  const inputToSubmitP95Ms = fields.inputToSubmitCount > 0 ? bounded(fields.inputToSubmitP95Ms, MAX_FRAME_HUD_INTERVAL_MS) : undefined
  const inputToCanvasP95Ms = fields.inputToCanvasCount > 0 ? bounded(fields.inputToCanvasP95Ms, MAX_FRAME_HUD_INTERVAL_MS) : undefined
  latest = Object.freeze({
    ...(inputToCanvasP95Ms === undefined ? {} : { inputToCanvasP95Ms }),
    ...(uiRafHz === undefined ? {} : { uiRafHz }),
    ...(uiIntervalP95Ms === undefined ? {} : { uiIntervalP95Ms }),
    ...(inputToSubmitP95Ms === undefined ? {} : { inputToSubmitP95Ms }),
  })
  for (const listener of [...listeners]) {
    try { listener() } catch { /* A HUD listener can never break the sink. */ }
  }
}

export function clearFrameHud(): void {
  if (latest === undefined) return
  latest = undefined
  for (const listener of [...listeners]) {
    try { listener() } catch { /* A HUD listener can never break the sink. */ }
  }
}

export function latestFrameHudSample(): FrameHudSample | undefined { return latest }
export function subscribeFrameHud(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The existing host render-diagnostics launch switch
 * (`CORE_RENDER_DIAGNOSTICS` -> `--core-render-diagnostics` -> preload
 * `coreDesktop.renderDiagnostics`). It already owns the FrameMeasurements
 * lifecycle, so the HUD adds no switch of its own and defaults off on web. */
export function frameRateHudEnabled(): boolean {
  if (typeof window === 'undefined') return false
  return (window as unknown as { coreDesktop?: { renderDiagnostics?: unknown } })
    .coreDesktop?.renderDiagnostics === true
}
