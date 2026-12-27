/** Exiting overlay transition manager & renderer for close-overlay,
 * outside-click dismissal, and swap-overlay simultaneous outgoing animation.
 * Exiting layers stay strictly non-interactive (`pointerEvents: 'none'`,
 * `aria-hidden="true"`, distinct class/testid from active `.prototype-overlay`)
 * so active overlay queries and `#6188` / `#6492` semantics stay 100% intact. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Bounds, DesignDocument } from './model'
import { prototypeFrameView, type SketchOverlayMotion } from './prototype'
import { StillFrame } from './prototype-frame-layers'
import { reducedMotionRequested } from './prototype-motion'
import { overlayExitMotionFrames } from './prototype-overlay-motion'
import { TransparentOverlay } from './TransparentOverlay'

export type ActiveOverlayRenderSnapshot = {
  id: string
  index: number
  pageId: string
  box: Bounds
  left: number
  top: number
  zIndex: number
  backdrop: string
  backdropFilter?: string
  transparent: boolean
  sketch: boolean
  motion?: SketchOverlayMotion
  document: DesignDocument
}

export type ExitingOverlayEntry = {
  key: string
  id: string
  pageId: string
  box: Bounds
  left: number
  top: number
  zIndex: number
  backdrop: string
  backdropFilter?: string
  transparent: boolean
  sketch: boolean
  mode: 'close' | 'swap'
  motion: SketchOverlayMotion
  document: DesignDocument
}

export function useExitingOverlays(options: {
  currentFrame: string
  activeOverlays: readonly ActiveOverlayRenderSnapshot[]
  closeInstant?: boolean
}) {
  const { currentFrame, activeOverlays, closeInstant = false } = options
  const [exiting, setExiting] = useState<ExitingOverlayEntry[]>([])
  const prevRef = useRef<{ frame: string; overlays: ActiveOverlayRenderSnapshot[] }>({
    frame: currentFrame,
    overlays: [],
  })
  const serialRef = useRef(0)
  const timersRef = useRef<Map<string, number>>(new Map())

  const removeEntry = useCallback((key: string) => {
    const timer = timersRef.current.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      timersRef.current.delete(key)
    }
    setExiting(prev => prev.filter(item => item.key !== key))
  }, [])

  const clearExiting = useCallback(() => {
    for (const timer of timersRef.current.values()) clearTimeout(timer)
    timersRef.current.clear()
    setExiting([])
  }, [])

  useLayoutEffect(() => {
    const prev = prevRef.current
    prevRef.current = { frame: currentFrame, overlays: [...activeOverlays] }
    if (prev.frame !== currentFrame) {
      if (timersRef.current.size > 0) clearExiting()
      return
    }
    if (!prev.overlays.length || reducedMotionRequested()) return
    const nextExiting: ExitingOverlayEntry[] = []
    const activeByIndex = new Map(activeOverlays.map(item => [item.index, item]))
    for (const prior of prev.overlays) {
      const replacement = activeByIndex.get(prior.index)
      if (replacement && replacement.id === prior.id) continue
      if (replacement && replacement.id !== prior.id) {
        const swapMotion = replacement.motion
        if (!swapMotion || !Number.isFinite(swapMotion.duration) || swapMotion.duration <= 0 || swapMotion.style === 'none') continue
        const isOutOnly = swapMotion.style.startsWith('move-out-') || swapMotion.style.startsWith('slide-out-')
        serialRef.current += 1
        nextExiting.push({
          key: `exit-swap-${prior.id}-${serialRef.current}`,
          id: prior.id,
          pageId: prior.pageId,
          box: prior.box,
          left: prior.left,
          top: prior.top,
          zIndex: isOutOnly ? replacement.zIndex + 1 : replacement.zIndex,
          backdrop: 'transparent',
          backdropFilter: undefined,
          transparent: prior.transparent,
          sketch: prior.sketch,
          mode: 'swap',
          motion: swapMotion,
          document: prior.document,
        })
        continue
      }
      // Overlay closed (popped from stack or dismissed by click-outside / hold end).
      if (closeInstant) continue
      const closeMotion = prior.motion
      if (!closeMotion || !Number.isFinite(closeMotion.duration) || closeMotion.duration <= 0 || closeMotion.style === 'none') continue
      serialRef.current += 1
      nextExiting.push({
        key: `exit-close-${prior.id}-${serialRef.current}`,
        id: prior.id,
        pageId: prior.pageId,
        box: prior.box,
        left: prior.left,
        top: prior.top,
        zIndex: prior.zIndex,
        backdrop: prior.backdrop,
        backdropFilter: prior.backdropFilter,
        transparent: prior.transparent,
        sketch: prior.sketch,
        mode: 'close',
        motion: closeMotion,
        document: prior.document,
      })
    }
    if (!nextExiting.length) return
    setExiting(current => [...current, ...nextExiting])
    for (const entry of nextExiting) {
      if (!Number.isFinite(entry.motion.duration) || entry.motion.duration <= 0) continue
      const timer = window.setTimeout(() => removeEntry(entry.key), entry.motion.duration + 32)
      timersRef.current.set(entry.key, timer)
    }
  }, [currentFrame, activeOverlays, closeInstant, clearExiting, removeEntry])

  useEffect(() => () => {
    for (const timer of timersRef.current.values()) clearTimeout(timer)
    timersRef.current.clear()
  }, [])

  return { exitingOverlays: exiting, removeExitingOverlay: removeEntry, clearExitingOverlays: clearExiting }
}

export function ExitingOverlayLayer({
  item,
  zoom,
  onDone,
}: {
  item: ExitingOverlayEntry
  zoom: number
  onDone: (key: string) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const isolatedDoc = useMemo(() => {
    if (!item.document.nodes[item.id]) return undefined
    try {
      return prototypeFrameView(item.document, item.id).document
    } catch (error) {
      void error
      return undefined
    }
  }, [item.document, item.id])

  useLayoutEffect(() => {
    const el = boxRef.current
    const host = hostRef.current
    if (!el?.animate || !host || !Number.isFinite(item.motion.duration) || item.motion.duration <= 0 || item.motion.style === 'none' || reducedMotionRequested()) return
    const own = el.getBoundingClientRect()
    const view = host.getBoundingClientRect()
    const frames = overlayExitMotionFrames({
      style: item.motion.style,
      easing: item.motion.easing,
      springParams: item.motion.springParams,
      durationMs: item.motion.duration,
      mode: item.mode,
      offsets: {
        left: view.left - own.right,
        right: view.right - own.left,
        top: view.top - own.bottom,
        bottom: view.bottom - own.top,
      },
    })
    if (!frames.length) return
    const contentAnim = el.animate(frames, { duration: item.motion.duration, fill: 'forwards' })
    const backdropAnim = item.mode === 'close' && item.backdrop !== 'transparent' && host.animate
      ? host.animate([{ opacity: 1 }, { opacity: 0 }], { duration: item.motion.duration, fill: 'forwards' })
      : undefined
    contentAnim.onfinish = () => onDoneRef.current(item.key)
    return () => {
      contentAnim.cancel()
      backdropAnim?.cancel()
    }
  }, [item.key, item.mode, item.motion.duration, item.motion.easing, item.motion.springParams, item.motion.style, item.backdrop])

  if (!isolatedDoc) return null
  const contentWidth = Math.max(1, Math.floor(item.box.width * zoom + 1e-6))
  const contentHeight = Math.max(1, Math.floor(item.box.height * zoom + 1e-6))

  return (
    <div
      ref={hostRef}
      className="prototype-overlay-exit"
      data-testid="prototype-exiting-overlay"
      data-exiting-overlay={item.id}
      data-exit-mode={item.mode}
      data-exit-motion-style={item.motion.style}
      data-exit-motion-duration={String(item.motion.duration)}
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        overflow: item.sketch ? 'hidden' : undefined,
        background: item.mode === 'close' ? item.backdrop : 'transparent',
        backdropFilter: item.mode === 'close' ? item.backdropFilter : undefined,
        pointerEvents: 'none',
        zIndex: item.zIndex,
      }}
    >
      <div
        ref={boxRef}
        style={{
          position: 'absolute',
          left: item.left,
          top: item.top,
          width: item.box.width * zoom,
          height: item.box.height * zoom,
          overflow: 'hidden',
          background: item.transparent || item.sketch ? 'transparent' : 'white',
          boxShadow: item.sketch || item.transparent ? undefined : '0 8px 40px #0005',
          filter: !item.sketch && item.transparent ? 'drop-shadow(0 12px 32px rgba(0, 0, 0, 0.28))' : undefined,
          pointerEvents: 'none',
        }}
      >
        {item.transparent ? (
          <TransparentOverlay doc={item.document} id={item.id} pageId={item.pageId} box={item.box} zoom={zoom} />
        ) : (
          <StillFrame
            document={isolatedDoc}
            pageId={item.pageId}
            width={contentWidth}
            height={contentHeight}
            x={-item.box.x * zoom}
            y={-item.box.y * zoom}
            zoom={zoom}
          />
        )}
      </div>
    </div>
  )
}
