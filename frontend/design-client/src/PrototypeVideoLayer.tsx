import { useEffect, useRef } from 'react'
import { apply, inverse, type SceneEntry } from './geometry'
import { isLocalVideoData, localVideoObjectUrl } from './local-video-fill'
import type { DesignDocument, VideoPlaybackSettings } from './model'
import type { PrototypeMediaRuntime } from './prototype'
import { embeddedRasterUri, RASTER_REF } from './raster-assets'

type ClipRangeLike = { width?: number; height?: number; viewport?: { width: number; height: number } }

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

/** Intersect the video/GIF node's transformed box against every clipping
 * ancestor (including Sketch custom scroll viewports in `nestedRanges`) and
 * return a CSS `clip-path` polygon in the node's local space. */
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
  const includeRootRange = rootIndex >= 0 && !!nestedRanges?.has(rootId)
  const start = rootIndex >= 0 ? (includeRootRange ? rootIndex : rootIndex + 1) : 0
  let polygon: Array<{ x: number; y: number }> | undefined
  for (let i = start; i < entry.ancestors.length; i++) {
    const ancId = entry.ancestors[i]
    const anc = doc.nodes[ancId]
    const ancEntry = table.get(ancId)
    const range = nestedRanges?.get(ancId) as ClipRangeLike | undefined
    const isRootStep = rootIndex >= 0 && i === rootIndex
    if (!anc || !ancEntry || (isRootStep ? !range : (!anc.clip && !range))) continue
    const clipWidth = range?.viewport?.width ?? (typeof range?.width === 'number' ? range.width : anc.width)
    const clipHeight = range?.viewport?.height ?? (typeof range?.height === 'number' ? range.height : anc.height)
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
      (p: { x: number; y: number }) => clipWidth - p.x,
      (p: { x: number; y: number }) => p.y,
      (p: { x: number; y: number }) => clipHeight - p.y,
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

export function resolveVideoPosterUri(
  doc: Pick<DesignDocument, 'designSystem'> | undefined,
  poster: string | undefined,
): string | undefined {
  if (typeof poster !== 'string' || !poster) return undefined
  if (!poster.startsWith(RASTER_REF)) return poster
  return doc ? embeddedRasterUri(doc, poster) : undefined
}

export function PrototypeVideoLayer({
  document,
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
  document?: Pick<DesignDocument, 'designSystem'>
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
  settings?: VideoPlaybackSettings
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
    const video = ref.current
    if (!video) return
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
    const video = ref.current
    if (!video) return
    const safeTrimStart = Number.isFinite(trimStart) && trimStart > 0 ? trimStart : 0
    const safeTrimEnd = trimEnd !== undefined && Number.isFinite(trimEnd) ? Math.max(safeTrimStart, trimEnd) : undefined
    const clampedTrimStart = () => Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(safeTrimStart, video.duration)
      : safeTrimStart
    const playSafely = () => {
      void video.play()?.catch(error => { void error })
    }
    const handleTimeUpdate = () => {
      if (safeTrimEnd !== undefined && video.currentTime >= safeTrimEnd) {
        if (effectiveLoop) {
          const start = clampedTrimStart()
          video.currentTime = start
          playSafely()
          syncRef.current?.(nodeId, { currentTime: start })
        } else {
          video.pause()
          video.currentTime = safeTrimEnd
          syncRef.current?.(nodeId, { currentTime: safeTrimEnd, playing: false, ended: true })
        }
        return
      }
      if (safeTrimStart > 0 && Number.isFinite(video.currentTime) && video.currentTime < safeTrimStart - 0.05) {
        const start = clampedTrimStart()
        video.currentTime = start
        syncRef.current?.(nodeId, { currentTime: start })
        return
      }
      if (Number.isFinite(video.currentTime)) {
        syncRef.current?.(nodeId, { currentTime: video.currentTime })
      }
    }
    const handleEnded = () => {
      if (effectiveLoop && safeTrimStart > 0) {
        const start = clampedTrimStart()
        video.currentTime = start
        playSafely()
        syncRef.current?.(nodeId, { currentTime: start })
        return
      }
      const endTime = Number.isFinite(video.duration) ? video.duration : video.currentTime
      syncRef.current?.(nodeId, { currentTime: Number.isFinite(endTime) ? endTime : 0, playing: false, ended: true })
    }
    video.addEventListener('timeupdate', handleTimeUpdate)
    video.addEventListener('ended', handleEnded)
    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate)
      video.removeEventListener('ended', handleEnded)
    }
  }, [nodeId, trimStart, trimEnd, effectiveLoop])

  useEffect(() => {
    const video = ref.current
    if (!video) return
    const seek = () => {
      const safeTrimStart = Number.isFinite(trimStart) ? Math.max(0, trimStart) : 0
      const safeTrimEnd = trimEnd !== undefined && Number.isFinite(trimEnd) ? Math.max(safeTrimStart, trimEnd) : undefined
      const baseTime = Number.isFinite(runtimeTimeRef.current) ? runtimeTimeRef.current : safeTrimStart
      let clamped = safeTrimEnd !== undefined ? Math.min(Math.max(baseTime, safeTrimStart), safeTrimEnd) : Math.max(baseTime, safeTrimStart)
      if (Number.isFinite(video.duration) && video.duration > 0) clamped = Math.min(clamped, video.duration)
      if (!Number.isFinite(clamped)) return
      if (Math.abs(video.currentTime - clamped) > 0.05) video.currentTime = clamped
    }
    if (video.readyState >= video.HAVE_METADATA) seek()
    // Some media engines apply a pre-metadata seek only once metadata is ready.
    video.addEventListener('loadedmetadata', seek)
    return () => video.removeEventListener('loadedmetadata', seek)
  }, [src, runtime?.seekSerial, trimStart, trimEnd])

  useEffect(() => {
    const video = ref.current
    if (!video) return
    if (effectivePlaying) {
      void video.play()?.catch(() => { /* Playback may require a user gesture. */ })
    } else {
      video.pause()
    }
  }, [src, effectivePlaying])

  const objectFit = fit === 'contain' ? 'contain' : fit === 'stretch' ? 'fill' : 'cover'
  const resolvedPoster = resolveVideoPosterUri(document, poster)
  return (
    <video
      ref={ref}
      data-testid={`prototype-video-${nodeId}`}
      data-playing={String(effectivePlaying)}
      data-current-time={String(runtime?.currentTime ?? trimStart)}
      data-muted={String(effectiveMuted)}
      data-loop={String(effectiveLoop)}
      poster={resolvedPoster}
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
