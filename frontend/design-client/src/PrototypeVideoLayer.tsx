import { useEffect, useRef, useState } from 'react'
import { Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { DesktopSlider } from './DesktopSlider'
import { apply, inverse, type SceneEntry } from './geometry'
import { useInterfacePreferences } from './interface-preference'
import { isLocalVideoData, localVideoObjectUrl } from './local-video-fill'
import type { DesignDocument, VideoPlaybackSettings } from './model'
import type { PrototypeMediaRuntime } from './prototype'
import { playerText } from './prototype-player-text'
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
  onRuntimeSync?: (nodeId: string, update: { currentTime: number; playing?: boolean; muted?: boolean; ended?: boolean }) => void
  settings?: VideoPlaybackSettings
}) {
  const { locale } = useInterfacePreferences()
  const ref = useRef<HTMLVideoElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const syncRef = useRef(onRuntimeSync)
  syncRef.current = onRuntimeSync
  const [hovered, setHovered] = useState(false)
  const [focusWithin, setFocusWithin] = useState(false)
  const [localPlaying, setLocalPlaying] = useState<boolean | null>(null)
  const [localMuted, setLocalMuted] = useState<boolean | null>(null)
  const [localTime, setLocalTime] = useState<number | null>(null)
  const [duration, setDuration] = useState<number>(0)
  const hoverStartedRef = useRef(false)
  const userPausedRef = useRef(false)
  const effectivePlaying = localPlaying ?? (runtime ? runtime.playing : !!settings?.autoplay)
  const effectiveMuted = localMuted ?? (runtime ? runtime.muted : (settings?.muted ?? !!settings?.autoplay))
  const effectiveLoop = settings?.loop ?? false
  const trimStart = settings?.trimStart ?? 0
  const trimEnd = settings?.trimEnd
  const safeTrimStart = Number.isFinite(trimStart) && trimStart > 0 ? trimStart : 0
  const safeTrimEnd = trimEnd !== undefined && Number.isFinite(trimEnd) ? Math.max(safeTrimStart, trimEnd) : undefined
  const displayTime = localTime ?? (runtime?.currentTime ?? safeTrimStart)
  const runtimeTimeRef = useRef(displayTime)
  runtimeTimeRef.current = displayTime

  useEffect(() => {
    setLocalPlaying(null)
    setLocalMuted(null)
    setLocalTime(null)
    userPausedRef.current = false
  }, [src, runtime?.serial, runtime?.seekSerial])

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
    const syncDuration = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration)
    }
    syncDuration()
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
          setLocalTime(start)
          syncRef.current?.(nodeId, { currentTime: start })
        } else {
          video.pause()
          video.currentTime = safeTrimEnd
          setLocalPlaying(false)
          setLocalTime(safeTrimEnd)
          syncRef.current?.(nodeId, { currentTime: safeTrimEnd, playing: false, ended: true })
        }
        return
      }
      if (safeTrimStart > 0 && Number.isFinite(video.currentTime) && video.currentTime < safeTrimStart - 0.05) {
        const start = clampedTrimStart()
        video.currentTime = start
        setLocalTime(start)
        syncRef.current?.(nodeId, { currentTime: start })
        return
      }
      if (Number.isFinite(video.currentTime)) {
        setLocalTime(video.currentTime)
        syncRef.current?.(nodeId, { currentTime: video.currentTime })
      }
    }
    const handleEnded = () => {
      if (effectiveLoop && safeTrimStart > 0) {
        const start = clampedTrimStart()
        video.currentTime = start
        playSafely()
        setLocalTime(start)
        syncRef.current?.(nodeId, { currentTime: start })
        return
      }
      const endTime = Number.isFinite(video.duration) ? video.duration : video.currentTime
      const resolvedEnd = Number.isFinite(endTime) ? endTime : 0
      setLocalPlaying(false)
      setLocalTime(resolvedEnd)
      syncRef.current?.(nodeId, { currentTime: resolvedEnd, playing: false, ended: true })
    }
    video.addEventListener('loadedmetadata', syncDuration)
    video.addEventListener('durationchange', syncDuration)
    video.addEventListener('timeupdate', handleTimeUpdate)
    video.addEventListener('ended', handleEnded)
    return () => {
      video.removeEventListener('loadedmetadata', syncDuration)
      video.removeEventListener('durationchange', syncDuration)
      video.removeEventListener('timeupdate', handleTimeUpdate)
      video.removeEventListener('ended', handleEnded)
    }
  }, [nodeId, safeTrimStart, safeTrimEnd, effectiveLoop])

  useEffect(() => {
    const video = ref.current
    if (!video) return
    const seek = () => {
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
  }, [src, runtime?.seekSerial, safeTrimStart, safeTrimEnd])

  useEffect(() => {
    const video = ref.current
    if (!video) return
    if (effectivePlaying) {
      void video.play()?.catch(error => { void error })
    } else {
      video.pause()
    }
  }, [src, effectivePlaying])

  const commitPlaying = (nextPlaying: boolean) => {
    setLocalPlaying(nextPlaying)
    syncRef.current?.(nodeId, { currentTime: displayTime, playing: nextPlaying })
  }
  const commitMuted = (nextMuted: boolean) => {
    if (ref.current) ref.current.muted = nextMuted
    setLocalMuted(nextMuted)
    syncRef.current?.(nodeId, { currentTime: displayTime, muted: nextMuted })
  }
  const commitSeek = (nextTime: number) => {
    if (!Number.isFinite(nextTime)) return
    const maxBound = safeTrimEnd ?? (duration > 0 ? duration : Math.max(safeTrimStart + 1, nextTime))
    const clamped = Math.max(safeTrimStart, Math.min(maxBound, nextTime))
    if (ref.current) ref.current.currentTime = clamped
    setLocalTime(clamped)
    syncRef.current?.(nodeId, { currentTime: clamped })
  }
  const handleHoverEnter = () => {
    setHovered(true)
    if (!effectivePlaying && !userPausedRef.current) {
      hoverStartedRef.current = true
      commitPlaying(true)
    }
  }
  const handleHoverLeave = (related: EventTarget | null) => {
    if (related instanceof Node && (ref.current === related || controlsRef.current?.contains(related))) return
    setHovered(false)
    setFocusWithin(false)
    if (hoverStartedRef.current) {
      hoverStartedRef.current = false
      commitPlaying(false)
    }
  }
  const handleTogglePlay = () => {
    hoverStartedRef.current = false
    const next = !effectivePlaying
    userPausedRef.current = !next
    commitPlaying(next)
  }

  const scrubMax = safeTrimEnd ?? (duration > safeTrimStart ? duration : Math.max(safeTrimStart + 10, displayTime))
  const clampedScrubValue = Math.max(safeTrimStart, Math.min(scrubMax, Number.isFinite(displayTime) ? displayTime : safeTrimStart))
  const objectFit = fit === 'contain' ? 'contain' : fit === 'stretch' ? 'fill' : 'cover'
  const resolvedPoster = resolveVideoPosterUri(document, poster)
  const borderRadius = `${radii[0]}px ${radii[1]}px ${radii[2]}px ${radii[3]}px`
  const controlsVisible = hovered || focusWithin
  return (
    <>
      <video
        ref={ref}
        data-testid={`prototype-video-${nodeId}`}
        data-playing={String(effectivePlaying)}
        data-current-time={String(displayTime)}
        data-muted={String(effectiveMuted)}
        data-loop={String(effectiveLoop)}
        poster={resolvedPoster}
        autoPlay={!!settings?.autoplay}
        loop={effectiveLoop}
        muted={effectiveMuted}
        playsInline
        onPointerEnter={handleHoverEnter}
        onPointerLeave={event => handleHoverLeave(event.relatedTarget)}
        onClick={event => {
          event.stopPropagation()
          handleTogglePlay()
        }}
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
          borderRadius,
          pointerEvents: 'auto',
          zIndex: 1,
        }}
      />
      <div
        ref={controlsRef}
        data-testid={`prototype-video-controls-${nodeId}`}
        data-controls-visible={String(controlsVisible)}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={event => handleHoverLeave(event.relatedTarget)}
        onFocus={() => setFocusWithin(true)}
        onBlur={event => {
          if (!controlsRef.current?.contains(event.relatedTarget as Node | null)) setFocusWithin(false)
        }}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height,
          transformOrigin: '0 0',
          transform,
          clipPath,
          borderRadius,
          display: 'flex',
          alignItems: 'flex-end',
          pointerEvents: 'none',
          zIndex: 1,
        }}
      >
        <div
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            background: 'linear-gradient(transparent, rgba(0, 0, 0, 0.72))',
            color: '#ffffff',
            opacity: controlsVisible ? 1 : 0,
            pointerEvents: controlsVisible ? 'auto' : 'none',
            transition: 'opacity 120ms ease',
          }}
        >
          <button
            type="button"
            data-testid={`prototype-video-play-${nodeId}`}
            aria-label={effectivePlaying ? playerText.videoPause[locale] : playerText.videoPlay[locale]}
            onClick={handleTogglePlay}
            style={{ background: 'none', border: 'none', color: 'inherit', padding: 2, cursor: 'pointer', display: 'inline-flex' }}
          >
            {effectivePlaying ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <DesktopSlider
            data-testid={`prototype-video-scrub-${nodeId}`}
            aria-label={playerText.videoSeek[locale]}
            min={safeTrimStart}
            max={scrubMax}
            step={0.05}
            value={clampedScrubValue}
            onChange={commitSeek}
            style={{ flex: 1, minWidth: 24, cursor: 'pointer' }}
          />
          <button
            type="button"
            data-testid={`prototype-video-mute-${nodeId}`}
            aria-label={effectiveMuted ? playerText.videoUnmute[locale] : playerText.videoMute[locale]}
            onClick={() => commitMuted(!effectiveMuted)}
            style={{ background: 'none', border: 'none', color: 'inherit', padding: 2, cursor: 'pointer', display: 'inline-flex' }}
          >
            {effectiveMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </button>
        </div>
      </div>
    </>
  )
}
