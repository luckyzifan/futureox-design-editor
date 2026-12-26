type ComponentWarmupEngine = {
  start_component_warmup(wire: string): number
  advance_component_warmup(serial: number): string | undefined
  cancel_component_warmup(serial: number): void
}

/** Keep at most one native candidate for the current editor. Each phase
 * rechecks ownership and yields to a display turn. The authoritative edit
 * path remains synchronous and invalidates the old receipt on a live edit. */
export function scheduleComponentWarmup(engine: ComponentWarmupEngine, json: () => string | undefined,
  current: () => boolean, complete: (reply?: string) => void) {
  let serial: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined, idle: number | undefined
  let stopped = false, thinSlices = 0
  const stop = () => {
    if (stopped) return
    stopped = true
    if (timer !== undefined) clearTimeout(timer)
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (idle !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle)
    if (serial !== undefined) engine.cancel_component_warmup(serial)
  }
  const queue = () => {
    if (stopped) return
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(run, {timeout: 120})
    else timer = setTimeout(run, 24)
  }
  const afterFrame = () => {
    if (typeof requestAnimationFrame === 'function')
      frame = requestAnimationFrame(() => { frame = undefined; queue() })
    else queue()
  }
  const run = (deadline?: IdleDeadline) => {
    idle = undefined
    timer = undefined
    if (stopped) return
    try {
      // An idle callback can run at the tail of the very frame that must
      // publish the first sharp pixels. Do not start a synchronous WASM pass
      // in that sliver. Bound deferral even on a continuously busy host.
      if (deadline && !deadline.didTimeout && deadline.timeRemaining() < 3 &&
          thinSlices < 3 && current()) {
        thinSlices++
        afterFrame()
        return
      }
      thinSlices = 0
      const wire = current() && json()
      if (!wire) { stop(); complete(); return }
      if (serial === undefined) {
        serial = engine.start_component_warmup(wire)
      } else {
        const reply = engine.advance_component_warmup(serial)
        if (reply !== undefined) {
          serial = undefined
          stop()
          complete(reply)
          return
        }
      }
      afterFrame()
    } catch {
      // A new edit or font source can supersede the staged receipt. Never
      // publish a partial result. The next edit runs normal full resolution.
      if (!stopped) { stop(); complete() }
    }
  }
  queue()
  return stop
}
