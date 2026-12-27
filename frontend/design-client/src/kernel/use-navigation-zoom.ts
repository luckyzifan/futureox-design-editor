import { useLazyRef } from '../use-lazy-ref'
import { heldWheelZoom, releasedWheelZoom } from '../wheel-camera-gesture'
import { useLayoutEffect, useRef, useState } from 'react'
import { currentTileSchedulePolicy } from './tile-schedule-source'
import { desktopBridge } from '../desktop'
import { currentPowerSnapshot } from './power-source'
import type { CanvasCamera } from '../canvas-camera'
import { NavigationZoom, type NavigationZoomOptions, type NavigationZoomSample } from './navigation-zoom'

export function useNavigationZoom(view: CanvasCamera, identity: string, enabled: boolean,
  includeTranslation = false, pointerHeld = false, sampleOnFrame = false,
  { adaptiveQuiet = false, settleAtMaximumZoom = false, viewportReplay = false }: Pick<NavigationZoomOptions, 'adaptiveQuiet' | 'settleAtMaximumZoom'> & { viewportReplay?: boolean } = {}) {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    const changed = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  enabled = enabled && visible
  const state = useLazyRef(() => new NavigationZoom(view, { includeTranslation, sampleOnFrame, adaptiveQuiet, settleAtMaximumZoom })), owner = useRef(identity),
    translationOwner = useRef(includeTranslation), schedulingOwner = useRef(sampleOnFrame), quietOwner = useRef(adaptiveQuiet),
    maximumZoomOwner = useRef(settleAtMaximumZoom)
  const [published, setPublished] = useState<NavigationZoomSample>(state.current.sample)
  const publishedRef = useRef(published)
  publishedRef.current = published
  useLayoutEffect(() => {
    const ownerChanged = owner.current !== identity || translationOwner.current !== includeTranslation ||
      schedulingOwner.current !== sampleOnFrame || quietOwner.current !== adaptiveQuiet ||
      maximumZoomOwner.current !== settleAtMaximumZoom
    if (!enabled) {
      // Command zooms, object drags and hidden tabs are not navigation
      // gestures, but their latest camera is the next wheel's baseline.
      const baseline = state.current.sample.view
      if (ownerChanged || publishedRef.current.active || state.current.active ||
          baseline.x !== view.x || baseline.y !== view.y || baseline.zoom !== view.zoom) {
        state.current = new NavigationZoom(view, { includeTranslation, sampleOnFrame, adaptiveQuiet, settleAtMaximumZoom })
        owner.current = identity; translationOwner.current = includeTranslation
        schedulingOwner.current = sampleOnFrame; quietOwner.current = adaptiveQuiet
        maximumZoomOwner.current = settleAtMaximumZoom
        if (publishedRef.current.active) {
          publishedRef.current = state.current.sample
          setPublished(state.current.sample)
        }
      }
      return
    }
    if (ownerChanged) {
      state.current = new NavigationZoom(view, { includeTranslation, sampleOnFrame, adaptiveQuiet, settleAtMaximumZoom }); owner.current = identity
      translationOwner.current = includeTranslation; schedulingOwner.current = sampleOnFrame; quietOwner.current = adaptiveQuiet
      maximumZoomOwner.current = settleAtMaximumZoom
    }
    const current = state.current
    let live = true
    const owns = () => live && state.current === current && owner.current === identity &&
      translationOwner.current === includeTranslation && schedulingOwner.current === sampleOnFrame && quietOwner.current === adaptiveQuiet &&
      maximumZoomOwner.current === settleAtMaximumZoom
    const publish = (sample: NavigationZoomSample) => {
      if (!owns()) return
      const prev = publishedRef.current
      if (prev === sample || (!prev.active && !sample.active)) return
      publishedRef.current = sample
      setPublished(sample)
    }
    publish(current.update(view, performance.now(), pointerHeld))
    let handle: number | undefined
    const tick = () => {
      if (!owns()) return
      const paced = import.meta.env.VITE_DESIGN_CAMERA_CADENCE !== '0'
      // Unfiltered dense wheels can settle at host cadence without depending
      // on a particular solid shader. A slow packet or reversal stays guarded.
      const early = adaptiveQuiet === true && (viewportReplay && import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS === '1' ||
        paced && !includeTranslation && current.denseWheelReady())
      const hz = paced || early ? currentTileSchedulePolicy().displayFrequencyHz : undefined
      const now = performance.now()
      const ended = adaptiveQuiet && !pointerHeld && releasedWheelZoom(view) ? current.finishWheel(view, now) : undefined
      const host = !ended && paced && adaptiveQuiet === true && !includeTranslation &&
        hz !== undefined && hz >= 120 ? desktopBridge() : undefined
      const windowsOnAc = host?.platform === 'win32' && currentPowerSnapshot().state === 'ac'
      const discrete = windowsOnAc && host?.renderPolicy?.gpuAdapterPreference === 'discrete'
      const resumed = !early && paced && windowsOnAc && heldWheelZoom(view) && current.denseWheelReady(hz)
      publish(ended ?? current.frame(now, paced ? hz : undefined, early || resumed ? hz : undefined, windowsOnAc, discrete))
      if (current.active) handle = requestAnimationFrame(tick)
    }
    if (enabled && current.active) handle = requestAnimationFrame(tick)
    return () => { live = false; if (handle !== undefined) cancelAnimationFrame(handle) }
  }, [view.x, view.y, view.zoom, identity, enabled, includeTranslation, pointerHeld, sampleOnFrame, adaptiveQuiet, settleAtMaximumZoom, viewportReplay])
  const sameOwner = owner.current === identity && translationOwner.current === includeTranslation &&
    schedulingOwner.current === sampleOnFrame && quietOwner.current === adaptiveQuiet && maximumZoomOwner.current === settleAtMaximumZoom
  // The input render must suppress exact work before its layout effect
  // publishes the first sampled preview of this gesture.
  const released = includeTranslation && state.current.pointerHeld && !pointerHeld
  const active = enabled && sameOwner && !released && !state.current.reachedMaximumZoom(view, pointerHeld) &&
    (published.active || state.current.inputChanged(view) || includeTranslation && pointerHeld)
  return { suspended: !visible, pendingAgeMs: enabled ? state.current.pendingAge(performance.now()) : 0, active,
    zoomingIn: active && state.current.isZoomingIn(view),
    zoomingOut: active && state.current.isZoomingOut(view),
    panAfterZoomOut: active && includeTranslation && pointerHeld && state.current.isPanningAfterZoomOut(view),
    panEnabled: enabled && includeTranslation,
    sample: active && published.active ? published : undefined }
}
