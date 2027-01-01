import { recordLocalError } from './local-diagnostics'
import { playerText } from './prototype-player-text'
import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import {
  defaultPrototypeMediaRuntime,
  effectivePrototypeInteractions,
  endPrototypeMaintainedTrigger,
  initialPrototype,
  planBakedTransition,
  prototypeDocument,
  prototypeEase,
  overlayBackdropPaint,
  prototypeEvent,
  prototypeFixedViews,
  prototypeFrameView,
  prototypeNodeOwnerKey,
  prototypeOwnerNodeId,
  stepPrototypeFrameState,
  type Interaction,
  type PrototypeMediaRuntime,
  type PrototypeState,
} from './prototype'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleArrowRight,
  Ellipsis,
  Flag,
  Maximize2,
  Minimize2,
  PanelLeft,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { usePrototypePointerDelays } from './prototype-pointer-delays'
import { useSketchPaging } from './prototype-sketch-paging'
import { nestedPrototypeView, nestedPrototypeScroll } from './prototype-nested-scroll'
import { effectiveSketchOverlay, formatSketchBackdropCss, layoutSketchOverlay, overlayAlignment, sketchBackdrop, sketchFlowOverlay, sketchOverlay } from './sketch-overlay'
import { previewDisplayMode, previewHideHints, writePreviewPreference } from './prototype-preview-preferences'
import { Overlay } from './PrototypeOverlay'
import { SketchFramePicker } from './PrototypeSketchFramePicker'
import { findPrototypeGifFill, findPrototypeVideoFill, PrototypeGifFromFill, PrototypeVideoFromFill } from './prototype-player-media'
import { releasePrototypeDragScrub, resolveDragScrubDistance, resolveSmartAnimateDragDelta, selectDragBranchCandidate, type DragBranchCandidate, type PrototypeDragScrub } from './prototype-drag-scrub'
import { warmTransparentOverlayClient } from './transparent-overlay-client'
import { applyScrollHistoryTransition, type PrototypeScrollOffset } from './prototype-history-scroll'
import { AppSelect } from './AppSelect'
import { sketchViewport } from './sketch-prototype-viewport'
import { sketchPreviewFrames } from './sketch-prototype-actions'
import { animation_plan_sample_json } from './generated/design-kernel/design_kernel'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DOMAttributes, type PointerEvent } from 'react'
import { type Bounds, type DesignDocument } from './model'
import { KernelClient } from './kernel/client'
import { desktopBridge } from './desktop'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import {
  encodeDesktopFrames,
  MOTION_PREVIEW_FPS,
  motionPreviewTimes,
  useVideoEncodeAvailable,
} from './motion-video'
import { kernelLayout } from './kernel/picking'
import { allParents, scene, type SceneEntry } from './geometry'
import { createAnimationBakeSession, kernelBakeRevision, type KernelAnimationBakeSession } from './kernel/bake-session'
import {
  applyPrototypePointer,
  hasTouchTrigger,
  isPointerDelayTrigger,
  computeDragScrubProgress,
  DRAG_THRESHOLD_PX,
  normalizePrototypeKey,
  prototypeKeyFromKeyboardEvent,
  resolveDragScrubAxis,
  shouldCommitDragScrub,
  type PrototypeGesture,
  type PrototypePointerEvent,
} from './prototype-triggers'
import { applyConcurrentAnimations, usePrototypeAnimations } from './prototype-player-animations'
import { animatePrototypeScroll } from './prototype-scroll'
import { computeStickyScreenTop, offsetStickyDocument, prototypeStickySplit } from './prototype-sticky'
import { alignedScrollTarget, canStepPrototype, collectActiveKeyScope, collectTextLinkHotspots, hasGamepadKeyInteraction, isPrototypeShortcutBlockedTarget, layoutFigmaOverlayOffset, nestedHotspotClip, planNestedScrollTo, prototypeHotspotStyle, resolvePrototypeForwardHistory, resolvePrototypeStep, sampleAnimationClipTimeMs, stickyAnchorOffset } from './prototype-player-helpers'
import {
  DEVICE_FRAME_PRESETS,
  DEVICE_SHELL_COLORS,
  PRESENTATION_BACKDROPS,
  resolveDeviceFrame,
  type DeviceFramePresetId,
  type DeviceOrientation,
  type DeviceShellColorId,
  type PresentationBackdropId,
} from './prototype-device'
import { formatOverlayBackdropCss, readAuthoredOverlayBackdropConfig, readPrototypeDevicePreset } from './prototype-presentation'
import {
  clampFrameOffset,
  computeFigmaPreviewMetrics,
  computeInitialInlineSize,
  computeInlinePreviewArea,
  fitInlinePreviewWindow,
  initialInlinePreviewArea,
  initialPrototypeViewport,
  nextFigmaScaleMode,
  orderedPageFrames,
  orderedSteppablePreviewFrames,
  previewFrameRadiiCss,
  scaleDeviceMetrics,
  shouldUseTransparentOverlay,
  type FigmaScaleMode,
} from './prototype-preview-layout'
import { ExitingOverlayLayer, useExitingOverlays, type ActiveOverlayRenderSnapshot } from './prototype-overlay-transitions'
import { PrototypeFlowsSidebar, PrototypeLinkConfirmBanner, PrototypePresentFooter, PrototypeStageBackgroundControl, stageToneForBackdrop } from './prototype-presentation-controls'
import { clearPrototypeModeHandoff, consumePrototypeModeHandoff, savePrototypeModeHandoff } from './prototype-state-sync'
import { applyHybridDirectionalTransition, isDirectionalTransitionStyle, transitionDir, transitionVector, framesNeedLightweightMotion, lightenPrototypeMotion, reducedMotionRequested, startTransitionClock } from './prototype-motion'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { presentationFrame, prototypeFlowsOnPage } from './prototype-flows'
import { downloadAsset, prototypeTitle, useProfessionalDialogText } from './professional-dialog-messages'
import { useInterfacePreferences } from './interface-preference'
import { PrototypeFrameLayer, PrototypeTextLinkHotspots, StillFrame, usePrototypeFrameLayers, type PrototypeVisualLayer } from './prototype-frame-layers'
import { buildChangeToBakeDocument, restoreChangeToBakeSyntheticNames } from './prototype-bake-document'
import { elementRect, isDesignDescendant, type HoveredElementRecord, type PressedElementRecord } from './prototype-player-types'
import { applySketchVisibilityRules, capturePrototypeScroll, collectSketchVisibilityRules, dividePrototypeScroll, hoverOverlayLeaveSource, installPrototypePointerPan, pruneDeletedOverlays, pruneDeletedPrototypeVariables, sameSketchVisibilityRules, scalePrototypeScroll, type SketchVisibilityMap } from './prototype-player-runtime'

