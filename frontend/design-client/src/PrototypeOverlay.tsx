import { useEffect, useLayoutEffect, useMemo, useRef, type DOMAttributes } from 'react'
import { KernelSurface } from './kernel/Surface'
import { TransparentOverlay } from './TransparentOverlay'
import { computeEffectiveLayerOpacity, computeVideoLocalClipPath, PrototypeVideoLayer } from './PrototypeVideoLayer'
import { overlayMotionFrames } from './prototype-overlay-motion'
import { shouldUseTransparentOverlay } from './prototype-preview-layout'
import { rasterUri } from './raster-assets'
import { effectivePrototypeInteractions, normalizeSafePrototypeUrl, type Interaction, type PrototypeMediaRuntime, type SketchOverlayMotion } from './prototype'
import { collectTextLinkHotspots } from './prototype-player-helpers'
import { reducedMotionRequested } from './prototype-motion'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { allParents, scene } from './geometry'
import type { DesignDocument } from './model'

export function Overlay({
  sketch,
  motion,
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
  const parents = useMemo(() => allParents(doc), [doc])
  const overlayData = useMemo(() => {
    const nodes = { ...doc.nodes }
    const children = new Set<string>()
    const visit = (target: string) => {
      const node = doc.nodes[target]
      if (!node || node.visible === false) return
      children.add(target)
      node.children.forEach(visit)
    }
    visit(id)
    let at = id
    while (parents.has(at)) {
      const parent = parents.get(at)
      if (!parent) break
      const siblings = nodes[parent]?.children || doc.pages.find((p) => p.id === parent)?.children || []
      for (const sibling of siblings)
        if (sibling !== at) nodes[sibling] = { ...nodes[sibling], visible: false }
      at = parent
    }
    return { nodes, children }
  }, [doc, id, parents])
  const { nodes, children } = overlayData
  const overlayEntryTable = useMemo(() => new Map(entries.map(item => [item.id, item])), [entries])
  const transparent = useMemo(() => shouldUseTransparentOverlay(doc, nodes[id], sketch), [doc, id, nodes, sketch])
  const element = useRef<HTMLDivElement>(null)
  const frameNode = doc.nodes[id]
  const overflow = frameNode?.prototypeOverflow
  const scrollX = overflow === 'horizontal' || overflow === 'both'
  const scrollY = overflow === 'vertical' || overflow === 'both'
  const scrollable = !transparent && (scrollX || scrollY)
  const contentWidth = scrollX ? Math.max(box.width, frameNode?.width ?? box.width) * zoom : box.width * zoom
  const contentHeight = scrollY ? Math.max(box.height, frameNode?.height ?? box.height) * zoom : box.height * zoom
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
  useEffect(() => {
    if (inactive) return
    const timers: number[] = []
    for (const target of children)
      for (const e of effectivePrototypeInteractions(doc, target))
        if (e.trigger === 'after-delay')
          timers.push(window.setTimeout(() => dispatchRef.current(target, e.trigger, e), e.delayMs || 0))
    return () => timers.forEach(clearTimeout)
    // One schedule per entry: value/variant/layer changes must not restart it.
  }, [id, inactive])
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
        overflowX: scrollable && scrollX ? 'auto' : 'hidden',
        overflowY: scrollable && scrollY ? 'auto' : 'hidden',
        background: transparent || sketch ? 'transparent' : 'white',
        boxShadow: sketch || transparent ? undefined : '0 8px 40px #0005',
        filter: !sketch && transparent ? 'drop-shadow(0 12px 32px rgba(0, 0, 0, 0.28))' : undefined,
      }}
    >
      <div style={{ position: 'relative', width: contentWidth, height: contentHeight }}>
      {transparent ? <TransparentOverlay doc={doc} id={id} pageId={pageId} box={box} zoom={zoom} /> :
      <KernelSurface
        document={{ ...doc, nodes }}
        pageId={pageId}
        width={Math.ceil(contentWidth)}
        height={Math.ceil(contentHeight)}
        view={{ x: -box.x * zoom, y: -box.y * zoom, zoom }}
        grid={false}
        suppressLoadingPlaceholder
        gpuFallbackOnBusy
      />}
      {entries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = doc.nodes[e.id]
          return !!node?.visible && node.fills.some((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)
        })
        .map((e) => {
          const node = doc.nodes[e.id]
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
              opacity={computeEffectiveLayerOpacity(doc, e, id, fill.opacity)}
              clipPath={computeVideoLocalClipPath(doc, overlayEntryTable, e, id)}
              radii={node.radii}
              runtime={mediaRuntime?.[e.id]}
              onRuntimeSync={onRuntimeSync}
            />
          )
        })}
      {entries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = doc.nodes[e.id]
          return !!node?.visible && node.fills.some((f) => f.visible && !f.video && typeof f.image === 'string' && f.image.startsWith('data:image/gif;base64,'))
        })
        .map((e) => {
          const node = doc.nodes[e.id]
          const fill = node.fills.find((f) => f.visible && !f.video && typeof f.image === 'string' && f.image.startsWith('data:image/gif;base64,'))!
          const image = fill.image
          if (typeof image !== 'string') return null
          const objectFit = fill.fit === 'contain' ? 'contain' : fill.fit === 'stretch' ? 'fill' : 'cover'
          return (
            <img
              key={`overlay-gif-${e.id}`}
              data-testid={`prototype-gif-${e.id}`}
              src={rasterUri(doc, image)}
              alt=""
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: (e.bounds.x - box.x) * zoom,
                top: (e.bounds.y - box.y) * zoom,
                width: Math.max(1, e.bounds.width * zoom),
                height: Math.max(1, e.bounds.height * zoom),
                objectFit,
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />
          )
        })}
      {collectTextLinkHotspots(doc, entries, children, new Set(), new Set(), id => effectivePrototypeInteractions(doc, id).length > 0, normalizeSafePrototypeUrl).map(link => (
        <button
          type="button"
          key={`overlay-text-link-${link.id}`}
          className="prototype-hotspot prototype-text-link-hotspot"
          data-testid="prototype-text-link-hotspot"
          data-link-url={link.url}
          aria-label={`${link.name || tr('文字链接')}: ${link.url}`}
          title={link.url}
          disabled={blocked(link.id)}
          style={{
            position: 'absolute',
            left: (link.bounds.x - box.x) * zoom,
            top: (link.bounds.y - box.y) * zoom,
            width: Math.max(1, link.bounds.width * zoom),
            height: Math.max(1, link.bounds.height * zoom),
            zIndex: 2,
            cursor: 'pointer',
          }}
          onClick={event => {
            event.stopPropagation()
            onOpenLink?.(link.url)
          }}
        />
      ))}
      {entries
        .filter((e) => children.has(e.id) && effectivePrototypeInteractions(doc, e.id).length > 0)
        .map((e) => {
          const m = e.matrix
          return (
            <button
              type="button"
              key={e.id}
              className="prototype-hotspot"
              aria-label={doc.nodes[e.id].name || tr('弹层交互')}
              data-prototype-owner={e.id}
              disabled={blocked(e.id)}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: doc.nodes[e.id].width,
                height: doc.nodes[e.id].height,
                transformOrigin: '0 0',
                transform: `matrix(${m[0] * zoom},${m[1] * zoom},${m[2] * zoom},${m[3] * zoom},${(m[4] - box.x) * zoom},${(m[5] - box.y) * zoom})`,
              }}
              {...hotspotEvents(e.id)}
            />
          )
        })}
      </div>
    </div>
  )
}
