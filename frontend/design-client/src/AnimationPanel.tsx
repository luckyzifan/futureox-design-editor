import { changeMotion, motionReadOnly } from './motion-editing'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { modalKeyDown } from './modal-keyboard'
import type { Editor } from './engine'
import { isEffectivelyLocked } from './layer-lock'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { MotionPathControls } from './MotionPathControls'
import { clampEasing, EasingControls } from './EasingControls'
export { EasingControls } from './EasingControls'
import { useModalOwnership } from './modal-keyboard'
import { MotionTextControls } from './MotionTextControls'
import { MotionAudioControls } from './MotionAudioControls'
import { mixMotionAudio, useMotionAudio } from './motion-audio'
import {
  ANIMATION_PROPERTY_CHANNELS,
  TIMELINE_MAX_ZOOM,
  TIMELINE_MIN_ZOOM,
  accumulateRgbaFrames,
  clampKeyframeTime,
  clampMotionBlur,
  clampTimelineZoom,
  createClip,
  duplicateKeyframeAt,
  easeInOut,
  lastKeyframeAtOrBefore,
  motionBlurSubframeTimes,
  movePropertyKeyframeTime,
  moveTrackKeyframeTime,
  PlaybackClock,
  recordKeyframe,
  recordPropertyKeyframe,
  removePropertyKeyframeAt,
  removeTrackKeyframeAt,
  sampleTrackNumericGraph,
  sameEasing,
  semanticTrackKeyframes,
  scaleClipDuration,
  setKeyframeEasing,
  setTrackEasing,
  timelineRatio,
  timelineTickLabel,
  timelineTickStepMs,
  timelineTimeAt,
  type AnimationClip,
  type AnimationPropertyChannel,
  type AnimationSample,
  type AnimationTrack,
  type Easing,
  type NumericGraphChannel,
} from './animation'
import { animationPreviewOwner, animationSampleIsValid, type AnimationPreviewOwner } from './animation-preview'
import {
  decodePngRgba,
  encodePngFromRgba,
  exportAnimationCss,
  exportAnimationLottieJson,
  exportAnimationSvgSmil,
} from './animation-export'
import { encodeMotionExport } from './motion-export-client'
import {
  startOrchestratedPlayback,
  type OrchestratedPlaybackStart,
} from './animation-orchestrator'
import type { DesignDocument } from './model'
import { KernelSurface } from './kernel/Surface'
import { KernelClient, type KernelOptions } from './kernel/client'
import { kernelModuleReady } from './kernel/module'
import { scene, unionBounds } from './geometry'
import { fitBounds } from './canvas-camera'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { useInterfacePreferences } from './interface-preference'
import {
  defaultMotionFps,
  encodeDesktopFrames,
  motionClipExportDurationMs,
  motionClipExportPlan,
  motionFileName,
  MOTION_VIDEO_FPS_OPTIONS,
  useVideoEncodeStatus,
} from './motion-video'
import { probeDesktopVideoEncode, saveMotionExportBlob } from './motion-export-delivery'
import {
  motionExportRenderClip,
  MOTION_EXPORT_RESOLUTION_PRESETS,
  resolveMotionExportDimensions,
  type MotionExportResolutionPreset,
} from './motion-preview'
import './animation.css'

export type SelectedKeyframe = {
  nodeId: string
  timeMs: number
  channel?: AnimationPropertyChannel
}

const PROPERTY_CHANNEL_LABELS: Record<AnimationPropertyChannel, string> = {
  position: '位置',
  size: '尺寸',
  rotation: '旋转',
  opacity: '不透明度',
  radii: '圆角',
  fills: '填充',
  strokes: '描边',
  effects: '效果',
}

const easingGlyphs: Record<Easing['kind'], string> = {
  named: '∿',
  linear: '→',
  cubic: '∿',
  spring: '≈',
  hold: '┤',
}
const easingNames: Record<Easing['kind'], string> = {
  named: '预设',
  linear: '线性',
  cubic: '贝塞尔',
  spring: '弹簧',
  hold: '保持',
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]

const GRAPH_CHANNEL_LABELS: Record<NumericGraphChannel, string> = {
  positionX: '位置 X',
  positionY: '位置 Y',
  width: '宽度',
  height: '高度',
  rotation: '旋转 °',
  opacity: '不透明度 %',
  rotateX: '3D 旋转 X',
  rotateY: '3D 旋转 Y',
  rotateZ: '3D 旋转 Z',
  depth: '3D 深度 Z',
}

const CONTEXT_MENU_EASINGS: ReadonlyArray<{ id: string; label: string; easing: Easing }> = [
  { id: 'linear', label: 'Linear (线性)', easing: { kind: 'linear' } },
  { id: 'ease-in-out', label: 'Ease In-Out (缓入缓出)', easing: { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 } },
  { id: 'ease-out', label: 'Ease Out (缓出)', easing: { kind: 'cubic', x1: 0, y1: 0, x2: 0.58, y2: 1 } },
  { id: 'spring', label: 'Spring (弹簧)', easing: { kind: 'spring', mass: 1, stiffness: 170, damping: 18, velocity: 0 } },
  { id: 'hold', label: 'Hold (保持)', easing: { kind: 'hold' } },
]

function easingSummaryLabel(easing: Easing): string {
  if (easing.kind === 'named') return easing.name
  if (easing.kind === 'cubic') return `cubic(${easing.x1}, ${easing.y1}, ${easing.x2}, ${easing.y2})`
  if (easing.kind === 'spring') return `spring(k=${easing.stiffness}, d=${easing.damping})`
  return easing.kind
}

export function TrackGraphView({
  mode,
  track,
  durationMs,
  channel,
  onChannelChange,
  selectedTimeMs,
  onSelectKeyframe,
  onApplyEasing,
}: {
  mode: 'value' | 'speed'
  track: AnimationTrack | undefined
  durationMs: number
  channel: NumericGraphChannel
  onChannelChange: (channel: NumericGraphChannel) => void
  selectedTimeMs?: number
  onSelectKeyframe?: (timeMs: number) => void
  onApplyEasing?: (timeMs: number, easing: Easing) => void
}) {
  const { tr } = useProfessionalDialogText()
  const graph = useMemo(
    () => (track ? sampleTrackNumericGraph(track, channel, durationMs, 72) : null),
    [track, channel, durationMs],
  )
  if (!track || !graph) {
    return (
      <div className="animation-graph-container" data-testid="animation-graph-view">
        <span>{tr('选择包含关键帧的图层轨道以查看数值/速度曲线')}</span>
      </div>
    )
  }

  const W = 520
  const H = 132
  const padL = 42
  const padR = 14
  const padT = 14
  const padB = 22
  const plotW = W - padL - padR
  const plotH = H - padT - padB
  const spanMs = Math.max(1, durationMs)
  const yMin = mode === 'speed' ? 0 : graph.minValue
  const yMax = mode === 'speed' ? Math.max(1, graph.maxSpeed * 1.1) : graph.maxValue
  const ySpan = Math.max(0.001, yMax - yMin)
  const toX = (t: number) => padL + (Math.min(spanMs, Math.max(0, t)) / spanMs) * plotW
  const toY = (v: number) => padT + ((yMax - v) / ySpan) * plotH

  const pathD = graph.points
    .map((pt, i) => {
      const yVal = mode === 'speed' ? pt.speed : pt.value
      return `${i === 0 ? 'M' : 'L'} ${toX(pt.timeMs).toFixed(2)} ${toY(yVal).toFixed(2)}`
    })
    .join(' ')

  const activeKf =
    graph.keyframes.find((k) => selectedTimeMs !== undefined && Math.abs(k.timeMs - selectedTimeMs) < 1) ??
    graph.keyframes[0]

  return (
    <div className="animation-graph-container" data-testid="animation-graph-view" data-graph-mode={mode}>
      <div className="animation-graph-header">
        <label>
          {tr('属性通道')}
          <AppSelect
            ariaLabel={tr('曲线属性通道')}
            triggerTestId="graph-channel-select"
            value={channel}
            options={(Object.keys(GRAPH_CHANNEL_LABELS) as NumericGraphChannel[]).map((ch) => ({
              value: ch,
              label: tr(GRAPH_CHANNEL_LABELS[ch]),
            }))}
            onChange={next => onChannelChange(next as NumericGraphChannel)}
          />
        </label>
        <span>
          {mode === 'speed'
            ? `${tr('峰值速度')}: ${graph.maxSpeed.toFixed(1)} /s`
            : `${tr('范围')}: ${graph.minValue.toFixed(1)} → ${graph.maxValue.toFixed(1)}`}
        </span>
        {activeKf && onApplyEasing && (
          <span className="animation-keyframe-badge" data-testid="graph-selected-easing">
            {Math.round(activeKf.timeMs)}ms · {easingSummaryLabel(activeKf.easing)}
          </span>
        )}
      </div>
      <svg
        className="animation-graph-svg"
        data-testid="animation-graph-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={mode === 'speed' ? tr('速度曲线图') : tr('数值曲线图')}
      >
        <line x1={padL} y1={padT} x2={padL} y2={H - padB} className="animation-graph-axis" strokeWidth="1" />
        <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} className="animation-graph-axis" strokeWidth="1" />
        <line x1={padL} y1={padT + plotH * 0.5} x2={W - padR} y2={padT + plotH * 0.5} className="animation-graph-grid" strokeDasharray="3 3" strokeWidth="1" />
        <text x={padL - 4} y={padT + 4} textAnchor="end" fontSize="9" className="animation-graph-label">
          {yMax.toFixed(0)}
        </text>
        <text x={padL - 4} y={H - padB} textAnchor="end" fontSize="9" className="animation-graph-label">
          {yMin.toFixed(0)}
        </text>
        <text x={padL} y={H - 6} fontSize="9" className="animation-graph-label">0s</text>
        <text x={W - padR} y={H - 6} textAnchor="end" fontSize="9" className="animation-graph-label">
          {(spanMs / 1000).toFixed(2).replace(/\.?0+$/, '')}s
        </text>
        <path
          d={pathD}
          className="animation-graph-path"
          data-mode={mode}
          strokeWidth="2"
          data-testid="animation-graph-path"
        />
        {graph.keyframes.map((kf, idx) => {
          const sampleNear = graph.points.reduce(
            (best, pt) => (Math.abs(pt.timeMs - kf.timeMs) < Math.abs(best.timeMs - kf.timeMs) ? pt : best),
            graph.points[0],
          )
          const cx = toX(kf.timeMs)
          const cy = toY(mode === 'speed' ? sampleNear.speed : kf.value)
          const isSelected = selectedTimeMs !== undefined && Math.abs(kf.timeMs - selectedTimeMs) < 1
          return (
            <circle
              key={`${idx}:${kf.timeMs}`}
              cx={cx}
              cy={cy}
              r={isSelected ? 5 : 4}
              className={`animation-graph-keyframe${isSelected ? ' is-selected' : ''}`}
              strokeWidth="2"
              data-testid={`graph-kf-${Math.round(kf.timeMs)}`}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelectKeyframe?.(kf.timeMs)}
            >
              <title>{`${Math.round(kf.timeMs)}ms · ${kf.value.toFixed(1)} · ${easingSummaryLabel(kf.easing)}`}</title>
            </circle>
          )
        })}
      </svg>
    </div>
  )
}

type TimelineContextMenuState = {
  x: number
  y: number
  nodeId: string
  timeMs: number
  index?: number
  channel?: AnimationPropertyChannel
}

/**
 * Visual keyframe timeline with zoom/horizontal scroll, interactive ruler
 * playhead scrubbing, expandable per-property sub-tracks, hover badges,
 * right-click keyframe/track context menu, and Value/Speed Graph views.
 */
const CONTEXT_MENU_ESTIMATED_WIDTH = 200
const CONTEXT_MENU_KEYFRAME_HEIGHT = 320
const CONTEXT_MENU_TRACK_HEIGHT = 80

export function clampTimelineContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin)
  const left = x + menuWidth <= viewportWidth - margin
    ? Math.max(margin, x)
    : Math.max(margin, Math.min(x - menuWidth, maxLeft))
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin)
  const top = y + menuHeight <= viewportHeight - margin
    ? Math.max(margin, y)
    : y - menuHeight >= margin
      ? y - menuHeight
      : maxTop
  return { left, top }
}