export function PrototypePlayer({
  document: liveDocument,
  inline = false,
  inlineCanvas,
  presentation = false,
  sketch: sketchProp,
  nativePreview,
  previewNotice,
  startNode,
  pageId: startPage,
  onClose,
  onTogglePresent,
  onOpenExternalLink,
  onFollowFrame,
}: {
  document: DesignDocument
  inline?: boolean
  inlineCanvas?: import('react').RefObject<HTMLElement | null>
  presentation?: boolean
  sketch?: boolean
  previewNotice?: string
  /** Inline Figma mini preview: reveal the current prototype frame in the
   * document canvas while Follow prototype is on. */
  onFollowFrame?: (id: string) => void
  nativePreview?: {
    follow: boolean; floating: boolean; page: string
    onFlag: (id: string, enabled: boolean) => void
    onFollow: (enabled: boolean) => void; onFloating: (enabled: boolean) => void
    onCurrent: (id: string) => void; onReveal: (id: string) => void
  }
  startNode?: string
  pageId?: string
  onClose: () => void
  onTogglePresent?: () => void
  onOpenExternalLink?: (link: { url: string; openInNewTab: boolean }) => void
}) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode, sketchFrameOrder } = useInterfacePreferences()
  const sketch = sketchProp ?? (uiMode === 'sketch')
  const [openingDocument] = useState(liveDocument)
  const openingStart = presentation ? presentationFrame(openingDocument, startPage, startNode) ?? startNode : startNode
  const [initialHandoff] = useState(() => {
    if (sketch || nativePreview) return null
    const candidate = consumePrototypeModeHandoff(liveDocument.id, startPage)
    return candidate && liveDocument.nodes[candidate.state.current] ? candidate : null
  })
  const [displayMode, setDisplayMode] = useState(() =>
    nativePreview ? previewDisplayMode() : 'fit')
  const [figmaScaleMode, setFigmaScaleMode] = useState<FigmaScaleMode>('fit')
  const [responsive, setResponsive] = useState(false)
  const [followPrototype, setFollowPrototype] = useState(false)
  const [showSidebar, setShowSidebar] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const native = !!nativePreview
  const presentMode = !inline && !sketch && !native
  const [hideHints, setHideHints] = useState(() => native && previewHideHints())
  const [hideToolbar, setHideToolbar] = useState(false)
  const [hint, setHint] = useState(0)
  const [deviceOverride, setDeviceOverride] = useState<DeviceFramePresetId | null>(() => initialHandoff?.deviceOverride ?? null)
  const [deviceOrientation, setDeviceOrientation] = useState<DeviceOrientation>('portrait')
  const [manualOrientation, setManualOrientation] = useState<DeviceOrientation | null>(null)
  const [deviceShellColor, setDeviceShellColor] = useState<DeviceShellColorId>('obsidian')
  const [stageBackdrop, setStageBackdrop] = useState<PresentationBackdropId>(() => initialHandoff?.stageBackdrop ?? 'default')
  const [customStageColor, setCustomStageColor] = useState<string | null>(() => initialHandoff?.customStageColor ?? null)
  const [showHotspotHints, setShowHotspotHints] = useState(true)
  const [figmaShortcutsEnabled, setFigmaShortcutsEnabled] = useState(() => initialHandoff?.figmaShortcutsEnabled ?? true)
  useEffect(() => {
    if (!hint) return
    const timer = window.setTimeout(() => setHint(0), 700)
    return () => window.clearTimeout(timer)
  }, [hint])
  useEffect(() => { if (native) writePreviewPreference('preview-size', displayMode) }, [native, displayMode])
  useEffect(() => {
    if (!presentMode) return
    const syncFullscreen = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => document.removeEventListener('fullscreenchange', syncFullscreen)
  }, [presentMode])
  const [viewport, setViewport] = useState(() => initialPrototypeViewport(sketch, native, hideToolbar, typeof window === 'undefined' ? undefined : window.innerWidth, typeof window === 'undefined' ? undefined : window.innerHeight))
  const stageViewportRef = useRef<HTMLDivElement>(null)
  const [preferredInlineSize, setInlineSize] = useState(() => {
    const init = initialPrototype(liveDocument, startNode, startPage, sketch)
    const startFrame = liveDocument.nodes[init.current]
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    return computeInitialInlineSize(startFrame?.width || 400, startFrame?.height || 600, vw, vh)
  })
  const [inlinePos, setInlinePos] = useState<{ left: number; top: number } | null>(null)
  const [inlineArea, setInlineArea] = useState(() => initialInlinePreviewArea(
    typeof window === 'undefined' ? undefined : window.innerWidth,
    typeof window === 'undefined' ? undefined : window.innerHeight, inlineCanvas?.current?.getBoundingClientRect?.(),
  ))
  const inlineSize = fitInlinePreviewWindow(inlineArea, preferredInlineSize, inlinePos)
  const inlineDragRef = useRef<{
    kind: 'move' | 'resize'
    pointerId: number
    startX: number
    startY: number
    left: number
    top: number
    width: number
    height: number
    originalPos: { left: number; top: number } | null
    originalSize: { width: number; height: number }
    capture: HTMLElement
  } | null>(null)
  const cancelInlineDrag = () => {
    const drag = inlineDragRef.current
    if (!drag) return false
    inlineDragRef.current = null
    setInlinePos(drag.originalPos)
    setInlineSize(drag.originalSize)
    try { drag.capture.releasePointerCapture?.(drag.pointerId) } catch (error) { void error }
    return true
  }
  const inlineHostRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!inline) return
    const canvas = inlineCanvas?.current
    const measure = () => {
      const area = computeInlinePreviewArea(window.innerWidth, window.innerHeight, canvas?.getBoundingClientRect())
      setInlineArea(previous => previous.left === area.left && previous.top === area.top &&
        previous.right === area.right && previous.bottom === area.bottom &&
        previous.defaultBottom === area.defaultBottom ? previous : area)
    }
    measure()
    window.addEventListener('resize', measure)
    const blur = () => { cancelInlineDrag() }
    window.addEventListener('blur', blur)
    const observer = canvas && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (canvas) observer?.observe(canvas)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('blur', blur)
      observer?.disconnect()
      inlineDragRef.current = null
    }
  }, [inline, inlineCanvas])
  useLayoutEffect(() => {
    if (sketch) {
      const update = () => setViewport({
        width: Math.max(1, Math.min(4096, window.innerWidth - (native ? 0 : 64))),
        height: Math.max(1, Math.min(4096, window.innerHeight - (native ? (hideToolbar ? 0 : 44) : 132))),
      })
      update()
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    if (inline) return
    const measureStage = () => {
      const el = stageViewportRef.current
      const rect = el?.getBoundingClientRect()
      const fallbackW = Math.max(320, window.innerWidth - (showSidebar ? 236 : 0) - 48)
      const fallbackH = Math.max(240, window.innerHeight - (hideToolbar ? 24 : 116))
      const width = rect && rect.width > 40 ? Math.floor(rect.width - 40) : fallbackW
      const height = rect && rect.height > 40 ? Math.floor(rect.height - 32) : fallbackH
      setViewport({ width: Math.max(160, width), height: Math.max(120, height) })
    }
    measureStage()
    window.addEventListener('resize', measureStage)
    const el = stageViewportRef.current
    const observer = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(measureStage) : null
    if (observer && el) observer.observe(el)
    return () => {
      window.removeEventListener('resize', measureStage)
      observer?.disconnect()
    }
  }, [sketch, native, inline, hideToolbar, showSidebar])
  useEffect(() => warmTransparentOverlayClient(), [])
  const [storedState, setState] = useState(() => initialHandoff?.state ?? initialPrototype(liveDocument, openingStart, startPage, sketch)),
    [restartEpoch, setRestartEpoch] = useState(0),
    [flowStart, setFlowStart] = useState(() => initialHandoff?.flowStart ?? openingStart),
    [error, setError] = useState(''),
    [exporting, setExporting] = useState(false),
    [videoAsset, setVideoAsset] = useState<{ url: string; name: string } | null>(null)
  // Drag scrub renders an ephemeral preview while committed state stays untouched until release.
  const [dragPreviewState, setDragPreviewState] = useState<PrototypeState | null>(null)
  const dragPreviewStateRef = useRef<PrototypeState | null>(null)
  const setDragPreview = (next: PrototypeState | null) => { dragPreviewStateRef.current = next; setDragPreviewState(next) }
  const source = liveDocument.nodes[(dragPreviewState ?? storedState).current] ? liveDocument : openingDocument
  const state = useMemo(() => pruneDeletedPrototypeVariables(storedState, source), [storedState, source])
  const viewState = useMemo(() => dragPreviewState ? pruneDeletedPrototypeVariables(dragPreviewState, source) : state, [dragPreviewState, source, state])
  useLayoutEffect(() => { if (state !== storedState) setState(previous => pruneDeletedPrototypeVariables(previous, source)) }, [state, storedState, source])
  const sketchVisibilityRulesRef = useRef<SketchVisibilityMap | null>(null)
  useEffect(() => {
    if (!sketch) { sketchVisibilityRulesRef.current = null; return }
    const rules = collectSketchVisibilityRules(liveDocument), previousRules = sketchVisibilityRulesRef.current
    sketchVisibilityRulesRef.current = rules
    if (previousRules && !sameSketchVisibilityRules(previousRules, rules)) setState(previousState => applySketchVisibilityRules(previousState, rules, previousRules, liveDocument))
  }, [sketch, liveDocument])
  useEffect(() => {
    if (state.overlays.length) setState(previousState => pruneDeletedOverlays(previousState, liveDocument))
  }, [liveDocument, state.overlays.length])
  useEffect(() => {
    if (liveDocument.nodes[state.current]) return
    const remaining = orderedPageFrames(liveDocument, startPage ?? liveDocument.pages[0]?.id ?? '', sketch, sketch ? sketchFrameOrder : 'ltr')
    if (remaining.length) {
      setNestedOffsets({})
      setFlowStart(remaining[0].id)
      setState(initialPrototype(liveDocument, remaining[0].id, startPage, sketch))
    } else {
      onClose()
    }
  }, [sketch, sketchFrameOrder, liveDocument, state.current, startPage, onClose])
  useLayoutEffect(() => { nativePreview?.onCurrent(state.current) }, [state.current])
  const followFrameRef = useRef(onFollowFrame)
  followFrameRef.current = onFollowFrame
  useEffect(() => {
    if (!inline || !followPrototype) return
    followFrameRef.current?.(state.current)
  }, [followPrototype, inline, state.current])
  const videoReady = useVideoEncodeAvailable()
  const scroll = useRef<HTMLDivElement>(null),
    snapshot = useRef(source),
    backdrop = useRef<HTMLDivElement>(null),
    closeButton = useRef<HTMLButtonElement>(null),
    optionsRef = useRef<HTMLDetailsElement>(null),
    moreRef = useRef<HTMLDetailsElement>(null),
    exportingRef = useRef(false)
  const [scrollPosition, setScrollPosition] = useState({ left: 0, top: 0 })
  // Figma's Responsive preview relayouts the prototype frame at the preview
  // container size instead of scaling a snapshot. Only the inline mini preview
  // exposes it; Present keeps the authored frame and its scale modes.
  const responsiveStage = useMemo(() => {
    if (!inline || sketch || native || !responsive) return null
    const authored = source.nodes[viewState.current]
    if (!authored) return null
    const requestedDevice = deviceOverride ?? readPrototypeDevicePreset(source, authored)
    const preset = resolveDeviceFrame(requestedDevice, authored.width, authored.height)
    const padW = preset.id === 'none' ? 0 : preset.bezelPx * 2 + 8
    const padH = preset.id === 'none' ? 0
      : preset.bezelPx * 2 + (preset.notch === 'browser' ? 22 : 0) + (preset.hasChin ? 24 : 0) + 8
    return {
      width: Math.max(200, Math.round(inlineSize.width - 20 - padW)),
      height: Math.max(140, Math.round(inlineSize.height - 56 - padH)),
    }
  }, [deviceOverride, inline, inlineSize.height, inlineSize.width, native, responsive, sketch, source, viewState.current])
  const layoutSource = useMemo(() => {
    if (!responsiveStage) return source
    const authored = source.nodes[viewState.current]
    if (!authored) return source
    return {
      ...source,
      nodes: { ...source.nodes, [viewState.current]: { ...authored, width: responsiveStage.width, height: responsiveStage.height } },
    }
  }, [responsiveStage, source, viewState.current])
  exportingRef.current = exporting
  useModalOwnership(backdrop, closeButton, undefined, !inline)
  useLayoutEffect(() => {
    if (!inline) return
    const opener = document.activeElement
    const close = closeButton.current
    const dialog = close?.closest('[role="dialog"]')
    close?.focus({ preventScroll: true })
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected &&
          (dialog?.contains(document.activeElement) || document.activeElement === document.body))
        opener.focus({ preventScroll: true })
    }
  }, [inline])
  snapshot.current = source
  // Preview deliberately owns an immutable design version and temporary values.
  const [progress, setProgress] = useState(1)
  const [dragScrubActive, setDragScrubActive] = useState(false)
  const dragScrubRef = useRef<PrototypeDragScrub | null>(null)
  const dragScrubbingRef = useRef(false)
  dragScrubbingRef.current = dragScrubActive
  const dragClockActiveRef = useRef(false)
  const dragClockReleasePendingRef = useRef(false)
  const transition = viewState.transition
  const animateBaseScreen = viewState.transitionTarget !== 'overlay'
  const lightweight = !!viewState.transitionFallback || (!!transition && framesNeedLightweightMotion(snapshot.current, transition.from, transition.to))
  const smartTransitionActive = animateBaseScreen && !!transition && !lightweight
  const overlayChangeToDissolve = !animateBaseScreen && !!(viewState.changeToTransition || viewState.visibilityTransition) &&
    (lightweight || viewState.transitionStyle === 'dissolve')
  useLayoutEffect(() => {
    if (dragScrubbingRef.current || dragClockActiveRef.current || dragClockReleasePendingRef.current || dragPreviewState) return
    const isDirectional = isDirectionalTransitionStyle(viewState.transitionStyle)
    const crossfade = (animateBaseScreen && (lightweight || viewState.transitionStyle === 'dissolve' || isDirectional)) || overlayChangeToDissolve
    if ((!transition && !crossfade) || !viewState.transitionMs || reducedMotionRequested() || typeof requestAnimationFrame !== 'function') { setProgress(1); return }
    setProgress(0)
    const stop = startTransitionClock(viewState.transitionMs, setProgress)
    // rAF can stall between frames; converge exactly at the authored duration
    // so the departing screen can never linger as a translucent ghost.
    const finish = setTimeout(() => setProgress(1), viewState.transitionMs)
    return () => {
      stop()
      clearTimeout(finish)
    }
  }, [animateBaseScreen, lightweight, overlayChangeToDissolve, transition, viewState.transitionMs, viewState.transitionSerial, viewState.transitionStyle, viewState.transitionFallback, dragPreviewState])
  useLayoutEffect(() => {
    if (!dragClockReleasePendingRef.current) return
    dragClockReleasePendingRef.current = false
    dragClockActiveRef.current = false
  })
  const valuesKey = useMemo(() => JSON.stringify([viewState.values, viewState.valueModes, viewState.valueCollections, viewState.modeValues, viewState.collectionModeValues, viewState.activeModes, viewState.nodeVariableModes, viewState.instanceStates, viewState.layerVisibility]),
    [viewState.values, viewState.valueModes, viewState.valueCollections, viewState.modeValues, viewState.collectionModeValues, viewState.activeModes, viewState.nodeVariableModes, viewState.instanceStates, viewState.layerVisibility])
  const settled = useMemo(() => kernelLayout(prototypeDocument(layoutSource, viewState)), [layoutSource, valuesKey])
  const beforeChangeDoc = useMemo(() => {
    if (!viewState.changeToTransition || !viewState.transitionMs) return undefined
    try {
      return kernelLayout(prototypeDocument(layoutSource, { ...viewState, instanceStates: viewState.changeToTransition.fromStates }))
    } catch {
      return undefined
    }
  }, [layoutSource, valuesKey, viewState.changeToTransition?.serial, viewState.transitionMs])
  const beforeVisibilityDoc = useMemo(() => {
    if (!viewState.visibilityTransition || !viewState.transitionMs) return undefined
    try {
      return kernelLayout(prototypeDocument(layoutSource, { ...viewState, layerVisibility: viewState.visibilityTransition.fromVisibility }))
    } catch (visError) {
      void visError
      return undefined
    }
  }, [layoutSource, valuesKey, viewState.visibilityTransition?.serial, viewState.transitionMs])
  const bakeTarget = useMemo(() => {
    if (!transition || !viewState.transitionMs || lightweight) return undefined
    if (viewState.changeToTransition && beforeChangeDoc) {
      const built = buildChangeToBakeDocument(settled, beforeChangeDoc, viewState.changeToTransition.root)
      if (built) return { document: built.document, from: built.fromRootId, to: viewState.changeToTransition.root, syntheticNameIds: built.syntheticNameIds, changeTo: true }
    }
    return { document: settled, from: transition.from, to: transition.to, syntheticNameIds: undefined, changeTo: false }
  }, [settled, beforeChangeDoc, transition, viewState.changeToTransition, viewState.transitionMs, lightweight])
  // One bake per (document, from, to) transition through the kernel's stateful
  // bake session (plan cache + in-flight mutex); per-frame ticks only sample.
  // The stateless per-frame sampler below stays as the fallback when the
  // kernel module or the binding is unavailable.
  const [bake, setBake] = useState<{ document: DesignDocument; from: string; to: string; session: KernelAnimationBakeSession } | null>(null)
  // A render of the next transition must never sample the previous (possibly
  // already freed) WASM session before its effect installs the new owner.
  const bakeSession = bake && bakeTarget && bake.document === bakeTarget.document && bake.from === bakeTarget.from && bake.to === bakeTarget.to ? bake.session : null
  const bakeTargetJson = useMemo(() => {
    if (!bakeTarget) return undefined
    try {
      return serializeDocumentJson(bakeTarget.document)
    } catch {
      return undefined
    }
  }, [bakeTarget])
  useEffect(() => {
    if (!bakeTarget) { setBake(null); return }
    const session = createAnimationBakeSession()
    if (!session) { setBake(null); return }
    if (bakeTargetJson === undefined) {
      session.free()
      setBake(null)
      return
    }
    try {
      session.bake(bakeTargetJson, bakeTargetJson, bakeTarget.from, bakeTarget.to, kernelBakeRevision(bakeTarget.document))
    } catch {
      session.free()
      setBake(null)
      return
    }
    setBake({ document: bakeTarget.document, from: bakeTarget.from, to: bakeTarget.to, session })
    // free() drops the session's guard, releasing the frame pair.
    return () => session.free()
  }, [bakeTarget, bakeTargetJson])
  const bakeTransition = useMemo(() => {
    if (!bakeTarget || !bakeTargetJson || !bakeTarget.changeTo || !isDirectionalTransitionStyle(viewState.transitionStyle)) return transition
    return planBakedTransition(bakeTargetJson, bakeTarget.from, bakeTarget.to) ?? transition
  }, [bakeTarget, bakeTargetJson, transition, viewState.transitionStyle])
  const sampled = useMemo(() => {
    try {
      if (!bakeTarget || !bakeTargetJson || progress >= 1) return { document: settled, error: '' }
      // Time remains [0,1]; eased position may overshoot. The kernel clamps
      // opacity and dimensions independently, preserving spring movement.
      const eased = prototypeEase(viewState.transitionEasing, progress, viewState.transitionSpringParams, viewState.transitionMs)
      const parsed = restoreChangeToBakeSyntheticNames(
        parseDocumentJson(bakeSession
          ? bakeSession.sample_json(eased)
          : animation_plan_sample_json(bakeTargetJson, bakeTarget.from, bakeTarget.to, eased)) as DesignDocument,
        bakeTarget.syntheticNameIds,
      )
      const hybrid = applyHybridDirectionalTransition(parsed, bakeTarget.document, bakeTransition, viewState.transitionStyle, eased)
      // Open interval only. Endpoints stay on the authored document so glass
      // and blur settle at their saved values. The cap is a preview composite,
      // not a document edit and not a raster-budget change.
      const document = progress > 0 && progress < 1 ? lightenPrototypeMotion(hybrid) : progress < 1 ? hybrid : settled
      return { document, error: '' }
    }
    catch { return { document: settled, error: '' } }
  }, [settled, bakeTarget, bakeTargetJson, bakeTransition, progress, bakeSession, viewState.transitionStyle, viewState.transitionEasing, viewState.transitionSpringParams, viewState.transitionMs])
  const [nestedOffsets, setNestedOffsets] = useState<Record<string, { x: number; y: number }>>(() => initialHandoff?.nestedOffsets ?? {})
  const nestedOffsetsRef = useRef(nestedOffsets)
  nestedOffsetsRef.current = nestedOffsets
  const nestedHistoryRef = useRef<Record<string, Record<string, { x: number; y: number }>>>(initialHandoff?.nestedHistory ?? {})
  const previousNestedFrameRef = useRef(state.current)
  // Only Sketch applies its custom viewport bindings to nested scroll areas.
  const nested = useMemo(() => nestedPrototypeView(sampled.document, viewState.current, nestedOffsets, true, false, undefined, sketch),
    [sampled.document, viewState.current, nestedOffsets, sketch])
  const doc = nested.doc
  const current = viewState.current
  const n = doc.nodes[current]
  const parents = useMemo(() => allParents(doc), [doc])
  const page = useMemo(() => {
    let id = current
    while (parents.has(id)) id = parents.get(id)!
    return doc.pages.find((p) => p.id === id) || doc.pages[0]
  }, [doc, parents, current])
  const entries = useMemo(() => scene(doc, page.id), [doc, page.id])
  const entry = entries.find((e) => e.id === current)!
  // An active overlay may live on another page, or become invisible through
  // an interaction on the overlay or an ancestor.
  const editorPage = nativePreview?.page ?? startPage ?? page.id
  const picker = useMemo(() => sketch ? sketchPreviewFrames(source, editorPage) : undefined, [sketch, source, editorPage])
  const isStart = picker?.starts.some(frame => frame.id === current)
  const overlayState = useMemo(() => {
    const overlayScenes = new Map([[page.id, entries]])
    const visibleOverlays = viewState.overlays.flatMap((id, index) => {
      let pageId = id
      while (parents.has(pageId)) pageId = parents.get(pageId)!
      if (!doc.pages.some(p => p.id === pageId)) return []
      let layers = overlayScenes.get(pageId)
      if (!layers) {
        layers = scene(doc, pageId)
        overlayScenes.set(pageId, layers)
      }
      const layer = layers.find(e => e.id === id)
      if (!layer) return []
      const viewport = sketch ? sketchViewport(doc, doc.nodes[id]) : undefined
      const box = viewport ? { ...layer.bounds, width: viewport.width, height: viewport.height } : layer.bounds
      const interaction = (sketch ? effectiveSketchOverlay(doc, doc.nodes[id], viewState.overlayPositions?.[index]?.sketchSource) : sketchOverlay(doc, doc.nodes[id]))?.interaction
      return [{ id, index, pageId, layers, box, interaction }]
    })
    const blockers = visibleOverlays.filter(({ interaction }) => interaction !== 2)
    return { visibleOverlays, blockers }
  }, [doc, parents, page.id, entries, viewState.overlays, viewState.overlayPositions, sketch])
  const { visibleOverlays, blockers } = overlayState
  const blocked = blockers.length > 0
  const blockedOwner = (id: string, index = -1) => blockers.some(layer => {
    if (layer.index <= index) return false
    const position = viewState.overlayPositions?.[layer.index]
    // Leave only the opening layer active for toggle, pointer leave or
    // release. A modal backdrop still disables unrelated links below it.
    if (position?.triggerId === id && position?.figmaHold) return false
    return position?.sketchSource !== id || !(position.toggle || position.sketchHold)
  })
  const descendants = useMemo(() => {
    const set = new Set<string>()
    const visit = (id: string) => {
      const node = doc.nodes[id]
      if (!node || node.visible === false) return
      set.add(id)
      node.children.forEach(visit)
    }
    visit(current)
    return set
  }, [doc, current])
  const frame = entry?.bounds || { x: 0, y: 0, width: n.width, height: n.height }
  const overflow = n.prototypeOverflow
  const scrollX = overflow === 'horizontal' || overflow === 'both'
  const scrollY = overflow === 'vertical' || overflow === 'both'
  const customSketchViewport = sketch && (scrollX || scrollY) ? sketchViewport(doc, n) : undefined
  const screen = sketch && (scrollX || scrollY) ? customSketchViewport ?? frame : frame
  const devicePreset = deviceOverride ?? readPrototypeDevicePreset(doc, doc.nodes[current])
  const activeOrientation: DeviceOrientation = manualOrientation ?? (!sketch && !native && devicePreset === 'auto'
    ? (frame.width > frame.height ? 'landscape' : 'portrait')
    : deviceOrientation)
  const device = useMemo(
    () => resolveDeviceFrame(sketch || native ? 'none' : devicePreset, frame.width, frame.height, activeOrientation),
    [sketch, native, devicePreset, frame.width, frame.height, activeOrientation],
  )
  const activeShellColor = useMemo(
    () => DEVICE_SHELL_COLORS.find((c) => c.id === deviceShellColor) ?? DEVICE_SHELL_COLORS[0],
    [deviceShellColor],
  )
  const {
    activeAnimationEntry,
    activeAnimationClipsAttr,
    activeAudioClipsAttr,
    animationSamples,
    primaryAnimationSample,
    readAnimationInput,
  } = usePrototypeAnimations(doc, page.id, viewState.animationRuntime)
  const devicePadW = device.id === 'none' ? 0 : device.bezelPx * 2 + 8
  const devicePadH = device.id === 'none' ? 0
    : device.bezelPx * 2 + (device.notch === 'browser' ? 22 : 0) + (device.hasChin ? 24 : 0) + 8
  const figmaStageW = inline
    ? Math.max(200, inlineSize.width - 20 - devicePadW)
    : Math.max(160, viewport.width - devicePadW)
  const figmaStageH = inline
    ? Math.max(140, inlineSize.height - 56 - devicePadH)
    : Math.max(120, viewport.height - devicePadH)
  const fitWidth = viewport.width / Math.max(1, screen.width)
  const previewFrameWidth = device.id === 'none' ? frame.width : device.width
  const previewFrameHeight = device.id === 'none' ? frame.height : device.height
  const figmaMetrics = sketch
    ? null
    : computeFigmaPreviewMetrics({
        frameWidth: previewFrameWidth,
        frameHeight: previewFrameHeight,
        stageWidth: figmaStageW,
        stageHeight: figmaStageH,
        scaleMode: responsive && inline ? 'actual' : figmaScaleMode,
        overflow,
      })
  // A long scrolling Sketch page without a Custom Viewport fits its width in
  // Fit mode instead of shrinking the whole scroll content to an unusable scale.
  const fitHeight = sketch && (scrollX || scrollY || overflow === undefined) && !customSketchViewport
    ? Math.min(screen.height, viewport.height / Math.max(1e-6, fitWidth))
    : screen.height
  const zoom = sketch
    ? displayMode === 'actual' ? 1 : displayMode === 'width' ? fitWidth
      : Math.min(1, fitWidth, viewport.height / Math.max(1, fitHeight))
    : figmaMetrics!.zoom
  const zoomPercent = Math.max(1, Math.round(zoom * 100))
  const width = sketch ? Math.min(viewport.width, Math.max(1, Math.floor(screen.width * zoom + 1e-6))) : figmaMetrics!.width
  const height = sketch ? Math.min(viewport.height, Math.max(1, Math.floor(screen.height * zoom + 1e-6))) : figmaMetrics!.height
  // A device viewport can be wider/taller than the authored frame. Crop to the
  // frame rect and center it inside the screen instead of painting page canvas
  // or neighboring frames around it. Scrolling frames keep their viewport surface.
  const frameScaledWidth = Math.max(1, Math.floor(frame.width * zoom + 1e-6))
  const frameScaledHeight = Math.max(1, Math.floor(frame.height * zoom + 1e-6))
  const deviceFrameCrop = device.id !== 'none'
  const deviceFrameLeft = deviceFrameCrop ? clampFrameOffset(width, frameScaledWidth) : 0
  const deviceFrameTop = deviceFrameCrop ? clampFrameOffset(height, frameScaledHeight) : 0
  const contentRenderWidth = deviceFrameCrop ? (scrollX ? Math.min(frameScaledWidth, width) : frameScaledWidth) : width
  const contentRenderHeight = deviceFrameCrop ? (scrollY ? Math.min(frameScaledHeight, height) : frameScaledHeight) : height
  const frameRadiiCss = previewFrameRadiiCss(n?.radii ?? [], zoom)
  const scaledDevice = useMemo(() => scaleDeviceMetrics(device, zoom), [device, zoom])
  // Keep the renderer viewport-sized. Only the scroll spacer grows with
  // the visible descendants, and clipped nested frames constrain that growth.
  // This depends on the scene, not on the scroll position, so memoize it
  // instead of rescanning all entries on every scroll event.
  const contentBounds = useMemo(() => {
    let right = frame.x + frame.width
    let bottom = frame.y + frame.height
    if (scrollX || scrollY) {
      const padding = n.layout && n.layout.mode !== 'none' ? n.layout.padding : undefined
      const padRight = padding?.[1] ?? 0
      const padBottom = padding?.[2] ?? 0
      const bounds = new Map(entries.map(e => [e.id, e.bounds]))
      for (const layer of entries) {
        if (!descendants.has(layer.id)) continue
        const isRoot = layer.id === current
        const start = layer.ancestors.indexOf(current) + 1
        let isFixed = !isRoot && doc.nodes[layer.id]?.fixedToViewport === true
        let layerRight = layer.bounds.x + layer.bounds.width
        let layerBottom = layer.bounds.y + layer.bounds.height
        for (let i = start; i < layer.ancestors.length; i++) {
          const parent = layer.ancestors[i]
          if (doc.nodes[parent]?.fixedToViewport === true) isFixed = true
          const clip = bounds.get(parent)
          if (clip && doc.nodes[parent].clip) {
            layerRight = Math.min(layerRight, clip.x + clip.width)
            layerBottom = Math.min(layerBottom, clip.y + clip.height)
          }
        }
        if (isFixed) continue
        right = Math.max(right, layerRight + (isRoot ? 0 : padRight))
        bottom = Math.max(bottom, layerBottom + (isRoot ? 0 : padBottom))
      }
    }
    return { right, bottom }
  }, [entries, descendants, doc, current, n.layout, frame.x, frame.y, frame.width, frame.height, scrollX, scrollY])
  const contentRight = contentBounds.right
  const contentBottom = contentBounds.bottom
  const contentWidth = scrollX ? Math.max(width, Math.ceil((contentRight - frame.x) * zoom)) :
    Math.max(1, Math.floor(screen.width * zoom + 1e-6))
  const contentHeight = scrollY ? Math.max(height, Math.ceil((contentBottom - frame.y) * zoom))
    : Math.max(1, Math.floor(screen.height * zoom + 1e-6))
  // Fixed and sticky layers sit beside the real scroll viewport, whose content
  // box is narrower/taller than its border box when a scrollbar takes space.
  const [scrollViewport, setScrollViewport] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const host = scroll.current
    if (!host) return
    const measure = () => {
      const next = {
        width: host.clientWidth > 0 ? Math.min(width, host.clientWidth) : width,
        height: host.clientHeight > 0 ? Math.min(height, host.clientHeight) : height,
      }
      setScrollViewport(previous => previous.width === next.width && previous.height === next.height ? previous : next)
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(host)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [width, height, contentWidth, contentHeight, scrollX, scrollY, device.id])
  const frameViewportWidth = deviceFrameCrop ? Math.min(frameScaledWidth, width) : width
  const frameViewportHeight = deviceFrameCrop ? Math.min(frameScaledHeight, height) : height
  const layerWidth = scrollViewport.width > 0 ? Math.min(frameViewportWidth, scrollViewport.width) : frameViewportWidth
  const layerHeight = scrollViewport.height > 0 ? Math.min(frameViewportHeight, scrollViewport.height) : frameViewportHeight
  const entryTable = useMemo(() => new Map(entries.map(item => [item.id, item])), [entries])
  const touchPoint = useRef<{ id: number; x: number; y: number } | null>(null)
  const pageMoved = useSketchPaging({
    host: scroll, view: nested, offsets: nestedOffsetsRef, update: setNestedOffsets, enabled: !!sketch && !blocked,
    epoch: [state.navigation?.serial, state.scrollRequest, restartEpoch, zoom].join('/'),
  })
  const activeHoveredRef = useRef<Map<string, HoveredElementRecord>>(new Map())
  const activePressedRef = useRef<Map<string, PressedElementRecord>>(new Map())
  const suppressSyntheticClickRef = useRef<{ id: string; ownerKey?: string } | null>(null)
  const suppressClickIdRef = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (dragPreviewState) return
    const departing = previousNestedFrameRef.current
    const frameChanged = departing !== current
    if (frameChanged) {
      // Sketch Preview restores only outer frame scroll on Previous Frame and
      // resets nested scroll areas (#6740); Figma restores per-frame nested scroll.
      if (!sketch) nestedHistoryRef.current[departing] = { ...nestedOffsets }
      previousNestedFrameRef.current = current
    }
    if (state.navigation) {
      if (!state.navigation.preserveScroll || (sketch && frameChanged)) setNestedOffsets({})
      else if (frameChanged) setNestedOffsets({ ...(nestedHistoryRef.current[current] ?? {}) })
    }
    touchPoint.current = null
    pointer.current = { gesture: null, suppressClick: false }
    const maintained = stateRef.current.maintainedInteractions ?? {}
    for (const id of [...activeHoveredRef.current.keys()]) if (!maintained[id]?.some(item => item.trigger === 'while-hovering')) activeHoveredRef.current.delete(id)
    for (const id of [...activePressedRef.current.keys()]) if (!maintained[id]?.some(item => item.trigger === 'while-pressing')) activePressedRef.current.delete(id)
  }, [state.navigation?.serial])
  useLayoutEffect(() => {
    const host = scroll.current
    if (!host || !nested.ranges.size || blocked) return
    const pan = (x: number, y: number, dx: number, dy: number) => {
      const rect = host.getBoundingClientRect()
      const offsetLeft = deviceFrameCrop ? deviceFrameLeft : 0
      const offsetTop = deviceFrameCrop ? deviceFrameTop : 0
      const point = { x: frame.x + (x - rect.left - offsetLeft + host.scrollLeft) / zoom,
        y: frame.y + (y - rect.top - offsetTop + host.scrollTop) / zoom }
      const offsets = nestedOffsetsRef.current
      const move = nestedPrototypeScroll(nested, entries, point, { x: dx / zoom, y: dy / zoom }, offsets)
      if (!move) return false
      if (offsets[move.id]?.x === move.x && offsets[move.id]?.y === move.y) return true
      nestedOffsetsRef.current = { ...offsets, [move.id]: { x: move.x, y: move.y } }
      setNestedOffsets(nestedOffsetsRef.current)
      pageMoved(move.id)
      return true
    }
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.defaultPrevented) return
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1
      const horizontal = event.shiftKey && !event.deltaX
      if (pan(event.clientX, event.clientY, scale * (horizontal ? event.deltaY : event.deltaX),
          horizontal ? 0 : scale * event.deltaY)) event.preventDefault()
    }
    const touch = (event: TouchEvent) => {
      const contact = event.touches.length === 1 ? event.touches[0] : null
      const previous = touchPoint.current
      touchPoint.current = contact ? { id: contact.identifier, x: contact.clientX, y: contact.clientY } : null
      if (event.type === 'touchmove' && contact && previous?.id === contact.identifier &&
          pan(previous.x, previous.y, previous.x - contact.clientX, previous.y - contact.clientY)) event.preventDefault()
    }
    const touchTypes = ['touchstart', 'touchmove', 'touchcancel', 'touchend'] as const
    host.addEventListener('wheel', wheel, { passive: false })
    for (const name of touchTypes) host.addEventListener(name, touch, { passive: false })
    return () => {
      host.removeEventListener('wheel', wheel)
      for (const name of touchTypes) host.removeEventListener(name, touch)
    }
  }, [nested, pageMoved, entries, blocked, frame.x, frame.y, height, zoom, deviceFrameCrop, deviceFrameLeft, deviceFrameTop])
  const panScene = useRef({ nested, entries })
  panScene.current = { nested, entries }
  // Desktop pointer drag pans 2D/map scroll frames and nested overflow frames
  // (touch already uses its own gesture). Blank space drags; hotspots keep click.
  useEffect(() => {
    const host = scroll.current
    if (!host) return
    return installPrototypePointerPan({ host, panScene, pageMoved, frame, zoom, blocked, deviceFrameCrop, deviceFrameLeft, deviceFrameTop,
      canDragMainX: scrollX, canDragMainY: scrollY,
      nestedOffsetsRef, setNestedOffsets, setScrollPosition })
  }, [overflow, scrollX, scrollY, blocked, current, state.navigation?.serial, nested.ranges.size, pageMoved, frame.x, frame.y, zoom, deviceFrameCrop, deviceFrameLeft, deviceFrameTop])
  const slideProgress = prototypeEase(viewState.transitionEasing, progress, viewState.transitionSpringParams, viewState.transitionMs)
  const directionalTransition = isDirectionalTransitionStyle(viewState.transitionStyle)
  const cssDirectionalTransition = !smartTransitionActive && directionalTransition
  const dir = transitionDir(viewState.transitionStyle)
  const style = viewState.transitionStyle ?? ''
  const isSlideIn = style.startsWith('slide-') && !style.startsWith('slide-out-')
  const isMoveIn = style.startsWith('move-in-')
  const isOutOnly = style.startsWith('move-out-') || style.startsWith('slide-out-')
  const isPush = style.startsWith('push-')
  // Slide-in names its origin edge; move-in and push name the motion direction.
  const slideOffset = animateBaseScreen && cssDirectionalTransition && progress < 1 && !isOutOnly
    ? (isSlideIn ? transitionVector(width, height, dir, 1 - slideProgress, contentWidth, contentHeight)
      : (isMoveIn || isPush) ? transitionVector(width, height, dir, slideProgress - 1, contentWidth, contentHeight) : '0%,0%')
    : '0%,0%'
  const viewportSlideOffset = animateBaseScreen && cssDirectionalTransition && progress < 1 && !isOutOnly
    ? (isSlideIn ? transitionVector(width, height, dir, 1 - slideProgress, width, height)
      : (isMoveIn || isPush) ? transitionVector(width, height, dir, slideProgress - 1, width, height) : '0%,0%')
    : '0%,0%'
  const previousOffset = animateBaseScreen && cssDirectionalTransition && progress < 1 && (isOutOnly || isPush)
    ? transitionVector(width, height, dir, slideProgress, width, height)
    : '0%,0%'
  const screenTransitionOpacity = animateBaseScreen && !smartTransitionActive && viewState.transitionStyle === 'dissolve' && progress < 1
    ? slideProgress : animateBaseScreen && lightweight && progress < 1 ? progress : 1
  const previousScrollRef = useRef<PrototypeScrollOffset>({ left: 0, top: 0 })
  const previous = useMemo(()=> {
    if (viewState.transitionFrom && settled.nodes[viewState.transitionFrom]) {
      const view = prototypeFrameView(settled, viewState.transitionFrom, true)
      return { key: viewState.transitionFrom, ...view, entry: scene(view.document, view.pageId).find(e => e.id === viewState.transitionFrom) }
    }
    if (viewState.changeToTransition && viewState.changeToTransition.root === current && beforeChangeDoc?.nodes[current]) {
      const view = prototypeFrameView(beforeChangeDoc, current, scrollX || scrollY)
      return { key: `change-${viewState.changeToTransition.serial}`, ...view, entry: scene(view.document, view.pageId).find(e => e.id === current) }
    }
    if (viewState.visibilityTransition && viewState.visibilityTransition.root === current && beforeVisibilityDoc?.nodes[current]) {
      const view = prototypeFrameView(beforeVisibilityDoc, current, scrollX || scrollY)
      return { key: `vis-${viewState.visibilityTransition.serial}`, ...view, entry: scene(view.document, view.pageId).find(e => e.id === current) }
    }
    return undefined
  }, [settled, beforeChangeDoc, beforeVisibilityDoc, viewState.transitionFrom, viewState.changeToTransition, viewState.visibilityTransition, current, scrollX, scrollY])
  const previousFrameWidth = previous?.entry ? Math.max(1, Math.floor(previous.entry.bounds.width * zoom + 1e-6)) : 1
  const previousFrameHeight = previous?.entry ? Math.max(1, Math.floor(previous.entry.bounds.height * zoom + 1e-6)) : 1
  const scrollHistoryRef = useRef<PrototypeScrollOffset[]>(initialHandoff?.scrollHistory ?? [])
  const scrollSnapshotRef = useRef<PrototypeScrollOffset>({ left: 0, top: 0 })
  const scrollDesignSnapshotRef = useRef<PrototypeScrollOffset>(initialHandoff?.scrollDesign ?? { left: 0, top: 0 })
  const prevNavStateRef = useRef(state)
  useLayoutEffect(() => {
    const element = scroll.current
    const saved = scrollDesignSnapshotRef.current
    if (!element || (!saved.left && !saved.top)) return
    const targetLeft = scrollX ? saved.left * zoom : 0
    const targetTop = scrollY || overflow === undefined ? saved.top * zoom : 0
    if (Math.abs(element.scrollLeft - targetLeft) < 0.5 && Math.abs(element.scrollTop - targetTop) < 0.5) return
    element.scrollTo({ left: targetLeft, top: targetTop, behavior: 'instant' })
    const applied = { left: element.scrollLeft, top: element.scrollTop }
    scrollSnapshotRef.current = applied
    setScrollPosition(applied)
  }, [inline, presentMode, zoom, scrollX, scrollY, overflow])
  const dragRevertCancelRef = useRef<(() => void) | null>(null)
  const stopDragRevertClock = () => {
    dragRevertCancelRef.current?.()
    dragRevertCancelRef.current = null
    dragClockActiveRef.current = false
  }
  const cancelDragRevert = () => {
    stopDragRevertClock()
    if (dragPreviewStateRef.current !== null) setDragPreview(null)
  }
  const captureScrollSnapshot = () => capturePrototypeScroll(scroll.current, zoom, scrollSnapshotRef, scrollDesignSnapshotRef)
  const pointer = useRef<{ gesture: PrototypeGesture | null; suppressClick: boolean }>({ gesture: null, suppressClick: false })
  // Timers and delayed overlays resume after awaits. They must reduce the
  // latest published state, not the render that scheduled them.
  const stateRef = useRef(state)
  stateRef.current = state
  const settledRef = useRef(settled)
  settledRef.current = settled
  const publish = (reduce: (current: typeof state) => typeof state) => {
    try {
      const currentState = stateRef.current
      const next = reduce(currentState)
      if (next === currentState) return
      captureScrollSnapshot()
      cancelDragRevert()
      // Remember the rendered anchor when the opening link belongs to
      // an overlay which the same interaction removes.
      if (sketch) for (const position of next.overlayPositions ?? []) {
        if (position?.sketchSource && !position.sketchAnchor)
          position.sketchAnchor = overlayAnchor(position.sketchSource)
      }
      setState(next)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }
  useEffect(() => () => {
    dragRevertCancelRef.current?.()
    dragRevertCancelRef.current = null
    dragClockActiveRef.current = false
    dragPreviewStateRef.current = null
  }, [])
  const firedMediaHitsRef = useRef<Map<string, Set<number>>>(new Map())
  const lastMediaTimeRef = useRef<Map<string, number>>(new Map())

  const findScrubbableDragInteractions = (id: string): Interaction[] => {
    const list = effectivePrototypeInteractions(settledRef.current, id)
    return list.filter(
      (item) =>
        item.trigger === 'drag' &&
        item.actions.some((a) => ['navigate', 'swap-with', 'back', 'change-to'].includes(a.kind)),
    )
  }

  const finishDragScrub = (commit: boolean) => {
    const scrub = dragScrubRef.current
    if (!scrub) return
    stopDragRevertClock()
    dragScrubRef.current = null
    setDragScrubActive(false)
    dragScrubbingRef.current = false
    if (!scrub.started) return
    releasePrototypeDragScrub({
      scrub, commit,
      previewState: dragPreviewStateRef.current,
      committedState: stateRef.current,
      settledDoc: settledRef.current,
      sourceDoc: snapshot.current,
      animationInput: readAnimationInput(),
      canAnimate: !reducedMotionRequested() && typeof requestAnimationFrame === 'function',
      captureScroll: () => ({ ...captureScrollSnapshot() }),
      scrollElement: scroll.current,
      setScrollOffset: (offset) => { scrollSnapshotRef.current = offset; setScrollPosition(offset) },
      setDragPreview,
      commitState: (next, departing) => {
        if (sketch) for (const position of next.overlayPositions ?? []) {
          if (position?.sketchSource && !position.sketchAnchor) position.sketchAnchor = overlayAnchor(position.sketchSource)
        }
        scrollSnapshotRef.current = departing
        stateRef.current = next
        setState(next)
        setError('')
      },
      restoreState: (next) => { stateRef.current = next; setState(next) },
      lockTransition: () => { dragClockActiveRef.current = true; dragClockReleasePendingRef.current = true },
      setClockActive: (active) => { dragClockActiveRef.current = active },
      setCancel: (cancel) => { dragRevertCancelRef.current = cancel },
      isCurrentCancel: (cancel) => dragRevertCancelRef.current === cancel,
      setProgress, setError,
    })
  }

  const { cancelPointerDelay, schedulePointerDelay } = usePrototypePointerDelays(source, settled, current, state.navigation?.serial,
    restartEpoch, !!dragPreviewState, (id, trigger, ms) => dispatch(id, trigger, undefined, ms))
  const runPointer = (event: PrototypePointerEvent, target?: HTMLElement) => {
    const boundary = event.type === 'enter' || event.type === 'leave'
    const element = boundary ? target ?? activeHoveredRef.current.get(event.id)?.element : undefined
    if (event.type === 'leave') activeHoveredRef.current.delete(event.id)
    if (boundary || event.type === 'cancel') cancelPointerDelay(event.id)
    if (event.type === 'down') {
      const dragInteractions = findScrubbableDragInteractions(event.id)
      if (dragInteractions.length) {
        const sourceState = stateRef.current
        const candidates: DragBranchCandidate[] = []
        for (const dragInteraction of dragInteractions) {
          try {
            const targetState = prototypeEvent(settledRef.current, sourceState, event.id, 'drag', dragInteraction, readAnimationInput())
            if (targetState === sourceState) continue
            const firstTransitionAction = dragInteraction.actions.find((a) =>
              ['navigate', 'swap-with', 'back', 'change-to'].includes(a.kind),
            )
            const dragStyle = firstTransitionAction?.transitionStyle ?? targetState.transitionStyle
            const layerDelta = dragStyle ? undefined : resolveSmartAnimateDragDelta(settledRef.current, targetState, event.id)
            const { axis, sign } = resolveDragScrubAxis(dragStyle, layerDelta)
            const distance = resolveDragScrubDistance(axis, layerDelta, zoom, width, height)
            candidates.push({ targetState, axis, sign, distance })
          } catch (branchError) {
            void branchError
          }
        }
        const first = candidates[0]
        dragScrubRef.current = first ? {
          hotspotId: event.id,
          sourceState,
          targetState: first.targetState,
          candidates,
          startX: event.x,
          startY: event.y,
          lastX: event.x,
          lastY: event.y,
          lastTime: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          axis: first.axis,
          sign: first.sign,
          distance: first.distance,
          progress: 0,
          velocity: 0,
          started: false,
          departingScroll: { ...captureScrollSnapshot() },
        } : null
      }
    } else if (event.type === 'move' && dragScrubRef.current && dragScrubRef.current.hotspotId === event.id) {
      const scrub = dragScrubRef.current
      const dx = event.x - scrub.startX
      const dy = event.y - scrub.startY
      if (!scrub.started && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        const chosen = selectDragBranchCandidate(scrub.candidates ?? [], dx, dy)
        if (!chosen) return
        scrub.targetState = chosen.targetState
        scrub.axis = chosen.axis
        scrub.sign = chosen.sign
        scrub.distance = chosen.distance
        scrub.started = true
        dragScrubbingRef.current = true
        setDragScrubActive(true)
        pointer.current = { gesture: pointer.current.gesture ? { ...pointer.current.gesture, dragged: true } : null, suppressClick: true }
        if (!scrub.departingScroll) scrub.departingScroll = { ...captureScrollSnapshot() }
        setDragPreview(scrub.targetState)
        setError('')
      }
      if (scrub.started) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const dt = Math.max(1, now - scrub.lastTime)
        const stepDx = event.x - scrub.lastX
        const stepDy = event.y - scrub.lastY
        const axisStep = scrub.axis === 'x' ? stepDx * scrub.sign : scrub.axis === 'y' ? stepDy * scrub.sign : Math.hypot(stepDx, stepDy)
        scrub.velocity = axisStep / dt
        scrub.lastX = event.x
        scrub.lastY = event.y
        scrub.lastTime = now
        scrub.progress = computeDragScrubProgress(dx, dy, scrub.distance, scrub.axis, scrub.sign)
        setProgress(scrub.progress)
        return
      }
    } else if ((event.type === 'up' || event.type === 'cancel') && dragScrubRef.current && dragScrubRef.current.hotspotId === event.id) {
      const scrub = dragScrubRef.current
      if (scrub.started) {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const effectiveVelocity = now - scrub.lastTime > 80 ? 0 : scrub.velocity
        const commit = event.type === 'up' && shouldCommitDragScrub(scrub.progress, effectiveVelocity)
        finishDragScrub(commit)
        pointer.current = { gesture: null, suppressClick: true }
        suppressClickIdRef.current = event.id
        return
      }
      dragScrubRef.current = null
    }
    const pressedRecord = event.type === 'up' ? activePressedRef.current.get(event.id) : undefined
    const draggedBeforeUp = !!pointer.current.gesture?.dragged
    const next = applyPrototypePointer(pointer.current.gesture, pointer.current.suppressClick, event)
    pointer.current = { gesture: next.gesture, suppressClick: next.suppressClick }
    if (!next.cues.length) return
    const synthesizeClick = event.type === 'up' && !!pressedRecord && !draggedBeforeUp &&
      !pressedRecord.element.isConnected && !pressedRecord.suppressClick && pressedRecord.clickInteractions.length > 0
    publish(current => {
      const animInput = readAnimationInput()
      for (const cue of next.cues) {
        if (cue.phase === 'end') {
          current = endPrototypeMaintainedTrigger(settledRef.current, current, cue.id, cue.trigger as 'while-hovering' | 'while-pressing', animInput)
        } else {
          const input = isPointerDelayTrigger(cue.trigger) ? { ...animInput, pointerDelayMs: 0 } : animInput
          current = prototypeEvent(settledRef.current, current, cue.id, cue.trigger, undefined, input)
        }
      }
      if (element) schedulePointerDelay(event.id, event.type === 'enter' ? 'hover' : 'leave', element)
      if (synthesizeClick && pressedRecord) {
        // A variant switch during the press remounts the hotspot, so the
        // browser never dispatches click on the removed element. Replay the
        // captured click interaction against the live owning instance.
        const execId = prototypeOwnerNodeId(settledRef.current, pressedRecord.ownerKey) ?? event.id
        for (const clickInteraction of pressedRecord.clickInteractions) {
          current = prototypeEvent(settledRef.current, current, execId, 'click', clickInteraction, animInput)
        }
        suppressSyntheticClickRef.current = { id: event.id, ownerKey: pressedRecord.ownerKey }
        setTimeout(() => {
          if (suppressSyntheticClickRef.current?.id === event.id) suppressSyntheticClickRef.current = null
        }, 0)
      }
      return current
    })
  }
  const runPointerRef = useRef(runPointer)
  runPointerRef.current = runPointer
  const parentsRef = useRef(parents)
  parentsRef.current = parents
  // Global pointerup/pointercancel safety net: if the user drags outside a
  // hotspot or a variant switch remounts the button before release, finish
  // `while-pressing` (and outside `while-hovering`) so Hover never deadlocks.
  useEffect(() => {
    const releaseDetachedHover = (event: globalThis.PointerEvent) => {
      const targetOwner = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-prototype-owner]')?.dataset.prototypeOwner
      const targetKey = targetOwner ? prototypeNodeOwnerKey(settledRef.current, targetOwner) : undefined
      for (const [hoveredId, record] of [...activeHoveredRef.current.entries()]) {
        if (record.element.isConnected && !(record.element as HTMLButtonElement).disabled) continue
        const hasBox = record.rect.width > 0 && record.rect.height > 0
        const insideRect = hasBox && event.clientX >= record.rect.left && event.clientX <= record.rect.right &&
          event.clientY >= record.rect.top && event.clientY <= record.rect.bottom
        const sameOwner = !!targetOwner && (targetOwner === hoveredId || isDesignDescendant(parentsRef.current, targetOwner, hoveredId) ||
          (!!targetKey && targetKey === record.ownerKey))
        if (hasBox ? insideRect : sameOwner) continue
        runPointerRef.current({ type: 'leave', id: hoveredId })
      }
    }
    const trackDragMove = (event: globalThis.PointerEvent) => {
      releaseDetachedHover(event)
      const scrub = dragScrubRef.current
      if (!scrub || !scrub.started) return
      runPointerRef.current({ type: 'move', id: scrub.hotspotId, x: event.clientX, y: event.clientY })
    }
    const releaseStrayPress = (event: globalThis.PointerEvent) => {
      releaseDetachedHover(event)
      const cancelled = event.type === 'pointercancel'
      if (dragScrubRef.current) {
        const scrubId = dragScrubRef.current.hotspotId
        runPointerRef.current({ type: cancelled ? 'cancel' : 'up', id: scrubId })
        activePressedRef.current.delete(scrubId)
      }
      if (activePressedRef.current.size === 0) return
      const pending = [...activePressedRef.current.entries()]
      const targetOwner = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-prototype-owner]')?.dataset.prototypeOwner
      const targetKey = targetOwner ? prototypeNodeOwnerKey(settledRef.current, targetOwner) : undefined
      for (const [pressedId, record] of pending) {
        const pressedIdPresent = !!settledRef.current.nodes[pressedId]
        const sameOwner = !!targetOwner && (targetOwner === pressedId ||
          isDesignDescendant(parentsRef.current, targetOwner, pressedId) ||
          (!!targetKey && !!record.ownerKey && targetKey === record.ownerKey))
        const stillInsideByDom = !!targetOwner && (targetOwner === pressedId || sameOwner)
        const rect = record.element.isConnected ? elementRect(record.element) : record.rect
        const hasBox = rect.width > 0 && rect.height > 0
        const insideRect = hasBox && event.clientX >= rect.left && event.clientX <= rect.right &&
          event.clientY >= rect.top && event.clientY <= rect.bottom
        const outside = hasBox ? !insideRect : !stillInsideByDom
        if (cancelled) record.suppressClick = true
        else if (hasBox && !insideRect) record.suppressClick = true
        else if (!hasBox && targetOwner && targetOwner !== pressedId && !sameOwner && !pressedIdPresent) record.suppressClick = true
        runPointerRef.current({ type: cancelled ? 'cancel' : 'up', id: pressedId })
        activePressedRef.current.delete(pressedId)
        if (outside && (activeHoveredRef.current.has(pressedId) || !!stateRef.current.maintainedInteractions?.[pressedId]?.some(m => m.trigger === 'while-hovering'))) {
          runPointerRef.current({ type: 'leave', id: pressedId })
        }
      }
    }
    window.addEventListener('pointermove', trackDragMove)
    window.addEventListener('pointerup', releaseStrayPress)
    window.addEventListener('pointercancel', releaseStrayPress)
    return () => {
      window.removeEventListener('pointermove', trackDragMove)
      window.removeEventListener('pointerup', releaseStrayPress)
      window.removeEventListener('pointercancel', releaseStrayPress)
    }
  }, [])
  const syncVideoRuntime = (nodeId: string, update: { currentTime: number; playing?: boolean; muted?: boolean; ended?: boolean }) => {
    const nextTime = Number.isFinite(update.currentTime) ? Math.max(0, update.currentTime) : 0
    const prevTime = lastMediaTimeRef.current.get(nodeId) ?? 0
    lastMediaTimeRef.current.set(nodeId, nextTime)
    let fired = firedMediaHitsRef.current.get(nodeId)
    if (!fired) {
      fired = new Set<number>()
      firedMediaHitsRef.current.set(nodeId, fired)
    }
    const interactions = effectivePrototypeInteractions(settledRef.current, nodeId)
    const hitMatches: Interaction[] = []
    interactions.forEach((item, idx) => {
      if (item.trigger !== 'on-media-hit') return
      const hitSec = (item.mediaHitTimeMs ?? item.delayMs ?? 0) / 1000
      if (nextTime < hitSec && prevTime >= hitSec) {
        fired!.delete(idx)
      }
      if (nextTime >= hitSec && !fired!.has(idx)) {
        fired!.add(idx)
        hitMatches.push(item)
      }
    })
    setState(currentState => {
      const prev = currentState.mediaRuntime?.[nodeId] ?? defaultPrototypeMediaRuntime(settledRef.current.nodes[nodeId] ?? snapshot.current.nodes[nodeId])
      const nextPlaying = update.playing !== undefined ? update.playing : prev.playing
      const nextMuted = update.muted !== undefined ? update.muted : prev.muted
      if (Math.abs(prev.currentTime - nextTime) < 1e-4 && prev.playing === nextPlaying && prev.muted === nextMuted) return currentState
      const nextMediaRuntime = {
        ...(currentState.mediaRuntime ?? {}),
        [nodeId]: { ...prev, currentTime: nextTime, playing: nextPlaying, muted: nextMuted },
      }
      const nextState = { ...currentState, mediaRuntime: nextMediaRuntime }
      stateRef.current = nextState
      return nextState
    })
    if (hitMatches.length) {
      publish(current => {
        const animInput = readAnimationInput()
        for (const match of hitMatches) {
          current = prototypeEvent(settledRef.current, current, nodeId, 'on-media-hit', match, animInput)
        }
        return current
      })
    }
    if (update.ended) {
      const endMatches = interactions.filter((item) => item.trigger === 'on-media-end')
      if (endMatches.length) {
        publish(current => {
          const animInput = readAnimationInput()
          for (const match of endMatches) {
            current = prototypeEvent(settledRef.current, current, nodeId, 'on-media-end', match, animInput)
          }
          return current
        })
      }
    }
  }
  const playKey = (key: string) => {
    const canonical = normalizePrototypeKey(key)
    if (!canonical) return false
    const activeScope = collectActiveKeyScope(doc, visibleOverlays, descendants)
    const matches: Array<{ id: string; interaction: Interaction }> = []
    for (const id of activeScope)
      for (const interaction of effectivePrototypeInteractions(settled, id))
        if (interaction.trigger === 'key' && normalizePrototypeKey(interaction.key) === canonical)
          matches.push({ id, interaction })
    if (!matches.length) return false
    publish(current => {
      const animInput = readAnimationInput()
      for (const match of matches) current = prototypeEvent(settled, current, match.id, 'key', match.interaction, animInput)
      return current
    })
    return true
  }
  const playKeyRef = useRef(playKey)
  playKeyRef.current = playKey
  const watchesGamepad = useMemo(() => hasGamepadKeyInteraction(settled), [settled])
  useEffect(() => {
    if (!watchesGamepad || typeof navigator.getGamepads !== 'function') return
    let previous = new Set<string>()
    let frame = 0
    const tick = () => {
      const down = new Set<string>()
      for (const pad of navigator.getGamepads()) {
        pad?.buttons.forEach((button, index) => {
          if (button.pressed && index <= 16) down.add(`Gamepad:${index}`)
        })
      }
      for (const key of down) if (!previous.has(key)) playKeyRef.current(key)
      previous = down
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [watchesGamepad])
  const dedicatedTouch = (event: PointerEvent<HTMLButtonElement>, id: string) =>
    event.pointerType === 'touch' && hasTouchTrigger(effectivePrototypeInteractions(settledRef.current, id))
  const hotspotEvents = (id: string) => ({
    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.currentTarget.disabled || dedicatedTouch(event, id)) return
      activeHoveredRef.current.set(id, {
        element: event.currentTarget,
        rect: elementRect(event.currentTarget),
        ownerKey: prototypeNodeOwnerKey(settledRef.current, id),
      })
      runPointer({ type: 'enter', id })
    },
    onPointerLeave: (event: PointerEvent<HTMLButtonElement>) => {
      if (dedicatedTouch(event, id)) return
      const relatedOwner = (event.relatedTarget as HTMLElement | null)?.closest?.<HTMLElement>('[data-prototype-owner]')?.dataset.prototypeOwner
      // Moving into a child hotspot inside this same component/container must not
      // prematurely end the ancestor's hover hold.
      if (relatedOwner && relatedOwner !== id && isDesignDescendant(parentsRef.current, relatedOwner, id)) return
      // Entering the hover overlay opened by this source keeps the hold alive.
      const relatedOverlay = (event.relatedTarget as HTMLElement | null)?.closest?.<HTMLElement>('[data-prototype-overlay]')?.dataset.prototypeOverlay
      if (relatedOverlay) {
        const active = stateRef.current
        if (active.overlays.some((target, index) => target === relatedOverlay &&
            (active.overlayPositions?.[index]?.sketchSource === id || active.overlayPositions?.[index]?.triggerId === id))) return
      }
      runPointer({ type: 'leave', id }, event.currentTarget)
      for (const hoveredId of activeHoveredRef.current.keys()) {
        if (hoveredId === relatedOwner) continue
        if (relatedOwner && isDesignDescendant(parentsRef.current, relatedOwner, hoveredId)) continue
        if (isDesignDescendant(parentsRef.current, id, hoveredId)) {
          runPointer({ type: 'leave', id: hoveredId })
        }
      }
    },
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.currentTarget.disabled) return
      suppressSyntheticClickRef.current = null
      suppressClickIdRef.current = undefined
      cancelDragRevert()
      const interactions = effectivePrototypeInteractions(settledRef.current, id)
      activePressedRef.current.set(id, {
        element: event.currentTarget,
        rect: elementRect(event.currentTarget),
        clickInteractions: interactions.filter(interaction => interaction.trigger === 'click'),
        ownerKey: prototypeNodeOwnerKey(settledRef.current, id),
      })
      event.currentTarget.setPointerCapture?.(event.pointerId)
      const touch = event.pointerType === 'touch' && hasTouchTrigger(interactions)
      runPointer({ type: 'down', id, x: event.clientX, y: event.clientY, touch })
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      if (dragScrubRef.current?.started && dragScrubRef.current.hotspotId === id) return
      runPointer({ type: 'move', id, x: event.clientX, y: event.clientY })
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      // A touch-down navigation can put a different hotspot under the finger.
      if (event.pointerType === 'touch' && !activePressedRef.current.has(id)) return
      runPointer({ type: 'up', id })
      activePressedRef.current.delete(id)
      const rect = event.currentTarget.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0 &&
          (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) {
        if (activeHoveredRef.current.has(id) || !!stateRef.current.maintainedInteractions?.[id]?.some(m => m.trigger === 'while-hovering')) {
          runPointer({ type: 'leave', id })
        }
      }
    },
    onPointerCancel: () => {
      const record = activePressedRef.current.get(id)
      if (record) record.suppressClick = true
      activePressedRef.current.delete(id)
      runPointer({ type: 'cancel', id })
    },
    onClick: () => {
      if (pointer.current.suppressClick && suppressClickIdRef.current && suppressClickIdRef.current !== id) {
        pointer.current.suppressClick = false
        suppressClickIdRef.current = undefined
      }
      const suppressed = suppressSyntheticClickRef.current
      if (suppressed && (suppressed.id === id ||
          (!!suppressed.ownerKey && prototypeNodeOwnerKey(settledRef.current, id) === suppressed.ownerKey))) {
        suppressSyntheticClickRef.current = null
        return
      }
      runPointer({ type: 'click', id })
    },
  })
  const dispatch = (id: string, trigger: Interaction['trigger'], only?: Interaction, pointerDelayMs?: number) => {
    try {
      captureScrollSnapshot()
      const previous = stateRef.current
      const next = prototypeEvent(settledRef.current, previous, id, trigger, only, { ...readAnimationInput(), pointerDelayMs })
      if (next !== previous && sketch) for (const position of next.overlayPositions ?? [])
        if (position?.sketchSource && !position.sketchAnchor) position.sketchAnchor = overlayAnchor(position.sketchSource)
      if (next !== previous) cancelDragRevert()
      stateRef.current = next
      setState(next)
      setError('')
    } catch (e) {
      setError(String(e))
    }
  }
  const dispatchRef = useRef(dispatch)
  dispatchRef.current = dispatch
  useLayoutEffect(() => {
    if (dragPreviewState) return
    const previous = prevNavStateRef.current
    if (state.navigation?.serial === previous.navigation?.serial && state.current === previous.current) {
      prevNavStateRef.current = state
      return
    }
    prevNavStateRef.current = state
    if (!state.navigation) return
    previousScrollRef.current = scalePrototypeScroll(scrollDesignSnapshotRef.current, zoom)
    // History offsets are authored design coordinates, so restoring after a
    // zoom change or on a differently sized frame does not drift.
    const result = applyScrollHistoryTransition(scrollHistoryRef.current, previous, state, scrollDesignSnapshotRef.current)
    scrollHistoryRef.current = result.stack
    const point = result.scroll
    const element = scroll.current
    if (!element) {
      scrollSnapshotRef.current = { left: point.left * zoom, top: point.top * zoom }
      scrollDesignSnapshotRef.current = { ...point }
      return
    }
    element.scrollTo({ left: scrollX ? point.left * zoom : 0, top: scrollY || overflow === undefined ? point.top * zoom : 0, behavior: 'instant' })
    const applied = { left: element.scrollLeft, top: element.scrollTop }
    scrollSnapshotRef.current = applied
    scrollDesignSnapshotRef.current = dividePrototypeScroll(applied, zoom)
    setScrollPosition(applied)
  }, [state.navigation?.serial, overflow, scrollX, scrollY, dragPreviewState])
  const afterDelayTimersRef = useRef<Map<string, number>>(new Map())
  const afterDelayFiredRef = useRef<Set<string>>(new Set())
  const afterDelayEpochRef = useRef('')
  const variantSignature = useMemo(() => Object.entries(viewState.instanceStates ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('|'), [viewState.instanceStates])
  useEffect(() => {
    const map = afterDelayTimersRef.current, fired = afterDelayFiredRef.current
    if (dragPreviewState) { map.forEach(clearTimeout); map.clear(); return }
    const epoch = `${current}:${state.navigation?.serial ?? 0}:${restartEpoch}`
    if (afterDelayEpochRef.current !== epoch) { map.forEach(clearTimeout); map.clear(); fired.clear(); afterDelayEpochRef.current = epoch }
    if (blocked) { map.forEach(clearTimeout); map.clear(); return }
    const activeKeys = new Set<string>()
    for (const id of descendants) {
      const node = doc.nodes[id]
      const ownerComp = node?.instance?.componentId ?? (node?.instanceOrigin ? doc.nodes[node.instanceOrigin.owner]?.instance?.componentId ?? '' : '')
      effectivePrototypeInteractions(doc, id).forEach((e, idx) => {
        if (e.trigger !== 'after-delay') return
        const key = `${id}:${ownerComp}:${idx}:${e.delayMs || 0}`
        activeKeys.add(key)
        if (!map.has(key) && !fired.has(key)) map.set(key, window.setTimeout(() => { map.delete(key); fired.add(key); dispatchRef.current(id, e.trigger, e) }, e.delayMs || 0))
      })
    }
    for (const [key, timer] of [...map.entries()]) if (!activeKeys.has(key)) { clearTimeout(timer); map.delete(key) }
    for (const key of [...fired]) if (!activeKeys.has(key)) fired.delete(key)
  }, [current, state.navigation?.serial, restartEpoch, variantSignature, descendants, doc, blocked, dragPreviewState])
  useEffect(() => () => { afterDelayTimersRef.current.forEach(clearTimeout); afterDelayTimersRef.current.clear(); afterDelayFiredRef.current.clear(); afterDelayEpochRef.current = '' }, [])
  useEffect(() => {
    if (!state.scrollTarget || !descendants.has(state.scrollTarget)) return
    const target = entries.find((e) => e.id === state.scrollTarget)
    const element = scroll.current
    if (!target) return
    const cancels: Array<() => void> = []
    const { moves: nestedTargets, shiftX, shiftY } = planNestedScrollTo(sampled.document, page.id, nested.ranges, state.scrollTarget, state.scrollOffset, state.scrollAlign)
    if (nestedTargets.size > 0) {
      if (!state.transitionMs || reducedMotionRequested()) {
        setNestedOffsets(prev => {
          const next = { ...prev }
          for (const [ancId, move] of nestedTargets) next[ancId] = move.to
          return next
        })
      } else {
        const stopClock = startTransitionClock(state.transitionMs, t => {
          const eased = prototypeEase(state.transitionEasing, t, state.transitionSpringParams, state.transitionMs)
          setNestedOffsets(prev => {
            const next = { ...prev }
            for (const [ancId, move] of nestedTargets) {
              next[ancId] = {
                x: move.from.x + (move.to.x - move.from.x) * eased,
                y: move.from.y + (move.to.y - move.from.y) * eased,
              }
            }
            return next
          })
        })
        cancels.push(stopClock)
      }
    }
    if (element && (scrollX || scrollY || overflow === undefined)) {
      const point = alignedScrollTarget({
        ...target.bounds, x: target.bounds.x - shiftX - frame.x, y: target.bounds.y - shiftY - frame.y,
      }, {
        width: (element.clientWidth || width) / zoom, height: (element.clientHeight || height) / zoom,
      }, state.scrollOffset, state.scrollAlign)
      const cancelTop = animatePrototypeScroll(element, {
        left: scrollX ? point.x * zoom : 0,
        top: scrollY || overflow === undefined ? point.y * zoom : 0,
      }, state.transitionMs, state.transitionEasing, undefined, state.transitionSpringParams)
      cancels.push(cancelTop)
    }
    if (!cancels.length) return
    const interrupt = () => { for (const stop of cancels) stop() }
    if (element) {
      for (const event of ['wheel', 'touchstart', 'pointerdown']) element.addEventListener(event, interrupt, { passive: true })
    }
    return () => {
      interrupt()
      if (element) {
        for (const event of ['wheel', 'touchstart', 'pointerdown']) element.removeEventListener(event, interrupt)
      }
    }
  }, [state.scrollTarget, state.scrollOffset?.x, state.scrollOffset?.y, state.scrollAlign?.alignX, state.scrollAlign?.alignY, state.current, state.scrollRequest])
  // Hide unrelated roots/siblings while retaining definitions for component resolution.
  const scrolls = scrollX || scrollY || overflow === undefined
  const visibleDoc = useMemo(() => prototypeFrameView(doc, current, scrollX || scrollY).document, [doc, current, scrollX, scrollY])
  // The DOM scrollport clips the root. Reapplying its authored clip in
  // document coordinates would hide hotspots reached by scrolling.
  const hitView = { ...nested, doc: visibleDoc }
  // A pinned layer is drawn on a second, unscrolled surface. Its copy in the
  // scrolling view is hidden so the scroll offset never moves it.
  const fixedViews = useMemo(
    () => scrolls ? prototypeFixedViews(doc, current, scrollX || scrollY, true, sketch, {
      width: Math.max(1, layerWidth / zoom),
      height: Math.max(1, layerHeight / zoom),
    }) : null,
    [doc, current, scrollX, scrollY, scrolls, sketch, layerWidth, layerHeight, zoom],
  )
  const fixedIds = useMemo(() => new Set(fixedViews?.ids ?? []), [fixedViews])
  const fixedEntries = useMemo(() => fixedViews ? scene(fixedViews.fixed, page.id) : null, [fixedViews, page.id])
  const fixedEntryTable = useMemo(() => fixedEntries ? new Map(fixedEntries.map(item => [item.id, item])) : undefined, [fixedEntries])
  const stickyBase = fixedViews?.main ?? visibleDoc
  const stickySplit = useMemo(
    () => (scrollX || scrollY) ? prototypeStickySplit(doc, stickyBase, current) : null,
    [doc, stickyBase, current, scrollX, scrollY],
  )
  const stickyView = useMemo(
    () => stickySplit ? offsetStickyDocument(stickySplit, scrollPosition.left / zoom, scrollPosition.top / zoom, { x: scrollX, y: scrollY }) : null,
    [stickySplit, scrollPosition.left, scrollPosition.top, zoom, scrollX, scrollY],
  )
  const stickyIds = stickySplit?.ids ?? new Set<string>()
  const pageFlows = useMemo(() => sketch ? [] : prototypeFlowsOnPage(source, page.id), [sketch, source, page.id])
  const steppableFrames = useMemo(
    () => orderedSteppablePreviewFrames(source, page.id, current, sketch, sketch ? sketchFrameOrder : 'ltr'),
    [source, page.id, current, sketch, sketchFrameOrder],
  )
  const currentFrameIndex = steppableFrames.findIndex(item => item.id === current)
  const canStepPrev = canStepPrototype(source, viewState, steppableFrames, currentFrameIndex, -1, sketch)
  const canStepNext = canStepPrototype(source, viewState, steppableFrames, currentFrameIndex, 1, sketch)
  const canStepForwardHistory = !!resolvePrototypeForwardHistory(source, viewState)
  const stageColor = customStageColor || (PRESENTATION_BACKDROPS.find(item => item.id === stageBackdrop)?.color ?? '')
  const stageTone: 'dark' | 'light' = stageToneForBackdrop(stageBackdrop, customStageColor)
  // Layout in design units. A trigger may live in the scrolling content, a
  // pinned subtree, or a previously positioned overlay on another page.
  const placed: { layer: typeof visibleOverlays[number]; x: number; y: number }[] = []
  const overlayAnchor = (id: string): Bounds | undefined => {
    for (let i = placed.length - 1; i >= 0; i--) {
      const { layer, x, y } = placed[i]
      const hit = layer.layers.find(item => item.id === id && (item.id === layer.id || item.ancestors.includes(layer.id)))
      if (hit) return { ...hit.bounds, x: x + hit.bounds.x - layer.box.x, y: y + hit.bounds.y - layer.box.y }
    }
    const fixed = fixedIds.has(id)
    const stickyDelta = stickyAnchorOffset(stickySplit, id, scrollPosition, zoom, { x: scrollX, y: scrollY })
    const bounds = descendants.has(id) ? (fixed ? fixedEntryTable?.get(id)?.bounds : entries.find(e => e.id === id)?.bounds) : undefined
    if (bounds) return { ...bounds,
      x: bounds.x - frame.x + (stickyDelta ? stickyDelta.x : fixed ? 0 : -scrollPosition.left / zoom),
      y: bounds.y - frame.y + (stickyDelta ? stickyDelta.y : fixed ? 0 : -scrollPosition.top / zoom) }
  }
  if (sketch) for (const layer of visibleOverlays) {
    const position = viewState.overlayPositions?.[layer.index]
    if (!position?.sketchSource) { placed.push({ layer, ...layoutFigmaOverlayOffset(position, layer.box, { width, height }, scrollPosition, zoom, fixedIds, overlayAnchor) }); continue }
    const anchor = overlayAnchor(position.sketchSource) ?? position.sketchAnchor
    const align = overlayAlignment(effectiveSketchOverlay(doc, doc.nodes[layer.id], position.sketchSource)?.settings)
    placed.push({ layer, ...layoutSketchOverlay(align, { width: width / zoom, height: height / zoom }, layer.box, anchor) })
  } else for (const layer of visibleOverlays) {
    placed.push({ layer, ...layoutFigmaOverlayOffset(viewState.overlayPositions?.[layer.index], layer.box, { width, height }, scrollPosition, zoom, fixedIds, overlayAnchor) })
  }
  const renderedOverlays = visibleOverlays.map((layer, visibleIndex) => {
    const { id, index, pageId, box } = layer
    const position = viewState.overlayPositions?.[index]
    const overlay = sketch ? effectiveSketchOverlay(doc, doc.nodes[id], position?.sketchSource) : sketchOverlay(doc, doc.nodes[id])
    const origin = position?.origin || 'center', padding = (position?.padding || 0) * zoom
    const tint = sketchBackdrop(sketch ? overlay?.backdrop : undefined, doc, id)
    const authoredOverlayBackdrop = readAuthoredOverlayBackdropConfig(doc, doc.nodes[id])
    const closeOutside = sketch && overlay ? overlay.interaction === 1 : position?.closeOnOutsideClick !== undefined ? position.closeOnOutsideClick === true : (authoredOverlayBackdrop?.closeOnOutsideClick ?? true)
    const anchored = placed.find(p => p.layer.index === index)
    const frameOffsetX = deviceFrameCrop ? deviceFrameLeft : 0
    const frameOffsetY = deviceFrameCrop ? deviceFrameTop : 0
    const left = anchored
      ? (origin === 'manual' ? frameOffsetX : 0) + anchored.x * zoom
      : origin.endsWith('left') ? padding : origin.endsWith('right')
        ? width - box.width * zoom - padding : (width - box.width * zoom) / 2
    const top = anchored
      ? (origin === 'manual' ? frameOffsetY : 0) + anchored.y * zoom
      : origin.startsWith('top') ? padding : origin.startsWith('bottom')
        ? height - box.height * zoom - padding : (height - box.height * zoom) / 2
    const backdropCss = tint.enabled ? formatSketchBackdropCss(tint.color, tint.opacity)
      : position?.background === false ? 'transparent'
      : (position?.backgroundColor !== undefined || position?.backgroundOpacity !== undefined)
        ? overlayBackdropPaint(position)
        : authoredOverlayBackdrop
          ? formatOverlayBackdropCss(authoredOverlayBackdrop.color, authoredOverlayBackdrop.opacity)
          : overlayBackdropPaint(position)
    const backdropFilter = tint.blur ? `blur(${tint.radius * zoom}px) saturate(${tint.saturation})` : undefined
    const snapshotEntry: ActiveOverlayRenderSnapshot = {
      id, index, pageId, box, left, top, zIndex: index + 4, backdrop: backdropCss, backdropFilter,
      transparent: shouldUseTransparentOverlay(doc, doc.nodes[id], sketch), sketch, motion: position?.motion, document: doc,
    }
    return { layer, visibleIndex, position, overlay, closeOutside, left, top, backdropCss, backdropFilter, snapshotEntry }
  })
  const { exitingOverlays, removeExitingOverlay, clearExitingOverlays } = useExitingOverlays({
    currentFrame: current,
    activeOverlays: renderedOverlays.map(item => item.snapshotEntry),
    closeInstant: viewState.transitionStyle === 'none' && viewState.transitionMs === 0,
  })
  const renderedDoc = stickySplit?.main ?? fixedViews?.main ?? visibleDoc
  const animatedRenderedDoc = useMemo(
    () => applyConcurrentAnimations(renderedDoc, page.id, animationSamples, primaryAnimationSample?.clipId),
    [renderedDoc, page.id, animationSamples, primaryAnimationSample?.clipId],
  )
  // Keep the last complete preview picture mounted over the next screen until
  // its own surface presents a frame. Instant hotspot navigation used to
  // unmount the painted canvas immediately, exposing the blank page backdrop.
  const transitionLayerVisible = animateBaseScreen && !smartTransitionActive && !!previous?.entry && progress < 1 &&
    (lightweight || directionalTransition || viewState.transitionStyle === 'dissolve')
  const activeVisualLayer = useMemo<PrototypeVisualLayer>(() => ({
    key: current,
    document: animatedRenderedDoc,
    pageId: page.id,
    width: contentRenderWidth,
    height: contentRenderHeight,
    x: -frame.x * zoom - scrollPosition.left,
    y: -frame.y * zoom - scrollPosition.top,
    zoom,
    animation: primaryAnimationSample,
    left: (deviceFrameCrop ? deviceFrameLeft : 0) + scrollPosition.left,
    top: (deviceFrameCrop ? deviceFrameTop : 0) + scrollPosition.top,
    transform: slideOffset,
    transformOrigin: `${contentWidth / 2 - scrollPosition.left}px ${contentHeight / 2 - scrollPosition.top}px`,
    opacity: screenTransitionOpacity,
    radii: frameRadiiCss || undefined,
  }), [current, animatedRenderedDoc, page.id, contentRenderWidth, contentRenderHeight, frame.x, frame.y, zoom,
    scrollPosition.left, scrollPosition.top, primaryAnimationSample, deviceFrameCrop, deviceFrameLeft, deviceFrameTop,
    slideOffset, contentWidth, contentHeight, screenTransitionOpacity, frameRadiiCss])
  const { activeSurfaceId, retainedSurfaceId, retainedVisualLayer, onActiveLayerPresented } = usePrototypeFrameLayers(activeVisualLayer)
  useEffect(() => () => {
    if (videoAsset) URL.revokeObjectURL(videoAsset.url)
  }, [videoAsset])
  // exportTransition resumes after its awaits. The effect above only revokes URLs that
  // reached state, so a player that unmounted meanwhile must not create one.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  async function exportTransition(format: 'mp4' | 'webm') {
    const bridge = desktopBridge()?.videoEncode
    if (!bridge || !transition || !state.transitionMs) {
      setError('需要一次智能动画过渡。滑动仍是界面位移，不进入 FFmpeg。')
      return
    }
    const client = new KernelClient()
    setExporting(true)
    try {
      const times = motionPreviewTimes(state.transitionMs)
      // When exporting a `change-to` interactive component transition, bake the
      // live screen with the switched variant instead of the raw master component.
      const changeToExport = state.changeToTransition && beforeChangeDoc
        ? buildChangeToBakeDocument(settled, beforeChangeDoc, state.changeToTransition.root)
        : undefined
      const exportDoc = changeToExport ? changeToExport.document : settled
      const exportFrom = changeToExport ? changeToExport.fromRootId : transition.from
      const exportTo = changeToExport ? state.changeToTransition!.root : transition.to
      const destination = prototypeFrameView(exportDoc, exportTo)
      const box = scene(destination.document, destination.pageId).find(entry => entry.id === exportTo)?.bounds
        || { x: 0, y: 0, width: exportDoc.nodes[exportTo]?.width || 1, height: exportDoc.nodes[exportTo]?.height || 1 }
      const fitted = Math.min(960 / Math.max(1, box.width), 540 / Math.max(1, box.height), 1)
      const width = Math.max(2, Math.ceil(box.width * fitted))
      const height = Math.max(2, Math.ceil(box.height * fitted))
      const camera = { x: -box.x * fitted, y: -box.y * fitted, zoom: fitted }
      const exportJson = serializeDocumentJson(exportDoc)
      const exportHybridTransition = changeToExport && isDirectionalTransitionStyle(state.transitionStyle)
        ? planBakedTransition(exportJson, exportFrom, exportTo) ?? transition
        : transition
      const frames: Uint8Array[] = []
      for (const timeMs of times) {
        const progress = Math.min(1, timeMs / Math.max(1, state.transitionMs))
        const eased = prototypeEase(state.transitionEasing, progress, state.transitionSpringParams, state.transitionMs)
        const rawSampled = parseDocumentJson(animation_plan_sample_json(exportJson, exportFrom, exportTo, eased)) as DesignDocument
        const sampled = applyHybridDirectionalTransition(rawSampled, exportDoc, exportHybridTransition, state.transitionStyle, eased)
        const view = prototypeFrameView(sampled, exportTo)
        const rendered = await client.render(view.document, {
          pageId: view.pageId,
          width,
          height,
          view: camera,
          grid: false,
          transparent: false,
          rasterProfile: source.rasterProfile || 'analytic',
        }, true)
        if (!mounted.current) return
        frames.push(rendered.bytes)
      }
      const encoded = await encodeDesktopFrames(bridge, { format, fps: MOTION_PREVIEW_FPS, frames })
      if (!mounted.current) return
      setVideoAsset({
        url: URL.createObjectURL(new Blob([encoded.bytes], { type: encoded.mime })),
        name: `prototype-transition.${format}`,
      })
      setError('')
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : String(exportError))
    } finally {
      client.dispose()
      setExporting(false)
    }
  }
  const restartFrom = (id = flowStart, keepFlow = false) => {
    const liveDoc = snapshot.current
    const fallbackId = id && liveDoc.nodes[id] ? id
      : pageFlows.find(flow => liveDoc.nodes[flow.startNode])?.startNode ??
        orderedPageFrames(liveDoc, startPage ?? liveDoc.pages[0]?.id ?? '', sketch, sketch ? sketchFrameOrder : 'ltr')[0]?.id
    if (!fallbackId || !liveDoc.nodes[fallbackId]) {
      onClose()
      return
    }
    if (!keepFlow && (sketch || pageFlows.some(flow => flow.startNode === fallbackId))) setFlowStart(fallbackId)
    const next = presentation ? presentationFrame(liveDoc, startPage, fallbackId) ?? fallbackId : fallbackId
    clearPrototypeModeHandoff()
    clearExitingOverlays()
    cancelDragRevert()
    dragScrubRef.current = null
    dragScrubbingRef.current = false
    setDragScrubActive(false)
    setProgress(1)
    firedMediaHitsRef.current.clear()
    lastMediaTimeRef.current.clear()
    activeHoveredRef.current.clear()
    activePressedRef.current.clear()
    const nextState = initialPrototype(liveDoc, next, startPage, sketch)
    scrollHistoryRef.current = []
    scrollSnapshotRef.current = { left: 0, top: 0 }
    scrollDesignSnapshotRef.current = { left: 0, top: 0 }
    previousScrollRef.current = { left: 0, top: 0 }
    prevNavStateRef.current = nextState
    nestedHistoryRef.current = {}
    previousNestedFrameRef.current = nextState.current
    setNestedOffsets({})
    setVideoAsset(null)
    setState(nextState)
    setRestartEpoch(epoch => epoch + 1)
    setError('')
    scroll.current?.scrollTo(0, 0)
    setScrollPosition({ left: 0, top: 0 })
  }
  const stepFrame = (delta: -1 | 1) => {
    const base = stateRef.current
    const step = resolvePrototypeStep(snapshot.current, base, steppableFrames, currentFrameIndex, delta, sketch)
    if (!step) return false
    // Arrow-key screen stepping is navigation, not a restart: variables,
    // modes and component states must survive the screen change.
    const next = presentation
      ? presentationFrame(snapshot.current, startPage, step.targetId) ?? step.targetId
      : step.targetId
    const fresh = initialPrototype(snapshot.current, next, startPage, sketch)
    cancelDragRevert()
    captureScrollSnapshot()
    setNestedOffsets({})
    setVideoAsset(null)
    setState(stepPrototypeFrameState(snapshot.current, base, fresh, {
      history: step.history,
      forwardHistory: step.forwardHistory,
      historyTransitions: step.historyTransitions,
    }))
    setError('')
    return true
  }
  const stepForwardHistory = () => {
    const base = stateRef.current
    const step = resolvePrototypeForwardHistory(snapshot.current, base)
    if (!step) return false
    const next = presentation
      ? presentationFrame(snapshot.current, startPage, step.targetId) ?? step.targetId
      : step.targetId
    const fresh = initialPrototype(snapshot.current, next, startPage, sketch)
    cancelDragRevert()
    captureScrollSnapshot()
    setNestedOffsets({})
    setVideoAsset(null)
    setState(stepPrototypeFrameState(snapshot.current, base, fresh, {
      history: step.history,
      forwardHistory: step.forwardHistory,
      historyTransitions: step.historyTransitions,
    }))
    setError('')
    return true
  }
  const handleClose = () => { clearPrototypeModeHandoff(); onClose() }
  const handleTogglePresent = () => {
    if (!onTogglePresent) return
    captureScrollSnapshot()
    savePrototypeModeHandoff({
      docId: source.id, pageId: startPage, state: stateRef.current, flowStart,
      nestedOffsets: nestedOffsetsRef.current, nestedHistory: nestedHistoryRef.current,
      scrollDesign: { ...scrollDesignSnapshotRef.current }, scrollHistory: scrollHistoryRef.current,
      stageBackdrop, customStageColor, deviceOverride, figmaShortcutsEnabled,
    })
    onTogglePresent()
  }
  const toggleFullscreen = () => {
    if (!presentMode || typeof document === 'undefined') return
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.()?.catch(error => { recordLocalError('desktop', error) })
      } else {
        void backdrop.current?.requestFullscreen?.()?.catch(error => { recordLocalError('desktop', error) })
      }
    } catch {
      // Fullscreen may be unavailable in headless or embedded environments.
    }
  }
  const handleEscape = () => {
    if (cancelInlineDrag()) return
    // Escape unwinds one layer at a time. The inline Options popover is the
    // innermost layer; it must close before overlays or the preview itself.
    const options = optionsRef.current
    if (options?.open) {
      options.open = false
      options.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true })
      return
    }
    // Any other open disclosure (for example the narrow More toolbar menu)
    // is the next layer before overlays or the preview window itself.
    const disclosure = backdrop.current?.querySelector<HTMLDetailsElement>('details[open]')
    if (disclosure) {
      disclosure.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(nested => { nested.open = false })
      disclosure.open = false
      disclosure.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true })
      return
    }
    if (state.pendingLink) {
      setState(s => ({ ...s, pendingLink: undefined }))
      return
    }
    if (visibleOverlays.length > 0) {
      if (!presentMode) dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'close-overlay' }] })
      return
    }
    if (!exportingRef.current) handleClose()
  }
  const handlePreviewKey = (event: {
    key: string
    code: string
    repeat: boolean
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
    isComposing: boolean
    target: EventTarget | null
    preventDefault: () => void
    stopPropagation: () => void
  }) => {
    if (event.repeat || event.isComposing) return false
    const inEditable = isPrototypeShortcutBlockedTarget(event.target)
    const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    const comboKey = prototypeKeyFromKeyboardEvent(event)
    if (!inEditable && playKey(comboKey ?? event.key)) {
      event.preventDefault(); event.stopPropagation(); return true
    }
    if (inEditable) return false
    if (!sketch && !figmaShortcutsEnabled) return false
    if (presentMode && mod && !event.altKey && !event.shiftKey && event.code === 'Backslash') {
      event.preventDefault(); event.stopPropagation(); setHideToolbar(v => !v); return true
    }
    if (sketch && mod && !event.altKey && !event.shiftKey) {
      if (event.code === 'BracketRight' && stepForwardHistory()) { event.preventDefault(); event.stopPropagation(); return true }
      if (event.code === 'BracketLeft' && (viewState.history.length || viewState.overlays.length)) {
        event.preventDefault(); event.stopPropagation()
        dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })
        return true
      }
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return false
    if (!event.shiftKey && event.code === 'KeyH') {
      event.preventDefault(); event.stopPropagation()
      if (sketch) {
        setHideHints(prev => { const next = !prev; if (native) writePreviewPreference('hide-hints', String(next)); return next })
      } else {
        setShowHotspotHints(prev => !prev)
      }
      return true
    }
    if (sketch) {
      const mode = event.shiftKey && event.code === 'Digit0' ? 'fit'
        : event.shiftKey && event.code === 'Digit1' ? 'width'
        : !event.shiftKey && event.code === 'KeyZ' ? 'actual' : null
      if (mode) { event.preventDefault(); event.stopPropagation(); setDisplayMode(mode); return true }
    } else {
      if (!event.shiftKey && event.code === 'KeyZ') { event.preventDefault(); event.stopPropagation(); setFigmaScaleMode(nextFigmaScaleMode); return true }
      if (event.shiftKey && event.code === 'Digit0') { event.preventDefault(); event.stopPropagation(); setFigmaScaleMode('fit'); return true }
      if (event.shiftKey && event.code === 'Digit1') { event.preventDefault(); event.stopPropagation(); setFigmaScaleMode('actual'); return true }
      if (presentMode && !event.shiftKey && event.code === 'KeyF') { event.preventDefault(); event.stopPropagation(); toggleFullscreen(); return true }
      if (presentMode && visibleOverlays.length === 0) {
        if (!event.shiftKey && event.code === 'KeyN' && stepFrame(1)) { event.preventDefault(); event.stopPropagation(); return true }
        if (!event.shiftKey && event.code === 'KeyP' && stepFrame(-1)) { event.preventDefault(); event.stopPropagation(); return true }
        const targetEl = event.target instanceof Element ? event.target : null
        if ((event.code === 'Space' || event.key === ' ') && !targetEl?.closest('button,a,summary') && stepFrame(event.shiftKey ? -1 : 1)) {
          event.preventDefault(); event.stopPropagation(); return true
        }
      }
    }
    if (!event.shiftKey && event.code === 'KeyR') { event.preventDefault(); event.stopPropagation(); restartFrom(); return true }
    if (!event.shiftKey && visibleOverlays.length === 0 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      if (stepFrame(event.key === 'ArrowLeft' ? -1 : 1)) { event.preventDefault(); event.stopPropagation(); return true }
    }
    return false
  }
  const windowKeyRef = useRef({ handlePreviewKey, handleEscape })
  windowKeyRef.current = { handlePreviewKey, handleEscape }
  useEffect(() => {
    if (!native && !presentMode && !inline && !sketch) return
    // When Hide Toolbar / Hide UI removes header buttons, focus may fall back to document.body.
    // Handle shortcuts from window when focus is outside the player root (never double-firing).
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const inside = event.target instanceof Node && !!backdrop.current?.contains(event.target)
      if (inside) {
        // Native select popups can swallow the bubble for Escape. Close the
        // inline Options layer at capture so the preview stays open.
        const options = optionsRef.current
        if (inline && options?.open && event.key === 'Escape' && !event.isComposing &&
            !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault()
          event.stopPropagation()
          options.open = false
          options.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true })
        }
        return
      }
      // An active inline window drag/resize always owns Escape regardless of
      // where focus sits (e.g. canvas or toolbar).
      if (inline && inlineDragRef.current && event.key === 'Escape' && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) windowKeyRef.current.handleEscape()
        return
      }
      // An inline preview is not modal: clicking the canvas must not make a
      // later Escape close it. Only the disabled-pager fallback (focus on
      // document.body) belongs to the preview.
      if (inline && event.target !== document.body && event.target !== document && event.target !== window) return
      const keyEvent = {
        key: event.key, code: event.code, repeat: event.repeat,
        metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey,
        isComposing: event.isComposing, target: event.target,
        preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation(),
      }
      if (event.key === 'Escape' && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (!inline && windowKeyRef.current.handlePreviewKey(keyEvent)) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) windowKeyRef.current.handleEscape()
        return
      }
      // Only Escape falls back to the inline preview when it lost focus.
      // Frame-stepping and scale shortcuts still require focus inside it.
      if (inline) return
      windowKeyRef.current.handlePreviewKey(keyEvent)
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [inline, native, presentMode, sketch])
  useEffect(() => {
    const dismissOptions = (event: globalThis.PointerEvent) => {
      const details = optionsRef.current
      if (!details?.open) return
      const target = event.target
      if (target instanceof Node && details.contains(target)) return
      // AppSelect portals its listbox outside the details subtree. Keep the
      // popover open while the user interacts with an associated listbox.
      const listbox = target instanceof Element ? target.closest('[role="listbox"]') : null
      if (listbox) {
        const ownsListbox = listbox.id !== '' && [...details.querySelectorAll('[role="combobox"][aria-controls]')]
          .some(trigger => trigger.getAttribute('aria-controls') === listbox.id)
        const dialog = details.closest('[role="dialog"]')
        if (ownsListbox || (dialog && listbox.closest('[role="dialog"]') === dialog)) return
      }
      details.open = false
    }
    document.addEventListener('pointerdown', dismissOptions, true)
    return () => document.removeEventListener('pointerdown', dismissOptions, true)
  }, [])

  const beginInlineDrag = (kind: 'move' | 'resize', event: PointerEvent<HTMLElement>) => {
    if (!inline || event.button !== 0 || inlineDragRef.current) return
    if (kind === 'move' && (event.target as HTMLElement).closest('button,select,input,details,summary,a')) return
    const host = inlineHostRef.current
    if (!host) return
    const rect = host.getBoundingClientRect()
    inlineDragRef.current = {
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.width ? rect.left : inlineSize.left,
      top: rect.height ? rect.top : inlineSize.top,
      width: rect.width || inlineSize.width,
      height: rect.height || inlineSize.height,
      originalPos: inlinePos, originalSize: preferredInlineSize, capture: event.currentTarget,
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    event.preventDefault()
  }
  const moveInlineDrag = (event: PointerEvent<HTMLElement>) => {
    const drag = inlineDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (drag.kind === 'move') {
      const { left, top } = fitInlinePreviewWindow(inlineArea, preferredInlineSize, {
        left: Math.round(drag.left + dx), top: Math.round(drag.top + dy),
      })
      setInlinePos({ left, top })
    } else {
      const maxW = Math.max(1, Math.min(920, inlineArea.right - inlineSize.left))
      const maxH = Math.max(1, Math.min(820, inlineArea.bottom - inlineSize.top))
      setInlinePos({ left: inlineSize.left, top: inlineSize.top })
      setInlineSize({
        width: Math.min(maxW, Math.max(300, Math.round(drag.width + dx))),
        height: Math.min(maxH, Math.max(240, Math.round(drag.height + dy))),
      })
    }
  }
  const endInlineDrag = (event: PointerEvent<HTMLElement>) => {
    if (inlineDragRef.current?.pointerId === event.pointerId) {
      inlineDragRef.current = null
      try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch { /* ignore */ }
    }
  }

  const cancelInlineDragPointer = (event: PointerEvent<HTMLElement>) => {
    if (inlineDragRef.current?.pointerId === event.pointerId) cancelInlineDrag()
  }

  const figmaScaleSummary = responsive && inline
    ? (playerText.responsive[locale])
    : figmaScaleMode === 'actual'
    ? '100%'
    : `${figmaScaleMode === 'fit' ? (playerText.fit[locale])
      : figmaScaleMode === 'width' ? (playerText.width[locale])
      : (playerText.fill[locale])} · ${zoomPercent}%`

  // Figma's Resize window to 100% sizes the mini preview around the authored
  // frame, not the currently scaled stage. Clamp to the usable window so the
  // header and close button remain reachable on small displays.
  const resizeInlineToActual = () => {
    if (!inline) return
    const authored = source.nodes[viewState.current]
    if (!authored) return
    setResponsive(false)
    setFigmaScaleMode('actual')
    setInlineSize({
      width: Math.max(300, Math.round(authored.width + 20 + devicePadW)),
      height: Math.max(240, Math.round(authored.height + 56 + devicePadH)),
    })
  }
  // Restore the authored frame aspect ratio after a freeform resize, keeping
  // the current width when it fits and falling back to the height otherwise.
  const resetInlineAspect = () => {
    if (!inline) return
    const authored = source.nodes[viewState.current]
    if (!authored || authored.width <= 0 || authored.height <= 0) return
    const maxW = inlineArea.right - inlineArea.left
    const maxH = inlineArea.bottom - inlineArea.top
    const chromeW = 20 + devicePadW, chromeH = 56 + devicePadH
    const aspect = authored.width / authored.height
    let contentW = Math.max(1, inlineSize.width - chromeW)
    let contentH = contentW / aspect
    if (contentH + chromeH > maxH) {
      contentH = Math.max(1, maxH - chromeH)
      contentW = contentH * aspect
    }
    setInlineSize({
      width: Math.min(maxW, Math.max(300, Math.round(contentW + chromeW))),
      height: Math.min(maxH, Math.max(240, Math.round(contentH + chromeH))),
    })
  }

  const figmaOptionsPopover = !sketch && !native && (
    <details ref={optionsRef} className="prototype-figma-options" data-testid="prototype-options">
      <summary
        data-testid="prototype-scale-trigger"
        aria-label={playerText.options[locale]}
        title={playerText.viewPresentationOptions[locale]}
      >
        {inline ? <SlidersHorizontal size={13} /> : <><span>{figmaScaleSummary}</span></>}
      </summary>
      <div className="prototype-figma-options-menu" onClick={event => event.stopPropagation()}>
        <label className="prototype-option-field">
          <span>{playerText.scale[locale]}</span>
          <AppSelect<FigmaScaleMode>
            ariaLabel={playerText.scaleMode[locale]}
            triggerTestId="prototype-scale-select"
            menuTestId="prototype-scale-select-menu"
            value={figmaScaleMode}
            options={[
              { value: 'actual', label: playerText.actualSize100[locale] },
              { value: 'fit', label: playerText.fitToScreen[locale] },
              { value: 'width', label: playerText.fitWidth[locale] },
              { value: 'fill', label: playerText.fillScreen[locale] },
            ]}
            onChange={next => { setResponsive(false); setFigmaScaleMode(next) }}
          />
        </label>
        {inline && <label className="prototype-option-check">
          <input type="checkbox" data-testid="prototype-responsive-toggle" checked={responsive}
            onChange={event => setResponsive(event.currentTarget.checked)} />
          <span>{playerText.responsive[locale]}</span>
        </label>}
        {inline && <label className="prototype-option-check">
          <input type="checkbox" data-testid="prototype-follow-prototype" checked={followPrototype}
            onChange={event => setFollowPrototype(event.currentTarget.checked)} />
          <span>{playerText.followPrototype[locale]}</span>
        </label>}
        <label className="prototype-option-field">
          <span>{playerText.device[locale]}</span>
          <AppSelect<DeviceFramePresetId>
            ariaLabel={playerText.deviceFrame[locale]}
            triggerTestId="prototype-device-select"
            menuTestId="prototype-device-select-menu"
            value={devicePreset}
            options={[
              { value: 'none', label: playerText.noDevice[locale] },
              { value: 'auto', label: playerText.autoDevice[locale] },
              ...DEVICE_FRAME_PRESETS.filter(preset => preset.id !== 'none').map(preset => ({
                value: preset.id,
                label: locale === 'en' ? preset.en : preset.zh,
              })),
            ]}
            onChange={next => {
              setDeviceOverride(next)
              setManualOrientation(null)
            }}
          />
        </label>
        {device.id !== 'none' && (
          <>
            {device.supportsOrientation && (
              <div className="prototype-option-actions">
                <button
                  type="button"
                  data-testid="prototype-device-orientation"
                  aria-pressed={activeOrientation === 'landscape'}
                  onClick={() => {
                    const nextOrient = activeOrientation === 'portrait' ? 'landscape' : 'portrait'
                    setDeviceOrientation(nextOrient)
                    setManualOrientation(nextOrient)
                  }}
                >
                  {activeOrientation === 'portrait'
                    ? (playerText.orientationPortrait[locale])
                    : (playerText.orientationLandscape[locale])}
                </button>
              </div>
            )}
            <label className="prototype-option-field">
              <span>{playerText.shellColor[locale]}</span>
              <AppSelect<DeviceShellColorId>
                ariaLabel={playerText.deviceShellColor[locale]}
                triggerTestId="prototype-device-color"
                menuTestId="prototype-device-color-menu"
                value={deviceShellColor}
                options={DEVICE_SHELL_COLORS.map((c) => ({
                  value: c.id,
                  label: locale === 'en' ? c.en : c.zh,
                }))}
                onChange={setDeviceShellColor}
              />
            </label>
          </>
        )}
        {presentMode && (
          <PrototypeStageBackgroundControl
            locale={locale}
            stageBackdrop={stageBackdrop}
            customStageColor={customStageColor}
            onSelectPreset={setStageBackdrop}
            onChangeCustomColor={setCustomStageColor}
          />
        )}
        {inline && pageFlows.length > 1 && (
          <label className="prototype-option-field">
            <span>{playerText.flow[locale]}</span>
            <AppSelect
              ariaLabel={playerText.flow[locale]}
              triggerTestId="prototype-flow-switcher"
              value={(pageFlows.some(flow => flow.startNode === flowStart) ? flowStart : pageFlows[0].startNode) ?? ''}
              options={pageFlows.map(flow => ({ value: flow.startNode ?? '', label: flow.name }))}
              onChange={restartFrom}
            />
          </label>
        )}
        {inline && <div className="prototype-option-actions">
          <button type="button" data-testid="prototype-resize-window" onClick={resizeInlineToActual}>
            {playerText.resizeWindowTo100[locale]}
          </button>
          <button type="button" data-testid="prototype-reset-aspect" onClick={resetInlineAspect}>
            {playerText.resetAspectRatio[locale]}
          </button>
        </div>}
        {presentMode && pageFlows.length > 1 && (
          <label className="prototype-option-field prototype-narrow-only">
            <span>{playerText.flow[locale]}</span>
            <AppSelect
              ariaLabel={playerText.flow[locale]}
              value={(pageFlows.some(flow => flow.startNode === flowStart) ? flowStart : pageFlows[0].startNode) ?? ''}
              options={pageFlows.map(flow => ({ value: flow.startNode ?? '', label: flow.name }))}
              onChange={restartFrom}
            />
          </label>
        )}
        {presentMode && (
          <div className="prototype-option-actions prototype-narrow-only">
            {onTogglePresent && (
              <button
                type="button"
                onClick={() => {
                  if (optionsRef.current) optionsRef.current.open = false
                  handleTogglePresent()
                }}
              >
                {playerText.inlinePreview[locale]}
              </button>
            )}
            <button
              type="button"
              aria-pressed={isFullscreen}
              onClick={() => {
                if (optionsRef.current) optionsRef.current.open = false
                toggleFullscreen()
              }}
            >
              {isFullscreen ? (playerText.exitFullScreen[locale]) : (playerText.fullScreen[locale])}
            </button>
          </div>
        )}
        <div className="prototype-option-actions">
          <button
            type="button"
            data-testid="prototype-hints-toggle"
            aria-pressed={showHotspotHints}
            onClick={() => setShowHotspotHints(value => !value)}
          >
            {playerText.showHotspotHintsOnClick[locale]}
          </button>
          {presentMode && (
            <button
              type="button"
              data-testid="prototype-hide-ui"
              onClick={event => {
                const details = event.currentTarget.closest('details')
                if (details) details.open = false
                setHideToolbar(true)
              }}
            >
              {`${playerText.hideUi[locale]} (${formatShortcutCombo('Mod+\\', shortcutPlatform())})`}
            </button>
          )}
        </div>
        <div className="prototype-option-advanced" data-testid="prototype-advanced-settings" aria-label={playerText.advancedSettings[locale]}>
          <span className="prototype-option-section-label">{playerText.advancedSettings[locale]}</span>
          <label className="prototype-option-check">
            <input
              type="checkbox"
              data-testid="prototype-enable-shortcuts"
              aria-label={playerText.enableFigmaShortcuts[locale]}
              checked={figmaShortcutsEnabled}
              onChange={event => setFigmaShortcutsEnabled(event.currentTarget.checked)}
            />
            <span>{playerText.enableFigmaShortcuts[locale]}</span>
          </label>
        </div>
      </div>
    </details>
  )

  const allowViewportOverflow = !deviceFrameCrop || (sketch ? displayMode !== 'fit' : figmaScaleMode !== 'fit')
  const stageContent = (
    <div
      className={device.id === 'none' ? 'prototype-frame-stage' : `prototype-device-shell prototype-device-${device.category}`}
      data-testid={device.id === 'none' ? undefined : 'prototype-device-shell'}
      data-device-frame={device.id === 'none' ? undefined : device.id}
      data-device-orientation={device.id === 'none' ? undefined : activeOrientation}
      data-device-color={device.id === 'none' ? undefined : activeShellColor.id}
      style={device.id === 'none'
        ? { marginTop: native && hideToolbar ? 'auto' : undefined }
        : {
            padding: scaledDevice.bezelPx,
            borderRadius: scaledDevice.outerRadius,
            backgroundColor: activeShellColor.bezelBg,
            borderColor: activeShellColor.borderColor,
            marginTop: native && hideToolbar ? 'auto' : undefined,
          }}
    >
      {device.notch === 'browser' && (
        <div className="prototype-device-browser-bar" aria-hidden="true" style={{ paddingBottom: scaledDevice.browserBarPaddingBottom }}>
          <span style={{ width: scaledDevice.browserDotSize, height: scaledDevice.browserDotSize }} />
          <span style={{ width: scaledDevice.browserDotSize, height: scaledDevice.browserDotSize }} />
          <span style={{ width: scaledDevice.browserDotSize, height: scaledDevice.browserDotSize }} />
        </div>
      )}
      <div
        data-testid="prototype-viewport"
        data-sketch-hints={sketch && !hideHints && !!hint || undefined}
        data-figma-hints={!sketch && showHotspotHints && !!hint ? 'true' : undefined}
        style={{ position: 'relative', borderRadius: device.id === 'none' ? frameRadiiCss : (scaledDevice.screenRadius || undefined), overflow: 'hidden' }}
        onClickCapture={sketch ? event => {
          const top = visibleOverlays.at(-1)
          if (!top || top.interaction !== 1) return
          const p = viewState.overlayPositions?.[top.index], hit = event.target as HTMLElement
          if (!p?.toggle || hit.closest<HTMLElement>('[data-prototype-owner]')?.dataset.prototypeOwner === p.sketchSource ||
              hit.closest<HTMLElement>('[data-prototype-overlay]')?.dataset.prototypeOverlay === top.id) return
          event.stopPropagation()
          dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'close-overlay' }] })
        } : undefined}
        onClick={sketch ? event => {
          if (!hideHints && !(event.target as HTMLElement).closest('.prototype-hotspot')) setHint(n => n + 1)
        } : showHotspotHints ? event => {
          if (!(event.target as HTMLElement).closest('.prototype-hotspot')) setHint(count => count + 1)
        } : undefined}
      >
        {device.notch === 'island' && (
          <div
            className="prototype-device-island"
            aria-hidden="true"
            style={activeOrientation === 'landscape' && device.supportsOrientation ? {
              left: scaledDevice.islandTop + (scaledDevice.islandHeight - scaledDevice.islandWidth) / 2,
              top: '50%',
              width: scaledDevice.islandWidth,
              height: scaledDevice.islandHeight,
              transform: 'translateY(-50%) rotate(90deg)',
            } : { left: '50%', top: scaledDevice.islandTop, width: scaledDevice.islandWidth, height: scaledDevice.islandHeight, transform: 'translateX(-50%)' }}
          />
        )}
        {device.notch === 'camera' && (
          <div
            className="prototype-device-camera"
            aria-hidden="true"
            style={activeOrientation === 'landscape' && device.supportsOrientation ? {
              left: scaledDevice.cameraTop,
              top: '50%',
              width: scaledDevice.cameraSize,
              height: scaledDevice.cameraSize,
              transform: 'translateY(-50%) rotate(90deg)',
            } : { left: '50%', top: scaledDevice.cameraTop, width: scaledDevice.cameraSize, height: scaledDevice.cameraSize, transform: 'translateX(-50%)' }}
          />
        )}
        <div
          ref={scroll}
          data-testid="prototype-scroll"
          data-overflow={overflow ?? 'legacy'}
          data-zoom-percent={String(zoomPercent)}
          tabIndex={scrollX || scrollY || (allowViewportOverflow && (contentWidth > width || contentHeight > height)) ? 0 : undefined}
          onScroll={event => {
            const position = { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop }
            scrollSnapshotRef.current = position
            scrollDesignSnapshotRef.current = dividePrototypeScroll(position, zoom)
            setScrollPosition(position)
          }}
          style={{
            overflowX: scrollX || (allowViewportOverflow && contentWidth > width) ? 'auto' : 'hidden',
            overflowY: scrollY || (allowViewportOverflow && contentHeight > height) ? 'auto' : 'hidden',
            width,
            height,
            clipPath: deviceFrameCrop && (deviceFrameLeft > 0 || deviceFrameTop > 0 || frameViewportWidth < width || frameViewportHeight < height)
              ? `inset(${deviceFrameTop}px ${Math.max(0, width - deviceFrameLeft - frameViewportWidth)}px ${Math.max(0, height - deviceFrameTop - frameViewportHeight)}px ${deviceFrameLeft}px)`
              : undefined,
            position: 'relative',
            background: 'transparent',
          }}
        >
          {transitionLayerVisible && previous?.entry && <div key={previous.key} data-testid="prototype-previous-layer" aria-hidden="true" style={{ position: 'absolute', left: (deviceFrameCrop ? deviceFrameLeft : 0) + scrollPosition.left, top: (deviceFrameCrop ? deviceFrameTop : 0) + scrollPosition.top, width: previousFrameWidth, height: previousFrameHeight, borderRadius: frameRadiiCss || undefined, overflow: 'hidden', pointerEvents: 'none', zIndex: isOutOnly ? 2 : 0, transform: `translate(${previousOffset})`, opacity: viewState.transitionStyle === 'dissolve' ? 1 - slideProgress : lightweight ? 1 - progress : 1 }}>
            <StillFrame document={previous.document} pageId={previous.pageId} width={previousFrameWidth} height={previousFrameHeight} x={-previous.entry.bounds.x * zoom - previousScrollRef.current.left} y={-previous.entry.bounds.y * zoom - previousScrollRef.current.top} zoom={zoom} />
          </div>}
          {retainedVisualLayer && <PrototypeFrameLayer
            key={`visual:${retainedSurfaceId}`}
            layer={retainedVisualLayer}
            retained
            hidden={transitionLayerVisible}
          />}
          <PrototypeFrameLayer
            key={`visual:${activeSurfaceId}`}
            layer={activeVisualLayer}
            hidden={!!retainedVisualLayer && !transitionLayerVisible}
            onPresentation={onActiveLayerPresented}
          />
          <div
            key={`content:${current}`}
            style={{
              position: 'relative',
              left: deviceFrameCrop ? deviceFrameLeft : undefined,
              top: deviceFrameCrop ? deviceFrameTop : undefined,
              marginRight: deviceFrameCrop ? Math.max(0, width - deviceFrameLeft - frameViewportWidth) : undefined,
              marginBottom: deviceFrameCrop ? Math.max(0, height - deviceFrameTop - frameViewportHeight) : undefined,
              width: contentWidth,
              height: contentHeight,
              borderRadius: frameRadiiCss || undefined,
              overflow: 'hidden',
              transform: `translate(${slideOffset})`,
              opacity: screenTransitionOpacity,
              background: 'transparent',
            }}
          >
              {entries
                .filter((e) => {
                  if (!descendants.has(e.id) || fixedIds.has(e.id) || stickyIds.has(e.id)) return false
                  const node = doc.nodes[e.id]
                  return !!node?.visible && !!findPrototypeVideoFill(node)
                })
                .map((e) => {
                  const node = doc.nodes[e.id]
                  return <PrototypeVideoFromFill key={`video-${e.id}`} document={doc} entry={e} node={node} frame={frame}
                    zoom={zoom} opacityRoot={current} table={entryTable} nestedRanges={nested.ranges}
                    runtime={viewState.mediaRuntime?.[e.id]} onRuntimeSync={syncVideoRuntime} />
                })}
              {entries
                .filter((e) => {
                  if (!descendants.has(e.id) || fixedIds.has(e.id) || stickyIds.has(e.id)) return false
                  const node = doc.nodes[e.id]
                  return !!node?.visible && !!findPrototypeGifFill(node, doc)
                })
                .map((e) => (
                  <PrototypeGifFromFill key={`gif-${e.id}`} document={doc} entry={e} node={doc.nodes[e.id]} frame={frame}
                    zoom={zoom} opacityRoot={current} table={entryTable} nestedRanges={nested.ranges} />
                ))}
              {entries
                .filter((e) => descendants.has(e.id) && !fixedIds.has(e.id) && !stickyIds.has(e.id) && doc.nodes[e.id]?.visible !== false && effectivePrototypeInteractions(doc, e.id).length > 0)
                .map((e) => {
                  return (
                    <button
                      type="button"
                      key={e.id}
                      aria-label={doc.nodes[e.id].name || tr('交互区域')}
                      className="prototype-hotspot"
                      data-prototype-owner={e.id} data-visible={viewState.layerVisibility?.[e.id]}
                      style={prototypeHotspotStyle(doc.nodes[e.id], e, frame, zoom, {
                        clipPath: nestedHotspotClip(hitView, entryTable, visibleDoc, e, zoom),
                      })}
                      disabled={blockedOwner(e.id) || (!!viewState.transitionFrom && progress < 1)}
                      {...hotspotEvents(e.id)}
                    />
                  )
                })}
              <PrototypeTextLinkHotspots hotspotEvents={hotspotEvents} doc={doc} entries={entries} entryTable={entryTable} descendants={descendants}
                excludeFixedIds={fixedIds} excludeStickyIds={stickyIds} frame={frame} zoom={zoom}
                disabled={blocked || (!!viewState.transitionFrom && progress < 1)} fallbackLabel={tr('文字链接')} keyPrefix="text-link"
                clipForEntry={(e, localSize) => nestedHotspotClip(hitView, entryTable, visibleDoc, e, zoom, localSize)}
                onOpenLink={url => setState(currentState => ({ ...currentState, pendingLink: { url, openInNewTab: true, serial: (currentState.pendingLink?.serial ?? 0) + 1 } }))} />
            </div>
          </div>
          {stickySplit && <div data-testid="prototype-sticky-layer"
            data-sticky-node={stickySplit.layers[0]?.id}
            data-sticky-screen={String(scrollY ? computeStickyScreenTop(stickySplit.layers[0].naturalY, stickySplit.layers[0].maxY, scrollPosition.top / zoom) : stickySplit.layers[0].naturalY)}
            style={{ position: 'absolute', left: deviceFrameCrop ? deviceFrameLeft : 0, top: deviceFrameCrop ? deviceFrameTop : 0, width: layerWidth, height: layerHeight, borderRadius: frameRadiiCss || undefined, pointerEvents: 'none', zIndex: 1, overflow: 'hidden', transform: `translate(${viewportSlideOffset})`, opacity: screenTransitionOpacity }}>
            <div aria-hidden="true" style={{ position: 'absolute', inset: 0 }}>
              <StillFrame document={stickyView ?? stickySplit.sticky} pageId={page.id} width={layerWidth} height={layerHeight}
                x={-frame.x * zoom} y={-frame.y * zoom} zoom={zoom} transparent />
            </div>
            {stickySplit.layers.flatMap(layer => {
              const dx = scrollX ? computeStickyScreenTop(layer.naturalX, layer.maxX, scrollPosition.left / zoom) - layer.naturalX : 0
              const dy = scrollY ? computeStickyScreenTop(layer.naturalY, layer.maxY, scrollPosition.top / zoom) - layer.naturalY : 0
              const stuck = scrollY && scrollPosition.top / zoom >= layer.naturalY && scrollPosition.top / zoom <= layer.maxY
              const stickyVideos = entries
                .filter(entry => layer.descendantIds.has(entry.id) && !!doc.nodes[entry.id]?.visible && !!findPrototypeVideoFill(doc.nodes[entry.id]))
                .map(entry => {
                  const node = doc.nodes[entry.id]
                  return <PrototypeVideoFromFill key={`sticky-video-${entry.id}`} document={doc} entry={entry} node={node}
                    frame={frame} zoom={zoom} dx={dx} dy={dy} opacityRoot={current} table={entryTable} nestedRanges={nested.ranges}
                    runtime={viewState.mediaRuntime?.[entry.id]} onRuntimeSync={syncVideoRuntime} />
                })
              const stickyGifs = entries
                .filter(entry => layer.descendantIds.has(entry.id) && !!doc.nodes[entry.id]?.visible && !!findPrototypeGifFill(doc.nodes[entry.id], doc))
                .map(entry => (
                  <PrototypeGifFromFill key={`sticky-gif-${entry.id}`} document={doc} entry={entry} node={doc.nodes[entry.id]}
                    frame={frame} zoom={zoom} dx={dx} dy={dy} opacityRoot={current} table={entryTable} nestedRanges={nested.ranges} />
                ))
              const stickyHotspots = entries.filter(entry => layer.descendantIds.has(entry.id) &&
                doc.nodes[entry.id]?.visible !== false && effectivePrototypeInteractions(doc, entry.id).length > 0)
                .map(entry => (
                  <button type="button" key={`sticky-${entry.id}`} data-prototype-owner={entry.id} data-sticky-node={layer.id}
                    data-sticky-pinned={stuck ? 'true' : 'false'} aria-label={doc.nodes[entry.id].name || tr('交互区域')}
                    className="prototype-hotspot"
                    style={prototypeHotspotStyle(doc.nodes[entry.id], entry, frame, zoom, { dx, dy, pointerEvents: 'auto' })}
                    disabled={blockedOwner(entry.id) || (!!viewState.transitionFrom && progress < 1)}
                    {...hotspotEvents(entry.id)}
                  />
                ))
              const stickyTextLinks = <PrototypeTextLinkHotspots hotspotEvents={hotspotEvents} key={`sticky-text-links-${layer.id}`}
                doc={doc} entries={entries} entryTable={entryTable} descendants={layer.descendantIds}
                excludeFixedIds={fixedIds} frame={frame} zoom={zoom} dx={dx} dy={dy} pointerEvents="auto"
                stickyNodeId={layer.id} stickyPinned={stuck}
                disabled={blocked || (!!viewState.transitionFrom && progress < 1)} fallbackLabel={tr('文字链接')} keyPrefix="sticky-text-link"
                onOpenLink={url => setState(currentState => ({ ...currentState, pendingLink: { url, openInNewTab: true, serial: (currentState.pendingLink?.serial ?? 0) + 1 } }))} />
              return [...stickyVideos, ...stickyGifs, ...stickyHotspots, stickyTextLinks]
            })}
          </div>}
          {fixedViews && <div data-testid="prototype-fixed-layer" style={{ position: 'absolute', left: deviceFrameCrop ? deviceFrameLeft : 0, top: deviceFrameCrop ? deviceFrameTop : 0, width: layerWidth, height: layerHeight, borderRadius: frameRadiiCss || undefined, pointerEvents: 'none', zIndex: 2, overflow: 'hidden', transform: `translate(${viewportSlideOffset})`, opacity: screenTransitionOpacity }}>
            <div aria-hidden="true" style={{ position: 'absolute', inset: 0 }}>
              <StillFrame document={fixedViews.fixed} pageId={page.id} width={layerWidth} height={layerHeight}
                x={-frame.x * zoom} y={-frame.y * zoom} zoom={zoom} transparent />
            </div>
            {(fixedEntries ?? [])
              .filter((e) => {
                if (!fixedIds.has(e.id)) return false
                const node = doc.nodes[e.id]
                return !!node?.visible && !!findPrototypeVideoFill(node)
              })
              .map((e) => {
                const node = doc.nodes[e.id]
                return <PrototypeVideoFromFill key={`fixed-video-${e.id}`} document={doc} entry={e} node={node} frame={frame}
                  zoom={zoom} opacityRoot={current} table={fixedEntryTable ?? entryTable} nestedRanges={nested.ranges}
                  runtime={viewState.mediaRuntime?.[e.id]} onRuntimeSync={syncVideoRuntime} />
              })}
            {(fixedEntries ?? [])
              .filter((e) => fixedIds.has(e.id) && !!doc.nodes[e.id]?.visible && !!findPrototypeGifFill(doc.nodes[e.id], doc))
              .map((e) => (
                <PrototypeGifFromFill key={`fixed-gif-${e.id}`} document={doc} entry={e} node={doc.nodes[e.id]} frame={frame}
                  zoom={zoom} opacityRoot={current} table={fixedEntryTable ?? entryTable} nestedRanges={nested.ranges} />
              ))}
            {(fixedEntries ?? [])
              .filter((e) => fixedIds.has(e.id) && doc.nodes[e.id]?.visible !== false && effectivePrototypeInteractions(doc, e.id).length > 0)
              .map((e) => (
                <button
                  type="button"
                  key={`fixed-${e.id}`}
                  data-prototype-owner={e.id}
                  aria-label={doc.nodes[e.id].name || tr('交互区域')}
                  className="prototype-hotspot"
                  style={prototypeHotspotStyle(doc.nodes[e.id], e, frame, zoom, { pointerEvents: 'auto' })}
                  disabled={blockedOwner(e.id) || (!!viewState.transitionFrom && progress < 1)}
                  {...hotspotEvents(e.id)}
                />
              ))}
            <PrototypeTextLinkHotspots hotspotEvents={hotspotEvents} doc={doc} entries={fixedEntries ?? []} entryTable={fixedEntryTable ?? entryTable}
              descendants={fixedIds} frame={frame} zoom={zoom} pointerEvents="auto"
              disabled={blocked || (!!viewState.transitionFrom && progress < 1)} fallbackLabel={tr('文字链接')} keyPrefix="fixed-text-link"
              onOpenLink={url => setState(currentState => ({ ...currentState, pendingLink: { url, openInNewTab: true, serial: (currentState.pendingLink?.serial ?? 0) + 1 } }))} />
          </div>}
          {renderedOverlays.map(({ layer: { id, index, pageId, layers, box }, visibleIndex, position, overlay, closeOutside, left, top, backdropCss, backdropFilter }) => (
            <div
              key={`${id}-${index}`}
              data-prototype-overlay={id}
              data-overlay-close-outside={closeOutside ? 'true' : 'false'}
              onClick={closeOutside ? event => {
                if (event.target === event.currentTarget && visibleIndex === visibleOverlays.length - 1)
                  dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'close-overlay' }] })
              } : undefined}
              style={{
                position: 'absolute',
                inset: 0,
                overflow: sketch ? 'hidden' : undefined,
                background: backdropCss,
                backdropFilter,
                pointerEvents: overlay?.interaction === 2 || position?.toggle || position?.sketchHold || position?.figmaHold ? 'none' : 'auto',
                zIndex: index + 4,
              }}
            >
              <div
                style={{ position: 'absolute', left, top, pointerEvents: 'auto' }}
                onPointerLeave={event => {
                  const source = hoverOverlayLeaveSource(event.relatedTarget, id, position)
                  if (!source) return
                  runPointer({ type: 'leave', id: source })
                }}
              >
                <Overlay sketch={sketch} motion={position?.motion}
                  dissolvePrevious={overlayChangeToDissolve && progress < 1
                    ? ((viewState.changeToTransition?.root === id && beforeChangeDoc?.nodes[id])
                      ? { document: beforeChangeDoc, opacity: viewState.transitionStyle === 'dissolve' ? 1 - slideProgress : 1 - progress }
                      : (viewState.visibilityTransition?.root === id && beforeVisibilityDoc?.nodes[id])
                        ? { document: beforeVisibilityDoc, opacity: viewState.transitionStyle === 'dissolve' ? 1 - slideProgress : 1 - progress }
                        : undefined)
                    : undefined}
                  dissolveOpacity={overlayChangeToDissolve && progress < 1 && (viewState.changeToTransition?.root === id || viewState.visibilityTransition?.root === id)
                    ? (viewState.transitionStyle === 'dissolve' ? slideProgress : progress)
                    : undefined}
                  doc={doc} id={id} pageId={pageId}
                  entries={layers} box={box} zoom={zoom}
                  mediaRuntime={viewState.mediaRuntime} onRuntimeSync={syncVideoRuntime}
                  inactive={blockers.some(layer => layer.index > index)} blocked={owner => blockedOwner(owner, index)}
                  dispatch={dispatch} hotspotEvents={hotspotEvents}
                  scrollRequest={state.scrollTarget ? { target: state.scrollTarget, offset: state.scrollOffset, align: state.scrollAlign, serial: state.scrollRequest, transitionMs: state.transitionMs, transitionEasing: state.transitionEasing, transitionSpringParams: state.transitionSpringParams } : undefined}
                  onOpenLink={url => setState(currentState => ({ ...currentState,
                    pendingLink: { url, openInNewTab: true, serial: (currentState.pendingLink?.serial ?? 0) + 1 } }))} />
              </div>
            </div>
          ))}
          {exitingOverlays.map(item => (
            <ExitingOverlayLayer key={item.key} item={item} zoom={zoom} onDone={removeExitingOverlay} />
          ))}
        </div>
        {device.hasChin && (
          <div
            className="prototype-device-chin"
            aria-hidden="true"
            style={{ height: scaledDevice.chinHeight, marginTop: scaledDevice.chinMarginTop }}
          />
        )}
    </div>
  )

  return (
    <div
      ref={inline ? inlineHostRef : backdrop}
      className={native ? 'prototype-native' : inline ? 'prototype-inline' : presentMode ? 'feature-backdrop prototype-present-stage' : 'feature-backdrop prototype-sketch-backdrop'}
      data-stage-tone={presentMode ? stageTone : undefined}
      style={
        presentMode
          ? { background: stageColor || '#1e1e1e' }
          : inline
            ? { left: inlineSize.left, top: inlineSize.top }
            : undefined
      }
      onKeyDown={event => {
        if (handlePreviewKey({
          key: event.key,
          code: event.code,
          repeat: event.repeat,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          target: event.target,
          preventDefault: () => event.preventDefault(),
          stopPropagation: () => event.stopPropagation(),
        })) return
        if (!inline) {
          modalKeyDown(event, handleEscape)
        } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          event.preventDefault()
          if (!event.repeat) handleEscape()
        }
      }}
    >
      <div
        className={presentMode ? 'prototype-player prototype-present' : inline ? 'prototype-player prototype-inline-card' : 'prototype-player'}
        data-ui-mode={sketch ? 'sketch' : uiMode}
        style={inline ? { width: inlineSize.width, height: inlineSize.height } : undefined}
        data-sketch-preview={sketch || undefined}
        data-present-mode={presentMode ? 'true' : undefined}
        data-presentation={presentMode ? 'true' : undefined}
        data-presented-frame={presentMode ? current : undefined}
        data-hotspot-hints={presentMode && showHotspotHints && !!hint ? 'true' : undefined}
        data-inline-preview={inline ? 'true' : undefined}
        data-responsive={inline && responsive ? 'true' : undefined}
        data-follow-prototype={inline && followPrototype ? 'true' : undefined}
        data-scale-mode={sketch ? displayMode : figmaScaleMode}
        data-stage-tone={presentMode ? stageTone : undefined}
        data-device-frame={device.id}
        data-figma-hints={!sketch && showHotspotHints && !!hint ? 'true' : undefined}
        data-sketch-hints-enabled={sketch ? (!hideHints ? 'true' : 'false') : undefined}
        data-figma-shortcuts={!sketch ? (figmaShortcutsEnabled ? 'true' : 'false') : undefined}
        data-transition-progress={progress}
        data-drag-scrubbing={dragScrubActive ? 'true' : undefined}
        data-drag-scrub-progress={dragScrubActive ? progress.toFixed(3) : undefined}
        data-active-animation-clip={activeAnimationEntry?.clipId}
        data-active-animation-status={activeAnimationEntry?.status}
        data-active-animation-clips={activeAnimationClipsAttr}
        data-active-audio-clips={activeAudioClipsAttr}
        data-transition-ms={viewState.transitionMs}
        data-transition-easing={viewState.transitionEasing || 'linear'}
        data-transition-kind={transition ? 'smart' : lightweight ? 'fade' : viewState.transitionStyle === 'dissolve' ? 'dissolve' : directionalTransition ? (isPush ? 'push' : viewState.transitionStyle?.startsWith('move-') ? 'move' : 'slide') : 'none'}
        data-animation-plan={lightweight ? 'opacity' : transition ? (bakeSession ? "kernel-baked" : "kernel") : "none"}
        role="dialog"
        aria-modal={inline ? undefined : true}
        aria-label={tr('交互原型预览')}
        tabIndex={-1}
      >
        {hideToolbar && (
          <button
            type="button"
            className="prototype-restore-toolbar"
            data-testid="prototype-restore-toolbar"
            aria-label={playerText.showToolbar[locale]}
            title={presentMode ? `${playerText.showUi[locale]} (${formatShortcutCombo('Mod+\\', shortcutPlatform())})` : (playerText.showToolbar[locale])}
            onClick={() => setHideToolbar(false)}
          >
            <Ellipsis size={17} />
          </button>
        )}

        {sketch ? (
          <header hidden={hideToolbar}>
            {nativePreview && <button type="button" aria-label={tr('返回')} title={tr('返回')}
              disabled={!viewState.history.length && !viewState.overlays.length}
              onClick={() => dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })}>
              <ChevronLeft size={17} /></button>}
            {nativePreview && <button type="button" data-testid="prototype-forward" aria-label={playerText.forward[locale]} title={playerText.forward[locale]}
              disabled={!canStepForwardHistory}
              onClick={() => stepForwardHistory()}>
              <ChevronRight size={17} /></button>}
            {nativePreview && <button type="button" data-testid="prototype-flag" className="prototype-narrow-toolbar" aria-pressed={isStart}
              disabled={n.locked || !!sketchOverlay(doc, n)}
              aria-label={playerText.useAsStartPoint[locale]}
              title={playerText.useAsStartPoint[locale]}
              onClick={() => nativePreview.onFlag(current, !isStart)}><Flag size={16} fill={isStart ? 'currentColor' : 'none'} /></button>}
            {picker && <SketchFramePicker className="prototype-narrow-toolbar" picker={picker} current={current}
              locale={locale} onSelect={id => restartFrom(id)} />}
            {nativePreview && <button type="button" data-testid="prototype-reveal" className="prototype-narrow-toolbar"
              aria-label={playerText.viewFrameInCanvas[locale]}
              title={playerText.viewFrameInCanvas[locale]}
              onClick={() => nativePreview.onReveal(current)}><CircleArrowRight size={16} /></button>}
            {picker && <AppSelect
              className="prototype-display-select prototype-narrow-toolbar"
              ariaLabel={playerText.displayMode[locale]}
              triggerTestId="prototype-display-select"
              menuTestId="prototype-display-select-menu"
              minMenuWidth={180}
              value={displayMode}
              options={[
                { value: 'fit', label: playerText.fitWindow[locale], shortcut: formatShortcutCombo('Shift+0', shortcutPlatform()) },
                { value: 'width', label: playerText.fillWidth[locale], shortcut: formatShortcutCombo('Shift+1', shortcutPlatform()) },
                { value: 'actual', label: playerText.actualSize[locale], shortcut: 'Z' },
              ]}
              onChange={next => { setDisplayMode(next); closeButton.current?.focus() }}
            />}
            {nativePreview && <details ref={optionsRef} className="prototype-window-settings">
              <summary aria-label={playerText.previewOptions[locale]}><SlidersHorizontal size={16} /></summary>
              <div>
                <label><input type="checkbox" checked={nativePreview.follow} data-testid="prototype-follow"
                  onChange={event => nativePreview.onFollow(event.target.checked)} />{playerText.followSelection[locale]}</label>
                <label><input type="checkbox" checked={hideHints} data-testid="prototype-hide-hints"
                  onChange={event => {
                    writePreviewPreference('hide-hints', String(event.target.checked))
                    setHideHints(event.target.checked)
                  }} />{playerText.hideHotspotHints[locale]}</label>
                <label><input type="checkbox" checked={hideToolbar} data-testid="prototype-hide-toolbar"
                  onChange={event => {
                    event.currentTarget.closest('details')!.open = false
                    setHideToolbar(event.target.checked)
                    backdrop.current?.querySelector<HTMLElement>('.prototype-player')?.focus()
                  }} />{playerText.hideToolbar[locale]}</label>
                <label><input type="checkbox" checked={nativePreview.floating} data-testid="prototype-float"
                  onChange={event => nativePreview.onFloating(event.target.checked)} />{playerText.floatOnTop[locale]}</label>
              </div>
            </details>}
            {/* 350pt Sketch previews fold frame/start/display controls into a
                More menu instead of shrinking them past usable widths. */}
            <details ref={moreRef} className="prototype-window-more">
              <summary aria-label={playerText.moreToolbarItems[locale]} title={playerText.moreToolbarItems[locale]}><Ellipsis size={17} /></summary>
              <div>
                {nativePreview && <button type="button" aria-pressed={isStart}
                  disabled={n.locked || !!sketchOverlay(doc, n)}
                  onClick={() => nativePreview.onFlag(current, !isStart)}>{playerText.useAsStartPoint[locale]}</button>}
                {picker && <SketchFramePicker picker={picker} current={current} locale={locale} onSelect={id => restartFrom(id)} />}
                {nativePreview && <button type="button" onClick={() => { nativePreview.onReveal(current); }}>{playerText.viewFrameInCanvas[locale]}</button>}
                <AppSelect
                  ariaLabel={playerText.displayMode[locale]}
                  triggerTestId="prototype-display-select-more"
                  menuTestId="prototype-display-select-more-menu"
                  minMenuWidth={160}
                  value={displayMode}
                  options={[
                    { value: 'fit', label: playerText.fitWindow[locale] },
                    { value: 'width', label: playerText.fillWidth[locale] },
                    { value: 'actual', label: playerText.actualSize[locale] },
                  ]}
                  onChange={next => {
                    setDisplayMode(next)
                    if (moreRef.current) moreRef.current.open = false
                    closeButton.current?.focus()
                  }}
                />
              </div>
            </details>
            <button type="button" data-testid="prototype-restart" title={`${tr('重新开始')} (R)`} aria-label={tr('重新开始')} onClick={() => restartFrom()}>
              {native ? <RotateCcw size={15} /> : tr('重新开始')}
            </button>
            {!native && <button
              type="button"
              disabled={!viewState.history.length && !viewState.overlays.length}
              onClick={() => dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })}
            >
              {tr('返回')}
            </button>}
            {!native && <button
              type="button"
              data-testid="prototype-forward"
              disabled={!canStepForwardHistory}
              aria-label={playerText.forward[locale]}
              title={playerText.forward[locale]}
              onClick={() => stepForwardHistory()}
            >
              {playerText.forward[locale]}
            </button>}
            <button ref={closeButton} type="button" onClick={handleClose} title={tr('关闭预览')} aria-label={tr('关闭预览')}>
              {native ? <X size={15} /> : tr('关闭预览')}
            </button>
          </header>
        ) : presentMode ? (
          <header className="prototype-present-header" hidden={hideToolbar}>
            <div className="prototype-header-group prototype-header-left">
              <button
                type="button"
                className="prototype-icon-btn"
                data-testid="prototype-sidebar-toggle"
                aria-pressed={showSidebar}
                aria-label={playerText.toggleFlowsSidebar[locale]}
                title={playerText.flowsFrames[locale]}
                onClick={() => setShowSidebar(v => !v)}
              >
                <PanelLeft size={16} />
              </button>
              <strong title={prototypeTitle(n.name, locale)}>{prototypeTitle(n.name, locale)}</strong>
              {pageFlows.length > 1 && (
                <AppSelect
                  className="prototype-narrow-hide"
                  ariaLabel={playerText.flow[locale]}
                  triggerTestId="prototype-flow-switcher"
                  value={(pageFlows.some(flow => flow.startNode === flowStart) ? flowStart : pageFlows[0].startNode) ?? ''}
                  options={pageFlows.map(flow => ({ value: flow.startNode ?? '', label: flow.name }))}
                  onChange={restartFrom}
                />
              )}
            </div>
            <div className="prototype-header-group prototype-header-right">
              {/* Fit and 100% live in the options menu alone (plus their
                  keyboard chords); separate buttons duplicated it (#4719). */}
              {figmaOptionsPopover}
              <button
                type="button"
                className="prototype-icon-btn"
                data-testid="prototype-back"
                disabled={!viewState.history.length && !viewState.overlays.length}
                aria-label={tr('返回')}
                title={tr('返回')}
                onClick={() => dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })}
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                className="prototype-icon-btn"
                data-testid="prototype-restart"
                aria-label={tr('重新开始')}
                title={`${tr('重新开始')} (R)`}
                onClick={() => restartFrom()}
              >
                <RotateCcw size={15} />
              </button>
              {onTogglePresent && (
                <button
                  type="button"
                  className="prototype-icon-btn prototype-narrow-hide"
                  data-testid="prototype-toggle-present"
                  aria-label={playerText.inlinePreview[locale]}
                  title={playerText.switchToInlinePreview[locale]}
                  onClick={handleTogglePresent}
                >
                  <Minimize2 size={15} />
                </button>
              )}
              <button
                type="button"
                className="prototype-icon-btn prototype-narrow-hide"
                data-testid="prototype-fullscreen"
                aria-pressed={isFullscreen}
                aria-label={isFullscreen ? (playerText.exitFullScreen[locale]) : (playerText.fullScreen[locale])}
                title={`${playerText.fullScreen[locale]} (F)`}
                onClick={toggleFullscreen}
              >
                <Maximize2 size={15} />
              </button>
              {videoReady && (
                <>
                  <button type="button" className="prototype-chip-btn prototype-narrow-hide" disabled={exporting || !transition} title={transition ? tr('用打包的 FFmpeg 编码这次智能动画') : tr('先触发一次智能动画过渡')} onClick={() => void exportTransition('mp4')}>
                    MP4
                  </button>
                  <button type="button" className="prototype-chip-btn prototype-narrow-hide" disabled={exporting || !transition} title={transition ? tr('用打包的 FFmpeg 编码这次智能动画') : tr('先触发一次智能动画过渡')} onClick={() => void exportTransition('webm')}>
                    WebM
                  </button>
                </>
              )}
              {videoAsset && <a className="prototype-chip-btn" href={videoAsset.url} download={videoAsset.name}>{downloadAsset(videoAsset.name, locale)}</a>}
              <button
                ref={closeButton}
                type="button"
                className="prototype-icon-btn prototype-close-btn"
                onClick={handleClose}
                title={`${tr('关闭预览')} (Esc)`}
                aria-label={tr('关闭预览')}
              >
                <X size={16} />
                <span className="sr-only">{tr('关闭预览')}</span>
              </button>
            </div>
          </header>
        ) : (
          <header
            className="prototype-inline-header"
            onPointerDown={event => beginInlineDrag('move', event)}
            onPointerMove={moveInlineDrag}
            onPointerUp={endInlineDrag}
            onPointerCancel={cancelInlineDragPointer}
            onLostPointerCapture={cancelInlineDragPointer}
          >
            <strong title={prototypeTitle(n.name, locale)}>{n.name || tr('交互原型预览')}</strong>
            {(steppableFrames.length > 1 || canStepPrev || canStepNext) && (
              <div className="prototype-inline-pager">
                <button
                  type="button"
                  className="prototype-icon-btn"
                  data-testid="prototype-prev-frame"
                  disabled={!canStepPrev}
                  aria-label={playerText.previousFrame[locale]}
                  onClick={() => stepFrame(-1)}
                >
                  <ChevronLeft size={14} />
                </button>
                <span data-testid="prototype-frame-counter">
                  {currentFrameIndex >= 0 ? currentFrameIndex + 1 : 1} / {Math.max(1, steppableFrames.length)}
                </span>
                <button
                  type="button"
                  className="prototype-icon-btn"
                  data-testid="prototype-next-frame"
                  disabled={!canStepNext}
                  aria-label={playerText.nextFrame[locale]}
                  onClick={() => stepFrame(1)}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
            <div className="prototype-header-group">
              <button
                type="button"
                className="prototype-icon-btn"
                data-testid="prototype-back"
                disabled={!viewState.history.length && !viewState.overlays.length}
                aria-label={tr('返回')}
                title={tr('返回')}
                onClick={() => dispatch(current, 'click', { trigger: 'click', actions: [{ kind: 'back' }] })}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="prototype-icon-btn"
                data-testid="prototype-restart"
                aria-label={tr('重新开始')}
                title={`${tr('重新开始')} (R)`}
                onClick={() => restartFrom()}
              >
                <RotateCcw size={14} />
              </button>
              {figmaOptionsPopover}
              {onTogglePresent && (
                <button
                  type="button"
                  className="prototype-icon-btn"
                  data-testid="prototype-toggle-present"
                  aria-label={playerText.presentPrototype[locale]}
                  title={playerText.openInPresentMode[locale]}
                  onClick={handleTogglePresent}
                >
                  <Maximize2 size={14} />
                </button>
              )}
              <button
                ref={closeButton}
                type="button"
                className="prototype-icon-btn prototype-close-btn"
                onClick={handleClose}
                title={`${tr('关闭预览')} (Esc)`}
                aria-label={tr('关闭预览')}
              >
                <X size={15} />
                <span className="sr-only">{tr('关闭预览')}</span>
              </button>
            </div>
          </header>
        )}

        {previewNotice && <div role="note" className="prototype-local-notice">{previewNotice}</div>}
        {error && <p role="alert">{tr(error)}</p>}
        {viewState.pendingLink && (
          <PrototypeLinkConfirmBanner
            pendingLink={viewState.pendingLink}
            tr={tr}
            onClear={() => setState(s => ({ ...s, pendingLink: undefined }))}
            onError={setError}
            onOpenExternalLink={onOpenExternalLink}
          />
        )}

        {presentMode ? (
          <div className="prototype-present-body">
            {showSidebar && (
              <PrototypeFlowsSidebar
                locale={locale}
                pageFlows={pageFlows}
                steppableFrames={steppableFrames}
                current={current}
                onSelectFrame={id => restartFrom(id)}
              />
            )}
            <div ref={stageViewportRef} className="prototype-present-stage-viewport">
              {stageContent}
            </div>
          </div>
        ) : inline ? (
          <div className="prototype-inline-stage">
            {stageContent}
          </div>
        ) : (
          stageContent
        )}

        {presentMode && !hideToolbar && (
          <PrototypePresentFooter
            locale={locale}
            tr={tr}
            canStepPrev={canStepPrev}
            canStepNext={canStepNext}
            currentFrameIndex={currentFrameIndex}
            totalFrames={steppableFrames.length}
            onStep={stepFrame}
            onRestart={() => restartFrom()}
          />
        )}

        {inline && (
          <div
            className="prototype-inline-resize-handle"
            data-testid="prototype-inline-resize"
            role="presentation"
            title={playerText.dragToResize[locale]}
            onPointerDown={event => beginInlineDrag('resize', event)}
            onPointerMove={moveInlineDrag}
            onPointerUp={endInlineDrag}
            onPointerCancel={cancelInlineDragPointer}
            onLostPointerCapture={cancelInlineDragPointer}
          />
        )}
      </div>
    </div>
  )
}
