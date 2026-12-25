import { useLazyRef } from '../use-lazy-ref'
import { useLayoutEffect, useRef, useState } from 'react'
import { FrameDebouncedValue } from './frame-debounced-value'
import type { CanvasCamera } from '../canvas-camera'

function useActivity(value: number | string, identity: string) {
  const state = useLazyRef(() => new FrameDebouncedValue<number | string>(2)),
    owner = useRef(identity)
  const [settled, setSettled] = useState({ value, identity })
  const settledRef = useRef(settled)
  settledRef.current = settled
  const publishSettled = (nextValue: number | string, nextIdentity: string, completedPending = false) => {
    const prev = settledRef.current
    if (!completedPending && Object.is(prev.value, nextValue) && prev.identity === nextIdentity) return
    const next = { value: nextValue, identity: nextIdentity }
    settledRef.current = next
    setSettled(next)
  }
  useLayoutEffect(() => {
    if (owner.current !== identity) {
      state.current.clear()
      owner.current = identity
    }
    if (state.current.queue(value)) publishSettled(value, identity)
    let frame: number | undefined
    const tick = () => {
      // An equal-value reversal still changed the published activity flag.
      if (state.current.onFrame()) publishSettled(state.current.value!, identity, true)
      if (state.current.pending) frame = requestAnimationFrame(tick)
    }
    if (state.current.pending) frame = requestAnimationFrame(tick)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [value, identity])
  // A reversal can return to the committed value while a newer camera is
  // still queued. Equality alone would label that moving frame as settled,
  // briefly switching sampling/prefetch tiers before the two-frame boundary.
  return settled.identity === identity && (settled.value !== value || state.current.pending)
}
export const useZoomActivity = (zoom: number, identity: string) => useActivity(zoom, identity)
export const useCameraActivity = (view: CanvasCamera, identity: string) =>
  useActivity(`${view.x}/${view.y}/${view.zoom}`, identity)
