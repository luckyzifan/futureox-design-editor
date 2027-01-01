import { useLayoutEffect, useRef } from 'react'
import type { DesignDocument } from './model'
import { effectivePrototypeInteractions } from './prototype'

type Trigger = 'hover' | 'leave'
type Pending = { element: HTMLElement; component?: string; timers: Set<number> }

function componentOf(doc: DesignDocument, id: string) {
  const node = doc.nodes[id]
  return node?.instance?.componentId ?? (node?.instanceOrigin ? doc.nodes[node.instanceOrigin.owner]?.instance?.componentId : undefined)
}

function cancel(pending: Map<string, Pending>, id: string) {
  pending.get(id)?.timers.forEach(timer => window.clearTimeout(timer))
  pending.delete(id)
}

function active(doc: DesignDocument, id: string, entry: Pending) {
  return entry.element.isConnected && !entry.element.matches(':disabled') &&
    !!doc.nodes[id] && entry.component === componentOf(doc, id)
}

/** Timers belong to the live hotspot, including hotspots inside overlays.
 * The reducer evaluates conditions only when their delay actually expires. */
export function usePrototypePointerDelays(
  source: DesignDocument, settled: DesignDocument, frame: string, navigation: number | undefined,
  restart: number, scrubbing: boolean, fire: (id: string, trigger: Trigger, delayMs: number) => void,
) {
  const pending = useRef(new Map<string, Pending>()).current
  const latest = useRef({ settled, fire })
  useLayoutEffect(() => () => {
    for (const id of pending.keys()) cancel(pending, id)
  }, [pending, source, frame, navigation, restart, scrubbing])
  useLayoutEffect(() => {
    latest.current = { settled, fire }
    for (const [id, entry] of pending) if (!active(settled, id, entry)) cancel(pending, id)
  })

  function schedulePointerDelay(id: string, trigger: Trigger, element: HTMLElement) {
    if (scrubbing) return
    const delays = new Set<number>()
    for (const action of effectivePrototypeInteractions(settled, id)) {
      const ms = action.delayMs ?? 0
      if (action.trigger === trigger && Number.isFinite(ms) && ms > 0) delays.add(ms)
    }
    if (!delays.size) return
    const entry: Pending = { element, component: componentOf(settled, id), timers: new Set() }
    if (!active(settled, id, entry)) return
    pending.set(id, entry)
    // One transaction per deadline preserves action order and the event budget.
    for (const ms of delays) {
      const timer = window.setTimeout(() => {
        if (pending.get(id) !== entry) return
        entry.timers.delete(timer)
        if (!entry.timers.size) pending.delete(id)
        if (active(latest.current.settled, id, entry)) latest.current.fire(id, trigger, ms)
      }, ms)
      entry.timers.add(timer)
    }
  }
  return { cancelPointerDelay: (id: string) => cancel(pending, id), schedulePointerDelay }
}
