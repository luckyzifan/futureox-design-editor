import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DOMAttributes } from 'react'
import { KernelSurface } from './kernel/Surface'
import { TransparentOverlay } from './TransparentOverlay'
import { findPrototypeGifFill, findPrototypeVideoFill, PrototypeGifFromFill, PrototypeVideoFromFill } from './prototype-player-media'
import { overlayMotionFrames } from './prototype-overlay-motion'
import { shouldUseTransparentOverlay } from './prototype-preview-layout'
import { rasterUri } from './raster-assets'
import { effectivePrototypeInteractions, normalizeSafePrototypeUrl, prototypeEase, prototypeFrameView, type Interaction, type PrototypeEasing, type PrototypeState, type PrototypeMediaRuntime, type SketchOverlayMotion, type SpringParams } from './prototype'
import { alignedScrollTarget, collectTextLinkHotspots, interceptsTextLink, isAxisAlignedHotspotMatrix, nestedPrototypeLocalClip, planNestedScrollTo, prototypeHotspotStyle, prototypeTextLinkTarget } from './prototype-player-helpers'
import { reducedMotionRequested, startTransitionClock } from './prototype-motion'
import { useSketchPaging } from './prototype-sketch-paging'
import { animatePrototypeScroll } from './prototype-scroll'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { allParents, apply, scene } from './geometry'
import type { DesignDocument } from './model'
import { sketchViewport } from './sketch-prototype-viewport'
import { nestedPrototypeClip, nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'

export type OverlayScrollRequest = {
  target: string
  offset?: { x: number; y: number }
  align?: PrototypeState['scrollAlign']
  serial?: number
  transitionMs?: number
  transitionEasing?: PrototypeEasing
  transitionSpringParams?: SpringParams
}

export function Overlay({
  sketch,
  motion,
  dissolvePrevious,
  dissolveOpacity,
  doc,
  id,
  pageId,
  entries,
  box,
  zoom,
  mediaRuntime,
  onRuntimeSync,
  inactive = false,
  blocked,
  dispatch,
  hotspotEvents,
  onOpenLink,
  scrollRequest,
}: {
  sketch: boolean
  motion?: SketchOverlayMotion
  dissolvePrevious?: { document: DesignDocument; opacity: number }
  dissolveOpacity?: number
  doc: DesignDocument
  id: string
  pageId: string
  entries: ReturnType<typeof scene>
  box: ReturnType<typeof scene>[number]['bounds']
  zoom: number
  mediaRuntime?: Record<string, PrototypeMediaRuntime>
  onRuntimeSync?: (nodeId: string, update: { currentTime: number; playing?: boolean; muted?: boolean; ended?: boolean }) => void
  inactive?: boolean
  blocked: (id: string) => boolean
  dispatch: (id: string, trigger: Interaction['trigger'], only?: Interaction) => void
  hotspotEvents: (id: string) => DOMAttributes<HTMLButtonElement>
  onOpenLink?: (url: string) => void
  scrollRequest?: OverlayScrollRequest
}) {
  const { tr } = useProfessionalDialogText()
  const [scrollOffsets, setScrollOffsets] = useState<Record<string, { x: number; y: number }>>({})
  const scrollOffsetsRef = useRef(scrollOffsets)
  scrollOffsetsRef.current = scrollOffsets
  const pointerDragRef = useRef<{ id: number; x: number; y: number; capture?: HTMLElement } | null>(null)
  const overlayViewport = useMemo(() => (sketch ? sketchViewport(doc, doc.nodes[id]) : undefined) ?? { width: box.width, height: box.height }, [doc, id, sketch, box.width, box.height])
  const view = useMemo(() => nestedPrototypeView(doc, id, scrollOffsets, true, true, overlayViewport, sketch),
    [doc, id, scrollOffsets, overlayViewport, sketch])
  const viewDoc = view.doc
  const viewEntries = useMemo(() => viewDoc === doc ? entries : scene(viewDoc, pageId), [doc, entries, pageId, viewDoc])
  const overlayEntryTable = useMemo(() => new Map(viewEntries.map(item => [item.id, item])), [viewEntries])
  const parents = useMemo(() => allParents(viewDoc), [viewDoc])
  const overlayData = useMemo(() => {
    const nodes = { ...viewDoc.nodes }
    const children = new Set<string>()
    const visited = new Set<string>()
    const stack: string[] = [id]
    while (stack.length > 0) {
      const target = stack.pop()
      if (!target || visited.has(target)) continue
      visited.add(target)
      const node = viewDoc.nodes[target]
      if (!node || node.visible === false) continue
      children.add(target)
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i])
      }
    }
    let at = id
    const seenAncestors = new Set<string>()
    while (parents.has(at) && !seenAncestors.has(at)) {
      seenAncestors.add(at)
      const parent = parents.get(at)
      if (!parent) break
      const siblings = nodes[parent]?.children || viewDoc.pages.find((p) => p.id === parent)?.children || []
      for (const sibling of siblings)
        if (sibling !== at && Object.hasOwn(nodes, sibling) && nodes[sibling]) {
          nodes[sibling] = { ...nodes[sibling], visible: false }
        }
      at = parent
    }
    return { nodes, children }
  }, [viewDoc, id, parents])
  const { nodes, children } = overlayData
  const transparent = useMemo(() => shouldUseTransparentOverlay(viewDoc, viewDoc.nodes[id], sketch), [viewDoc, id, sketch])
  const element = useRef<HTMLDivElement>(null)
  const surfacePendingRef = useRef(false)
  const [surfacePending, setSurfacePending] = useState(false)
  const handleTransparentReadyChange = useCallback((ready: boolean) => {
    const pending = !ready
    surfacePendingRef.current = pending
    setSurfacePending(previous => previous === pending ? previous : pending)
  }, [])
  useLayoutEffect(() => {
    if (!transparent) {
      surfacePendingRef.current = false
      setSurfacePending(false)
    }
  }, [transparent])
  const frameNode = doc.nodes[id]
  const overflow = frameNode?.prototypeOverflow
  const scrollX = overflow === 'horizontal' || overflow === 'both'
  const scrollY = overflow === 'vertical' || overflow === 'both'
  const scrollable = !transparent && (scrollX || scrollY)
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const contentWidth = Number.isFinite(box.width * safeZoom) ? Math.max(0, box.width * safeZoom) : 0
  const contentHeight = Number.isFinite(box.height * safeZoom) ? Math.max(0, box.height * safeZoom) : 0
  const pageMoved = useSketchPaging({
    host: element, view, offsets: scrollOffsetsRef, update: setScrollOffsets, enabled: !!sketch && !inactive, overlay: true,
    epoch: [scrollRequest?.serial, zoom].join('/'),
  })
  const scrollContextRef = useRef({ doc, pageId, view, viewEntries, overlayEntryTable, children, box, zoom, scrollable, scrollX, scrollY })
  scrollContextRef.current = { doc, pageId, view, viewEntries, overlayEntryTable, children, box, zoom, scrollable, scrollX, scrollY }
  useEffect(() => {
    if (inactive || !scrollRequest?.target) return
    const ctx = scrollContextRef.current
    if (!ctx.children.has(scrollRequest.target)) return
    const cancels: Array<() => void> = []
    const safeOffset = scrollRequest.offset
      ? {
          x: Number.isFinite(scrollRequest.offset.x) ? scrollRequest.offset.x : 0,
          y: Number.isFinite(scrollRequest.offset.y) ? scrollRequest.offset.y : 0,
        }
      : undefined
    if (ctx.view.ranges.size > 0) {
      const { moves } = planNestedScrollTo(ctx.doc, ctx.pageId, ctx.view.ranges, scrollRequest.target, safeOffset, scrollRequest.align)
      if (moves.size > 0) {
        const transitionMs =
          typeof scrollRequest.transitionMs === 'number' && Number.isFinite(scrollRequest.transitionMs) && scrollRequest.transitionMs > 0
            ? scrollRequest.transitionMs
            : 0
        if (!transitionMs || reducedMotionRequested()) {
          const next = { ...scrollOffsetsRef.current }
          for (const [ancId, move] of moves) next[ancId] = move.to
          scrollOffsetsRef.current = next
          setScrollOffsets(next)
        } else {
          const stopClock = startTransitionClock(transitionMs, t => {
            const eased = prototypeEase(scrollRequest.transitionEasing, t, scrollRequest.transitionSpringParams)
            setScrollOffsets(prev => {
              const next = { ...prev }
              for (const [ancId, move] of moves) {
                next[ancId] = {
                  x: move.from.x + (move.to.x - move.from.x) * eased,
                  y: move.from.y + (move.to.y - move.from.y) * eased,
                }
              }
              scrollOffsetsRef.current = next
              return next
            })
          })
          cancels.push(stopClock)
        }
      }
    } else if (ctx.scrollable && element.current) {
      const targetEntry = ctx.overlayEntryTable.get(scrollRequest.target)
      if (targetEntry) {
        const point = alignedScrollTarget({
          ...targetEntry.bounds, x: targetEntry.bounds.x - ctx.box.x, y: targetEntry.bounds.y - ctx.box.y,
        }, ctx.box, safeOffset, scrollRequest.align)
        const rawLeft = point.x * ctx.zoom
        const rawTop = point.y * ctx.zoom
        const targetLeft = Number.isFinite(rawLeft) ? Math.max(0, rawLeft) : 0
        const targetTop = Number.isFinite(rawTop) ? Math.max(0, rawTop) : 0
        const transitionMs =
          typeof scrollRequest.transitionMs === 'number' && Number.isFinite(scrollRequest.transitionMs) && scrollRequest.transitionMs > 0
            ? scrollRequest.transitionMs
            : 0
        cancels.push(animatePrototypeScroll(element.current, {
          left: ctx.scrollX ? targetLeft : 0,
          top: ctx.scrollY ? targetTop : 0,
        }, transitionMs, scrollRequest.transitionEasing, undefined, scrollRequest.transitionSpringParams))
      }
    }
    if (!cancels.length) return
    const host = element.current?.closest<HTMLElement>('[data-prototype-overlay]') ?? element.current
    const interrupt = () => { for (const stop of cancels) stop() }
    if (host) {
      for (const name of ['wheel', 'touchstart', 'pointerdown']) host.addEventListener(name, interrupt, { passive: true })
    }
    return () => {
      interrupt()
      if (host) {
        for (const name of ['wheel', 'touchstart', 'pointerdown']) host.removeEventListener(name, interrupt)
      }
    }
  }, [scrollRequest?.target, scrollRequest?.offset?.x, scrollRequest?.offset?.y, scrollRequest?.align?.alignX, scrollRequest?.align?.alignY, scrollRequest?.serial, id, inactive])
  useEffect(() => {
    const target = element.current
    const host = target?.closest<HTMLElement>('[data-prototype-overlay]') ?? target
    if (!target || !host || inactive || !view.ranges.size) return
    let touchPoint: { id: number; x: number; y: number } | null = null
    const pan = (x: number, y: number, dx: number, dy: number) => {
      const rect = target.getBoundingClientRect()
      const scale = zoom || 1
      const local = { x: (x - rect.left) / scale, y: (y - rect.top) / scale }
      const { view, viewEntries, overlayEntryTable } = scrollContextRef.current
      const root = overlayEntryTable.get(id)
      const point = root ? apply(root.matrix, local) : local
      const offsets = scrollOffsetsRef.current
      const move = nestedPrototypeScroll(view, viewEntries, point, { x: dx / scale, y: dy / scale }, offsets)
      if (!move) return false
      if (offsets[move.id]?.x === move.x && offsets[move.id]?.y === move.y) return true
      const next = { ...offsets, [move.id]: { x: move.x, y: move.y } }
      scrollOffsetsRef.current = next
      setScrollOffsets(next)
      pageMoved(move.id)
      return true
    }
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.defaultPrevented) return
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (target.clientHeight || box.height * zoom) : 1
      const horizontal = event.shiftKey && !event.deltaX
      const dx = scale * (horizontal ? event.deltaY : event.deltaX)
      const dy = horizontal ? 0 : scale * event.deltaY
      if (pan(event.clientX, event.clientY, dx, dy)) event.preventDefault()
    }
    const touch = (event: TouchEvent) => {
      const contact = event.touches.length === 1 ? event.touches[0] : null
      const previous = touchPoint
      touchPoint = contact ? { id: contact.identifier, x: contact.clientX, y: contact.clientY } : null
      if (event.type === 'touchmove' && contact && previous?.id === contact.identifier &&
          pan(previous.x, previous.y, previous.x - contact.clientX, previous.y - contact.clientY)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const dragDown = (event: globalThis.PointerEvent) => {
      if (event.button !== 0 || event.pointerType === 'touch') return
      const hit = event.target as Element | null
      if (!hit || !target.contains(hit) || hit.closest?.('.prototype-hotspot,button,input,select,textarea,a')) return
      pointerDragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
      event.stopPropagation()
    }
    const dragMove = (event: globalThis.PointerEvent) => {
      const drag = pointerDragRef.current
      if (!drag || drag.id !== event.pointerId) return
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y
      if (!drag.capture) {
        if (Math.hypot(dx, dy) < 3) return
        // Chromium sends the click after pointerup to the capture owner.
        // Keep it off a dismissible backdrop so a pan cannot close the sheet.
        drag.capture = host.dataset.overlayCloseOutside === 'true' ? target : host
        drag.capture.setPointerCapture?.(event.pointerId)
      }
      event.preventDefault()
      event.stopPropagation()
      drag.x = event.clientX
      drag.y = event.clientY
      pan(event.clientX, event.clientY, -dx, -dy)
    }
    const clearDrag = (pointerId?: number) => {
      const drag = pointerDragRef.current
      if (!drag || (pointerId !== undefined && drag.id !== pointerId)) return
      pointerDragRef.current = null
      if (drag.capture) {
        try {
          if (drag.capture.hasPointerCapture?.(drag.id)) drag.capture.releasePointerCapture(drag.id)
        } catch (error) {
          void error
        }
      }
    }
    const dragUp = (event: globalThis.PointerEvent) => {
      clearDrag(event.pointerId)
    }
    const dragLostCapture = (event: globalThis.PointerEvent) => {
      clearDrag(event.pointerId)
    }
    const dragBlur = () => {
      clearDrag()
    }
    const touchTypes = ['touchstart', 'touchmove', 'touchcancel', 'touchend'] as const
    host.addEventListener('wheel', wheel, { passive: false })
    for (const name of touchTypes) host.addEventListener(name, touch, { passive: false })
    host.addEventListener('pointerdown', dragDown)
    host.addEventListener('lostpointercapture', dragLostCapture)
    window.addEventListener('pointermove', dragMove)
    window.addEventListener('pointerup', dragUp)
    window.addEventListener('pointercancel', dragUp)
    window.addEventListener('blur', dragBlur)
    return () => {
      clearDrag()
      host.removeEventListener('wheel', wheel)
      for (const name of touchTypes) host.removeEventListener(name, touch)
      host.removeEventListener('pointerdown', dragDown)
      host.removeEventListener('lostpointercapture', dragLostCapture)
      window.removeEventListener('pointermove', dragMove)
      window.removeEventListener('pointerup', dragUp)
      window.removeEventListener('pointercancel', dragUp)
      window.removeEventListener('blur', dragBlur)
    }
  }, [box.height, box.width, id, inactive, view.ranges.size, pageMoved, zoom])
  useLayoutEffect(() => {
    if (transparent && (surfacePendingRef.current || surfacePending)) return
    const el = element.current, host = el?.closest<HTMLElement>('[data-prototype-overlay]')
    if (!el?.animate || !host || !motion?.duration || motion.style === 'none' || reducedMotionRequested()) return
    const own = el.getBoundingClientRect(), view = host.getBoundingClientRect()
    const frames = overlayMotionFrames({
      style: motion.style,
      easing: motion.easing,
      springParams: motion.springParams,
      durationMs: motion.duration,
      offsets: {
        left: view.left - own.right,
        right: view.right - own.left,
        top: view.top - own.bottom,
        bottom: view.bottom - own.top,
      },
    })
    if (!frames.length) return
    const animation = el.animate(frames, { duration: motion.duration })
    return () => animation.cancel()
  }, [id, transparent, surfacePending, motion?.serial, motion?.style, motion?.duration, motion?.easing, motion?.springParams])
  const dispatchRef = useRef(dispatch)
  dispatchRef.current = dispatch
  const afterDelayTimersRef = useRef<Map<string, number>>(new Map())
  const afterDelayFiredRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const map = afterDelayTimersRef.current, fired = afterDelayFiredRef.current
    if (inactive) {
      map.forEach(clearTimeout)
      map.clear()
      return
    }
    const activeKeys = new Set<string>()
    for (const target of children) {
      const node = doc.nodes[target]
      const ownerComp = node?.instance?.componentId ?? (node?.instanceOrigin ? doc.nodes[node.instanceOrigin.owner]?.instance?.componentId ?? '' : '')
      effectivePrototypeInteractions(doc, target).forEach((e, idx) => {
        if (e.trigger !== 'after-delay') return
        const rawDelay = e.delayMs
        if (rawDelay !== undefined && (!Number.isFinite(rawDelay) || rawDelay < 0)) return
        const delayMs = rawDelay ?? 0
        const key = `${target}:${ownerComp}:${idx}:${delayMs}`
        activeKeys.add(key)
        if (!map.has(key) && !fired.has(key)) map.set(key, window.setTimeout(() => {
          map.delete(key)
          fired.add(key)
          dispatchRef.current(target, e.trigger, e)
        }, delayMs))
      })
    }
    for (const [key, timer] of [...map.entries()]) {
      if (!activeKeys.has(key)) {
        clearTimeout(timer)
        map.delete(key)
      }
    }
    for (const key of [...fired]) {
      if (!activeKeys.has(key)) fired.delete(key)
    }
  }, [doc, id, inactive, children])
  useEffect(() => () => {
    afterDelayTimersRef.current.forEach(clearTimeout)
    afterDelayTimersRef.current.clear()
    afterDelayFiredRef.current.clear()
  }, [])
  const previousIsolatedDoc = useMemo(() => {
    if (!dissolvePrevious || !dissolvePrevious.document.nodes[id]) return undefined
    try {
      return prototypeFrameView(dissolvePrevious.document, id).document
    } catch (error) {
      void error
      return undefined
    }
  }, [dissolvePrevious?.document, id])
  return (
    <div
      className="prototype-overlay"
      ref={element}
      data-overlay-motion-style={motion?.style}
      data-overlay-motion-duration={motion?.duration}
      style={{
        position: 'relative',
        width: box.width * zoom,
        height: box.height * zoom,
        // Nested scroll offsets already move the content and hit map.
        // Keep one scroll owner so native overflow cannot apply it twice.
        ...(view.ranges.size || !scrollable ? { overflow: 'hidden' } : {
          overflowX: scrollX ? 'auto' : 'hidden', overflowY: scrollY ? 'auto' : 'hidden',
        }),
        background: transparent || sketch ? 'transparent' : 'white',
        boxShadow: sketch || transparent ? undefined : '0 8px 40px #0005',
        filter: !sketch && transparent ? 'drop-shadow(0 12px 32px rgba(0, 0, 0, 0.28))' : undefined,
        opacity: transparent && surfacePending && !!motion?.duration && motion.style !== 'none' ? 0 : undefined,
      }}
    >
      <div style={{ position: 'relative', width: contentWidth, height: contentHeight }}>
      {dissolvePrevious && previousIsolatedDoc && (
        <div
          data-testid="prototype-overlay-previous-layer"
          aria-hidden="true"
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none', opacity: dissolvePrevious.opacity }}
        >
          {transparent ? <TransparentOverlay doc={dissolvePrevious.document} id={id} pageId={pageId} box={box} zoom={zoom} /> :
          <KernelSurface
            document={previousIsolatedDoc}
            pageId={pageId}
            width={Math.max(1, Math.ceil(contentWidth))}
            height={Math.max(1, Math.ceil(contentHeight))}
            view={{ x: -box.x * safeZoom, y: -box.y * safeZoom, zoom: safeZoom }}
            grid={false}
            suppressLoadingPlaceholder
            gpuFallbackOnBusy
          />}
        </div>
      )}
      <div style={dissolveOpacity !== undefined ? { opacity: dissolveOpacity } : undefined}>
      {transparent ? <TransparentOverlay doc={viewDoc} id={id} pageId={pageId} box={box} zoom={safeZoom} onReadyStateChange={handleTransparentReadyChange} /> :
      <KernelSurface
        document={{ ...viewDoc, nodes }}
        pageId={pageId}
        width={Math.max(1, Math.floor(contentWidth + 1e-6))}
        height={Math.max(1, Math.floor(contentHeight + 1e-6))}
        view={{ x: -box.x * safeZoom, y: -box.y * safeZoom, zoom: safeZoom }}
        grid={false}
        suppressLoadingPlaceholder
        gpuFallbackOnBusy
      />}
      </div>
      {viewEntries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = viewDoc.nodes[e.id]
          return !!node?.visible && !!findPrototypeVideoFill(node)
        })
        .map((e) => (
          <PrototypeVideoFromFill
            key={`overlay-video-${e.id}`}
            document={viewDoc}
            entry={e}
            node={viewDoc.nodes[e.id]}
            frame={box}
            zoom={zoom}
            opacityRoot={id}
            table={overlayEntryTable}
            nestedRanges={view.ranges}
            runtime={mediaRuntime?.[e.id]}
            onRuntimeSync={onRuntimeSync}
          />
        ))}
      {viewEntries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = viewDoc.nodes[e.id]
          return !!node?.visible && !!findPrototypeGifFill(node, viewDoc)
        })
        .map((e) => (
          <PrototypeGifFromFill
            key={`overlay-gif-${e.id}`}
            document={viewDoc}
            entry={e}
            node={viewDoc.nodes[e.id]}
            frame={box}
            zoom={zoom}
            opacityRoot={id}
            table={overlayEntryTable}
            nestedRanges={view.ranges}
          />
        ))}
      {collectTextLinkHotspots(viewDoc, viewEntries, children, new Set(), new Set(), id => interceptsTextLink(effectivePrototypeInteractions(viewDoc, id)), normalizeSafePrototypeUrl).map((link, index) => {
        const entry = overlayEntryTable.get(link.id)
        if (!entry) return null
        const node = viewDoc.nodes[link.id]
        const hover = hotspotEvents(link.id)
        const target = prototypeTextLinkTarget(node, entry, link)
        const clipPath = isAxisAlignedHotspotMatrix(target.entry.matrix)
          ? nestedPrototypeClip(view, overlayEntryTable, target.entry, zoom)
          : nestedPrototypeLocalClip(view.ranges, viewDoc, overlayEntryTable, target.entry, target.localSize)
        return (
          <button
            type="button"
            key={`overlay-text-link-${link.key ?? `${link.id}-${index}`}`}
            className="prototype-hotspot prototype-text-link-hotspot"
            data-testid="prototype-text-link-hotspot"
            data-link-url={link.url}
            data-prototype-owner={link.id}
            onPointerEnter={hover.onPointerEnter}
            onPointerLeave={hover.onPointerLeave}
            aria-label={`${link.name || tr('文字链接')}: ${link.url}`}
            title={link.url}
            disabled={blocked(link.id)}
            style={{ ...prototypeHotspotStyle(target.node, target.entry, box, zoom, { clipPath }), zIndex: 2, cursor: 'pointer' }}
            onClick={event => {
              event.stopPropagation()
              onOpenLink?.(link.url)
            }}
          />
        )
      })}
      {viewEntries
        .filter((e) => children.has(e.id) && effectivePrototypeInteractions(viewDoc, e.id).length > 0)
        .map((e) => {
          const node = viewDoc.nodes[e.id]
          const clipPath = isAxisAlignedHotspotMatrix(e.matrix)
            ? nestedPrototypeClip(view, overlayEntryTable, e, zoom)
            : nestedPrototypeLocalClip(view.ranges, viewDoc, overlayEntryTable, e)
          return (
            <button
              type="button"
              key={e.id}
              className="prototype-hotspot"
              aria-label={node.name || tr('弹层交互')}
              data-prototype-owner={e.id}
              disabled={blocked(e.id)}
              style={prototypeHotspotStyle(node, e, box, zoom, { clipPath })}
              {...hotspotEvents(e.id)}
            />
          )
        })}
      </div>
    </div>
  )
}