export function Timeline({
  clip,
  editor,
  easing,
  time,
  onTime,
  playheadMs,
  selectedKey: controlledSelectedKey,
  onSelectKey,
  onScrub,
  zoom: controlledZoom,
  onZoomChange,
}: {
  clip: AnimationClip
  editor: Editor
  easing: Easing
  time: number
  onTime: (ms: number) => void
  playheadMs: number | null
  selectedKey?: SelectedKeyframe | null
  onSelectKey?: (key: SelectedKeyframe | null) => void
  onScrub?: (ms: number) => void
  zoom?: number
  onZoomChange?: (zoom: number) => void
}) {
  const { tr } = useProfessionalDialogText()
  const [internalSelectedKey, setInternalSelectedKey] = useState<SelectedKeyframe | null>(null)
  const [internalZoom, setInternalZoom] = useState(1)
  const [expandedTracks, setExpandedTracks] = useState<Record<string, boolean>>({})
  const [scrubbing, setScrubbingState] = useState<{
    pointerId: number | undefined
    target: HTMLElement
    laneLeft: number
    laneWidth: number
    initialTime: number
  } | null>(null)
  const scrubbingRef = useRef<{
    pointerId: number | undefined
    target: HTMLElement
    laneLeft: number
    laneWidth: number
    initialTime: number
  } | null>(null)
  const setScrubbing = (next: typeof scrubbingRef.current) => {
    scrubbingRef.current = next
    setScrubbingState(next)
  }
  const [hoveredKey, setHoveredKey] = useState<{
    nodeId: string
    nodeName: string
    timeMs: number
    easing: Easing
    channel?: AnimationPropertyChannel
  } | null>(null)
  const [contextMenu, setContextMenu] = useState<TimelineContextMenuState | null>(null)
  const [viewMode, setViewMode] = useState<'dopesheet' | 'value' | 'speed'>('dopesheet')
  const [graphChannel, setGraphChannel] = useState<NumericGraphChannel>('positionX')
  const [drag, setDragState] = useState<{
    pointerId: number | undefined
    target: HTMLElement
    nodeId: string
    channel?: AnimationPropertyChannel
    index: number
    timeMs: number
    laneLeft: number
    laneWidth: number
  } | null>(null)
  const dragRef = useRef<{
    pointerId: number | undefined
    target: HTMLElement
    nodeId: string
    channel?: AnimationPropertyChannel
    index: number
    timeMs: number
    laneLeft: number
    laneWidth: number
  } | null>(null)
  const setDrag = (next: typeof dragRef.current) => {
    dragRef.current = next
    setDragState(next)
  }
  const dragMoved = useRef(false)
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const isPrimaryPointerDown = (e: { button?: number; isPrimary?: boolean }) =>
    (e.button === undefined || e.button === 0) && e.isPrimary !== false
  const pointerMatches = (activeId: number | undefined, eventId: number | undefined) =>
    activeId === undefined || eventId === undefined || activeId === eventId
  const releaseCapture = (target: HTMLElement, pointerId: number | undefined) => {
    if (pointerId === undefined) return
    try { target.releasePointerCapture?.(pointerId) } catch (error) { void error }
  }
  const cancelTimelineGestureRef = useRef<(restoreRuler?: boolean) => void>(() => {})
  cancelTimelineGestureRef.current = (restoreRuler = false) => {
    const activeScrub = scrubbingRef.current
    if (activeScrub) {
      releaseCapture(activeScrub.target, activeScrub.pointerId)
      setScrubbing(null)
      if (restoreRuler) {
        onTime(activeScrub.initialTime)
        onScrub?.(activeScrub.initialTime)
      }
    }
    const activeDrag = dragRef.current
    if (activeDrag) {
      releaseCapture(activeDrag.target, activeDrag.pointerId)
      dragMoved.current = false
      setDrag(null)
    }
  }
  const gestureActive = Boolean(scrubbing || drag)
  useEffect(() => {
    if (!gestureActive || typeof window === 'undefined') return
    const onBlur = () => cancelTimelineGestureRef.current(false)
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      ev.stopImmediatePropagation?.()
      cancelTimelineGestureRef.current(true)
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [gestureActive])
  const trackStructureKey = `${clip.id}|${viewMode}|${clip.tracks
    .map((t) => `${t.nodeId}:${semanticTrackKeyframes(t).length}:${ANIMATION_PROPERTY_CHANNELS.map((ch) => t.properties?.[ch]?.length ?? 0).join(',')}`)
    .join(';')}`
  useEffect(() => {
    cancelTimelineGestureRef.current(false)
  }, [trackStructureKey])

  useEffect(() => {
    if (!contextMenu || typeof window === 'undefined') return
    const el = contextMenuRef.current
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const clamped = clampTimelineContextMenuPosition(
          contextMenu.x,
          contextMenu.y,
          rect.width,
          rect.height,
          window.innerWidth,
          window.innerHeight,
        )
        el.style.left = `${clamped.left}px`
        el.style.top = `${clamped.top}px`
      }
    }
    const close = () => setContextMenu(null)
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      ev.stopImmediatePropagation?.()
      setContextMenu(null)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [contextMenu])

  const selectedKey = controlledSelectedKey !== undefined ? controlledSelectedKey : internalSelectedKey
  const setSelectedKey = (next: SelectedKeyframe | null) => {
    setInternalSelectedKey(next)
    onSelectKey?.(next)
  }

  const activeZoom = clampTimelineZoom(controlledZoom !== undefined ? controlledZoom : internalZoom)
  const updateZoom = (next: number) => {
    const clamped = clampTimelineZoom(next)
    setInternalZoom(clamped)
    onZoomChange?.(clamped)
  }
  const stepZoom = (dir: 1 | -1) => {
    if (dir > 0) {
      const higher = ZOOM_STEPS.find((z) => z > activeZoom + 1e-4)
      updateZoom(higher ?? TIMELINE_MAX_ZOOM)
    } else {
      const lower = [...ZOOM_STEPS].reverse().find((z) => z < activeZoom - 1e-4)
      updateZoom(lower ?? TIMELINE_MIN_ZOOM)
    }
  }

  const step = timelineTickStepMs(clip.durationMs, activeZoom)
  const ticks = useMemo(() => {
    const list: number[] = []
    for (let ms = 0; ms <= clip.durationMs; ms += step) list.push(ms)
    if (list[list.length - 1] !== clip.durationMs) list.push(clip.durationMs)
    return list
  }, [clip.durationMs, step])

  const playheadLocalMs = playheadMs === null ? null : Math.max(0, playheadMs - clip.delayMs)
  const playhead = playheadLocalMs === null ? null : timelineRatio(playheadLocalMs, clip.durationMs)

  const applyRulerScrub = (clientX: number, laneLeft: number, laneWidth: number) => {
    const ms = timelineTimeAt(clientX - laneLeft, laneWidth, clip.durationMs)
    onTime(ms)
    onScrub?.(ms)
  }

  const activeGraphTrack =
    clip.tracks.find((t) => t.nodeId === selectedKey?.nodeId) ?? clip.tracks[0]
  const timelineDoc = editor.snapshot().doc
  const timelineParents = editor.parentMap(timelineDoc)
  const docNodes = timelineDoc.nodes
  const pageLocked = motionReadOnly(editor, clip.pageId, timelineDoc)
  const isTrackLocked = (nodeId: string) => pageLocked || isEffectivelyLocked(timelineDoc, nodeId, timelineParents)

  return (
    <div className="animation-timeline">
      <div className="animation-timeline-toolbar">
        <div className="animation-timeline-tabs" role="tablist" aria-label={tr('时间轴视图')}>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'dopesheet'}
            className={viewMode === 'dopesheet' ? 'is-active' : undefined}
            data-testid="timeline-tab-dopesheet"
            onClick={() => setViewMode('dopesheet')}
          >
            {tr('关键帧轨道')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'value'}
            className={viewMode === 'value' ? 'is-active' : undefined}
            data-testid="timeline-tab-value-graph"
            onClick={() => setViewMode('value')}
          >
            {tr('数值曲线')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'speed'}
            className={viewMode === 'speed' ? 'is-active' : undefined}
            data-testid="timeline-tab-speed-graph"
            onClick={() => setViewMode('speed')}
          >
            {tr('速度曲线')}
          </button>
        </div>
        <div className="animation-timeline-zoom">
          <button
            type="button"
            data-testid="timeline-zoom-out"
            aria-label={tr('缩小时间轴')}
            disabled={activeZoom <= TIMELINE_MIN_ZOOM}
            onClick={() => stepZoom(-1)}
          >
            −
          </button>
          <span className="animation-timeline-zoom-level" data-testid="timeline-zoom-level">
            {Math.round(activeZoom * 100)}%
          </span>
          <button
            type="button"
            data-testid="timeline-zoom-in"
            aria-label={tr('放大时间轴')}
            disabled={activeZoom >= TIMELINE_MAX_ZOOM}
            onClick={() => stepZoom(1)}
          >
            +
          </button>
          {activeZoom !== 1 && (
            <button
              type="button"
              data-testid="timeline-zoom-reset"
              aria-label={tr('重置时间轴缩放')}
              onClick={() => updateZoom(1)}
            >
              100%
            </button>
          )}
        </div>
        {hoveredKey && (
          <span className="animation-keyframe-badge" data-testid="timeline-keyframe-badge" role="status">
            {hoveredKey.nodeName}
            {hoveredKey.channel ? ` · ${tr(PROPERTY_CHANNEL_LABELS[hoveredKey.channel])}` : ''}
            {` · ${Math.round(hoveredKey.timeMs)}ms · ${easingSummaryLabel(hoveredKey.easing)}`}
          </span>
        )}
      </div>
      {viewMode !== 'dopesheet' ? (
        <TrackGraphView
          mode={viewMode}
          track={activeGraphTrack}
          durationMs={clip.durationMs}
          channel={graphChannel}
          onChannelChange={setGraphChannel}
          selectedTimeMs={selectedKey?.timeMs ?? time}
          onSelectKeyframe={(ms) => {
            if (activeGraphTrack) setSelectedKey({ nodeId: activeGraphTrack.nodeId, timeMs: ms })
            onTime(ms)
            onScrub?.(ms)
          }}
          onApplyEasing={(ms, nextEasing) => {
            if (!activeGraphTrack || isTrackLocked(activeGraphTrack.nodeId)) return
            changeMotion(editor, clip.pageId, '修改关键帧缓动', (d) => {
              const c = d.animations?.find((x) => x.id === clip.id)
              if (c) setKeyframeEasing(c, activeGraphTrack.nodeId, ms, nextEasing, undefined, d)
            })
          }}
        />
      ) : (
      <div className="animation-timeline-scroll" data-testid="timeline-scroll">
        <div
          className="animation-timeline-canvas"
          data-testid="timeline-canvas"
          style={activeZoom !== 1 ? { width: `${Math.round(activeZoom * 100)}%` } : undefined}
        >
          <div className="animation-track animation-ruler">
            <span className="animation-track-label">{tr('时间轴')}</span>
            <div
              className="animation-track-lane animation-ruler-interactive"
              data-testid="timeline-ruler-lane"
              role="slider"
              tabIndex={0}
              aria-label={tr('时间轴标尺')}
              aria-valuemin={0}
              aria-valuemax={clip.durationMs}
              aria-valuenow={Math.round(playheadLocalMs ?? time)}
              onKeyDown={(e) => {
                if (e.key === 'Backspace' || e.key === 'Delete') {
                  e.preventDefault()
                  e.stopPropagation()
                  return
                }
                const currentMs = Math.round(playheadLocalMs ?? time)
                const delta = e.shiftKey ? Math.max(100, step) : 10
                let nextMs: number | null = null
                if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextMs = Math.max(0, currentMs - delta)
                else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextMs = Math.min(clip.durationMs, currentMs + delta)
                else if (e.key === 'PageDown') nextMs = Math.max(0, currentMs - step)
                else if (e.key === 'PageUp') nextMs = Math.min(clip.durationMs, currentMs + step)
                else if (e.key === 'Home') nextMs = 0
                else if (e.key === 'End') nextMs = clip.durationMs
                if (nextMs === null) return
                e.preventDefault()
                e.stopPropagation()
                onTime(nextMs)
                onScrub?.(nextMs)
              }}
              onPointerDown={(e) => {
                if (!isPrimaryPointerDown(e)) return
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                if (!rect || !(rect.width > 0)) return
                e.currentTarget.setPointerCapture?.(e.pointerId)
                setScrubbing({
                  pointerId: e.pointerId,
                  target: e.currentTarget,
                  laneLeft: rect.left,
                  laneWidth: rect.width,
                  initialTime: playheadLocalMs ?? time,
                })
                applyRulerScrub(e.clientX, rect.left, rect.width)
              }}
              onPointerMove={(e) => {
                const activeScrub = scrubbingRef.current
                if (!activeScrub || !pointerMatches(activeScrub.pointerId, e.pointerId)) return
                applyRulerScrub(e.clientX, activeScrub.laneLeft, activeScrub.laneWidth)
              }}
              onPointerUp={(e) => {
                const activeScrub = scrubbingRef.current
                if (!activeScrub || !pointerMatches(activeScrub.pointerId, e.pointerId)) return
                releaseCapture(activeScrub.target, activeScrub.pointerId)
                setScrubbing(null)
              }}
              onPointerCancel={(e) => {
                const activeScrub = scrubbingRef.current
                if (!activeScrub || !pointerMatches(activeScrub.pointerId, e.pointerId)) return
                releaseCapture(activeScrub.target, activeScrub.pointerId)
                setScrubbing(null)
              }}
              onLostPointerCapture={(e) => {
                const activeScrub = scrubbingRef.current
                if (!activeScrub || !pointerMatches(activeScrub.pointerId, e.pointerId)) return
                setScrubbing(null)
              }}
            >
              {ticks.map((ms) => (
                <div
                  className="animation-tick"
                  key={ms}
                  style={{ left: `${timelineRatio(ms, clip.durationMs) * 100}%` }}
                >
                  <span>{timelineTickLabel(ms, step)}</span>
                </div>
              ))}
              {playhead !== null && (
                <>
                  <div
                    aria-hidden="true"
                    className="animation-playhead"
                    data-testid="timeline-ruler-playhead"
                    style={{ left: `${playhead * 100}%` }}
                  />
                  <div
                    aria-hidden="true"
                    className="animation-playhead-handle"
                    style={{ left: `${playhead * 100}%` }}
                  />
                </>
              )}
            </div>
          </div>
          {clip.tracks.map((track) => {
            const nodeName = docNodes[track.nodeId]?.name || tr('图层')
            const trackLocked = isTrackLocked(track.nodeId)
            const semanticKeyframes = semanticTrackKeyframes(track)
            const visibleKeyframes = semanticKeyframes.map((keyframe, index) => ({ keyframe, index }))
            const active = lastKeyframeAtOrBefore(semanticKeyframes, time) || semanticKeyframes[0]
            const kind = active?.easing.kind || 'linear'
            const hasPropertyChannels = Boolean(
              track.properties &&
                ANIMATION_PROPERTY_CHANNELS.some((ch) => (track.properties?.[ch]?.length ?? 0) > 0),
            )
            const isExpanded = expandedTracks[track.nodeId] ?? hasPropertyChannels
            return (
              <div key={track.nodeId}>
                <div
                  className="animation-track"
                  role="group"
                  aria-label={tr(`轨道 ${nodeName}`)}
                  onContextMenu={(e) => {
                    if ((e.target as HTMLElement).closest?.('.animation-keyframe')) return
                    e.preventDefault()
                    setContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      nodeId: track.nodeId,
                      timeMs: playheadLocalMs ?? time,
                    })
                  }}
                  onDoubleClick={(e) => {
                    if (trackLocked || (e.target as HTMLElement).closest('button')) return
                    const rect = (e.currentTarget as HTMLElement)
                      .querySelector('.animation-track-lane')
                      ?.getBoundingClientRect()
                    if (!rect) return
                    const ms = timelineTimeAt(e.clientX - rect.left, rect.width, clip.durationMs)
                    changeMotion(editor, clip.pageId, '记录动画关键帧', (d) => {
                      const c = d.animations?.find((x) => x.id === clip.id)
                      if (c) recordKeyframe(d, c, [track.nodeId], ms, easing, false)
                    })
                    setSelectedKey({ nodeId: track.nodeId, timeMs: ms })
                    onTime(ms)
                  }}
                >
                  <span
                    className="animation-track-label"
                    title={`${nodeName} · ${tr('缓动')} ${tr(easingNames[kind])}`}
                  >
                    <button
                      type="button"
                      className="animation-track-expand"
                      data-testid={`expand-track-${track.nodeId}`}
                      aria-label={tr(isExpanded ? '收起属性轨道' : '展开属性轨道')}
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedTracks((prev) => ({
                          ...prev,
                          [track.nodeId]: !isExpanded,
                        }))
                      }
                    >
                      {isExpanded ? '▾' : '▸'}
                    </button>
                    <span aria-hidden="true">{easingGlyphs[kind]}</span>
                    <span className="animation-track-name">{nodeName}</span>
                  </span>
                  <div className="animation-track-lane" data-testid={`lane-${track.nodeId}`}>
                    {ticks.map((ms) => (
                      <div
                        aria-hidden="true"
                        className="animation-tick"
                        key={ms}
                        style={{ left: `${timelineRatio(ms, clip.durationMs) * 100}%` }}
                      />
                    ))}
                    {playhead !== null && (
                      <div
                        aria-hidden="true"
                        className="animation-playhead"
                        style={{ left: `${playhead * 100}%` }}
                      />
                    )}
                    {visibleKeyframes.map(({ keyframe, index }) => {
                      const liveTime =
                        drag &&
                        !drag.channel &&
                        drag.nodeId === track.nodeId &&
                        drag.index === index
                          ? drag.timeMs
                          : keyframe.timeMs
                      return (
                        <button
                          type="button"
                          aria-label={`${nodeName} ${Math.round(liveTime)}ms`}
                          title={`${nodeName} · ${Math.round(liveTime)}ms · ${easingSummaryLabel(keyframe.easing)}`}
                          data-hovered={
                            hoveredKey?.nodeId === track.nodeId &&
                            !hoveredKey.channel &&
                            hoveredKey.timeMs === keyframe.timeMs
                              ? 'true'
                              : undefined
                          }
                          aria-pressed={
                            (selectedKey?.nodeId === track.nodeId &&
                              !selectedKey.channel &&
                              selectedKey.timeMs === keyframe.timeMs) ||
                            (!selectedKey?.channel && keyframe.timeMs === time)
                          }
                          className="animation-keyframe"
                          key={`${index}:${keyframe.timeMs}`}
                          style={{ left: `${timelineRatio(liveTime, clip.durationMs) * 100}%` }}
                          onMouseEnter={() =>
                            setHoveredKey({
                              nodeId: track.nodeId,
                              nodeName,
                              timeMs: liveTime,
                              easing: keyframe.easing,
                            })
                          }
                          onMouseLeave={() => setHoveredKey(null)}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            setSelectedKey({ nodeId: track.nodeId, timeMs: keyframe.timeMs })
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              nodeId: track.nodeId,
                              timeMs: keyframe.timeMs,
                              index,
                            })
                          }}
                          onClick={() => {
                            if (dragMoved.current) {
                              dragMoved.current = false
                              return
                            }
                            setSelectedKey({ nodeId: track.nodeId, timeMs: keyframe.timeMs })
                            onTime(keyframe.timeMs)
                          }}
                          onKeyDown={(e) => {
                            if (e.key !== 'Delete' && e.key !== 'Backspace') return
                            e.preventDefault()
                            e.stopPropagation?.()
                            if (trackLocked) return
                            const result = changeMotion(editor, clip.pageId, '删除关键帧', (d) => {
                              const c = d.animations?.find((x) => x.id === clip.id),
                                target = c?.tracks.find((t) => t.nodeId === track.nodeId)
                              if (!c || !target) return
                              if (!removeTrackKeyframeAt(target, index, c.durationMs, d)) return
                              // Dropping the last keyframe drops the row as well.
                              if (!semanticTrackKeyframes(target).length)
                                c.tracks = c.tracks.filter((t) => t !== target)
                            })
                            if (result.status === 'committed' && selectedKey?.nodeId === track.nodeId && !selectedKey.channel) {
                              setSelectedKey(null)
                            }
                          }}
                          onPointerDown={(e) => {
                            if (trackLocked || !isPrimaryPointerDown(e)) return
                            const rect = (e.currentTarget as HTMLElement)
                              .closest('.animation-track-lane')
                              ?.getBoundingClientRect()
                            if (!rect || !(rect.width > 0)) return
                            e.currentTarget.setPointerCapture?.(e.pointerId)
                            dragMoved.current = false
                            setDrag({
                              pointerId: e.pointerId,
                              target: e.currentTarget,
                              nodeId: track.nodeId,
                              index,
                              timeMs: keyframe.timeMs,
                              laneLeft: rect.left,
                              laneWidth: rect.width,
                            })
                          }}
                          onPointerMove={(e) => {
                            const activeDrag = dragRef.current
                            if (
                              !activeDrag ||
                              activeDrag.channel ||
                              activeDrag.nodeId !== track.nodeId ||
                              activeDrag.index !== index ||
                              !pointerMatches(activeDrag.pointerId, e.pointerId)
                            )
                              return
                            const ms = clampKeyframeTime(
                              semanticKeyframes,
                              index,
                              timelineTimeAt(
                                e.clientX - activeDrag.laneLeft,
                                activeDrag.laneWidth,
                                clip.durationMs,
                              ),
                            )
                            if (ms !== activeDrag.timeMs) {
                              dragMoved.current = true
                              setDrag({ ...activeDrag, timeMs: ms })
                            }
                          }}
                          onPointerUp={(e) => {
                            const activeDrag = dragRef.current
                            if (
                              !activeDrag ||
                              activeDrag.channel ||
                              activeDrag.nodeId !== track.nodeId ||
                              activeDrag.index !== index ||
                              !pointerMatches(activeDrag.pointerId, e.pointerId)
                            )
                              return
                            const ms = activeDrag.timeMs
                            releaseCapture(activeDrag.target, activeDrag.pointerId)
                            setDrag(null)
                            if (!dragMoved.current || trackLocked) return
                            const result = changeMotion(editor, clip.pageId, '移动关键帧', (d) => {
                              const target = d.animations
                                ?.find((c) => c.id === clip.id)
                                ?.tracks.find((t) => t.nodeId === track.nodeId)
                              if (target) moveTrackKeyframeTime(target, index, ms, clip.durationMs, d)
                            })
                            if (result.status === 'committed') {
                              setSelectedKey({ nodeId: track.nodeId, timeMs: ms })
                              onTime(ms)
                            }
                          }}
                          onPointerCancel={(e) => {
                            const activeDrag = dragRef.current
                            if (!activeDrag || !pointerMatches(activeDrag.pointerId, e.pointerId)) return
                            releaseCapture(activeDrag.target, activeDrag.pointerId)
                            dragMoved.current = false
                            setDrag(null)
                          }}
                          onLostPointerCapture={(e) => {
                            const activeDrag = dragRef.current
                            if (!activeDrag || !pointerMatches(activeDrag.pointerId, e.pointerId)) return
                            dragMoved.current = false
                            setDrag(null)
                          }}
                        />
                      )
                    })}
                  </div>
                </div>
                {isExpanded &&
                  ANIMATION_PROPERTY_CHANNELS.map((channel) => {
                    const propKeys = track.properties?.[channel] ?? []
                    return (
                      <div
                        className="animation-track animation-subtrack"
                        key={`${track.nodeId}:${channel}`}
                        role="group"
                        aria-label={`${nodeName} ${tr(PROPERTY_CHANNEL_LABELS[channel])}`}
                        onDoubleClick={(e) => {
                          if (trackLocked || (e.target as HTMLElement).closest('button')) return
                          const rect = (e.currentTarget as HTMLElement)
                            .querySelector('.animation-track-lane')
                            ?.getBoundingClientRect()
                          if (!rect) return
                          const ms = timelineTimeAt(e.clientX - rect.left, rect.width, clip.durationMs)
                          changeMotion(editor, clip.pageId, '记录属性关键帧', (d) => {
                            const c = d.animations?.find((x) => x.id === clip.id)
                            if (c) recordPropertyKeyframe(d, c, [track.nodeId], channel, ms, easing, false)
                          })
                          setSelectedKey({ nodeId: track.nodeId, timeMs: ms, channel })
                          onTime(ms)
                        }}
                      >
                        <span className="animation-track-label">
                          <span className="animation-track-name">
                            {tr(PROPERTY_CHANNEL_LABELS[channel])}
                          </span>
                          <button
                            type="button"
                            className="animation-subtrack-add"
                            data-testid={`add-prop-key-${track.nodeId}-${channel}`}
                            aria-label={`${tr('添加属性关键帧')} ${tr(PROPERTY_CHANNEL_LABELS[channel])}`}
                            disabled={trackLocked}
                            onClick={() => {
                              if (trackLocked) return
                              changeMotion(editor, clip.pageId, '记录属性关键帧', (d) => {
                                const c = d.animations?.find((x) => x.id === clip.id)
                                if (c) recordPropertyKeyframe(d, c, [track.nodeId], channel, time, easing, false)
                              })
                              setSelectedKey({ nodeId: track.nodeId, timeMs: time, channel })
                            }}
                          >
                            +
                          </button>
                        </span>
                        <div
                          className="animation-track-lane"
                          data-testid={`lane-${track.nodeId}-${channel}`}
                        >
                          {ticks.map((ms) => (
                            <div
                              aria-hidden="true"
                              className="animation-tick"
                              key={ms}
                              style={{ left: `${timelineRatio(ms, clip.durationMs) * 100}%` }}
                            />
                          ))}
                          {playhead !== null && (
                            <div
                              aria-hidden="true"
                              className="animation-playhead"
                              style={{ left: `${playhead * 100}%` }}
                            />
                          )}
                          {propKeys.map((pk, idx) => {
                            const liveTime =
                              drag &&
                              drag.channel === channel &&
                              drag.nodeId === track.nodeId &&
                              drag.index === idx
                                ? drag.timeMs
                                : pk.timeMs
                            return (
                              <button
                                type="button"
                                aria-label={`${nodeName} ${channel} ${Math.round(liveTime)}ms`}
                                title={`${nodeName} · ${tr(PROPERTY_CHANNEL_LABELS[channel])} · ${Math.round(liveTime)}ms · ${easingSummaryLabel(pk.easing)}`}
                                data-hovered={
                                  hoveredKey?.nodeId === track.nodeId &&
                                  hoveredKey.channel === channel &&
                                  hoveredKey.timeMs === pk.timeMs
                                    ? 'true'
                                    : undefined
                                }
                                aria-pressed={
                                  selectedKey?.nodeId === track.nodeId &&
                                  selectedKey.channel === channel &&
                                  selectedKey.timeMs === pk.timeMs
                                }
                                className="animation-keyframe"
                                key={`${channel}:${idx}:${pk.timeMs}`}
                                style={{ left: `${timelineRatio(liveTime, clip.durationMs) * 100}%` }}
                                onMouseEnter={() =>
                                  setHoveredKey({
                                    nodeId: track.nodeId,
                                    nodeName,
                                    timeMs: liveTime,
                                    easing: pk.easing,
                                    channel,
                                  })
                                }
                                onMouseLeave={() => setHoveredKey(null)}
                                onContextMenu={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  setSelectedKey({ nodeId: track.nodeId, timeMs: pk.timeMs, channel })
                                  setContextMenu({
                                    x: e.clientX,
                                    y: e.clientY,
                                    nodeId: track.nodeId,
                                    timeMs: pk.timeMs,
                                    index: idx,
                                    channel,
                                  })
                                }}
                                onClick={() => {
                                  if (dragMoved.current) {
                                    dragMoved.current = false
                                    return
                                  }
                                  setSelectedKey({
                                    nodeId: track.nodeId,
                                    timeMs: pk.timeMs,
                                    channel,
                                  })
                                  onTime(pk.timeMs)
                                }}
                                onKeyDown={(e) => {
                                  if (e.key !== 'Delete' && e.key !== 'Backspace') return
                                  e.preventDefault()
                                  e.stopPropagation?.()
                                  if (trackLocked) return
                                  const result = changeMotion(editor, clip.pageId, '删除属性关键帧', (d) => {
                                    const c = d.animations?.find((x) => x.id === clip.id)
                                    const target = c?.tracks.find((t) => t.nodeId === track.nodeId)
                                    if (c && target) removePropertyKeyframeAt(target, channel, idx, c.durationMs, d)
                                  })
                                  if (
                                    result.status === 'committed' &&
                                    selectedKey?.nodeId === track.nodeId &&
                                    selectedKey.channel === channel
                                  ) {
                                    setSelectedKey(null)
                                  }
                                }}
                                onPointerDown={(e) => {
                                  if (trackLocked || !isPrimaryPointerDown(e)) return
                                  const rect = (e.currentTarget as HTMLElement)
                                    .closest('.animation-track-lane')
                                    ?.getBoundingClientRect()
                                  if (!rect || !(rect.width > 0)) return
                                  e.currentTarget.setPointerCapture?.(e.pointerId)
                                  dragMoved.current = false
                                  setDrag({
                                    pointerId: e.pointerId,
                                    target: e.currentTarget,
                                    nodeId: track.nodeId,
                                    channel,
                                    index: idx,
                                    timeMs: pk.timeMs,
                                    laneLeft: rect.left,
                                    laneWidth: rect.width,
                                  })
                                }}
                                onPointerMove={(e) => {
                                  const activeDrag = dragRef.current
                                  if (
                                    !activeDrag ||
                                    activeDrag.channel !== channel ||
                                    activeDrag.nodeId !== track.nodeId ||
                                    activeDrag.index !== idx ||
                                    !pointerMatches(activeDrag.pointerId, e.pointerId)
                                  )
                                    return
                                  const ms = clampKeyframeTime(
                                    propKeys,
                                    idx,
                                    timelineTimeAt(
                                      e.clientX - activeDrag.laneLeft,
                                      activeDrag.laneWidth,
                                      clip.durationMs,
                                    ),
                                  )
                                  if (ms !== activeDrag.timeMs) {
                                    dragMoved.current = true
                                    setDrag({ ...activeDrag, timeMs: ms })
                                  }
                                }}
                                onPointerUp={(e) => {
                                  const activeDrag = dragRef.current
                                  if (
                                    !activeDrag ||
                                    activeDrag.channel !== channel ||
                                    activeDrag.nodeId !== track.nodeId ||
                                    activeDrag.index !== idx ||
                                    !pointerMatches(activeDrag.pointerId, e.pointerId)
                                  )
                                    return
                                  const ms = activeDrag.timeMs
                                  releaseCapture(activeDrag.target, activeDrag.pointerId)
                                  setDrag(null)
                                  if (!dragMoved.current || trackLocked) return
                                  const result = changeMotion(editor, clip.pageId, '移动属性关键帧', (d) => {
                                    const c = d.animations?.find((x) => x.id === clip.id)
                                    const target = c?.tracks.find((t) => t.nodeId === track.nodeId)
                                    if (c && target) movePropertyKeyframeTime(target, channel, idx, ms, c.durationMs, d)
                                  })
                                  if (result.status === 'committed') {
                                    setSelectedKey({ nodeId: track.nodeId, timeMs: ms, channel })
                                    onTime(ms)
                                  }
                                }}
                                onPointerCancel={(e) => {
                                  const activeDrag = dragRef.current
                                  if (!activeDrag || !pointerMatches(activeDrag.pointerId, e.pointerId)) return
                                  releaseCapture(activeDrag.target, activeDrag.pointerId)
                                  dragMoved.current = false
                                  setDrag(null)
                                }}
                                onLostPointerCapture={(e) => {
                                  const activeDrag = dragRef.current
                                  if (!activeDrag || !pointerMatches(activeDrag.pointerId, e.pointerId)) return
                                  dragMoved.current = false
                                  setDrag(null)
                                }}
                              />
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
              </div>
            )
          })}
        </div>
      </div>
      )}
      {contextMenu && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800
        const estHeight = contextMenu.index !== undefined ? CONTEXT_MENU_KEYFRAME_HEIGHT : CONTEXT_MENU_TRACK_HEIGHT
        const menuPos = clampTimelineContextMenuPosition(contextMenu.x, contextMenu.y, CONTEXT_MENU_ESTIMATED_WIDTH, estHeight, vw, vh)
        const ctxLocked = isTrackLocked(contextMenu.nodeId)
        return (
        <div
          ref={contextMenuRef}
          className="animation-context-menu"
          data-testid="timeline-context-menu"
          role="menu"
          aria-label={tr('时间轴上下文菜单')}
          style={{ left: menuPos.left, top: menuPos.top }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {contextMenu.index !== undefined && (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="kf-menu-duplicate"
                disabled={ctxLocked}
                onClick={() => {
                  const ctx = contextMenu
                  setContextMenu(null)
                  if (ctxLocked) return
                  let newTime: number | null = null
                  const result = changeMotion(editor, clip.pageId, '复制关键帧', (d) => {
                    const c = d.animations?.find((x) => x.id === clip.id)
                    const target = c?.tracks.find((t) => t.nodeId === ctx.nodeId)
                    if (c && target && ctx.index !== undefined) {
                      newTime = duplicateKeyframeAt(target, ctx.index, c.durationMs, ctx.channel, d)
                    }
                  })
                  if (result.status === 'committed' && newTime !== null) {
                    setSelectedKey({ nodeId: ctx.nodeId, timeMs: newTime, channel: ctx.channel })
                    onTime(newTime)
                  }
                }}
              >
                {tr('复制关键帧')}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="kf-menu-delete"
                disabled={ctxLocked}
                onClick={() => {
                  const ctx = contextMenu
                  setContextMenu(null)
                  if (ctxLocked) return
                  const result = changeMotion(editor, clip.pageId, '删除关键帧', (d) => {
                    const c = d.animations?.find((x) => x.id === clip.id)
                    const target = c?.tracks.find((t) => t.nodeId === ctx.nodeId)
                    if (!c || !target || ctx.index === undefined) return
                    if (ctx.channel) {
                      removePropertyKeyframeAt(target, ctx.channel, ctx.index, c.durationMs, d)
                    } else {
                      removeTrackKeyframeAt(target, ctx.index, c.durationMs, d)
                      if (!semanticTrackKeyframes(target).length) c.tracks = c.tracks.filter((t) => t !== target)
                    }
                  })
                  if (result.status === 'committed') setSelectedKey(null)
                }}
              >
                {tr('删除关键帧')}
              </button>
              <div className="animation-context-menu-sep" />
              <div className="animation-context-menu-heading">{tr('设置缓动')}</div>
              {CONTEXT_MENU_EASINGS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitem"
                  data-testid={`kf-menu-easing-${preset.id}`}
                  disabled={ctxLocked}
                  onClick={() => {
                    const ctx = contextMenu
                    setContextMenu(null)
                    if (ctxLocked) return
                    changeMotion(editor, clip.pageId, '修改当前关键帧缓动', (d) => {
                      const c = d.animations?.find((x) => x.id === clip.id)
                      if (c) setKeyframeEasing(c, ctx.nodeId, ctx.timeMs, preset.easing, ctx.channel, d)
                    })
                  }}
                >
                  {tr(preset.label)}
                </button>
              ))}
              <div className="animation-context-menu-sep" />
            </>
          )}
          <button
            type="button"
            role="menuitem"
            data-testid="track-menu-add-keyframe"
            disabled={ctxLocked}
            onClick={() => {
              const ctx = contextMenu
              const atMs = Math.min(clip.durationMs, Math.max(0, Math.round(playheadLocalMs ?? time)))
              setContextMenu(null)
              if (ctxLocked) return
              const result = changeMotion(editor, clip.pageId, '记录动画关键帧', (d) => {
                const c = d.animations?.find((x) => x.id === clip.id)
                if (!c) return
                if (ctx.channel) recordPropertyKeyframe(d, c, [ctx.nodeId], ctx.channel, atMs, easing, false)
                else recordKeyframe(d, c, [ctx.nodeId], atMs, easing, false)
              })
              if (result.status === 'committed') {
                setSelectedKey({ nodeId: ctx.nodeId, timeMs: atMs, channel: ctx.channel })
                onTime(atMs)
              }
            }}
          >
            {tr('在播放头添加关键帧')}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="track-menu-delete"
            disabled={ctxLocked}
            onClick={() => {
              const ctx = contextMenu
              setContextMenu(null)
              if (ctxLocked) return
              const result = changeMotion(editor, clip.pageId, '删除动画轨道', (d) => {
                if (isEffectivelyLocked(d, ctx.nodeId)) throw new Error('动画图层已锁定，请先解锁')
                const c = d.animations?.find((x) => x.id === clip.id)
                if (c) c.tracks = c.tracks.filter((t) => t.nodeId !== ctx.nodeId)
              })
              if (result.status === 'committed' && selectedKey?.nodeId === ctx.nodeId) setSelectedKey(null)
            }}
          >
            {tr('删除轨道')}
          </button>
        </div>
        )
      })()}
    </div>
  )
}

