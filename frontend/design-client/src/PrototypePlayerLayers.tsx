import { memo, useEffect, useLayoutEffect, useMemo, useRef, type DOMAttributes } from 'react'
import { allParents, apply, inverse, scene, type SceneEntry } from './geometry'
import type { AnimationSample } from './animation'
import type { DesignDocument } from './model'
import { effectivePrototypeInteractions, prototypeEase, type Interaction, type PrototypeMediaRuntime, type SketchOverlayMotion } from './prototype'
import { KernelSurface } from './kernel/Surface'
import { TransparentOverlay } from './TransparentOverlay'
import { isLocalVideoData, localVideoObjectUrl } from './local-video-fill'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { reducedMotionRequested } from './prototype-motion'
import { shouldUseTransparentOverlay } from './prototype-preview-layout'

export function computeEffectiveLayerOpacity(
  doc: DesignDocument,
  entry: SceneEntry,
  rootId: string,
  fillOpacity: number,
): number {
  const node = doc.nodes[entry.id]
  let opacity = (Number.isFinite(fillOpacity) ? fillOpacity : 1) * (node && Number.isFinite(node.opacity) ? node.opacity : 1)
  const rootIndex = entry.ancestors.indexOf(rootId)
  const start = rootIndex >= 0 ? rootIndex + 1 : 0
  for (let i = start; i < entry.ancestors.length; i++) {
    const ancestor = doc.nodes[entry.ancestors[i]]
    if (ancestor && Number.isFinite(ancestor.opacity)) opacity *= ancestor.opacity
  }
  return Math.max(0, Math.min(1, opacity))
}

/** Intersect the video node's transformed box against every clipping ancestor
 * inside `rootId` and return a CSS `clip-path` polygon in the video node's local space. */
export function computeVideoLocalClipPath(
  doc: DesignDocument,
  table: ReadonlyMap<string, SceneEntry>,
  entry: SceneEntry,
  rootId: string,
  nestedRanges?: ReadonlyMap<string, unknown>,
): string | undefined {
  const node = doc.nodes[entry.id]
  if (!node) return undefined
  const rootIndex = entry.ancestors.indexOf(rootId)
  const start = rootIndex >= 0 ? rootIndex + 1 : 0
  let polygon: Array<{ x: number; y: number }> | undefined
  for (let i = start; i < entry.ancestors.length; i++) {
    const ancId = entry.ancestors[i]
    const anc = doc.nodes[ancId]
    const ancEntry = table.get(ancId)
    if (!anc || !ancEntry || (!anc.clip && !nestedRanges?.has(ancId))) continue
    const m = entry.matrix
    polygon ??= [
      apply(m, { x: 0, y: 0 }),
      apply(m, { x: node.width, y: 0 }),
      apply(m, { x: node.width, y: node.height }),
      apply(m, { x: 0, y: node.height }),
    ]
    const invAnc = inverse(ancEntry.matrix)
    for (const distance of [
      (p: { x: number; y: number }) => p.x,
      (p: { x: number; y: number }) => anc.width - p.x,
      (p: { x: number; y: number }) => p.y,
      (p: { x: number; y: number }) => anc.height - p.y,
    ]) {
      const kept: Array<{ x: number; y: number }> = []
      for (let k = 0; k < polygon.length; k++) {
        const a = polygon[k], b = polygon[(k + 1) % polygon.length]
        const da = distance(apply(invAnc, a)), db = distance(apply(invAnc, b))
        if (da >= 0) kept.push(a)
        if ((da >= 0) !== (db >= 0)) {
          const t = da / (da - db)
          kept.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
        }
      }
      polygon = kept
      if (!polygon.length) return 'inset(100%)'
    }
  }
  if (!polygon) return undefined
  const invLocal = inverse(entry.matrix)
  return 'polygon(' + polygon.map(p => {
    const local = apply(invLocal, p)
    return `${local.x}px ${local.y}px`
  }).join(',') + ')'
}

