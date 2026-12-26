/** Bounded software observations, never physical display FPS or visual correctness.
 * Fixed buckets report a P95 upper bound (last bucket saturates at 120 s).
 * Coordinates are retained only for bounded comparison, never emitted. */
type Camera = { x: number; y: number; zoom: number }
type Sink = (event: string, fields: Record<string, number>) => void
// Round nominal 240/144/120/90/60 Hz periods upward to two decimal places,
// keeping every previous bucket edge. Consumers can distinguish version 1.
const limits = [4.17, 6.95, 8, 8.34, 11.12, 16.67, 16.7, 25, 34, 50, 100, 250, 1000, 5000, 120000]
const FRAME_STATS_VERSION = 2
/** Very short windows produce meaningless 200–1000 Hz spikes; only publish
 * cadence observations after a meaningful sampling span. */
export const MIN_FRAME_WINDOW_MS = 250
class Histogram {
  bins = limits.map(() => 0); count = 0; max = 0; capped = false
  add(ms: number) { if (!Number.isFinite(ms) || ms < 0) return; if(ms>120000)this.capped=true; ms = Math.min(ms, 120000); this.bins[Math.max(0, limits.findIndex(n => ms <= n))]++; this.count++; this.max = Math.max(this.max, ms) }
  p95() { let count = 0; for (let i=0;i<limits.length;i++) { count += this.bins[i]; if (this.count && count >= Math.ceil(this.count*.95)) return limits[i] } return 0 }
}
export class FrameMeasurements {
  private start: number
  private visible = true
  private uiAt?: number; private submitAt?: number
  private ui = new Histogram(); private submits = new Histogram(); private latency = new Histogram()
  private stages = this.newStages()
  private presentedInput = 0
  private acceptedToken?: { sequence: number; token: number; gpuEpoch: number; inputEpoch: number; inputSequence: number }
  private newStages() {
    return { inputToRequest: new Histogram(), requestToSubmit: new Histogram(), submitToQueueDone: new Histogram(),
      queueDoneToCanvas: new Histogram(), inputToCanvas: new Histogram() }
  }
  private stageFields() {
    const result: Record<string, number> = {}
    for (const [name, metric] of Object.entries(this.stages)) {
      if (!metric.count) continue
      result[name+'Count'] = metric.count
      result[name+'P95Ms'] = metric.p95()
      result[name+'MaxMs'] = metric.max
    }
    return result
  }
  private counters = this.empty()
  private submitSpan = 0; private submitIntervals = 0
  private requests = new Map<number, {view:Camera; requestedEpoch:number; inputSequence:number; inputEpoch:number}>()
  private latestSequence = 0; private submittedSequence = 0; private observedInput = 0
  private lastAcceptedInput = 0
  private previous?: Camera; private previousDpr = 1
  private pendingInputEpoch = 0
  constructor(private sink: Sink, private now = () => performance.now(), private epoch = () => performance.timeOrigin + performance.now()) { this.start = now() }
  private empty() {
    return {
      uiFrames: 0, softwareSubmits: 0, uiLongFrames: 0, uiStalls: 0, staleCameraSubmits: 0,
      outOfOrderSubmits: 0, transformMismatch: 0, phaseChanges: 0, sameCameraSubmits: 0,
      changedCameraSubmits: 0, uncorrelatedSubmits: 0, acceptedNavigationInputs: 0, inputLinkedRequests: 0,
    }
  }
  input(sequence: number, epoch: number) {
    if (!this.visible || !Number.isSafeInteger(sequence) || sequence <= this.lastAcceptedInput ||
        !Number.isFinite(epoch) || epoch <= 0) return
    this.lastAcceptedInput = sequence
    this.counters.acceptedNavigationInputs++
    if (sequence > this.observedInput) this.pendingInputEpoch = epoch
  }
  request(sequence:number, view:Camera, input:Record<string,number> = {}) {
    if (!this.visible) return
    this.latestSequence = sequence
    const inputEpoch = input.inputAt + input.inputTimeOrigin
    const linked = Number.isFinite(inputEpoch) && inputEpoch > 0 &&
      Number.isSafeInteger(input.inputSequence) && input.inputSequence > 0
    this.requests.set(sequence, {
      view: { ...view }, requestedEpoch: this.epoch(), inputSequence: linked ? input.inputSequence : 0, inputEpoch: linked ? inputEpoch : 0,
    })
    if (linked) {
      this.counters.inputLinkedRequests++
      if (input.inputSequence > this.observedInput) this.pendingInputEpoch = Math.max(this.pendingInputEpoch, inputEpoch)
    }
    while(this.requests.size>256) this.requests.delete(this.requests.keys().next().value!)
  }
  raf(at=this.now()) {
    if (!this.visible) return
    if(this.uiAt!==undefined) { const gap=at-this.uiAt; this.ui.add(gap); if(gap>50)this.counters.uiLongFrames++; if(gap>250)this.counters.uiStalls++ }
    this.uiAt=at; this.counters.uiFrames++; this.tick(at)
  }
  submit(sequence:number, view:Camera, dpr:number, submittedEpoch:number, queueDoneEpoch?:number, token?:number) {
    if (!this.visible || !Number.isFinite(submittedEpoch)) return
    const at=this.now()
    // Timestamp is recorded immediately after queue.submit in the worker; IPC arrival is not submission cadence.
    if(this.submitAt!==undefined) {
      const gap=submittedEpoch-this.submitAt
      this.submits.add(gap)
      // Receipt bursts cannot inflate this rate: only strictly increasing
      // worker epochs contribute an interval and its actual elapsed span.
      if(gap>0) {this.submitSpan+=gap;this.submitIntervals++}
    }
    this.submitAt=Math.max(this.submitAt??submittedEpoch,submittedEpoch); this.counters.softwareSubmits++
    if(sequence<this.latestSequence)this.counters.staleCameraSubmits++
    if(sequence<this.submittedSequence)this.counters.outOfOrderSubmits++
    this.submittedSequence=Math.max(sequence,this.submittedSequence)
    const target=this.requests.get(sequence)
    if(!target)this.counters.uncorrelatedSubmits++
    else {
      const sameRequestedView = target.view.x === view.x && target.view.y === view.y && target.view.zoom === view.zoom
      if (!sameRequestedView) this.counters.transformMismatch++
      // A retained submission may still show another camera. A request ID
      // alone does not make that submission an observation of its input.
      else if(target.inputSequence>this.observedInput && submittedEpoch>=target.inputEpoch) {
        this.stages.inputToRequest.add(target.requestedEpoch-target.inputEpoch)
        this.latency.add(submittedEpoch-target.inputEpoch);this.observedInput=target.inputSequence
        if(target.inputEpoch>=this.pendingInputEpoch)this.pendingInputEpoch=0
      }
    }
    // The worker sends at most one outstanding bitmap. A direct-canvas
    // submission never implies completion, bitmap acceptance or scanout.
    if (target && target.view.x === view.x && target.view.y === view.y && target.view.zoom === view.zoom) {
      this.stages.requestToSubmit.add(submittedEpoch - target.requestedEpoch)
      if (typeof queueDoneEpoch === 'number' && Number.isFinite(queueDoneEpoch) && queueDoneEpoch >= submittedEpoch &&
          typeof token === 'number' && Number.isSafeInteger(token) && token > 0) {
        this.stages.submitToQueueDone.add(queueDoneEpoch - submittedEpoch)
        this.acceptedToken = {sequence, token, gpuEpoch:queueDoneEpoch, inputEpoch:target.inputEpoch, inputSequence:target.inputSequence}
      }
    }
    if(this.previous) {
      const same=this.previous.x===view.x&&this.previous.y===view.y&&this.previous.zoom===view.zoom
      this.counters[same?'sameCameraSubmits':'changedCameraSubmits']++
      const phase=(n:number)=>((n%1)+1)%1
      if(Math.abs(phase(this.previous.x*this.previousDpr)-phase(view.x*dpr))>1e-6 || Math.abs(phase(this.previous.y*this.previousDpr)-phase(view.y*dpr))>1e-6)this.counters.phaseChanges++
    }
    this.previous={...view};this.previousDpr=dpr;this.tick(at)
  }
  canvas(token: number, accepted: boolean) {
    const entry = this.acceptedToken
    if (!entry || token !== entry.token) return
    this.acceptedToken = undefined
    if (!accepted || !this.visible || entry.sequence < this.submittedSequence) return
    const now = this.epoch()
    if (!Number.isFinite(now) || now < entry.gpuEpoch) return
    this.stages.queueDoneToCanvas.add(now - entry.gpuEpoch)
    if (entry.inputSequence > this.presentedInput && entry.inputEpoch > 0 && entry.inputEpoch <= entry.gpuEpoch) {
      this.stages.inputToCanvas.add(now - entry.inputEpoch)
      this.presentedInput = entry.inputSequence
    }
  }
  tick(at=this.now()) { if(this.visible && at-this.start>=1000)this.flush(0,at) }
  visibility(visible:boolean) { if(visible===this.visible)return;this.flush(visible?2:1);this.visible=visible;this.clearCorrelation() }
  reset() { this.flush(3);this.clearCorrelation() }
  private clearCorrelation() { this.acceptedToken=undefined;this.presentedInput=0; this.uiAt=undefined;this.submitAt=undefined;this.requests.clear();this.latestSequence=0;this.submittedSequence=0;this.observedInput=0;this.lastAcceptedInput=0;this.previous=undefined;this.pendingInputEpoch=0 }
  private flush(reason:number, at=this.now()) {
    const duration=Math.max(0,at-this.start)
    if (this.visible && duration >= MIN_FRAME_WINDOW_MS) {
      const uiRafHz = 1000 * this.counters.uiFrames / duration
      const inputToSubmitP95Ms = this.latency.p95()
      try {
        this.sink('frame-window', {
          ...this.counters, ...this.stageFields(), frameStatsVersion: FRAME_STATS_VERSION,
          windowMs: Math.min(duration, 120000), windowCapped: Number(duration > 120000), windowResetReason: reason,
          uiRafHz, uiIntervalCount: this.ui.count,
          uiIntervalP95Ms: this.ui.p95(), uiIntervalMaxMs: this.ui.max, uiIntervalCapped: Number(this.ui.capped),
          softwareSubmitHz: this.submitSpan > 0 ? 1000 * this.submitIntervals / this.submitSpan : 0,
          softwareRateValid: Number(this.submitSpan > 0), submitIntervalCount: this.submitIntervals,
          submitSampleSpanMs: Math.min(120000, this.submitSpan), submitSpanCapped: Number(this.submitSpan > 120000),
          submitIntervalP95Ms: this.submits.p95(), submitIntervalMaxMs: this.submits.max, submitIntervalCapped: Number(this.submits.capped),
          inputToSubmitCount: this.latency.count,
          ...(this.latency.count > 0 ? { inputToSubmitP95Ms, inputToSubmitMaxMs: this.latency.max } : {}),
          inputToSubmitCapped: Number(this.latency.capped),
          // Deprecated wire aliases for existing diagnostics readers; neither
          // of these times includes GPU completion or physical presentation.
          uiFps: uiRafHz, inputPresentCount: this.latency.count, inputPresentP95Ms: inputToSubmitP95Ms,
          inputPresentMaxMs: this.latency.max, inputPresentCapped: Number(this.latency.capped),
          pendingInputAgeCapped: Number(!!this.pendingInputEpoch && this.epoch()-this.pendingInputEpoch > 120000),
          pendingInputAgeMs: this.pendingInputEpoch ? Math.min(120000, Math.max(0, this.epoch()-this.pendingInputEpoch)) : 0,
        })
      } catch { /* Diagnostics must not interrupt rendering. */ }
    }
    this.start=at;this.stages=this.newStages();this.counters=this.empty();this.submitSpan=0;this.submitIntervals=0;this.ui=new Histogram();this.submits=new Histogram();this.latency=new Histogram()
  }
}