async function renderMotionFramesWithBlur({
  client,
  document,
  clip,
  exportSize,
  exportView,
  fps,
  transparent,
  retainRgbaFrames,
  isCancelled,
}: {
  client: KernelClient
  document: DesignDocument
  clip: AnimationClip
  exportSize: { width: number; height: number }
  exportView: ReturnType<typeof fitBounds>
  fps: number
  transparent: boolean
  retainRgbaFrames: boolean
  isCancelled: () => boolean
}): Promise<{
  plan: ReturnType<typeof motionClipExportPlan>
  pngFrames: Uint8Array[]
  rgbaFrames?: Array<{ rgba: Uint8Array; delayMs: number }>
}> {
  const plan = motionClipExportPlan(clip, fps)
  const delayMs = 1000 / Math.max(1, plan.fps)
  const pngFrames: Uint8Array[] = []
  const rgbaFrames: Array<{ rgba: Uint8Array; delayMs: number }> = []
  const maxTimeMs = clip.delayMs + clip.durationMs * (clip.repeat === 'once' ? 1 : 2)
  const blurEnabled = Boolean(clip.motionBlur?.enabled && clip.motionBlur.shutterAngle > 0)

  for (const timeMs of plan.times) {
    if (isCancelled()) return { plan, pngFrames, rgbaFrames }
    const subTimes = blurEnabled
      ? motionBlurSubframeTimes(timeMs, plan.fps, clip.motionBlur, { minMs: 0, maxMs: maxTimeMs })
      : [timeMs]
    if (subTimes.length <= 1) {
      const frame = await client.render(document, {
        ...exportSize,
        pageId: clip.pageId,
        view: exportView,
        grid: false,
        transparent,
        rasterProfile: document.rasterProfile || 'analytic',
        animation: { clipId: clip.id, timeMs: subTimes[0] },
      }, true)
      pngFrames.push(frame.bytes)
    } else {
      const subRgba: Uint8Array[] = []
      let width = exportSize.width
      let height = exportSize.height
      for (const subMs of subTimes) {
        if (isCancelled()) return { plan, pngFrames, rgbaFrames }
        const subFrame = await client.render(document, {
          ...exportSize,
          pageId: clip.pageId,
          view: exportView,
          grid: false,
          transparent,
          rasterProfile: document.rasterProfile || 'analytic',
          animation: { clipId: clip.id, timeMs: subMs },
        }, true)
        const decoded = decodePngRgba(subFrame.bytes)
        width = decoded.width
        height = decoded.height
        subRgba.push(decoded.rgba)
      }
      const accumulated = accumulateRgbaFrames(subRgba, width, height)
      if (retainRgbaFrames) rgbaFrames.push({ rgba: accumulated, delayMs })
      pngFrames.push(encodePngFromRgba(accumulated, width, height))
    }
  }
  return { plan, pngFrames, rgbaFrames: retainRgbaFrames && rgbaFrames.length === pngFrames.length ? rgbaFrames : undefined }
}