export const StillFrame = memo(function StillFrame({ document, pageId, width, height, x, y, zoom, animation }: {
  document: DesignDocument
  pageId: string
  width: number
  height: number
  x: number
  y: number
  zoom: number
  animation?: AnimationSample | null
}) {
  return <KernelSurface document={document} pageId={pageId} width={width} height={height} view={{ x, y, zoom }} grid={false} suppressLoadingPlaceholder animation={animation ?? undefined} />
})

export function PrototypeVideoLayer({
  nodeId,
  src,
  poster,
  fit,
  width,
  height,
  transform,
  opacity = 1,
  clipPath,
  radii,
  runtime,
  onRuntimeSync,
  settings,
}: {
  nodeId: string
  src: string
  poster?: string
  fit?: string
  width: number
  height: number
  transform: string
  opacity?: number
  clipPath?: string
  radii: readonly [number, number, number, number]
  runtime?: PrototypeMediaRuntime
  onRuntimeSync?: (nodeId: string, update: { currentTime: number; playing?: boolean; ended?: boolean }) => void
  settings?: import('./model').VideoPlaybackSettings
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const syncRef = useRef(onRuntimeSync)
  syncRef.current = onRuntimeSync
  const effectivePlaying = runtime ? runtime.playing : !!settings?.autoplay
  const effectiveMuted = runtime ? runtime.muted : (settings?.muted ?? !!settings?.autoplay)
  const effectiveLoop = settings?.loop ?? false
  const trimStart = settings?.trimStart ?? 0
  const trimEnd = settings?.trimEnd
  const runtimeTimeRef = useRef(runtime?.currentTime ?? trimStart)
  runtimeTimeRef.current = runtime?.currentTime ?? trimStart

  useEffect(() => {
    const video = ref.current!
    let objectUrl: string | undefined
    try {
      objectUrl = isLocalVideoData(src) ? localVideoObjectUrl(src) : undefined
    } catch {
      objectUrl = undefined
    }
    if (objectUrl) {
      video.src = objectUrl
    } else if (src.startsWith('blob:')) {
      video.src = src
    } else {
      video.removeAttribute('src')
    }
    return () => {
      video.pause()
      video.removeAttribute('src')
      video.load()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [src])

  useEffect(() => {
    const video = ref.current!
    const handleTimeUpdate = () => {
      if (Number.isFinite(video.currentTime)) {
        syncRef.current?.(nodeId, { currentTime: video.currentTime })
      }
    }
    const handleEnded = () => {
      const endTime = Number.isFinite(video.duration) ? video.duration : video.currentTime
      syncRef.current?.(nodeId, { currentTime: Number.isFinite(endTime) ? endTime : 0, playing: false, ended: true })
    }
    video.addEventListener('timeupdate', handleTimeUpdate)
    video.addEventListener('ended', handleEnded)
    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate)
      video.removeEventListener('ended', handleEnded)
    }
  }, [nodeId])

  useEffect(() => {
    const video = ref.current!
    const seek = () => {
      const baseTime = runtimeTimeRef.current
      const clamped = trimEnd !== undefined ? Math.min(Math.max(baseTime, trimStart), trimEnd) : Math.max(baseTime, trimStart)
      if (Math.abs(video.currentTime - clamped) > 0.05) video.currentTime = clamped
    }
    if (video.readyState >= video.HAVE_METADATA) seek()
    // Some media engines apply a pre-metadata seek only once metadata is ready.
    video.addEventListener('loadedmetadata', seek)
    return () => video.removeEventListener('loadedmetadata', seek)
  }, [src, runtime?.seekSerial, trimStart, trimEnd])

  useEffect(() => {
    const video = ref.current!
    if (trimStart <= 0 && trimEnd === undefined) return
    const onTimeUpdate = () => {
      if (trimEnd !== undefined && video.currentTime >= trimEnd) {
        if (effectiveLoop) {
          video.currentTime = trimStart
          void video.play()?.catch(() => {})
        } else {
          video.pause()
          video.currentTime = trimEnd
          syncRef.current?.(nodeId, { currentTime: trimEnd, playing: false, ended: true })
        }
      }
    }
    video.addEventListener('timeupdate', onTimeUpdate)
    return () => video.removeEventListener('timeupdate', onTimeUpdate)
  }, [trimStart, trimEnd, effectiveLoop])

  useEffect(() => {
    const video = ref.current!
    if (effectivePlaying) {
      void video.play()?.catch(() => { /* Playback may require a user gesture. */ })
    } else {
      video.pause()
    }
  }, [src, effectivePlaying])

  const objectFit = fit === 'contain' ? 'contain' : fit === 'stretch' ? 'fill' : 'cover'
  return (
    <video
      ref={ref}
      data-testid={`prototype-video-${nodeId}`}
      data-playing={String(effectivePlaying)}
      data-current-time={String(runtime?.currentTime ?? trimStart)}
      data-muted={String(effectiveMuted)}
      data-loop={String(effectiveLoop)}
      poster={poster}
      autoPlay={!!settings?.autoplay}
      loop={effectiveLoop}
      muted={effectiveMuted}
      playsInline
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height,
        transformOrigin: '0 0',
        transform,
        opacity,
        clipPath,
        objectFit,
        borderRadius: `${radii[0]}px ${radii[1]}px ${radii[2]}px ${radii[3]}px`,
        pointerEvents: 'none',
        zIndex: 1,
      }}
    />
  )
}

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
      const parent = parents.get(at)!,
        siblings = nodes[parent]?.children || doc.pages.find((p) => p.id === parent)!.children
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
  useLayoutEffect(() => {
    const el = element.current, host = el?.closest<HTMLElement>('[data-prototype-overlay]')
    if (!el?.animate || !host || !motion?.duration || motion.style === 'none' || reducedMotionRequested()) return
    const { style, duration, easing } = motion
    const own = el.getBoundingClientRect(), view = host.getBoundingClientRect()
    const x = style === 'slide-left' ? view.left - own.right : style === 'slide-right' ? view.right - own.left : 0
    const y = style === 'slide-top' ? view.top - own.bottom : style === 'slide-bottom' ? view.bottom - own.top : 0
    const frames = Array.from({ length: 61 }, (_, i) => {
      const progress = prototypeEase(easing, i / 60)
      return style === 'dissolve' ? { opacity: Math.max(0, Math.min(1, progress)) }
        : { transform: `translate(${x * (1 - progress)}px, ${y * (1 - progress)}px)` }
    })
    const animation = el.animate(frames, { duration })
    return () => animation.cancel()
  }, [id, motion?.serial])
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
        background: transparent || sketch ? 'transparent' : 'white',
        boxShadow: sketch || transparent ? undefined : '0 8px 40px #0005',
        filter: !sketch && transparent ? 'drop-shadow(0 12px 32px rgba(0, 0, 0, 0.28))' : undefined,
      }}
    >
      {transparent ? <TransparentOverlay doc={doc} id={id} pageId={pageId} box={box} zoom={zoom} /> :
      <KernelSurface
        document={{ ...doc, nodes }}
        pageId={pageId}
        width={Math.ceil(box.width * zoom)}
        height={Math.ceil(box.height * zoom)}
        view={{ x: -box.x * zoom, y: -box.y * zoom, zoom }}
        grid={false}
        suppressLoadingPlaceholder
      />}
      {entries
        .filter((e) => {
          if (!children.has(e.id)) return false
          const node = doc.nodes[e.id]
          return !!node?.visible && node.fills.some((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)
        })
        .map((e) => {
          const node = doc.nodes[e.id]
          const fill = node.fills.find((f) => f.visible && typeof f.video === 'string' && f.video.length > 0)!
          const m = e.matrix
          return (
            <PrototypeVideoLayer
              key={`overlay-video-${e.id}`}
              nodeId={e.id}
              src={fill.video!}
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
  )
}
