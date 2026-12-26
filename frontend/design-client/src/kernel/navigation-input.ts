import { wheelDeltaPixels, type CanvasCamera, type CanvasSize } from '../canvas-camera'
import { transferWheelEnd } from '../wheel-camera-gesture'
import type { NavigationJournal } from './navigation-journal'

type Wheel = { deltaX: number; deltaY: number; deltaMode: number }
type Sink = {
  enabled(): boolean
  record(event: Wheel, size: CanvasSize, view: CanvasCamera, pinch: boolean): void
  transfer?(from: CanvasCamera, to: CanvasCamera): void
}
const sinks = new WeakMap<object, Set<Sink>>()
/** Canvas identity scopes input to its renderer; never retain DOM events. */
export function bindNavigationInput(owner: object, sink: Sink) {
  let group = sinks.get(owner)
  if (!group) sinks.set(owner, group = new Set())
  group.add(sink)
  return () => { group.delete(sink); if (!group.size) sinks.delete(owner) }
}
export function recordNavigationInput(owner: object, event: Wheel, size: CanvasSize, view: CanvasCamera, pinch: boolean) {
  for (const sink of sinks.get(owner) || []) {
    // Optional diagnostics must never reject an otherwise accepted gesture.
    try { if (sink.enabled()) sink.record(event, size, view, pinch) } catch { /* Diagnostic sink unavailable. */ }
  }
}
/** Carry the latest input across an explicit copy of the accepted camera. */
export function transferNavigationInput(owner: object, from: CanvasCamera, to: CanvasCamera) {
  transferWheelEnd(from, to)
  const group = sinks.get(owner)
  if (!group) return
  for (const sink of group) {
    try { if (sink.enabled()) sink.transfer?.(from, to) } catch { /* Diagnostic sink unavailable. */ }
  }
}
/** Accepted-handler CPU observation, not device timestamp or input-to-photon.
 * Bounded ring of recent accepted cameras so high-rate bursts cannot clobber
 * an in-flight frame's identity before React flushes its presentation request. */
const MAX_CORRELATION_ENTRIES = 8
export class NavigationInputTrace implements Sink {
  private sequence = 0
  private entries: Array<{ view: CanvasCamera; inputSequence: number; inputAt: number; inputTimeOrigin: number; generation: number }> = []
  constructor(private journal: NavigationJournal,
    private terminal: { enabled: boolean; record(event: string, values: Record<string, number>): void },
    private now = () => performance.now(), private origin = () => performance.timeOrigin,
    private observed: (sequence:number,epoch:number)=>void = () => {}) {}
  enabled() { return this.journal.recording || this.terminal.enabled }
  reset() { this.entries.length = 0 }
  record(event: Wheel, size: CanvasSize, view: CanvasCamera, pinch: boolean) {
    if (!this.enabled()) return
    const delta = wheelDeltaPixels({ deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode, shiftKey: false }, size)
    const values = { inputSequence: ++this.sequence, inputAt: this.now(), inputTimeOrigin: this.origin(),
      inputKind: pinch ? 2 : 1, deltaMode: event.deltaMode, deltaX: delta.x, deltaY: delta.y,
      x: view.x, y: view.y, zoom: view.zoom }
    this.entries.push({ view, inputSequence: values.inputSequence, inputAt: values.inputAt,
      inputTimeOrigin: values.inputTimeOrigin, generation: this.journal.generation })
    if (this.entries.length > MAX_CORRELATION_ENTRIES) this.entries.shift()
    this.journal.record(1, values)
    this.terminal.record('camera-input', values)
    this.observed(values.inputSequence,values.inputAt+values.inputTimeOrigin)
  }
  transfer(from: CanvasCamera, to: CanvasCamera) {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i].view === from) {
        this.entries[i].view = to
        return
      }
    }
  }
  // Identity proves this is the accepted camera, not an equal-valued camera
  // restored on another page or a different programmatic navigation.
  correlation(view: CanvasCamera): Record<string, number> {
    if (!this.enabled() || !this.entries.length) return {}
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]
      if (entry.view !== view) continue
      if (this.journal.recording && entry.generation !== this.journal.generation) return {}
      return { inputSequence: entry.inputSequence, inputAt: entry.inputAt, inputTimeOrigin: entry.inputTimeOrigin,
        inputAgeMs: Math.max(0, this.now() - entry.inputAt) }
    }
    return {}
  }
}
