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
  let stopped = false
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
  const run = () => {
    idle = undefined
    timer = undefined
    if (stopped) return
    try {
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
      if (typeof requestAnimationFrame === 'function')
        frame = requestAnimationFrame(() => { frame = undefined; queue() })
      else queue()
    } catch {
      // A new edit or font source can supersede the staged receipt. Never
      // publish a partial result. The next edit runs normal full resolution.
      if (!stopped) { stop(); complete() }
    }
  }
  queue()
  return stop
}
