import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DOMAttributes } from 'react'
import { KernelSurface } from './kernel/Surface'
import { TransparentOverlay } from './TransparentOverlay'
import { computeEffectiveLayerOpacity, computeVideoLocalClipPath, PrototypeVideoLayer } from './PrototypeVideoLayer'
import { overlayMotionFrames } from './prototype-overlay-motion'
import { shouldUseTransparentOverlay } from './prototype-preview-layout'
import { rasterUri } from './raster-assets'
import { effectivePrototypeInteractions, normalizeSafePrototypeUrl, prototypeFrameView, type Interaction, type PrototypeMediaRuntime, type SketchOverlayMotion } from './prototype'
import { collectTextLinkHotspots } from './prototype-player-helpers'
import { reducedMotionRequested } from './prototype-motion'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { allParents, apply, scene } from './geometry'
import type { DesignDocument } from './model'
import { sketchViewport } from './sketch-prototype-viewport'
import { nestedPrototypeClip, nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { isAxisAlignedHotspotMatrix, nestedPrototypeLocalClip, prototypeHotspotStyle } from './prototype-player-helpers'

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
  onRuntimeSync?: (nodeId: string, update: { currentTime: number; playing?: boolean; ended?: boolean }) => void
  inactive?: boolean
  blocked: (id: string) => boolean
  dispatch: (id: string, trigger: Interaction['trigger'], only?: Interaction) => void
  hotspotEvents: (id: string) => DOMAttributes<HTMLButtonElement>
  onOpenLink?: (url: string) => void
}) {
  const { tr } = useProfessionalDialogText()
  const [scrollOffsets, setScrollOffsets] = useState<Record<string, { x: number; y: number }>>({})
  const scrollOffsetsRef = useRef(scrollOffsets)
  scrollOffsetsRef.current = scrollOffsets
  const pointerDragRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const overlayViewport = useMemo(() => (sketch ? sketchViewport(doc, doc.nodes[id]) : undefined) ?? { width: box.width, height: box.height }, [doc, id, sketch, box.width, box.height])
  const view = useMemo(() => nestedPrototypeView(doc, id, scrollOffsets, true, true, overlayViewport),
    [doc, id, scrollOffsets, overlayViewport])
  const viewDoc = view.doc
  const viewEntries = useMemo(() => viewDoc === doc ? entries : scene(viewDoc, pageId), [doc, entries, pageId, viewDoc])
  const overlayEntryTable = useMemo(() => new Map(viewEntries.map(item => [item.id, item])), [viewEntries])
  const parents = useMemo(() => allParents(viewDoc), [viewDoc])
  const overlayData = useMemo(() => {
    const nodes = { ...viewDoc.nodes }
    const children = new Set<string>()
    const visit = (target: string) => {
      const node = viewDoc.nodes[target]
      if (!node || node.visible === false) return
      children.add(target)
      node.children.forEach(visit)
    }
    visit(id)
    let at = id
    while (parents.has(at)) {
      const parent = parents.get(at)
      if (!parent) break
      const siblings = nodes[parent]?.children || viewDoc.pages.find((p) => p.id === parent)?.children || []
      for (const sibling of siblings)
        if (sibling !== at) nodes[sibling] = { ...nodes[sibling], visible: false }
      at = parent
    }
    return { nodes, children }
  }, [viewDoc, id, parents])
  const { nodes, children } = overlayData
  const transparent = useMemo(() => shouldUseTransparentOverlay(viewDoc, viewDoc.nodes[id], sketch), [viewDoc, id, sketch])
  const element = useRef<HTMLDivElement>(null)
  const frameNode = doc.nodes[id]
  const overflow = frameNode?.prototypeOverflow
  const scrollX = overflow === 'horizontal' || overflow === 'both'
  const scrollY = overflow === 'vertical' || overflow === 'both'
  const scrollable = !transparent && (scrollX || scrollY)
  const contentWidth = box.width * zoom
  const contentHeight = box.height * zoom
  useEffect(() => {
    const target = element.current
    const host = target?.closest<HTMLElement>('[data-prototype-overlay]') ?? target
    if (!target || !host || !view.ranges.size) return
    let touchPoint: { id: number; x: number; y: number } | null = null
    const pan = (x: number, y: number, dx: number, dy: number) => {
      const rect = target.getBoundingClientRect()
      const scale = zoom || 1
      const local = { x: (x - rect.left) / scale, y: (y - rect.top) / scale }
      const root = overlayEntryTable.get(id)
      const point = root ? apply(root.matrix, local) : local
      const offsets = scrollOffsetsRef.current
      const move = nestedPrototypeScroll(view, viewEntries, point, { x: dx / scale, y: dy / scale }, offsets)
      if (!move) return false
      if (offsets[move.id]?.x === move.x && offsets[move.id]?.y === move.y) return true
      const next = { ...offsets, [move.id]: { x: move.x, y: move.y } }
      scrollOffsetsRef.current = next
      setScrollOffsets(next)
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
      if (hit?.closest?.('.prototype-hotspot,button,input,select,textarea,a')) return
      pointerDragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
      event.stopPropagation()
    }
    const dragMove = (event: globalThis.PointerEvent) => {
      const drag = pointerDragRef.current
      if (!drag || drag.id !== event.pointerId) return
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 3) return
        drag.moved = true
        host.setPointerCapture?.(event.pointerId)
      }
      event.preventDefault()
      event.stopPropagation()
      drag.x = event.clientX
      drag.y = event.clientY
      pan(event.clientX, event.clientY, -dx, -dy)
    }
    const dragUp = (event: globalThis.PointerEvent) => {
      if (pointerDragRef.current?.id === event.pointerId) pointerDragRef.current = null
    }
    const touchTypes = ['touchstart', 'touchmove', 'touchcancel', 'touchend'] as const
    host.addEventListener('wheel', wheel, { passive: false })
    for (const name of touchTypes) host.addEventListener(name, touch, { passive: false })
    host.addEventListener('pointerdown', dragDown)
    window.addEventListener('pointermove', dragMove)
    window.addEventListener('pointerup', dragUp)
    window.addEventListener('pointercancel', dragUp)
    return () => {
      host.removeEventListener('wheel', wheel)
      for (const name of touchTypes) host.removeEventListener(name, touch)
      host.removeEventListener('pointerdown', dragDown)
      window.removeEventListener('pointermove', dragMove)
      window.removeEventListener('pointerup', dragUp)
      window.removeEventListener('pointercancel', dragUp)
    }
  }, [box.height, box.width, id, overlayEntryTable, view, viewEntries, zoom])
  useLayoutEffect(() => {
    const el = element.current, host = el?.closest<HTMLElement>('[data-prototype-overlay]')
    if (!el?.animate || !host || !motion?.duration || motion.style === 'none' || reducedMotionRequested()) return
    const own = el.getBoundingClientRect(), view = host.getBoundingClientRect()
    const frames = overlayMotionFrames({
      style: motion.style,
      easing: motion.easing,
      springParams: motion.springParams,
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
  }, [id, motion?.serial, motion?.style, motion?.duration, motion?.easing, motion?.springParams])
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
        const key = `${target}:${ownerComp}:${idx}:${e.delayMs || 0}`
        activeKeys.add(key)
        if (!map.has(key) && !fired.has(key)) map.set(key, window.setTimeout(() => {
          map.delete(key)
          fired.add(key)
          dispatchRef.current(target, e.trigger, e)
        }, e.delayMs || 0))
      })
    }
    for (const [key, timer] of [...map.entries()]) {
      if (!activeKeys.has(key)) {
        clearTimeout(timer)
        map.delete(key)
      }
    }
  }, [doc, id, inactive])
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
            width={Math.ceil(contentWidth)}
            height={Math.ceil(contentHeight)}
            view={{ x: -box.x * zoom, y: -box.y * zoom, zoom }}
            grid={false}
            suppressLoadingPlaceholder
            gpuFallbackOnBusy
          />}
        </div>
      )}
      <div style={dissolveOpacity !== undefined ? { opacity: dissolveOpacity } : undefined}>
      {transparent ? <TransparentOverlay doc={viewDoc} id={id} pageId={pageId} box={box} zoom={zoom} /> :
      <KernelSurface
        document={{ ...viewDoc, nodes }}
        pageId={pageId}
        width={Math.ceil(contentWidth)}
        height={Math.ceil(contentHeight)}
        view={{ x: -box.x * zoom, y: -box.y * zoom, zoom }}
        grid={false}
        suppressLoadingPlaceholder
        gpuFallbackOnBusy
      />}
      </div>
      {viewEntries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = viewDoc.nodes[e.id]
          return !!node?.visible && node.fills.some((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)
        })
        .map((e) => {
          const node = viewDoc.nodes[e.id]
          const fill = node.fills.find((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)
          if (!fill?.video) return null
          const m = e.matrix
          return (
            <PrototypeVideoLayer
              key={`overlay-video-${e.id}`}
              nodeId={e.id}
              src={fill.video}
              poster={fill.image}
              fit={fill.fit}
              width={Math.max(1, node.width)}
              height={Math.max(1, node.height)}
              transform={`matrix(${m[0] * zoom},${m[1] * zoom},${m[2] * zoom},${m[3] * zoom},${(m[4] - box.x) * zoom},${(m[5] - box.y) * zoom})`}
              opacity={computeEffectiveLayerOpacity(viewDoc, e, id, fill.opacity)}
              clipPath={computeVideoLocalClipPath(viewDoc, overlayEntryTable, e, id)}
              radii={node.radii}
              runtime={mediaRuntime?.[e.id]}
              onRuntimeSync={onRuntimeSync}
              settings={fill.videoSettings}
            />
          )
        })}
      {viewEntries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = viewDoc.nodes[e.id]
          return !!node?.visible && node.fills.some((f) => f.visible && !f.video && typeof f.image === 'string' && f.image.startsWith('data:image/gif;base64,'))
        })
        .map((e) => {
          const node = viewDoc.nodes[e.id]
          const fill = node.fills.find((f) => f.visible && !f.video && typeof f.image === 'string' && f.image.startsWith('data:image/gif;base64,'))!
          const image = fill.image
          if (typeof image !== 'string') return null
          const objectFit = fill.fit === 'contain' ? 'contain' : fill.fit === 'stretch' ? 'fill' : 'cover'
          const clipPath = isAxisAlignedHotspotMatrix(e.matrix)
            ? nestedPrototypeClip(view, overlayEntryTable, e, zoom)
            : nestedPrototypeLocalClip(view.ranges, viewDoc, overlayEntryTable, e)
          return (
            <img
              key={`overlay-gif-${e.id}`}
              data-testid={`prototype-gif-${e.id}`}
              src={rasterUri(viewDoc, image)}
              alt=""
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: (e.bounds.x - box.x) * zoom,
                top: (e.bounds.y - box.y) * zoom,
                width: Math.max(1, e.bounds.width * zoom),
                height: Math.max(1, e.bounds.height * zoom),
                objectFit,
                clipPath,
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />
          )
        })}
      {collectTextLinkHotspots(viewDoc, viewEntries, children, new Set(), new Set(), id => effectivePrototypeInteractions(viewDoc, id).length > 0, normalizeSafePrototypeUrl).map(link => {
        const entry = overlayEntryTable.get(link.id)
        if (!entry) return null
        const node = viewDoc.nodes[link.id]
        const clipPath = isAxisAlignedHotspotMatrix(entry.matrix)
          ? nestedPrototypeClip(view, overlayEntryTable, entry, zoom)
          : nestedPrototypeLocalClip(view.ranges, viewDoc, overlayEntryTable, entry)
        return (
          <button
            type="button"
            key={`overlay-text-link-${link.id}`}
            className="prototype-hotspot prototype-text-link-hotspot"
            data-testid="prototype-text-link-hotspot"
            data-link-url={link.url}
            aria-label={`${link.name || tr('文字链接')}: ${link.url}`}
            title={link.url}
            disabled={blocked(link.id)}
            style={{ ...prototypeHotspotStyle(node, entry, box, zoom, { clipPath }), zIndex: 2, cursor: 'pointer' }}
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