export function AnimationPreview({
  document,
  clip,
  onClose,
  onTime,
}: {
  document: DesignDocument
  clip: AnimationClip
  onClose: () => void
  onTime?: (ms: number) => void
}) {
  const { tr, locale } = useProfessionalDialogText()
  const clock = useRef(new PlaybackClock()),
    [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    [settling, setSettling] = useState(false),
    [speed, setSpeed] = useState(1),
    [error, setError] = useState(''),
    [asset, setAsset] = useState<{ url: string; name: string } | null>(null)
  const exportDurationMs = motionClipExportDurationMs(clip)
  const [videoFps, setVideoFps] = useState(() => defaultMotionFps(exportDurationMs))
  const [resolutionPreset, setResolutionPreset] = useState<MotionExportResolutionPreset>('frame')
  useEffect(() => {
    setVideoFps(defaultMotionFps(exportDurationMs))
  }, [clip.id, exportDurationMs])
  const scrubRef = useRef<{
    pointerId: number | undefined
    wasPlaying: boolean
    timeMs: number
    cleanup: () => void
  } | null>(null)
  // JIT-orchestration session (gate ladder + bake + playback state machine).
  // One session per play press; the machine survives across pauses because
  // pausing only freezes the external clock.
  const session = useRef<OrchestratedPlaybackStart | null>(null)
  const stopSession = () => {
    const p = session.current?.playback
    if (p && p.state !== 'IDLE' && p.state !== 'COMMITTED' && p.state !== 'ABORTED') p.abort()
  }
  const syncPlaybackToClock = () => {
    const p = session.current?.playback
    if (p) p.seek(clock.current.value(performance.now()))
  }
  const host = useRef<HTMLDivElement>(null),
    [size, setSize] = useState({ width: 800, height: 450 })
  const [epoch, setEpoch] = useState(0),
    [exporting, setExporting] = useState(false)
  const exportClient = useRef<KernelClient | null>(null)
  const exportBusy = useRef(false)
  const previewMounted = useRef(true)
  const videoStatus = useVideoEncodeStatus()
  const videoReady = videoStatus === 'available'
  useMotionAudio(clip, clock.current, playing, time, epoch, speed, setError)
  const modal = useRef<HTMLDivElement>(null)
  useModalOwnership(modal, modal)
  const previewPixelRatio = Math.min(2, Math.max(1, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))
  useEffect(() => {
    const previous = window.document.activeElement
    modal.current?.focus()
    return () => {
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  useEffect(
    () => () => {
      previewMounted.current = false
      scrubRef.current?.cleanup()
      scrubRef.current = null
      stopSession()
      exportClient.current?.dispose()
      exportClient.current = null
      exportBusy.current = false
    },
    [],
  )
  useEffect(() => {
    const el = host.current
    if (!el) return
    const resize = new ResizeObserver((entries) => {
      const r = entries[0].contentRect
      setSize({
        width: Math.max(64, Math.min(960, Math.floor(r.width / 2) * 2)),
        height: Math.max(64, Math.min(540, Math.floor(r.height / 2) * 2)),
      })
    })
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useEffect(() => {
    const hide = () => {
      if (window.document.hidden) {
        clock.current.pause(performance.now())
        setTime(clock.current.value(performance.now()))
        setEpoch((v) => v + 1)
        setPlaying(false)
      }
    }
    window.document.addEventListener('visibilitychange', hide)
    return () => window.document.removeEventListener('visibilitychange', hide)
  }, [])
  useEffect(() => {
    if (!playing && !settling) return
    let raf = 0
    let lastClockValue: number | null = null
    const tick = (now: number) => {
      const active = session.current
      const playback = active?.playback
      if (!playback) return
      const t = clock.current.value(now)
      const frame =
        active && active.gate.implementation === 'jit'
          ? playback.tick(t)
          : playback.advance(lastClockValue === null ? 0 : (t - lastClockValue) / 1000)
      lastClockValue = t
      setTime(frame.timeMs)
      if (frame.ended === 'COMMIT' || frame.ended === 'ABORT') {
        clock.current.seek(frame.timeMs, now)
        clock.current.pause(now)
        setEpoch((v) => v + 1)
        setPlaying(false)
        setSettling(false)
        return
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, settling])
  useEffect(
    () => () => {
      if (asset) URL.revokeObjectURL(asset.url)
    },
    [asset],
  )
  const bounds = useMemo(
    () => unionBounds(scene(document, clip.pageId).map((e) => e.bounds)),
    [document, clip.pageId],
  )
  const view = fitBounds(bounds, size, { padding: 24, maxZoom: 4 })
  const elapsed = Math.max(0, time - clip.delayMs),
    phase =
      clip.repeat === 'once'
        ? Math.min(elapsed, clip.durationMs)
        : clip.repeat === 'alternate' && Math.floor(elapsed / clip.durationMs) % 2
          ? clip.durationMs - (elapsed % clip.durationMs)
          : elapsed % clip.durationMs
  const display = Math.min(
    clip.delayMs + clip.durationMs,
    time < clip.delayMs ? time : clip.delayMs + phase,
  )
  const onTimeRef = useRef(onTime), lastReportedTime = useRef<number | null>(null)
  onTimeRef.current = onTime
  useEffect(() => {
    if (lastReportedTime.current === display) return
    lastReportedTime.current = display
    onTimeRef.current?.(display)
  }, [display])
  const seek = (t: number) => {
    setEpoch((v) => v + 1)
    clock.current.seek(t, performance.now())
    setTime(t)
    syncPlaybackToClock()
  }
  const pause = () => {
    setEpoch((v) => v + 1)
    clock.current.pause(performance.now())
    setTime(clock.current.value(performance.now()))
    setPlaying(false)
  }
  async function exportFrame() {
    if (exportBusy.current || exportClient.current) return
    exportBusy.current = true
    const client = new KernelClient()
    exportClient.current = client
    setExporting(true)
    try {
      const options: KernelOptions = {
        ...size,
        pageId: clip.pageId,
        view,
        grid: false,
        transparent: false,
        rasterProfile: document.rasterProfile || 'analytic',
        animation: { clipId: clip.id, timeMs: time },
      }
      const frame = await client.render(document, options, true)
      if (exportClient.current !== client) return
      const pngBytes = new Uint8Array(frame.bytes)
      const blob = new Blob([pngBytes], { type: 'image/png' })
      const name = `${clip.name}-${Math.round(time)}ms.png`
      await saveMotionExportBlob(blob, name, 'image/png', '.png', pngBytes)
      if (exportClient.current !== client) return
      setAsset({
        url: URL.createObjectURL(blob),
        name,
      })
      setError('')
    } catch (e) {
      if (exportClient.current === client) setError(String(e))
    } finally {
      client.dispose()
      if (exportClient.current === client) {
        exportClient.current = null
        exportBusy.current = false
        setExporting(false)
      }
    }
  }
  const finishScrub = () => {
    const active = scrubRef.current
    if (!active) return
    scrubRef.current = null
    active.cleanup()
    const now = performance.now()
    const t = active.timeMs
    clock.current.seek(t, now)
    setTime(t)
    setEpoch((v) => v + 1)
    const p = session.current?.playback
    if (p?.state === 'SCRUB') {
      p.endScrub(t, active.wasPlaying)
    } else if (p) {
      p.seek(t)
    }
    if (active.wasPlaying) {
      clock.current.play(now)
      setPlaying(true)
    }
  }
  async function exportOfflineRaster(format: 'gif' | 'apng' | 'zip') {
    if (exportBusy.current || exportClient.current) return
    exportBusy.current = true
    const client = new KernelClient()
    exportClient.current = client
    setExporting(true)
    try {
      const exportSize = resolveMotionExportDimensions(resolutionPreset, size)
      const exportView = fitBounds(bounds, exportSize, { padding: 24, maxZoom: 4 })
      const transparent = true
      const rendered = await renderMotionFramesWithBlur({
        client,
        document,
        clip: motionExportRenderClip(clip, format),
        exportSize,
        exportView,
        fps: videoFps,
        transparent,
        retainRgbaFrames: format !== 'zip',
        isCancelled: () => exportClient.current !== client,
      })
      if (exportClient.current !== client) return
      const encoded = await encodeMotionExport({
        format,
        name: clip.name,
        fps: rendered.plan.fps,
        repeatOnce: clip.repeat === 'once',
        pngFrames: rendered.pngFrames,
        ...(format !== 'zip' && rendered.rgbaFrames ? { rgbaFrames: rendered.rgbaFrames } : {}),
      })
      if (exportClient.current !== client) return
      const { bytes, mime, ext } = encoded
      const blob = new Blob([bytes as BlobPart], { type: mime })
      const name = motionFileName(clip.name, format)
      await saveMotionExportBlob(blob, name, mime, ext, bytes)
      if (exportClient.current !== client) return
      setAsset({ url: URL.createObjectURL(blob), name })
      setError('')
    } catch (e) {
      if (exportClient.current === client) setError(String(e))
    } finally {
      client.dispose()
      if (exportClient.current === client) {
        exportClient.current = null
        exportBusy.current = false
        setExporting(false)
      }
    }
  }
  async function exportVideo(format: 'mp4' | 'webm') {
    if (exportBusy.current || exportClient.current) return
    exportBusy.current = true
    setExporting(true)
    let client: KernelClient | null = null
    try {
      const probe = await probeDesktopVideoEncode()
      if (!previewMounted.current) return
      if (!probe.ok) {
        setError(probe.message)
        return
      }
      const bridge = probe.bridge
      client = new KernelClient()
      exportClient.current = client
      const exportSize = resolveMotionExportDimensions(resolutionPreset, size)
      const exportView = fitBounds(bounds, exportSize, { padding: 24, maxZoom: 4 })
      const rendered = await renderMotionFramesWithBlur({
        client,
        document,
        clip,
        exportSize,
        exportView,
        fps: videoFps,
        transparent: format === 'webm',
        retainRgbaFrames: false,
        isCancelled: () => exportClient.current !== client,
      })
      if (exportClient.current !== client) return
      const audio = await mixMotionAudio(clip, rendered.plan.durationMs)
      if (exportClient.current !== client) return
      const encoded = await encodeDesktopFrames(bridge, {
        format,
        fps: rendered.plan.fps,
        frames: rendered.pngFrames,
        ...(audio ? { audio } : {}),
      })
      if (exportClient.current !== client) return
      const blob = new Blob([encoded.bytes], { type: encoded.mime })
      const name = motionFileName(clip.name, format)
      await saveMotionExportBlob(blob, name, encoded.mime, `.${format}`, encoded.bytes)
      if (exportClient.current !== client) return
      setAsset({
        url: URL.createObjectURL(blob),
        name,
      })
      setError('')
    } catch (e) {
      if (client ? exportClient.current === client : previewMounted.current) setError(String(e))
    } finally {
      if (client) {
        client.dispose()
        if (exportClient.current === client) {
          exportClient.current = null
        }
      }
      exportBusy.current = false
      if (previewMounted.current) setExporting(false)
    }
  }
  return (
    <div
      className="animation-modal"
      ref={modal}
      tabIndex={-1}
      role="dialog"
      aria-label={tr('动画预览')}
      aria-modal="true"
      onPointerDown={event => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        stopSession()
        onClose()
      }}
      onKeyUpCapture={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) =>
        modalKeyDown(e, () => {
          stopSession()
          onClose()
        })
      }
    >
      <div className="animation-player">
        <div className="animation-heading">
          <strong>{clip.name}</strong>
          <span>{tr('动画预览')}</span>
          <button
            type="button"
            onClick={() => {
              stopSession()
              onClose()
            }}
          >
            {tr('关闭预览')}
          </button>
        </div>
        <div className="animation-preview-host" ref={host}>
          <div style={{ width: size.width, height: size.height, position: 'relative' }}>
            <KernelSurface
              document={document}
              pageId={clip.pageId}
              {...size}
              view={view}
              grid={false}
              suppressLoadingPlaceholder
              rasterProfile={document.rasterProfile || 'analytic'}
              maxPixelRatio={previewPixelRatio}
              presentationEpoch={epoch}
              animation={{ clipId: clip.id, timeMs: time }}
            />
          </div>
        </div>
        <div className="animation-transport">
          <button
            type="button"
            onClick={() => {
              if (playing) pause()
              else {
                if (clip.repeat === 'once' && time >= clip.delayMs + clip.durationMs) seek(0)
                session.current = startOrchestratedPlayback(
                  document,
                  { clipId: clip.id, pageId: clip.pageId },
                  {
                    isKernelReady: kernelModuleReady,
                    onDirtyNodes: (ids) => {
                      host.current?.setAttribute('data-animation-dirty', String(ids.length))
                    },
                  },
                )
                session.current.playback?.start(clock.current.value(performance.now()))
                clock.current.play(performance.now())
                setPlaying(true)
              }
            }}
          >
            {tr(playing ? '暂停' : '播放')}
          </button>
          <button
            type="button"
            onClick={() => {
              stopSession()
              pause()
              seek(0)
            }}
          >
            {tr('回到开头')}
          </button>
          <input
            type="range"
            aria-label={tr('预览时间')}
            min="0"
            max={clip.delayMs + clip.durationMs}
            step="1"
            value={display}
            onPointerDown={(e) => {
              if ((e.button !== undefined && e.button !== 0) || e.isPrimary === false) return
              // Scrubbing freezes the wall clock while dragging and keeps the
              // released timestamp instead of snapping back to 0% / 100%.
              scrubRef.current?.cleanup()
              const pointerId = e.pointerId
              const now = performance.now()
              const wasPlaying = playing
              if (wasPlaying) {
                clock.current.pause(now)
                setPlaying(false)
              }
              const p = session.current?.playback
              if (p?.state === 'PLAYING') {
                p.beginScrub()
                p.setScrubProgress(timelineRatio(display - clip.delayMs, clip.durationMs))
              }
              const handleWindowEnd = (ev: Event) => {
                const evPointerId = (ev as PointerEvent).pointerId
                if (pointerId !== undefined && evPointerId !== undefined && evPointerId !== pointerId) return
                finishScrub()
              }
              const handleWindowBlur = () => finishScrub()
              window.addEventListener('pointerup', handleWindowEnd)
              window.addEventListener('pointercancel', handleWindowEnd)
              window.addEventListener('blur', handleWindowBlur)
              scrubRef.current = {
                pointerId,
                wasPlaying,
                timeMs: display,
                cleanup: () => {
                  window.removeEventListener('pointerup', handleWindowEnd)
                  window.removeEventListener('pointercancel', handleWindowEnd)
                  window.removeEventListener('blur', handleWindowBlur)
                },
              }
            }}
            onChange={(e) => {
              const t = e.currentTarget.valueAsNumber
              if (!Number.isFinite(t)) return
              if (scrubRef.current) {
                scrubRef.current.timeMs = t
                const p = session.current?.playback
                if (p?.state === 'SCRUB') {
                  p.setScrubProgress(timelineRatio(t - clip.delayMs, clip.durationMs))
                }
                clock.current.seek(t, performance.now())
                setTime(t)
              } else seek(t)
            }}
            onPointerUp={(e) => {
              const active = scrubRef.current
              if (!active || (active.pointerId !== undefined && e.pointerId !== undefined && active.pointerId !== e.pointerId)) return
              finishScrub()
            }}
            onPointerCancel={(e) => {
              const active = scrubRef.current
              if (!active || (active.pointerId !== undefined && e.pointerId !== undefined && active.pointerId !== e.pointerId)) return
              finishScrub()
            }}
            onLostPointerCapture={(e) => {
              const active = scrubRef.current
              if (!active || (active.pointerId !== undefined && e.pointerId !== undefined && active.pointerId !== e.pointerId)) return
              finishScrub()
            }}
          />
          <output aria-label={tr('当前动画时间')}>{Math.round(display)} ms</output>
          <AppSelect
            ariaLabel={tr('播放速度')}
            value={String(speed)}
            options={[0.25, 0.5, 1, 2, 4].map((v) => ({ value: String(v), label: `${v}×` }))}
            onChange={next => {
              const rate = Number(next)
              clock.current.speed(rate, performance.now())
              setSpeed(rate)
              syncPlaybackToClock()
            }}
          />
          <button type="button" disabled={exporting} onClick={() => void exportFrame()}>
            {tr('导出当前帧 PNG')}
          </button>
          <AppSelect
            ariaLabel={tr('导出分辨率')}
            triggerTestId="motion-export-resolution"
            value={resolutionPreset}
            disabled={exporting}
            options={MOTION_EXPORT_RESOLUTION_PRESETS.map((preset) => ({
              value: preset.id,
              label: locale === 'en' ? preset.labelEn : preset.labelZh,
            }))}
            onChange={next => setResolutionPreset(next as MotionExportResolutionPreset)}
          />
          <AppSelect
            ariaLabel={tr('视频帧率')}
            triggerTestId="motion-export-fps"
            value={String(videoFps)}
            disabled={exporting}
            options={MOTION_VIDEO_FPS_OPTIONS.map((fps) => ({ value: String(fps), label: `${fps} fps` }))}
            onChange={next => setVideoFps(Number(next))}
          />
          <button type="button" disabled={exporting} data-testid="preview-export-gif" onClick={() => void exportOfflineRaster('gif')}>
            {tr('导出 GIF')}
          </button>
          <button type="button" disabled={exporting} data-testid="preview-export-apng" onClick={() => void exportOfflineRaster('apng')}>
            {tr('导出 APNG')}
          </button>
          <button type="button" disabled={exporting} data-testid="preview-export-zip" onClick={() => void exportOfflineRaster('zip')}>
            {tr('导出 PNG 序列 ZIP')}
          </button>
          {videoStatus !== 'unsupported' && (
            <>
              <button
                type="button"
                disabled={exporting || !videoReady}
                title={!videoReady ? tr('未检测到可用 FFmpeg，无法导出 MP4 / WebM') : undefined}
                onClick={() => void exportVideo('mp4')}
              >
                {tr('导出 MP4')}
              </button>
              <button
                type="button"
                disabled={exporting || !videoReady}
                title={!videoReady ? tr('未检测到可用 FFmpeg，无法导出 MP4 / WebM') : undefined}
                onClick={() => void exportVideo('webm')}
              >
                {tr('导出 WebM')}
              </button>
              {videoStatus === 'unavailable' && (
                <span className="animation-ffmpeg-warning" data-testid="preview-ffmpeg-unavailable-hint" role="note">
                  {tr('未检测到可用 FFmpeg，无法导出 MP4 / WebM')}
                </span>
              )}
            </>
          )}
          {asset && (
            <a href={asset.url} download={asset.name}>
              {tr('下载')} {asset.name}
            </a>
          )}
        </div>
        {error && <p role="alert">{tr(error)}</p>}
      </div>
    </div>
  )
}

export function AnimationPanel({
  editor,
  onClose,
  onPreviewSample,
}: {
  editor: Editor
  onClose: () => void
  onPreviewSample?: (sample: AnimationSample | null) => void
}) {
  const { tr, locale } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const s = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, selection: panel.selection, version: panel.version, readOnly: editor.readOnly }),
  ),
    clips = useMemo(() => s.doc.animations?.filter((c) => c.pageId === s.page) || [], [s.doc.animations, s.page])
  const [selected, setSelected] = useState(''),
    [includeDescendants, setIncludeDescendants] = useState(false),
    [time, setTime] = useState(1000),
    [easing, setEasing] = useState<Easing>(() => structuredClone(easeInOut)),
    [selectedKey, setSelectedKey] = useState<SelectedKeyframe | null>(null),
    [preview, setPreview] = useState(false),
    [previewTime, setPreviewTime] = useState<number | null>(null),
    [previewDetached, setPreviewDetached] = useState(false),
    [inlinePlaying, setInlinePlaying] = useState(false),
    [sideOpen, setSideOpen] = useState(true),
    [panelExporting, setPanelExporting] = useState(false),
    [panelFps, setPanelFps] = useState<number>(24),
    [panelResolution, setPanelResolution] = useState<MotionExportResolutionPreset>('frame'),
    [exported, setExported] = useState<{
      format: 'css' | 'lottie' | 'smil'
      filename: string
      mime: string
      extension: string
      content: string
      warnings: string[]
    } | null>(null),
    [copied, setCopied] = useState(false)
  const pageLocked = s.readOnly || motionReadOnly(editor, s.page, s.doc)
  const selectionLocked = pageLocked || s.selection.some(id => isEffectivelyLocked(s.doc, id, editor.parentMap(s.doc)))
  const [initialClock] = useState(() => new PlaybackClock())
  const inlineClock = useRef(initialClock)
  const previewOwner = useRef<AnimationPreviewOwner | null>(null)
  const onPreviewSampleRef = useRef(onPreviewSample)
  onPreviewSampleRef.current = onPreviewSample
  const emitPreviewRef = useRef<(clipId: string, timeMs: number) => void>(() => {})
  const stampPreviewOwner = (clipId: string) => {
    previewOwner.current = animationPreviewOwner(s.doc, s.page, editor.sessionGeneration, s.version, clipId)
  }
  const stopPreview = () => {
    inlineClock.current.pause(performance.now())
    previewOwner.current = null
    setInlinePlaying(false)
    setPreviewTime(null)
    setPreviewDetached(false)
    onPreviewSampleRef.current?.(null)
  }
  const emitPreview = (clipId: string, timeMs: number) => {
    stampPreviewOwner(clipId)
    setPreviewDetached(false)
    setPreviewTime(timeMs)
    onPreviewSampleRef.current?.({ clipId, timeMs })
  }
  emitPreviewRef.current = emitPreview
  const panelExportClient = useRef<KernelClient | null>(null)
  const panelExportBusy = useRef(false)
  const panelMounted = useRef(true)
  const videoStatus = useVideoEncodeStatus()
  const videoReady = videoStatus === 'available'
  const clip = clips.find((c) => c.id === selected) || clips[0]
  const handlePreviewTime = useCallback((ms: number) => {
    if (clip) emitPreviewRef.current(clip.id, ms)
  }, [clip])
  const wasPreviewOpenRef = useRef(false)
  useEffect(() => {
    if (wasPreviewOpenRef.current && (!preview || !clip)) stopPreview()
    wasPreviewOpenRef.current = Boolean(preview && clip)
  }, [preview, clip?.id])

  useEffect(() => () => {
    panelMounted.current = false
    panelExportClient.current?.dispose()
    panelExportClient.current = null
    panelExportBusy.current = false
    previewOwner.current = null
    onPreviewSampleRef.current?.(null)
  }, [])

  // Stop preview when the clip, page or authored document revision changes.
  useEffect(() => {
    if (previewTime === null && !inlinePlaying) return
    const owner = previewOwner.current
    const valid = !!owner && clip?.id === owner.clipId &&
      owner.document === s.doc && owner.page === s.page && owner.revision === s.version &&
      owner.session === editor.sessionGeneration &&
      animationSampleIsValid(s.doc, s.page, { clipId: owner.clipId, timeMs: previewTime ?? 0 })
    if (valid) return
    const active = previewTime !== null || inlinePlaying
    const stillAvailable = !!clip && owner?.clipId === clip.id &&
      animationSampleIsValid(s.doc, s.page, { clipId: clip.id, timeMs: previewTime ?? 0 })
    stopPreview()
    setPreviewDetached(active && !stillAvailable)
  }, [s.doc, s.page, s.version, editor.sessionGeneration, clip?.id, previewTime, inlinePlaying])
  useEffect(() => {
    if (clip && previewDetached && previewTime === null && !inlinePlaying) setPreviewDetached(false)
  }, [clip, previewDetached, previewTime, inlinePlaying])

  // Inline main-canvas playback loop driven by PlaybackClock.
  useEffect(() => {
    if (!inlinePlaying || !clip) return
    const owner = previewOwner.current
    if (!owner || owner.clipId !== clip.id || owner.document !== s.doc || owner.page !== s.page ||
        owner.revision !== s.version || owner.session !== editor.sessionGeneration) {
      setInlinePlaying(false)
      return
    }
    let raf = 0
    const total = clip.delayMs + clip.durationMs
    const step = (now: number) => {
      const t = inlineClock.current.value(now)
      const elapsed = Math.max(0, t - clip.delayMs)
      const phase =
        clip.repeat === 'once'
          ? Math.min(elapsed, clip.durationMs)
          : clip.repeat === 'alternate' && Math.floor(elapsed / clip.durationMs) % 2
            ? clip.durationMs - (elapsed % clip.durationMs)
            : elapsed % clip.durationMs
      const sampleTime = t < clip.delayMs ? t : clip.delayMs + phase
      setPreviewTime(sampleTime)
      onPreviewSampleRef.current?.({ clipId: clip.id, timeMs: sampleTime })
      if (clip.repeat === 'once' && t >= total) {
        inlineClock.current.pause(now)
        setInlinePlaying(false)
        return
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [inlinePlaying, clip, s.doc, s.page, s.version, editor.sessionGeneration])

  const update = (label: string, fn: (clip: AnimationClip, doc: DesignDocument) => void) => {
    if (clip)
      changeMotion(editor, s.page, label, (d) => {
        const target = d.animations?.find((c) => c.id === clip.id)
        if (target) fn(target, d)
      })
  }
  const panelParents = editor.parentMap(s.doc)
  const selectedTracks = clip?.tracks.filter((t) => s.selection.includes(t.nodeId)) || []
  const selectedNode = s.selection[0]

  useEffect(() => {
    const syncEasing = (source: Easing) => setEasing(prev => (sameEasing(prev, source) ? prev : structuredClone(source)))
    if (selectedKey && clip) {
      const track = clip.tracks.find((t) => t.nodeId === selectedKey.nodeId)
      if (track) {
        const hit = selectedKey.channel
          ? track.properties?.[selectedKey.channel]?.find((k) => k.timeMs === selectedKey.timeMs)
          : semanticTrackKeyframes(track).find((k) => k.timeMs === selectedKey.timeMs)
        if (hit) { syncEasing(hit.easing); return }
      }
    }
    const track = clip?.tracks.find((t) => t.nodeId === selectedNode) || clip?.tracks[0]
    const keys = track ? semanticTrackKeyframes(track) : []
    const key = lastKeyframeAtOrBefore(keys, time) || keys[0]
    if (key) syncEasing(key.easing)
  }, [clip?.id, selectedKey, selectedNode, time])

  const activeKeyframeTarget = useMemo<SelectedKeyframe | null>(() => {
    if (!clip) return null
    if (selectedKey) return selectedKey
    const track = clip.tracks.find((t) => t.nodeId === selectedNode) || clip.tracks[0]
    if (!track) return null
    const match = semanticTrackKeyframes(track).find((k) => k.timeMs === time)
    return match ? { nodeId: track.nodeId, timeMs: match.timeMs } : null
  }, [clip, selectedKey, selectedNode, time])

  const activeTrack = clip?.tracks.find((t) => t.nodeId === (selectedKey?.nodeId || selectedNode)) || clip?.tracks[0]
  const activeKeyframeLocked = pageLocked || Boolean(
    activeKeyframeTarget && isEffectivelyLocked(s.doc, activeKeyframeTarget.nodeId, panelParents),
  )
  const activeTrackLocked = pageLocked || Boolean(
    activeTrack && isEffectivelyLocked(s.doc, activeTrack.nodeId, panelParents),
  )
  const easingTrackNodeIds = selectedTracks.length
    ? selectedTracks.map((t) => t.nodeId)
    : selectedKey
      ? [selectedKey.nodeId]
      : []
  const easingTracksLocked = pageLocked || easingTrackNodeIds.some((id) => isEffectivelyLocked(s.doc, id, panelParents))
  const changeEasing = (next: Easing) => {
    if (pageLocked) return
    const safe = clampEasing(next)
    if (!activeKeyframeTarget) {
      setEasing(safe)
      return
    }
    if (activeKeyframeLocked) return
    const before = editor.state.doc
    update('修改当前关键帧缓动', (c, d) => {
      setKeyframeEasing(c, activeKeyframeTarget.nodeId, activeKeyframeTarget.timeMs, safe, activeKeyframeTarget.channel, d)
    })
    if (editor.state.doc !== before || editor.lastChangeOutcome === 'unchanged') {
      setEasing(safe)
    }
  }

  async function exportPanelBinary(format: 'gif' | 'apng' | 'zip' | 'mp4' | 'webm') {
    if (!clip || panelExportBusy.current || panelExportClient.current) return
    panelExportBusy.current = true
    setPanelExporting(true)
    let client: KernelClient | null = null
    try {
      let videoBridge: Awaited<ReturnType<typeof probeDesktopVideoEncode>> | null = null
      if (format === 'mp4' || format === 'webm') {
        videoBridge = await probeDesktopVideoEncode()
        if (!panelMounted.current) return
        if (!videoBridge.ok) {
          editor.notify(tr(videoBridge.message))
          return
        }
      }
      client = new KernelClient()
      panelExportClient.current = client
      const pageBounds = unionBounds(scene(s.doc, clip.pageId).map((e) => e.bounds))
      const baseSize = {
        width: Math.max(64, Math.min(1920, Math.round(pageBounds.width || 800))),
        height: Math.max(64, Math.min(1080, Math.round(pageBounds.height || 450))),
      }
      const exportSize = resolveMotionExportDimensions(panelResolution, baseSize)
      const exportView = fitBounds(pageBounds, exportSize, { padding: 24, maxZoom: 4 })
      const rendered = await renderMotionFramesWithBlur({
        client,
        document: s.doc,
        clip: motionExportRenderClip(clip, format),
        exportSize,
        exportView,
        fps: panelFps,
        transparent: format === 'apng' || format === 'zip' || format === 'webm' || format === 'gif',
        retainRgbaFrames: format === 'gif' || format === 'apng',
        isCancelled: () => panelExportClient.current !== client,
      })
      if (panelExportClient.current !== client) return
      let bytes: Uint8Array
      let mime: string
      let ext: string
      if (format === 'mp4' || format === 'webm') {
        if (!videoBridge || !videoBridge.ok) return
        const audio = await mixMotionAudio(clip, rendered.plan.durationMs)
        if (panelExportClient.current !== client) return
        const encoded = await encodeDesktopFrames(videoBridge.bridge, {
          format,
          fps: rendered.plan.fps,
          frames: rendered.pngFrames,
          ...(audio ? { audio } : {}),
        })
        if (panelExportClient.current !== client) return
        bytes = encoded.bytes
        mime = encoded.mime
        ext = `.${format}`
      } else {
        const encoded = await encodeMotionExport({
          format,
          name: clip.name,
          fps: rendered.plan.fps,
          repeatOnce: clip.repeat === 'once',
          pngFrames: rendered.pngFrames,
          ...(format !== 'zip' && rendered.rgbaFrames ? { rgbaFrames: rendered.rgbaFrames } : {}),
        })
        if (panelExportClient.current !== client) return
        bytes = encoded.bytes
        mime = encoded.mime
        ext = encoded.ext
      }
      const blob = new Blob([bytes as BlobPart], { type: mime })
      const name = motionFileName(clip.name, format)
      await saveMotionExportBlob(blob, name, mime, ext, bytes)
    } catch (e) {
      if (client ? panelExportClient.current === client : panelMounted.current) {
        editor.notify(e instanceof Error ? tr(e.message) : tr(String(e)))
      }
    } finally {
      if (client) {
        client.dispose()
        if (panelExportClient.current === client) {
          panelExportClient.current = null
        }
      }
      panelExportBusy.current = false
      if (panelMounted.current) setPanelExporting(false)
    }
  }

  return (
    <section className="animation-panel" data-ui-mode={uiMode} data-testid="animation-dock" aria-label={tr('动画时间轴')}>
      <div className="animation-dock-topbar" data-testid="animation-dock-topbar">
        <div className="animation-heading">
          <strong>{tr('动画')}</strong>
          <AppSelect
            ariaLabel={tr('当前动画')}
            value={clip?.id || ''}
            options={[
              ...(!clips.length ? [{ value: '', label: tr('尚未创建动画') }] : []),
              ...clips.map((c) => ({ value: c.id, label: c.name })),
            ]}
            onChange={(value) => {
              setSelected(value)
              setSelectedKey(null)
              setExported(null)
            }}
          />
          <button
            type="button"
            disabled={!s.selection.length || selectionLocked}
            onClick={() => {
              try {
                const next = createClip(s.doc, s.page, s.selection, includeDescendants, locale)
                const result = changeMotion(editor, s.page, '创建动画', (d) => {
                  d.animations = [...(d.animations || []), next]
                })
                if (result.status !== 'committed') return
                setSelected(next.id)
                setSelectedKey(null)
                setTime(1000)
              } catch (e) {
                editor.notify(String(e))
              }
            }}
          >
            {tr('从选区创建动画')}
          </button>
          <label>
            <input
              type="checkbox"
              disabled={pageLocked}
              checked={includeDescendants}
              onChange={(e) => setIncludeDescendants(e.target.checked)}
            />
            {tr('包含子图层轨道')}
          </label>
          {clip && (
            <button
              type="button"
              data-testid="toggle-curve-drawer"
              aria-pressed={sideOpen}
              onClick={() => setSideOpen((v) => !v)}
            >
              {tr(sideOpen ? '隐藏曲线面板' : '显示曲线面板')}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              stopPreview()
              onClose()
            }}
          >
            {tr('收起动画')}
          </button>
        </div>
        {clip && (
          <div className="animation-properties">
            <label>
              {tr('名称')}
              <DraftInput
                disabled={pageLocked} aria-label={tr('动画名称')}
                value={clip.name}
                editor={editor}
                onCommit={(value) => {
                  const next = value.trim()
                  if (!next || next === clip.name) return
                  update('重命名动画', (c) => {
                    c.name = next
                  })
                }}
              />
            </label>
            <label>
              {tr('时长 ms')}
              <DraftInput
                disabled={pageLocked} aria-label={tr('动画时长')}
                inputMode="numeric"
                value={String(clip.durationMs)}
                editor={editor}
                validate={value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 600000}
                onCommit={(value) => {
                  const n = Number(value)
                  if (!Number.isFinite(n) || n < 1 || n > 600000) return
                  update('修改动画时长', (c, doc) => {
                    scaleClipDuration(c, n, doc)
                  })
                  setTime(current => Math.min(current, n))
                }}
              />
            </label>
            <label>
              {tr('延迟 ms')}
              <DraftInput
                disabled={pageLocked} aria-label={tr('动画延迟')}
                inputMode="numeric"
                value={String(clip.delayMs)}
                editor={editor}
                validate={value => /^\d+$/.test(value) && Number(value) >= 0 && Number(value) <= 600000}
                onCommit={(value) => {
                  const n = Number(value)
                  if (!Number.isFinite(n) || n < 0 || n > 600000) return
                  update('修改动画延迟', (c) => { c.delayMs = n })
                }}
              />
            </label>
            <label>
              {tr('重复')}
              <AppSelect
                disabled={pageLocked} ariaLabel={tr('动画重复')}
                value={clip.repeat}
                options={[
                  { value: 'once', label: tr('一次') },
                  { value: 'loop', label: tr('循环') },
                  { value: 'alternate', label: tr('往返') },
                ]}
                onChange={next =>
                  update('修改动画重复', (c) => {
                    c.repeat = next as AnimationClip['repeat']
                  })
                }
              />
            </label>
            <button
              type="button"
              data-testid="timeline-inline-play"
              onClick={() => {
                const now = performance.now()
                if (inlinePlaying) {
                  inlineClock.current.pause(now)
                  setInlinePlaying(false)
                } else {
                  const currentMs = previewTime ?? 0
                  const startMs =
                    clip.repeat === 'once' && currentMs >= clip.delayMs + clip.durationMs
                      ? 0
                      : currentMs
                  inlineClock.current.seek(startMs, now)
                  inlineClock.current.play(now)
                  stampPreviewOwner(clip.id)
                  setInlinePlaying(true)
                }
              }}
            >
              {tr(inlinePlaying ? '暂停' : '主画布播放')}
            </button>
            <button type="button" onClick={() => setPreview(true)}>
              {tr('预览动画')}
            </button>
            <button
              type="button"
              data-testid="export-animation-css"
              onClick={() => {
                const result = exportAnimationCss(s.doc, clip)
                setCopied(false)
                setExported({
                  format: 'css',
                  filename: `${clip.name || 'animation'}.css`,
                  mime: 'text/css',
                  extension: '.css',
                  content: result.css,
                  warnings: result.warnings,
                })
              }}
            >
              {tr('导出 CSS')}
            </button>
            <button
              type="button"
              data-testid="export-animation-lottie"
              onClick={() => {
                const result = exportAnimationLottieJson(s.doc, clip, { fps: panelFps })
                setCopied(false)
                setExported({
                  format: 'lottie',
                  filename: `${clip.name || 'animation'}.lottie.json`,
                  mime: 'application/json',
                  extension: '.json',
                  content: result.json,
                  warnings: result.warnings,
                })
              }}
            >
              {tr('导出 Lottie JSON')}
            </button>
            <button
              type="button"
              data-testid="export-animation-smil"
              onClick={() => {
                const result = exportAnimationSvgSmil(s.doc, clip)
                setCopied(false)
                setExported({
                  format: 'smil',
                  filename: `${clip.name || 'animation'}.svg`,
                  mime: 'image/svg+xml',
                  extension: '.svg',
                  content: result.svg,
                  warnings: result.warnings,
                })
              }}
            >
              {tr('导出 SVG SMIL')}
            </button>
            <button
              type="button"
              data-testid="export-animation-gif"
              disabled={panelExporting}
              onClick={() => void exportPanelBinary('gif')}
            >
              {tr('导出 GIF')}
            </button>
            <button
              type="button"
              data-testid="export-animation-apng"
              disabled={panelExporting}
              onClick={() => void exportPanelBinary('apng')}
            >
              {tr('导出 APNG')}
            </button>
            <button
              type="button"
              data-testid="export-animation-zip"
              disabled={panelExporting}
              onClick={() => void exportPanelBinary('zip')}
            >
              {tr('导出 PNG ZIP')}
            </button>
            {videoStatus !== 'unsupported' && (
              <>
                <button
                  type="button"
                  data-testid="export-animation-mp4"
                  disabled={panelExporting || !videoReady}
                  title={!videoReady ? tr('未检测到可用 FFmpeg，无法导出 MP4 / WebM') : undefined}
                  onClick={() => void exportPanelBinary('mp4')}
                >
                  {tr('导出 MP4')}
                </button>
                <button
                  type="button"
                  data-testid="export-animation-webm"
                  disabled={panelExporting || !videoReady}
                  title={!videoReady ? tr('未检测到可用 FFmpeg，无法导出 MP4 / WebM') : undefined}
                  onClick={() => void exportPanelBinary('webm')}
                >
                  {tr('导出 WebM')}
                </button>
                {videoStatus === 'unavailable' && (
                  <span className="animation-ffmpeg-warning" data-testid="ffmpeg-unavailable-hint" role="note">
                    {tr('未检测到可用 FFmpeg，无法导出 MP4 / WebM')}
                  </span>
                )}
              </>
            )}
            <AppSelect
              ariaLabel={tr('导出分辨率')}
              triggerTestId="panel-export-resolution"
              value={panelResolution}
              disabled={panelExporting}
              options={MOTION_EXPORT_RESOLUTION_PRESETS.map((preset) => ({
                value: preset.id,
                label: locale === 'en' ? preset.labelEn : preset.labelZh,
              }))}
              onChange={next => setPanelResolution(next as MotionExportResolutionPreset)}
            />
            <AppSelect
              ariaLabel={tr('导出帧率')}
              triggerTestId="panel-export-fps"
              value={String(panelFps)}
              disabled={panelExporting}
              options={MOTION_VIDEO_FPS_OPTIONS.map((fps) => ({ value: String(fps), label: `${fps} fps` }))}
              onChange={next => setPanelFps(Number(next))}
            />
            <button
              type="button"
              disabled={pageLocked}
              onClick={() => {
                stopPreview()
                changeMotion(editor, s.page, '删除动画', (d) => {
                  d.animations = d.animations?.filter((c) => c.id !== clip.id)
                })
              }}
            >
              {tr('删除动画')}
            </button>
          </div>
        )}
        {(previewTime !== null || inlinePlaying || (previewDetached && !clip)) && (
          <button
            type="button"
            data-testid="timeline-inline-stop"
            onClick={stopPreview}
          >
            {tr('停止画布预览')}
          </button>
        )}
      </div>
      {!clip ? (
        <p>{tr('选择图层后创建动画；编辑画布上的位置、颜色或效果，再记录关键帧。')}</p>
      ) : (
        <div
          className={`animation-dock-body${sideOpen ? '' : ' is-side-collapsed'}`}
          data-testid="animation-dock-body"
        >
          <div className="animation-dock-main" data-testid="animation-dock-main">
            <div className="animation-record">
              <label>
                {tr('记录时间 ms')}
                <input
                  type="number"
                  aria-label={tr('关键帧时间')}
                  min="0"
                  max={clip.durationMs}
                  value={time}
                  onChange={(e) => {
                    const n = e.currentTarget.valueAsNumber
                    if (Number.isFinite(n)) setTime(Math.max(0, Math.min(clip.durationMs, n)))
                  }}
                />
              </label>
              <button
                type="button"
                disabled={!s.selection.length || selectionLocked}
                onClick={() =>
                  changeMotion(editor, s.page, '记录动画关键帧', (d) => {
                    const c = d.animations?.find((c) => c.id === clip.id)
                    if (c) recordKeyframe(d, c, s.selection, time, easing, includeDescendants)
                  })
                }
              >
                {tr('记录选区当前状态')}
              </button>
              <button
                type="button"
                data-testid="apply-easing-selected-keyframe"
                disabled={!activeKeyframeTarget || activeKeyframeLocked}
                onClick={() => {
                  if (!activeKeyframeTarget || activeKeyframeLocked) return
                  update('修改当前关键帧缓动', (c, d) => {
                    setKeyframeEasing(
                      c,
                      activeKeyframeTarget.nodeId,
                      activeKeyframeTarget.timeMs,
                      easing,
                      activeKeyframeTarget.channel,
                      d,
                    )
                  })
                }}
              >
                {tr('应用缓动到当前关键帧')}
              </button>
              <button
                type="button"
                data-testid="apply-easing-all-track"
                disabled={(!selectedTracks.length && !selectedKey) || easingTracksLocked}
                onClick={() => {
                  if (easingTracksLocked) return
                  update('修改轨道全部关键帧缓动', (c, d) => {
                    const nodeIds = selectedTracks.length
                      ? selectedTracks.map((t) => t.nodeId)
                      : selectedKey
                        ? [selectedKey.nodeId]
                        : []
                    setTrackEasing(c, nodeIds, easing, selectedKey?.channel, d)
                  })
                }}
              >
                {tr('应用缓动到轨道全部关键帧')}
              </button>
              <span>{tr(`${clip.tracks.length} 个图层轨道`)}</span>
            </div>
            <Timeline
              clip={clip}
              editor={editor}
              easing={easing}
              time={time}
              onTime={setTime}
              playheadMs={previewTime}
              selectedKey={selectedKey}
              onSelectKey={setSelectedKey}
              onScrub={(ms) => {
                const sampleTime = clip.delayMs + ms
                setInlinePlaying(false)
                inlineClock.current.pause(performance.now())
                inlineClock.current.seek(sampleTime, performance.now())
                emitPreview(clip.id, sampleTime)
              }}
            />
            {exported && (
              <div className="animation-export-box" data-testid="animation-export-output">
                <div className="animation-export-actions">
                  <strong>{exported.filename}</strong>
                  <button
                    type="button"
                    data-testid="copy-animation-export"
                    onClick={() => {
                      void navigator.clipboard?.writeText(exported.content)
                      setCopied(true)
                    }}
                  >
                    {tr('复制导出结果')}
                  </button>
                  <button
                    type="button"
                    data-testid="save-animation-export"
                    disabled={panelExporting}
                    onClick={() => {
                      const bytes = new TextEncoder().encode(exported.content)
                      const blob = new Blob([bytes], { type: exported.mime })
                      setPanelExporting(true)
                      void saveMotionExportBlob(blob, exported.filename, exported.mime, exported.extension, bytes)
                        .catch(e => editor.notify(e instanceof Error ? tr(e.message) : tr(String(e))))
                        .finally(() => setPanelExporting(false))
                    }}
                  >
                    {tr('保存导出文件')}
                  </button>
                  <button type="button" onClick={() => setExported(null)}>
                    {tr('关闭导出面板')}
                  </button>
                  {copied && <span role="status">{tr('已复制到剪贴板')}</span>}
                </div>
                <pre className="animation-export-code">
                  <code>{exported.content}</code>
                </pre>
                {exported.warnings.length > 0 && (
                  <ul className="animation-export-warnings" aria-label={tr('导出注意事项')}>
                    {exported.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {s.selection.length === 1 && <MotionPathControls key={`${clip.id}:${selectedNode}`}
              editor={editor} clip={clip} nodeId={selectedNode} time={time} easing={easing} />}
            {s.selection.length === 1 && <MotionTextControls key={`text:${clip.id}:${selectedNode}`}
              editor={editor} clip={clip} nodeId={selectedNode} easing={easing} />}
            <MotionAudioControls key={clip.id} editor={editor} clip={clip} time={time} />
          </div>
          {sideOpen && (
            <aside className="animation-dock-side" data-testid="animation-dock-side" aria-label={tr('缓动与动效参数')}>
              <fieldset disabled={pageLocked} inert={pageLocked} style={{ minWidth: 0, padding: 0, margin: 0, border: 0 }}>
                <EasingControls value={easing} onChange={changeEasing} durationMs={clip.durationMs} />
              </fieldset>
              <div className="animation-motion-settings" data-testid="motion-blur-controls">
                <label>
                  <input
                    type="checkbox"
                    disabled={pageLocked} aria-label={tr('启用运动模糊')}
                    checked={Boolean(clip.motionBlur?.enabled)}
                    onChange={(e) => {
                      const enabled = e.target.checked
                      update('切换运动模糊', (c) => {
                        c.motionBlur = clampMotionBlur({
                          enabled,
                          shutterAngle: c.motionBlur?.shutterAngle ?? 180,
                          samples: c.motionBlur?.samples ?? 4,
                        })
                      })
                    }}
                  />
                  {tr('运动模糊')}
                </label>
                {clip.motionBlur?.enabled && (
                  <>
                    <label>
                      {tr('快门角度')}
                      <DraftInput
                        editor={editor}
                        type="text"
                        inputMode="decimal"
                        disabled={pageLocked} aria-label={tr('快门角度')}
                        value={String(clip.motionBlur.shutterAngle)}
                        normalize={(raw) => {
                          const trimmed = raw.trim()
                          if (!trimmed) return ''
                          const parsed = Number(trimmed)
                          if (!Number.isFinite(parsed)) return trimmed
                          const clamped = clampMotionBlur({ enabled: true, shutterAngle: parsed }).shutterAngle
                          return String(Object.is(clamped, -0) ? 0 : clamped)
                        }}
                        validate={(raw) => {
                          const trimmed = raw.trim()
                          if (!trimmed) return false
                          const parsed = Number(trimmed)
                          return Number.isFinite(parsed) && parsed >= 0 && parsed <= 360
                        }}
                        revertOnInvalid
                        forwardHistoryKeys
                        onCommit={(nextText) => {
                          const v = Number(nextText)
                          if (!Number.isFinite(v)) return
                          update('修改运动模糊快门角度', (c) => {
                            c.motionBlur = clampMotionBlur({ ...c.motionBlur, enabled: true, shutterAngle: v })
                          })
                        }}
                      />
                    </label>
                    <label>
                      {tr('采样数')}
                      <DraftInput
                        editor={editor}
                        type="text"
                        inputMode="numeric"
                        disabled={pageLocked} aria-label={tr('运动模糊采样数')}
                        value={String(clip.motionBlur.samples)}
                        normalize={(raw) => {
                          const trimmed = raw.trim()
                          if (!trimmed) return ''
                          const parsed = Number(trimmed)
                          if (!Number.isFinite(parsed)) return trimmed
                          return String(clampMotionBlur({ enabled: true, samples: parsed }).samples)
                        }}
                        validate={(raw) => {
                          const trimmed = raw.trim()
                          if (!trimmed) return false
                          const parsed = Number(trimmed)
                          return Number.isFinite(parsed) && parsed >= 2 && parsed <= 8
                        }}
                        revertOnInvalid
                        forwardHistoryKeys
                        onCommit={(nextText) => {
                          const v = Number(nextText)
                          if (!Number.isFinite(v)) return
                          update('修改运动模糊采样数', (c) => {
                            c.motionBlur = clampMotionBlur({ ...c.motionBlur, enabled: true, samples: v })
                          })
                        }}
                      />
                    </label>
                  </>
                )}
              </div>
              {activeTrack && (
                <div className="animation-motion-settings" data-testid="motion-path-controls">
                  <label>
                    <input
                      type="checkbox"
                      aria-label={tr('沿空间运动路径')}
                      disabled={activeTrackLocked}
                      checked={Boolean(activeTrack.motionPath)}
                      onChange={(e) => {
                        if (activeTrackLocked) return
                        const enabled = e.target.checked
                        update('切换空间运动路径', (c, d) => {
                          if (isEffectivelyLocked(d, activeTrack.nodeId)) throw new Error('动画图层已锁定，请先解锁')
                          const t = c.tracks.find((trTrack) => trTrack.nodeId === activeTrack.nodeId)
                          if (!t) return
                          if (!enabled) {
                            delete t.motionPath
                          } else {
                            const first = t.keyframes[0]?.value
                            const last = t.keyframes[t.keyframes.length - 1]?.value ?? first
                            const x0 = first?.transform[4] ?? 0
                            const y0 = first?.transform[5] ?? 0
                            const x1 = last?.transform[4] ?? x0 + 160
                            const y1 = last?.transform[5] ?? y0
                            const midY = Math.min(y0, y1) - 80
                            t.motionPath = {
                              points: [
                                { x: x0, y: y0, outX: x0 + (x1 - x0) * 0.33, outY: midY },
                                { x: x1, y: y1, inX: x0 + (x1 - x0) * 0.67, inY: midY },
                              ],
                              orientToPath: false,
                            }
                          }
                        })
                      }}
                    />
                    {tr('空间路径')}
                  </label>
                  {activeTrack.motionPath && (
                    <label>
                      <input
                        type="checkbox"
                        aria-label={tr('沿路径自动旋转')}
                        disabled={activeTrackLocked}
                        checked={Boolean(activeTrack.motionPath.orientToPath)}
                        onChange={(e) => {
                          if (activeTrackLocked) return
                          const orient = e.target.checked
                          update('切换沿路径旋转', (c, d) => {
                            if (isEffectivelyLocked(d, activeTrack.nodeId)) throw new Error('动画图层已锁定，请先解锁')
                            const t = c.tracks.find((trTrack) => trTrack.nodeId === activeTrack.nodeId)
                            if (t?.motionPath) t.motionPath.orientToPath = orient
                          })
                        }}
                      />
                      {tr('沿路径朝向')}
                    </label>
                  )}
                </div>
              )}
            </aside>
          )}
        </div>
      )}
      {preview && clip && (
        <AnimationPreview
          key={clip.id}
          document={s.doc}
          clip={clip}
          onClose={() => {
            setPreview(false)
            stopPreview()
          }}
          onTime={handlePreviewTime}
        />
      )}
    </section>
  )
}
