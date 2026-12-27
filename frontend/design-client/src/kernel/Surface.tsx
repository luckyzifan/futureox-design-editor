import { desktopBridge } from '../desktop'
import { takeWarmImportCanvas } from './import-canvas-warmup'
import { RETAINED_DOCUMENT_RELEASE_MS } from './client'
import { isPreparationTransportError, isPreviewCancelledError } from './error-codes'
import { sanitizePreparationTransportError } from './native-preparation'
import { referenceFrameBytes } from './reference-frame-bytes'
import { ProgressiveSurface } from './ProgressiveSurface'
import { retainedPressureError, retainedPreviewStatus } from './navigation-coverage'
import { documentLayerCount } from './document-layer-count'
import {
  REFERENCE_RESIZE_PREVIEW_MAX_PIXELS,
  REFERENCE_RESIZE_PREVIEW_MIN_PIXELS,
  acceptFinishedReferenceFrame,
  coveringReferenceIndex,
  nextReferenceSlot,
  referenceCameraPreviewMaxPixels,
  referenceMutationPreviewMaxPixels,
  referenceResizePreviewMaxPixels,
} from './reference-zoom-frame'
import { displayQueries } from './host-display-policy'
import type { ColorPresenter } from './color-presenter'
import { allowsColorPresentation, effectiveBackend, canvasSamplingProfile } from './render-policy'
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo } from 'react'
import { flushSync } from 'react-dom'
import type { DesignDocument } from '../model'
import type { Editor } from '../engine'
import { useLiveAnimationClipId, useLiveAnimationSample } from '../live-animation-preview'
import {
  KernelClient,
  backendPreference,
  gpuColdStartReference,
  renderExecutionPolicy,
  type KernelOptions,
} from './client'
import type { BackendPreference } from './gpu/types'
import { canReplaceFallback, frameTransform, presentationMatches, presentationContentMatches, referencePresentationPolicy, surfaceMetrics, useDevicePixelRatio, useDisplayCapability, type ExactPresentation } from './presentation'
import { previewCameraScaleWithinLimit, previewPlacementIntersects, showRetainedPreview } from './tile-preview'
import { useNavigationZoom } from './use-navigation-zoom'
import { navigationPreviewContinues, navigationPreviewScheduleKey } from './navigation-preview-schedule'
import { isOptInFlagEnabled } from './render-flag-policy'
import { firstFrameFailureText, isDecodedImageBudgetFailure, kernelBudgetFailureText, presentKernelStatus } from '../canvas-status-label'
import { useInterfacePreferences } from '../interface-preference'
import { authoredPageDocument } from '../sketch-appearance'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import { floatDisplayFailureReason } from './float-canvas-configuration'
import { pixelPreviewNeedsCpuTiles } from './pixel-preview-plan'
type Request = {
  epoch: number
  backend: BackendPreference
  presentationBackend: BackendPreference
  requireManaged: boolean
  displayCapability?: string
  visibleWidth: number
  visibleHeight: number
  document: DesignDocument
  options: KernelOptions
  camera: KernelOptions['view']
  viewportView: KernelOptions['view']
  width: number
  height: number
  quality: number
  /** Complete low-density preview. Move receipts expire at pointer release. */
  preview?: { maxPixels: number; move?: object }
  /** Exact frame queued directly behind this preview, superseding older work. */
  followUp?: Request
  viewportWidth: number
  viewportHeight: number
  budgetAttempts?: number
  /** History invalidation fence captured when the request was queued. */
  history: number
  /** One bounded retry after the native preparation session retires. */
  preparationRetried?: boolean
  /** One bounded recovery after a CPU preview watchdog timeout. */
  timeoutRetried?: boolean
  /** One bounded wait if worker restart backoff is active during recovery. */
  backoffRetried?: boolean
  /** DOM diagnostic for the exact-frame gate. It does not choose pixels. */
  revision: number
}
type DisplayedFrame = {
  slot: number
  view: SurfaceProps['view']
  width: number
  height: number
  bitmapWidth: number
  bitmapHeight: number
  revision: number
  renderer: string
  renderScale: number
  managed: boolean
  request: Request
}
/** Local immutable identity of one completed capture, independent of UI state
 * and GPU slot reuse. It crosses the worker only through presentationId. */
export type OverlayCaptureCohort = { readonly slots: readonly number[] }
export type PresentedFrame = ExactPresentation & {
  gpuOverlay?: boolean
  gpuSelectionIdentity?: string
  gpuPixelGrid?: boolean
  gpuOverlayIdentity?: string
  gpuOverlayHoldIdentity?: string
  gpuOverlayCapture?: OverlayCaptureCohort
  document: DesignDocument
  /** Live interaction capture document currently composited over the base frame. */
  interactionDocument?: DesignDocument
  managed: boolean
  computeBackend?: BackendPreference
  /** A visible CPU reference currently owns input while Windows prepares WebGPU. */
  preparingGpu?: boolean
  /** The Windows CPU canvas can render move samples from an exact base. */
  referenceMoves?: boolean
  referenceMovePreview?: boolean
  /** Same-contract camera reprojection or partial refinement; never a
   * completed exact frame, including when its source was previously exact. */
  preview?: boolean
}
export type SurfaceProps = {
  /** Opaque Canvas identity for opt-in numeric input diagnostics only. */
  navigationInputOwner?: object
  /** Committed undo/redo invalidates any bitmap queued for the previous state. */
  subscribeHistoryChanges?: (listener: (document?: DesignDocument) => void) => () => void
  /** Idle worker hint only. Carries no document, revision or render request. */
  prepareStroke?: { current: ((geometry: string) => void) | null }
  /** Sampled by the scheduled rim job, without a React render on each input. */
  hasLiveStroke?: () => boolean
  /** Synchronous post-commit notification for preflight canvas synchronization. */
  subscribeDocumentCommits?: (listener: (event: {
    kind: 'edit' | 'undo' | 'redo'
    document: DesignDocument
    pageId: string
    session: number
  }) => void) => () => void
  /** An explicit zoom or Fit command already supplies the final target. */
  commandCamera?: boolean
  /** Explicit hand/space/middle-button pan ownership; never object editing. */
  panGestureActive?: boolean
  livePanCamera?: Pick<import('../engine').Editor, 'effectiveView' | 'subscribeCamera'>
  overlay?: { document: DesignDocument; pageId: string; epoch: number; uiIdentity?: string; chromeHoldIdentity?: string; selectionIdentity?: string; commands: import('./gpu/canvas-overlay').CanvasOverlay }
  interaction?: import('./interaction-layers').InteractionProps
  interactionPreview?: boolean
  zoomFocusCapture?: string
  progressiveBlurRepair?: boolean
  progressiveBlurWarm?: KernelOptions['progressiveBlurWarm']
  progressiveBlurDragActive?: boolean
  onRenderFailure?: (reason?: unknown) => void
  /** Latest input camera; view may be the exact frame currently in flight. */
  requestedView?: KernelOptions['view']
  onPresentation?: (frame: PresentedFrame | null) => void
  fallbackReason?: string
  overview?: import('../model').Bounds
  overviewNodes?: number
  presentationEpoch?: number
  maxPixelRatio?: number
  animation?: KernelOptions['animation']
  /** External live-preview source; the active surface subscribes directly so
   * 60-120Hz playback samples never re-render the hosting App or panels. */
  animationSource?: Editor
  rasterProfile?: KernelOptions['rasterProfile']
  document: DesignDocument
  pageId: string
  width: number
  height: number
  view: KernelOptions['view']
  checkerboard?: boolean
  /** Opt-in transparent compositing for prototype fixed/sticky overlay layers.
   * Defaults to false so normal workspace canvas and exact exports stay opaque. */
  transparent?: boolean
  grid: boolean
  pixelPreview?: 0 | 1 | 2
  /** Hide non-error canvas loading placeholder and status badge while an outer opening overlay owns progress. */
  suppressLoadingPlaceholder?: boolean
  paused?: boolean
  /** After the surface has stayed paused, drop retained source copies but keep the client. */
  releaseRetainedSource?: boolean
  /** Auxiliary preview layers: when the host-owned GPU holder limit is full,
   * immediately take the exact CPU reference path instead of queueing. This
   * only narrows scheduling and never widens the permit limit. */
  gpuFallbackOnBusy?: boolean
}
type SurfaceStatus = { scope?: string; status: string; detail: string; error: boolean }
function surfaceStatusScope(documentId: string, pageId: string, epoch: number) {
  return `${documentId}\u0000${pageId}\u0000${epoch}`
}
function isCpuPreviewTimeoutError(message: string): boolean {
  return /画布(?:瓦片)?预览超时/.test(message)
}
export function ReferenceSurface(
  props: SurfaceProps & {
    backend: BackendPreference
    visible?: boolean
    paused?: boolean
    fallbackFrom?: BackendPreference
    referenceFirst?: boolean
  },
) {
  const sourceAnimation = useLiveAnimationSample(props.animationSource)
  if (sourceAnimation && sourceAnimation !== props.animation) props = { ...props, animation: sourceAnimation }
  const capability = useDisplayCapability()
  const { locale } = useInterfacePreferences()
  const devicePixelRatio = useDevicePixelRatio()
  const latestPixelRatio = useRef(devicePixelRatio)
  latestPixelRatio.current = devicePixelRatio
  const {
    document,
    pageId,
    width,
    height,
    view,
    grid,
    checkerboard = false,
    transparent = false,
    pixelPreview = 0,
    animation,
    rasterProfile,
  } = props
  // Only a visible Windows CPU canvas with an exact base can feed intermediate
  // move samples. A new gesture, camera, selection, history event or release
  // revokes every in-flight sample. The next ordinary request is exact.
  const dragging = props.backend === 'cpu' && props.visible && props.interaction?.active &&
    props.interaction.gestureKind === 'move' && !animation && !pixelPreview && !transparent && !props.paused
  const dragSelection = dragging ? JSON.stringify(props.interaction?.selection) : undefined
  const move = useMemo(() => dragging ? {} : undefined,
    [dragging, dragSelection, document.id, pageId, props.presentationEpoch, view.x, view.y, view.zoom, width, height, devicePixelRatio])
  const moveOwner = useRef(move)
  moveOwner.current = move
  const managedCanvases = useRef<(HTMLCanvasElement | null)[]>([null, null, null]),
    presenters = useRef<(ColorPresenter | null)[]>([null, null, null]),
    presenterRoot = useRef<ColorPresenter | null>(null),
    displayFailure = useRef<string | null>(null),
    displayFallbackReason = useRef<string | null>(null)
  const [displayEpoch, setDisplayEpoch] = useState(0)
  useEffect(() => {
    const media = displayQueries() ?? []
    const changed = () => {
      displayFailure.current = null
      displayFallbackReason.current = null
      setDisplayEpoch((v) => v + 1)
    }
    media.forEach((m) => m.addEventListener('change', changed))
    return () => media.forEach((m) => m.removeEventListener('change', changed))
  }, [])
  const canvases = useRef<(HTMLCanvasElement | null)[]>([null, null, null]),
    client = useRef<KernelClient | null>(null),
    pending = useRef<Request | null>(null),
    active = useRef(false),
    alive = useRef(true),
    latest = useRef(props)
  latest.current = props
  const oversizedPixelPreview = !!(pixelPreview && pixelPreviewNeedsCpuTiles(width, height, view, devicePixelRatio, pixelPreview))
  const backend = oversizedPixelPreview ? 'cpu' : props.backend
  const referenceNavigation = useNavigationZoom(
    view, `${document.id}:${pageId}`,
    !props.paused && props.visible !== false && !animation && !pixelPreview,
  )
  const referenceScheduleOwned = useRef<string | null>(null)
  const referenceSchedulePending = useRef<string | null>(null)
  const referenceScheduleMounted = useRef(false)
  const referenceScheduleRuns = useRef(0)
  const referenceScheduleHolds = useRef(0)
  const referenceNavigationActive = useRef(false)
  referenceNavigationActive.current = referenceNavigation.active
  const referenceHost = useRef<HTMLDivElement>(null)
  const referenceDocument = useRef(document)
  if (referenceDocument.current !== document) {
    referenceDocument.current = document
    referenceScheduleOwned.current = null
  }
  const displayCapability = document.colorManagement &&
    referencePresentationPolicy(renderExecutionPolicy, backend, props.fallbackFrom).requireManaged ? capability : undefined
  const latestCapability = useRef(displayCapability)
  latestCapability.current = displayCapability
  const latestBackend = useRef(backend)
  latestBackend.current = backend
  const displayedRef = useRef<DisplayedFrame | null>(null)
  const hasVisiblePicture = useRef(false)
  const historyEpoch = useRef(0)
  const restoredHistoryDocument = useRef<DesignDocument | null>(null)
  const [, recheckHistoryRestore] = useState(0)
  const retainedFrames = useRef<(DisplayedFrame | null)[]>([null, null, null])
  const statusScope = surfaceStatusScope(document.id, pageId, props.presentationEpoch || 0)
  const [surfaceStatus, setSurfaceStatus] = useState<SurfaceStatus>({
    status: '正在初始化自研渲染内核…', detail: '', error: false,
  })
  // Status, error and detail belong to the document/page/epoch that produced
  // them. A tab switch must never leave the previous document's CPU time and
  // layer count on the new document while its first frame is still pending.
  const currentStatus: SurfaceStatus = surfaceStatus.scope === statusScope
    ? surfaceStatus
    : { status: surfaceStatus.scope === undefined ? '正在初始化自研渲染内核…' : '正在绘制画布…', detail: '', error: false }
  const { status, detail, error } = currentStatus
  const [displayed, setDisplayed] = useState<DisplayedFrame | null>(null)
  const liveCamera = props.requestedView || view
  // Retained exact frames are immutable snapshots. A retained slot may cover
  // the requested document again after undo/redo restores that exact snapshot,
  // without ever reusing a frame from another document revision. A history
  // event authenticates the restored snapshot before its retained pixels show.
  const historyRestored = !props.subscribeHistoryChanges ||
    (!!restoredHistoryDocument.current &&
      authoredPageDocument(document) === authoredPageDocument(restoredHistoryDocument.current))
  const frameContractMatches = (
    frame: DisplayedFrame | null,
    displayedDocument = displayed?.request.document,
    allowHistoryRestore = false,
  ) =>
    !!frame &&
    frame.request.document === document &&
    (frame.request.document === displayedDocument || allowHistoryRestore) &&
    frame.request.options.pageId === pageId &&
    frame.request.epoch === (props.presentationEpoch || 0) &&
    frame.request.backend === backend &&
    frame.request.displayCapability === displayCapability &&
    frame.request.options.grid === grid &&
    !!frame.request.options.checkerboard === !!checkerboard &&
    !!frame.request.options.transparent === !!transparent &&
    (frame.request.options.pixelPreview || 0) === (pixelPreview || 0) &&
    frame.request.options.rasterProfile === rasterProfile &&
    frame.request.options.animation?.clipId === animation?.clipId
  const retainedCandidates = retainedFrames.current.map(frame =>
    frame && frameContractMatches(frame, displayed?.request.document, historyRestored) && !frame.request.preview
      ? { view: frame.view, width: frame.width, height: frame.height } : null)
  // A displayed complete preview belongs in the coverage choice too: after a
  // same-document camera jump the older exact frame is excluded from retention
  // but can still overlap as a thin strip whose coverage would otherwise hide
  // the full-viewport preview. Preview frames stay out of future retention.
  const shownCandidates = retainedCandidates.map((candidate, index) =>
    candidate ?? (displayed?.slot === index && displayed.request.preview && frameContractMatches(displayed)
      ? { view: displayed.view, width: displayed.width, height: displayed.height } : null))
  const shownIndex = coveringReferenceIndex(liveCamera, shownCandidates, width, height, displayed?.slot ?? 0)
  const shown = retainedCandidates[shownIndex] ? retainedFrames.current[shownIndex] : displayed
  useLayoutEffect(() => {
    const camera = liveCamera, frame = shown
    props.onPresentation?.(frame ? {
      view: camera,
      preview: frame !== displayed || !!frame.request.preview || frame.request.viewportView.x !== camera.x ||
        frame.request.viewportView.y !== camera.y || frame.request.viewportView.zoom !== camera.zoom,
      document: frame.request.document,
      ...(frame.request.preview?.move ? { referenceMovePreview: true } : {}),
      pageId: frame.request.options.pageId,
      epoch: frame.request.epoch,
      width: frame.request.visibleWidth,
      height: frame.request.visibleHeight,
      pixelRatio: frame.request.quality,
      managed: frame.managed,
      computeBackend: frame.request.backend,
      grid: frame.request.options.grid,
      checkerboard: frame.request.options.checkerboard,
      transparent: frame.request.options.transparent,
      pixelPreview: frame.request.options.pixelPreview,
      rasterProfile: frame.request.options.rasterProfile,
      animation: frame.request.options.animation,
      displayCapability: frame.request.displayCapability,
    } : null)
  }, [displayed, shown, liveCamera, props.onPresentation])
  // Undo/redo invalidates queued work synchronously with the editor event,
  // before React publishes the replacement document prop. If an external-store
  // subscriber already rendered the replacement snapshot, authored identity
  // (not the Sketch paper projection wrapper) keeps the new request live.
  useEffect(() => props.subscribeHistoryChanges?.(nextDocument => {
    if (nextDocument && authoredPageDocument(latest.current.document) === authoredPageDocument(nextDocument)) {
      restoredHistoryDocument.current = nextDocument
      recheckHistoryRestore(value => value + 1)
      return
    }
    restoredHistoryDocument.current = nextDocument ?? null
    historyEpoch.current++
    pending.current = null
    client.current?.cancelPreview()
  }), [props.subscribeHistoryChanges])
  const pump = useCallback(async () => {
    if (active.current || !client.current) return
    active.current = true
    while (pending.current && alive.current && client.current) {
      const request = pending.current
      pending.current = null
      const runningClient = client.current
      const metrics = surfaceMetrics(
        request.viewportWidth,
        request.viewportHeight,
        request.quality,
        request.preview
          ? { maxPixels: request.preview.maxPixels, maxDimension: Infinity }
          : { maxPixels: Infinity, maxDimension: Infinity },
      )
      request.width = metrics.cssWidth
      request.height = metrics.cssHeight
      request.options = {
        ...request.options,
        width: metrics.pixelWidth,
        height: metrics.pixelHeight,
        previewTileFallback: true,
        view: {
          x: request.camera.x * metrics.ratio,
          y: request.camera.y * metrics.ratio,
          zoom: request.camera.zoom * metrics.ratio,
        },
      }
      const slot = nextReferenceSlot(
        retainedFrames.current.map(frame => frame ? {
          view: frame.view,
          width: frame.width,
          height: frame.height,
          document: frame.request.document,
          preview: !!frame.request.preview,
        } : null),
        displayedRef.current?.slot ?? -1,
        { currentDocument: request.document },
      )
      // Do not compare playback time: while playing, every completed frame can
      // be older than the clock. Epoch/clip checks invalidate seeks/replacement
      // without starving animation; the pending slot keeps the newest sample.
      const sameSample = () => request.preview?.move
        ? moveOwner.current === request.preview.move && request.document.id === latest.current.document.id
        : request.document === latest.current.document
      const current = () =>
        sameSample() && alive.current && !latest.current.paused &&
        client.current === runningClient &&
        request.backend === latestBackend.current &&
        request.displayCapability === latestCapability.current &&
        request.history === historyEpoch.current &&
        request.epoch === (latest.current.presentationEpoch || 0) &&
        presentationMatches({
          document: request.document, pageId: request.options.pageId, epoch: request.epoch,
          view: request.viewportView, width: request.visibleWidth, height: request.visibleHeight,
          pixelRatio: request.quality,
        }, {
          document: request.document, pageId: latest.current.pageId,
          epoch: latest.current.presentationEpoch || 0, view: latest.current.view,
          width: latest.current.width, height: latest.current.height, pixelRatio: latestPixelRatio.current,
        }) &&
        request.options.grid === latest.current.grid &&
        !!request.options.transparent === !!latest.current.transparent &&
        request.options.pixelPreview === (latest.current.pixelPreview || undefined) &&
        request.options.rasterProfile === latest.current.rasterProfile &&
        request.options.animation?.clipId === latest.current.animation?.clipId
      const ensurePresenter = async () => {
        if (
          !request.requireManaged ||
          !allowsColorPresentation(renderExecutionPolicy, request.presentationBackend) ||
          !current() ||
          !managedCanvases.current[slot] ||
          presenters.current[slot] ||
          displayFailure.current
        )
          return
        const canvas = managedCanvases.current[slot]!
        // All retained reference slots share one root device, encode worker
        // and adapter probe through ColorPresenter.fork instead of creating a
        // second GPU device for each slot.
        const root = presenterRoot.current
        if (root) {
          try {
            presenters.current[slot] = root.fork(canvas)
            return
          } catch {
            presenterRoot.current = null
          }
        }
        // A strict CPU launch never loads a module that can request an adapter.
        const { ColorPresenter } = await import('./color-presenter')
        if (!current() || !managedCanvases.current[slot]) return
        const created = await ColorPresenter.create(
          canvas,
          renderExecutionPolicy.hdrCompositing,
          renderExecutionPolicy.gpuAdapterPreference,
        )
        if (!current()) created.dispose()
        else {
          presenterRoot.current = created
          presenters.current[slot] = created
        }
      }
      // Structured, content-free reason whenever this frame degrades from the
      // float display surface to the exact sRGB byte presentation.
      let displayFallback: string | undefined
      let bitmap: ImageBitmap | undefined
      try {
        if (
          request.requireManaged &&
          request.document.colorManagement &&
          allowsColorPresentation(renderExecutionPolicy, request.presentationBackend)
        ) {
          try {
            await ensurePresenter()
          } catch (e) {
            if (current()) {
              displayFailure.current = e instanceof Error ? e.message : String(e)
              displayFallbackReason.current = floatDisplayFailureReason(e)
              displayFallback = displayFallbackReason.current
            }
          }
        }
        if (!current()) continue
        const result = await runningClient.render(
          request.document,
          request.options,
          false,
          request.backend,
          request.requireManaged && allowsColorPresentation(renderExecutionPolicy, request.presentationBackend) &&
            !!request.document.colorManagement &&
            (request.requireManaged || !presenters.current[slot]?.bitmapTransport),
        )
        bitmap = result.bitmap
        const requestedCamera = latest.current.requestedView || latest.current.view
        const sameFile = alive.current && !latest.current.paused &&
          sameSample() &&
          request.options.pageId === latest.current.pageId &&
          request.epoch === (latest.current.presentationEpoch || 0) &&
          request.history === historyEpoch.current &&
          request.backend === latestBackend.current &&
          request.displayCapability === latestCapability.current &&
          request.options.grid === latest.current.grid &&
          !!request.options.checkerboard === !!latest.current.checkerboard &&
          !!request.options.transparent === !!latest.current.transparent &&
          (request.options.pixelPreview || 0) === (latest.current.pixelPreview || 0) &&
          request.options.rasterProfile === latest.current.rasterProfile &&
          request.options.animation?.clipId === latest.current.animation?.clipId
        const acceptFrame = () => {
          const shown = displayedRef.current
          // Only compare coverage against a currently displayed frame from the
          // same document revision and render contract; a stale pre-edit doc_v0
          // bitmap must never veto accepting a freshly rendered doc_v1 frame (#6751).
          const shownSameContent = !!shown &&
            shown.request.document === request.document &&
            shown.request.options.pageId === request.options.pageId &&
            shown.request.epoch === request.epoch &&
            shown.request.backend === request.backend &&
            shown.request.displayCapability === request.displayCapability &&
            shown.request.options.grid === request.options.grid &&
            !!shown.request.options.checkerboard === !!request.options.checkerboard &&
            !!shown.request.options.transparent === !!request.options.transparent &&
            (shown.request.options.pixelPreview || 0) === (request.options.pixelPreview || 0) &&
            shown.request.options.rasterProfile === request.options.rasterProfile &&
            shown.request.options.animation?.clipId === request.options.animation?.clipId
          return sameFile && acceptFinishedReferenceFrame({
            live: requestedCamera,
            finished: request.camera,
            displayed: shownSameContent && shown ? { view: shown.view, width: shown.width, height: shown.height } : null,
            frameWidth: request.width,
            frameHeight: request.height,
            viewportWidth: latest.current.width,
            viewportHeight: latest.current.height,
            renderViewCurrent: current(),
          })
        }
        if (!acceptFrame()) continue
        const el = canvases.current[slot]
        if (!el) break
        // A complete CPU byte frame replaces every pixel synchronously. Keep
        // an equal-sized backing store only for that path. A bitmap may blend
        // with old pixels, and managed presenters own their own surfaces.
        const frameBytes = result.backend === 'cpu' && !request.requireManaged &&
          !request.document.colorManagement && !result.bitmap
          ? referenceFrameBytes(result.bytes, request.options.width, request.options.height)
          : undefined
        if (!frameBytes || el.width !== request.options.width || el.height !== request.options.height) {
          el.width = request.options.width
          el.height = request.options.height
        }
        let colorDisplay = false
        if (
          request.requireManaged &&
          allowsColorPresentation(renderExecutionPolicy, request.presentationBackend) &&
          (result.linear || result.bitmapExtended) &&
          request.document.colorManagement &&
          managedCanvases.current[slot]
        ) {
          try {
            await ensurePresenter()
            if (!acceptFrame()) continue
            const presenter = presenters.current[slot]
            if (presenter) {
              if (result.bitmap && result.bitmapExtended && presenter.bitmapTransport)
                await presenter.presentBitmap(result.bitmap, el.width, el.height)
              else if (result.linear)
                await presenter.present(
                  result.linear,
                  el.width,
                  el.height,
                  request.document.colorManagement,
                )
              else throw new Error('当前浏览器未提供无损浮点显示传输')
              colorDisplay = true
            }
          } catch (e) {
            if (current()) {
              displayFailure.current = e instanceof Error ? e.message : String(e)
              displayFallbackReason.current = floatDisplayFailureReason(e)
              displayFallback = displayFallbackReason.current
            }
            const failed = presenters.current[slot]
            presenters.current[slot] = null
            if (failed === presenterRoot.current) {
              const sibling = presenters.current.find((presenter) => presenter !== null) ?? null
              presenterRoot.current = sibling
            }
            failed?.dispose()
          }
        }
        if (!acceptFrame()) {
          continue
        }
        // A rejected float surface must not leave the previous canvas as the
        // only result. The completed frame still carries its exact SDR byte
        // payload, so present that atomically and record why it degraded.
        if (request.requireManaged && request.document.colorManagement && !colorDisplay)
          displayFallback ??= displayFallbackReason.current ?? 'float-display:unavailable'
        const context = el.getContext('2d', { alpha: !!request.options.transparent, colorSpace: 'srgb' })
        if (!context) throw new Error('无法创建像素显示表面')
        // Presentation only: geometry is compiled in Rust; GPU shaders or Rust CPU rasterize it.
        // An extended bitmap cannot be drawn as exact SDR; prefer the byte
        // payload that was encoded for the SDR presentation path.
        const preferSdrBytes = !colorDisplay && !!request.document.colorManagement && !!result.bitmapExtended
        if (result.bitmap && !preferSdrBytes) {
          if (!colorDisplay) {
            if (request.options.transparent) context.clearRect(0, 0, el.width, el.height)
            context.drawImage(result.bitmap, 0, 0)
          }
        } else if (!colorDisplay)
          context.putImageData(
            new ImageData(frameBytes ?? new Uint8ClampedArray(result.bytes), el.width, el.height, {
              colorSpace: 'srgb',
            }),
            0,
            0,
          )
        el.dataset.displayFallback = displayFallback || ''
        el.dataset.renderer = result.backend
        el.dataset.drawCalls = String(result.drawCalls)
        el.dataset.triangles = String(result.triangles)
        el.dataset.compileMs = result.compileMs.toFixed(2)
        el.dataset.backendMs = result.renderMs.toFixed(2)
        el.dataset.fallback = result.reason || ''
        el.dataset.renderMs = result.milliseconds.toFixed(2)
        el.dataset.animationTime = String(request.options.animation?.timeMs ?? '')
        el.dataset.nodes = String(result.stats.nodes)
        el.dataset.renderScale = String(request.options.view.zoom / request.camera.zoom)
        el.dataset.previewRetries = String(request.budgetAttempts || 0)
        el.dataset.workingTextureBytes = String(result.workingTextureBytes || 0)
        el.dataset.previewTiles = String(result.previewTiles || 0)
        el.dataset.cameraX = String(request.camera.x)
        el.dataset.cameraY = String(request.camera.y)
        el.dataset.cameraZoom = String(request.camera.zoom)
        if (colorDisplay && managedCanvases.current[slot])
          Object.assign(managedCanvases.current[slot]!.dataset, el.dataset)
        const frame = {
          slot,
          view: request.camera,
          width: request.width,
          height: request.height,
          bitmapWidth: request.options.width,
          bitmapHeight: request.options.height,
          revision: request.revision,
          renderer: result.backend,
          renderScale: request.camera.zoom ? request.options.view.zoom / request.camera.zoom : 0,
          managed: colorDisplay,
          request,
        }
        // Both asynchronous HDR presentation and canvas resize happen offscreen.
        // Commit pixels, dimensions, camera transform and visibility together;
        // the next iteration may only reuse the previous front buffer afterwards.
        retainedFrames.current[slot] = frame
        flushSync(() => {
          displayedRef.current = frame
          setDisplayed(frame)
        })
        setSurfaceStatus({
          scope: surfaceStatusScope(request.document.id, request.options.pageId, request.epoch),
          detail: [
            result.reason,
            latest.current.fallbackReason,
            result.description,
            request.document.colorManagement ? displayFailure.current : '',
          ]
            .filter(Boolean)
            .join('；'),
          error: false,
          // `stats.nodes` counts only nodes newly painted by this frame, so a
          // cache hit legitimately reports zero while the page still has
          // layers (#2995). Report the active page's document layer count.
          status: `${result.backend === 'webgpu' ? 'WebGPU' : result.backend === 'webgl2' ? 'WebGL 2' : 'CPU'} · ${result.milliseconds.toFixed(0)} ms · ${documentLayerCount(request.document, request.options.pageId)} 图层${result.reason ? ' · 已降级' : ''}${request.document.colorManagement ? ` · 浮点 · ${colorDisplay ? `${presenters.current[slot]?.space}${presenters.current[slot]?.hdr ? ' HDR' : ' SDR'}` : 'sRGB SDR 预览（HDR/浮点文档数据保留）'}` : ''}`,
        })
      } catch (e) {
        if (current()) {
          // A superseded live preview is not a render failure; the next frame
          // or a newer request owns the canvas status. Never paint the internal
          // cancellation code as a red error while a file opens.
          if (isPreviewCancelledError(e)) continue
          const message = e instanceof Error ? e.message : String(e)
          // The bounded resize/command/mutation/recovery preview is only a head
          // start for the queued exact frame; its refusal must not surface over
          // that exact render. If a recovery preview itself times out, fail
          // closed instead of retrying a larger exact frame behind it.
          if (request.preview) {
            if (isCpuPreviewTimeoutError(message)) {
              if (request.timeoutRetried) {
                request.followUp = undefined
              } else {
                if (request.followUp) request.followUp = { ...request.followUp, timeoutRetried: true }
                continue
              }
            } else {
              continue
            }
          }
          // A native preparation session that retires mid-edit is recoverable:
          // retry once through the exact local engine instead of painting the
          // transport failure over the canvas (#5500). The retry flag bounds it.
          if (!request.preparationRetried && isPreparationTransportError(message)) {
            const nextRequest: Request = pending.current ?? request
            pending.current = { ...nextRequest, preparationRetried: true }
            continue
          }
          const backoffMs = typeof e === 'object' && e !== null &&
            (e as { code?: unknown }).code === 'KERNEL_RESTART_BACKOFF' &&
            typeof (e as { retryAfterMs?: unknown }).retryAfterMs === 'number'
            ? (e as { retryAfterMs: number }).retryAfterMs : undefined
          if (backoffMs !== undefined && !request.backoffRetried && backoffMs > 0 && backoffMs <= 2000) {
            await new Promise<void>(resolve => setTimeout(resolve, backoffMs))
            if (current()) {
              pending.current = { ...(pending.current ?? request), backoffRetried: true }
              continue
            }
          }
          // A cold CPU open, heavy inline prototype preview, or high-zoom pass
          // can trip the worker's 30s watchdog before caches warm (#5791,
          // #5354, #5822). Perform one bounded recovery attempt on a fresh
          // worker—painting a bounded low-density preview first on large
          // viewports so the user sees content promptly, followed by the exact
          // pass—and fail closed if that retry also times out.
          const cpuBackend = request.backend === 'cpu' || renderExecutionPolicy.cpuOnly
          if (cpuBackend && !request.timeoutRetried && isCpuPreviewTimeoutError(message)) {
            const nextExact: Request = { ...(pending.current ?? request), timeoutRetried: true }
            const exactPixels = nextExact.viewportWidth * nextExact.viewportHeight * nextExact.quality * nextExact.quality
            const useRecoveryPreview = !nextExact.preview &&
              !nextExact.options.animation && !nextExact.options.pixelPreview && !nextExact.options.transparent &&
              Number.isFinite(exactPixels) && exactPixels > REFERENCE_RESIZE_PREVIEW_MIN_PIXELS
            if (useRecoveryPreview) {
              pending.current = {
                ...nextExact,
                preview: { maxPixels: REFERENCE_RESIZE_PREVIEW_MAX_PIXELS },
                followUp: nextExact,
              }
            } else {
              pending.current = nextExact
            }
            continue
          }
          const displayMessage = isPreparationTransportError(message)
            ? sanitizePreparationTransportError(message).message : message
          const requestScope = surfaceStatusScope(request.document.id, request.options.pageId, request.epoch)
          if (retainedPressureError(displayMessage)) {
            if (!pending.current && (request.budgetAttempts || 0) < 1)
              pending.current = { ...request, budgetAttempts: (request.budgetAttempts || 0) + 1 }
            if (pending.current) continue
            // A first-frame refusal must still settle the opening request.
            // Only describe a retained picture when this viewport has one.
            const retained = hasVisiblePicture.current
            const firstFrameStatus = isDecodedImageBudgetFailure(displayMessage)
              ? (kernelBudgetFailureText(displayMessage, 'zh-CN', false) ?? '当前视口超出渲染限制，暂时无法显示画面')
              : '当前视口超出渲染限制，暂时无法显示画面'
            setSurfaceStatus(current => ({
              scope: requestScope,
              status: retained ? retainedPreviewStatus(displayMessage) : firstFrameStatus,
              detail: retained && current.scope === requestScope ? current.detail : '',
              error: false,
            }))
            if (!retained) latest.current.onRenderFailure?.(displayMessage)
            continue
          }
          setSurfaceStatus({ scope: requestScope, status: displayMessage, detail: '', error: true })
          latest.current.onRenderFailure?.(displayMessage)
        }
      } finally {
        bitmap?.close()
        if (request.followUp && !pending.current && alive.current &&
            !latest.current.paused && request.history === historyEpoch.current) {
          pending.current = request.followUp
        }
      }
    }
    active.current = false
    // A disposed/replaced client may have completed while a new mount queued work.
    if (pending.current && alive.current && client.current) void pump()
  }, [])
  useEffect(() => {
    alive.current = true
    client.current = (props.referenceFirst
      ? takeWarmImportCanvas(props.navigationInputOwner, props.document.id) : undefined) ?? new KernelClient()
    return () => {
      alive.current = false
      pending.current = null
      retainedFrames.current = [null, null, null]
      client.current?.dispose()
      client.current = null
      presenters.current.forEach((presenter) => presenter?.dispose())
      presenters.current = [null, null, null]
      presenterRoot.current = null
    }
  }, [])
  useEffect(() => {
    if (client.current && props.navigationInputOwner && !props.paused && props.visible !== false)
      return client.current.bindNavigationInput(props.navigationInputOwner)
  }, [props.navigationInputOwner, props.paused, props.visible])
  useEffect(() => {
    if (!props.releaseRetainedSource) return
    const timer = window.setTimeout(() => client.current?.releaseRetainedDocument(), RETAINED_DOCUMENT_RELEASE_MS)
    return () => window.clearTimeout(timer)
  }, [props.releaseRetainedSource])
  useEffect(() => {
    displayFailure.current = null
    displayFallbackReason.current = null
  }, [backend, document.colorManagement, displayCapability, displayEpoch])
  // Same generation the GPU tiles publish: edits move it, camera moves do not.
  // The number is a readiness diagnostic; raster options stay on the request.
  const frameRevision = useRef(0)
  const requestedRevision = useMemo(() => ++frameRevision.current, [
    document, pageId, backend, grid, checkerboard, transparent, pixelPreview, rasterProfile,
    animation?.clipId, props.presentationEpoch, displayCapability,
  ])
  const referenceScheduleKey = navigationPreviewScheduleKey({
    holdEnabled: isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD'),
    active: referenceNavigation.active && !animation && !pixelPreview,
    suspended: referenceNavigation.suspended,
    sampleSequence: referenceNavigation.sample?.sequence,
    zoomingIn: referenceNavigation.zoomingIn,
    zoomingOut: referenceNavigation.zoomingOut,
    panAfterZoomOut: referenceNavigation.panAfterZoomOut,
    panGestureActive: false,
    identity: `${document.id}:${pageId}:${grid}:${checkerboard}:${transparent ? 'transparent:' : ''}${rasterProfile || ''}`,
    revision: requestedRevision,
    width, height, dpr: devicePixelRatio,
    x: view.x, y: view.y, zoom: view.zoom,
  })
  referenceSchedulePending.current = referenceScheduleKey
  useEffect(() => {
    referenceScheduleMounted.current = true
    return () => { referenceScheduleMounted.current = false }
  }, [])
  useEffect(() => {
    const publishCounts = () => {
      const node = referenceHost.current
      if (!node) return
      node.dataset.navigationScheduleRuns = String(referenceScheduleRuns.current)
      node.dataset.navigationScheduleHolds = String(referenceScheduleHolds.current)
    }
    // A CPU/WASM frame cannot be interrupted inside the worker's synchronous
    // raster call. Rejecting it on every wheel frame immediately starts the
    // next request, queuing every superseded full frame ahead of the final
    // one. Let the running frame finish while `pending.current` coalesces the
    // live camera; the drain loop submits only the latest request when it
    // returns. Once navigation is idle, a camera jump or suspension still
    // cancels obsolete work on the faster path.
    const cpuCoalesced = backend === 'cpu' || renderExecutionPolicy.cpuOnly
    const releaseSchedule = () => {
      const owned = referenceScheduleOwned.current
      if (referenceScheduleMounted.current && referenceSchedulePending.current === owned && owned !== null) return
      referenceScheduleOwned.current = null
      if (move && move === moveOwner.current) return
      if (!cpuCoalesced || !referenceNavigationActive.current) client.current?.cancelPreview()
    }
    if (props.paused) {
      pending.current = null
      client.current?.cancelPreview()
      referenceScheduleOwned.current = null
      return
    }
    displayFailure.current = null
    const scheduleKey = referenceSchedulePending.current
    // This bitmap is already CSS-fit to the live camera. A full CPU frame for
    // the same wheel sample is discarded as soon as the next tick moves the view.
    if (navigationPreviewContinues(referenceScheduleOwned.current, scheduleKey)) {
      referenceScheduleHolds.current++
      publishCounts()
      return () => { releaseSchedule() }
    }
    referenceScheduleOwned.current = scheduleKey
    referenceScheduleRuns.current++
    publishCounts()
    setSurfaceStatus(current =>
      current.scope === statusScope && current.error
        ? { scope: statusScope, status: '正在绘制画布…', detail: '', error: false }
        : current
    )
    // Overscan was for translating a previous bitmap. Exact presentation never
    // does that; rendering this unused border can exceed the CPU pixel budget
    // on Retina when the sidebars collapse. Keep every visible device pixel.
    const padding = 0
    const makeRequest = (quality: number, preview?: Request['preview']): Request => {
      const camera = { ...view, x: view.x + padding, y: view.y + padding }
      const presentation = referencePresentationPolicy(renderExecutionPolicy, backend, props.fallbackFrom)
      return {
        presentationBackend: presentation.backend,
        displayCapability,
        requireManaged: presentation.requireManaged,
        visibleWidth: width,
        visibleHeight: height,
        epoch: props.presentationEpoch || 0,
        backend,
        document,
        options: {
          livePreview: true,
          pageId,
          width: 1,
          height: 1,
          view: camera,
          transparent,
          grid,
          checkerboard,
          pixelPreview: pixelPreview || undefined,
          animation,
          rasterProfile,
        },
        camera,
        viewportView: { ...view },
        width: width + 2 * padding,
        height: height + 2 * padding,
        viewportWidth: width + 2 * padding,
        viewportHeight: height + 2 * padding,
        quality,
        ...(preview ? { preview } : {}),
        revision: requestedRevision,
        history: historyEpoch.current,
      }
    }
    const dpr = devicePixelRatio
    if (move) {
      // A move never needs resize, zoom or node-removal classification.
      // In particular avoid walking two large layer trees on each input.
      pending.current = makeRequest(dpr, { maxPixels: 480_000, move })
      void pump()
      return () => { releaseSchedule() }
    }
    const exact = makeRequest(dpr)
    const previous = displayedRef.current
    const retainedGeometry = retainedFrames.current.map(frame =>
      frame && !frame.request.preview && frameContractMatches(frame, previous?.request.document)
        ? { view: frame.view, width: frame.width, height: frame.height } : null)
    const retainedExactForDoc = retainedFrames.current.map(frame =>
      frame && !frame.request.preview && frameContractMatches(frame, document, true)
        ? { view: frame.view, width: frame.width, height: frame.height } : null)
    const previousAuthored = previous ? authoredPageDocument(previous.request.document) : undefined
    const currentAuthored = authoredPageDocument(document)
    const authoredChanged = !!previousAuthored && previousAuthored !== currentAuthored
    const historyRestoreTransition = authoredChanged &&
      !!props.subscribeHistoryChanges &&
      !!restoredHistoryDocument.current &&
      authoredPageDocument(restoredHistoryDocument.current) === currentAuthored
    const exactPixels = width * height * dpr * dpr
    const structuralNodeRemoval = authoredChanged && !historyRestoreTransition &&
      previousAuthored.nodes !== currentAuthored.nodes &&
      Number.isFinite(exactPixels) && exactPixels > REFERENCE_RESIZE_PREVIEW_MIN_PIXELS &&
      documentLayerCount(currentAuthored, pageId) < documentLayerCount(previousAuthored, pageId)
    const previewPixels = referenceResizePreviewMaxPixels({
      requested: view,
      frame: previous ? { view: previous.view, width: previous.width, height: previous.height } : null,
      width,
      height,
      pixelRatio: dpr,
    }) ?? referenceCameraPreviewMaxPixels({
      requested: view,
      frames: retainedGeometry,
      width,
      height,
      pixelRatio: dpr,
      commandCamera: props.commandCamera === true && !animation && !pixelPreview && !transparent,
    }) ?? referenceMutationPreviewMaxPixels({
      requested: view,
      frames: retainedExactForDoc,
      width,
      height,
      pixelRatio: dpr,
      mutationPreviewEligible: (historyRestoreTransition || structuralNodeRemoval) &&
        !animation && !pixelPreview && !transparent,
    })
    if (previewPixels !== undefined) {
      const preview = makeRequest(dpr, { maxPixels: previewPixels })
      preview.followUp = exact
      pending.current = preview
    } else {
      pending.current = exact
    }
    void pump()
    return () => { releaseSchedule() }
  }, [
    document,
    pageId,
    width,
    height,
    view.x,
    view.y,
    view.zoom,
    grid,
    checkerboard,
    transparent,
    pixelPreview,
    animation?.clipId,
    animation?.timeMs,
    rasterProfile,
    props.presentationEpoch,
    displayEpoch,
    displayCapability,
    devicePixelRatio,
    pump,
    backend,
    props.fallbackFrom,
    move,
    props.paused,
    requestedRevision,
    // Every camera change already requests full device resolution. Only an
    // actual sample hold needs to release work on quiet. A timer tick alone
    // must not cancel the last exact CPU frame and start it over.
    props.visible,
    referenceNavigation.suspended,
    referenceScheduleKey,
  ])
  const placed = shown ? frameTransform(liveCamera, shown.view) : { x: 0, y: 0, scale: 1 }
  const scaleOk = !shown || previewCameraScaleWithinLimit(shown.view.zoom, liveCamera.zoom)
  const showPlaced = !shown || showRetainedPreview({
    sourceZoom: shown.view.zoom,
    viewZoom: liveCamera.zoom,
    intersects: previewPlacementIntersects(placed, shown.width, shown.height, width, height),
    replacementCovers: false,
  })
  const { x, y, scale } = showPlaced ? placed : { x: 0, y: 0, scale: 1 }
  const frameValid =
    displayed?.request.document.id === document.id &&
    displayed.request.options.pageId === pageId &&
    displayed.request.epoch === (props.presentationEpoch || 0)
  useLayoutEffect(() => {
    hasVisiblePicture.current = !!frameValid && showPlaced && props.visible !== false
  }, [frameValid, showPlaced, props.visible])
  const detailReady = !!displayed && !displayed.request.preview && presentationMatches({
    document: displayed.request.document, pageId: displayed.request.options.pageId,
    epoch: displayed.request.epoch, view: displayed.request.viewportView,
    width: displayed.request.visibleWidth, height: displayed.request.visibleHeight,
    pixelRatio: displayed.request.quality,
    grid: displayed.request.options.grid,
    checkerboard: displayed.request.options.checkerboard,
    transparent: displayed.request.options.transparent,
    pixelPreview: displayed.request.options.pixelPreview,
    rasterProfile: displayed.request.options.rasterProfile,
    animation: displayed.request.options.animation,
    displayCapability: displayed.request.displayCapability,
  }, { document, pageId, epoch: props.presentationEpoch || 0, view: props.requestedView || view, width, height, pixelRatio: devicePixelRatio,
    grid, checkerboard, transparent, pixelPreview, rasterProfile, animation, displayCapability })
  return (
    <div ref={referenceHost} className="kernel-reference"
      data-navigation-schedule-runs={referenceScheduleRuns.current}
      data-navigation-schedule-holds={referenceScheduleHolds.current}
      data-navigation-zoom-active={String(referenceNavigation.active)}
      data-detail-ready={String(detailReady && !error && props.visible !== false)}
      data-camera-x={shown?.request.viewportView.x}
      data-camera-y={shown?.request.viewportView.y}
      data-camera-zoom={shown?.request.viewportView.zoom}
      data-reference-held={shown && displayed && shown.slot !== displayed.slot ? 'wider' : 'latest'}
      data-pixel-ratio={displayed?.request.quality}
      data-revision={displayed?.revision ?? 0}
      data-requested-revision={requestedRevision}
      data-renderer={displayed?.renderer ?? ''}
      data-bitmap-width={displayed?.bitmapWidth ?? 0}
      data-bitmap-height={displayed?.bitmapHeight ?? 0}
      data-frame-width={displayed?.width ?? 0}
      data-frame-height={displayed?.height ?? 0}
      data-render-scale={displayed?.renderScale ?? 0}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {!transparent && <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          background: document.pages.find((page) => page.id === pageId)?.background || '#f5f5f5',
          visibility: props.visible === false ? 'hidden' : 'visible',
        }}
      />}
      {[0, 1, 2].flatMap((slot) =>
        [false, true].map((managed) => {
          const activeSlot = !!frameValid && shown?.slot === slot
          const visible = props.visible !== false && activeSlot && shown?.managed === managed
          return (
            <canvas
              key={transparent ? `${slot}:${managed}:transparent` : `${slot}:${managed}`}
              ref={(element) => {
                ;(managed ? managedCanvases : canvases).current[slot] = element
              }}
              className={activeSlot ? 'kernel-surface' : 'kernel-surface-buffer'}
              aria-label={managed
                ? (locale === 'en' ? 'Wide-gamut HDR output' : '广色域 HDR 显示输出')
                : (locale === 'en' ? 'Vector renderer output' : '自研矢量渲染输出')}
              aria-hidden={!visible}
              data-frame-visible={String(visible && showPlaced && scaleOk)}
              data-preview-upscale-rejected={String(!!displayed && !scaleOk)}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                pointerEvents: 'none',
                width: shown?.width || width,
                height: shown?.height || height,
                transformOrigin: '0 0',
                transform: showPlaced ? `translate(${x}px,${y}px) scale(${scale})` : '',
                visibility: visible && showPlaced ? 'visible' : 'hidden',
              }}
            />
          )
        }),
      )}
      {!props.paused && (!props.suppressLoadingPlaceholder || error) && <div
        className={`kernel-status ${error ? 'error' : ''}`}
        role="status"
        title={presentKernelStatus(error ? (detail || status) : detail, locale, { document: props.document, pageId: props.pageId })}
        style={{
          position: 'absolute',
          right: 14,
          top: 'var(--kernel-status-top, 12px)',
          fontSize: 10,
          color: error ? '#bd3b54' : 'var(--kernel-status-ink, #777c8e)',
          pointerEvents: 'none',
          zIndex: 4,
        }}
      >
        {presentKernelStatus(status, locale, { document: props.document, pageId: props.pageId })}

      </div>}
    </div>
  )
}

type ShownFrame = { frame: PresentedFrame; backend: 'gpu' | 'cpu'; computeBackend: BackendPreference }
/** Whether a shown frame belongs to the document a surface is asked to display now. */
function showsDocument(shown: ShownFrame | null, props: SurfaceProps) {
  return !!shown && shown.frame.document.id === props.document.id && shown.frame.pageId === props.pageId &&
    shown.frame.epoch === (props.presentationEpoch || 0)
}
/** The enabled CPU reference owns an exact frame in the current document scope. */
function referenceDisplays(shown: ShownFrame | null, props: SurfaceProps, enabled: boolean) {
  return enabled && !!shown && shown.backend === 'cpu' && shown.computeBackend === 'cpu' && showsDocument(shown, props)
}
/** Launch policy: the GPU has not displayed this document yet. */
function gpuPending(shown: ShownFrame | null, props: SurfaceProps, referenceFirst: boolean) {
  return referenceFirst && !(shown?.backend === 'gpu' && showsDocument(shown, props))
}

export function KernelSurface(props: SurfaceProps) {
  const { locale, tr } = useProfessionalDialogText()
  // Screen density and the file's export supersampling are separate contracts.
  const [backend] = useState<BackendPreference>(backendPreference)
  const [fallback, setFallback] = useState<{
    reason: string; from: BackendPreference; committed: boolean
  } | null>(null)
  const [presented, setPresented] = useState<ShownFrame | null>(null)
  const [previewed, setPreviewed] = useState<PresentedFrame | null>(null)
  const [gpuSelection, setGpuSelection] = useState<{
    identity: string; documentId: string; pageId: string; epoch: number
  }>()
  const dpr = useDevicePixelRatio()
  const capability = useDisplayCapability()
  const externalClipId = useLiveAnimationClipId(props.animationSource)
  const animation = useMemo(
    () => props.animation ?? (externalClipId ? { clipId: externalClipId, timeMs: 0 } : undefined),
    [props.animation, externalClipId],
  )
  if (animation && animation !== props.animation) props = { ...props, animation }
  const directReference = effectiveBackend(renderExecutionPolicy, backend) === 'cpu' ||
    !!props.animation || !!props.pixelPreview || !!props.transparent
  const target = fallback || directReference ? 'cpu' : 'gpu'
  // Launch policy of the host: until the GPU displays this document, the exact
  // CPU reference may show it while the first GPU programs compile. A host
  // whose reference and GPU displays take different capabilities keeps the GPU
  // as the only display.
  const referenceFirst = target === 'gpu' && gpuColdStartReference && (!props.document.colorManagement ||
    referencePresentationPolicy(renderExecutionPolicy, 'cpu', backend).requireManaged ===
      referencePresentationPolicy(renderExecutionPolicy, backend).requireManaged)
  // CPU-only launches and committed fallbacks never enter referenceFirst.
  // Keep the same move path after takeover without enabling it for auxiliary
  // surfaces or for a fallback still waiting on its first exact frame.
  const referenceMoves = referenceDisplays(presented, props, referenceFirst || (
    target === 'cpu' && (!fallback || fallback.committed) && !props.animation &&
    !props.pixelPreview && !props.transparent && desktopBridge()?.platform === 'win32'))
  if (!props.rasterProfile) props = { ...props, rasterProfile: canvasSamplingProfile(
    renderExecutionPolicy, props.document.rasterProfile || (props.document.colorManagement ? 'figma' : 'analytic'),
    target === 'cpu' ? 'cpu' : backend, !!props.document.colorManagement, props.pixelPreview,
  ) }
  const displayCapability = props.document.colorManagement && referencePresentationPolicy(
    renderExecutionPolicy, fallback ? 'cpu' : backend, fallback?.from,
  ).requireManaged ? capability : undefined
  // Camera input supersedes unfinished plans. The progressive surface moves
  // its completed tiles immediately while the latest exact camera is
  // refined; completion remains separate from the live preview camera.
  const contract = useMemo(() => ({}), [props.document, props.pageId, props.width, props.height,
    props.grid, props.checkerboard, props.transparent, props.pixelPreview, props.rasterProfile, props.presentationEpoch,
    props.animation, backend, target, dpr, displayCapability])
  const renderView = props.view
  const [failedPresentation, setFailedPresentation] = useState<{ contract: object; view: SurfaceProps['view']; reason?: string } | null>(null)
  const latest = useRef({ props, backend, fallback, dpr, target, displayCapability, contract, renderView, presented, referenceFirst, referenceMoves })
  latest.current = { props, backend, fallback, dpr, target, displayCapability, contract, renderView, presented, referenceFirst, referenceMoves }
  const onRenderFailure = useCallback((reason?: unknown) => {
    const current = latest.current
    const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : undefined
    setFailedPresentation({ contract: current.contract, view: current.renderView, ...(message ? { reason: message } : {}) })
    current.props.onRenderFailure?.(reason)
  }, [])
  const onFallback = useCallback((reason: string) => {
    const current = latest.current
    // Under the launch policy the exact reference may already display this
    // document: the budget then only releases the GPU surface.
    setFallback((old) => old || { reason, from: current.backend,
      committed: referenceDisplays(current.presented, current.props, current.referenceFirst) })
  }, [])
  const onGpuPresentation = useCallback((frame: PresentedFrame | null) => {
    const current = latest.current
    if (current.target !== 'gpu' || (frame?.computeBackend && frame.computeBackend !== current.backend)) return
    // A displayed interaction bitmap can replace its chrome while the exact
    // content receipt still describes the previous document revision.
    if (frame && frame.document.id === current.props.document.id && frame.pageId === current.props.pageId &&
        frame.epoch === (current.props.presentationEpoch || 0)) {
      const { gpuSelectionIdentity: identity, document: { id: documentId }, pageId, epoch } = frame
      setGpuSelection(previous => !identity ? undefined :
        previous?.identity === identity && previous.documentId === documentId &&
        previous.pageId === pageId && previous.epoch === epoch ? previous : { identity, documentId, pageId, epoch })
    }
    if (frame?.preview) {
      const requested = { ...current.props, epoch: current.props.presentationEpoch || 0,
        pixelRatio: current.dpr, displayCapability: current.displayCapability }
      if (!referenceDisplays(current.presented, current.props, current.referenceFirst) &&
          presentationContentMatches(frame, requested)) setPreviewed(frame)
      return
    }
    const requested = { ...current.props, view: current.renderView, epoch: current.props.presentationEpoch || 0, pixelRatio: current.dpr, displayCapability: current.displayCapability }
    if (frame && presentationMatches(frame, requested)) {
      setPresented({ frame, backend: 'gpu', computeBackend: current.backend })
      setPreviewed(null)
      setFailedPresentation(null)
    } else if (frame && presentationContentMatches(frame, requested)) {
      // A late native frame still owns the displayed coordinates, but only
      // the in-flight exact camera may advance the completed-frame baseline.
      setPreviewed({ ...frame, preview: true })
    }
  }, [])
  const onReferencePresentation = useCallback((frame: PresentedFrame | null) => {
    const latestNow = latest.current
    const { props: current, fallback: transition, dpr: pixelRatio, target, backend: preference } = latestNow
    // Launch policy: until the GPU displays this document, the exact CPU reference may.
    const first = target === 'gpu' && gpuPending(latestNow.presented, current, latestNow.referenceFirst)
    if (target !== 'cpu' && !first) return
    const tiledPixelPreview = !!current.pixelPreview && pixelPreviewNeedsCpuTiles(
      current.width, current.height, current.view, pixelRatio, current.pixelPreview)
    const compute = transition ? 'cpu' : target === 'cpu' ? (tiledPixelPreview ? 'cpu' : preference) : 'cpu'
    if (frame?.computeBackend && frame.computeBackend !== compute) return
    if (frame?.preview) {
      if (frame.referenceMovePreview) {
        if (latestNow.referenceMoves && current.interaction?.active && current.interaction.gestureKind === 'move' &&
            frame.document.id === current.document.id && frame.pageId === current.pageId &&
            frame.epoch === (current.presentationEpoch || 0)) setPreviewed(frame)
        return
      }
      if (!first && (!transition || transition.committed) && presentationMatches(frame, { ...current,
        epoch: current.presentationEpoch || 0, pixelRatio, displayCapability: latestNow.displayCapability })) {
        setPreviewed(frame)
        setFailedPresentation(null)
      }
      return
    }
    const requested = { ...current, view: latestNow.renderView, epoch: current.presentationEpoch || 0, pixelRatio, displayCapability: latestNow.displayCapability }
    if (transition || first) {
      const managed = !!current.document.colorManagement && referencePresentationPolicy(
        renderExecutionPolicy, 'cpu', transition ? transition.from : preference,
      ).requireManaged
      if (!canReplaceFallback(frame, requested, managed, !!frame?.managed)) return
      if (transition && !transition.committed) setFallback((old) => old && { ...old, committed: true })
    }
    if (frame && presentationMatches(frame, requested)) {
      setPresented({ frame, backend: 'cpu', computeBackend: compute })
      setPreviewed(null)
      setFailedPresentation(null)
    }
  }, [])
  const requested = { ...props, epoch: props.presentationEpoch || 0, pixelRatio: dpr, displayCapability }
  const frame = presented?.frame
  const sameIdentity = frame?.document.id === props.document.id && frame.pageId === props.pageId &&
    frame.epoch === (props.presentationEpoch || 0)
  const tiledPixelPreview = !!props.pixelPreview && pixelPreviewNeedsCpuTiles(props.width, props.height, props.view, dpr, props.pixelPreview)
  const targetCompute = fallback || tiledPixelPreview ? 'cpu' : backend
  // While the CPU reference covers the GPU surface, a hidden GPU preview
  // cannot replace the visible camera or invalidate a complete CPU frame.
  const liveReference = referenceDisplays(presented, props, referenceFirst)
  const referencePreview = referenceMoves && previewed?.referenceMovePreview && previewed.computeBackend === 'cpu' &&
    previewed.document.id === props.document.id && previewed.pageId === props.pageId &&
    previewed.epoch === (props.presentationEpoch || 0)
  const visualFrame = referencePreview ? previewed : !liveReference && previewed && previewed.computeBackend === targetCompute && presentationContentMatches(previewed, requested)
    ? previewed : sameIdentity ? frame : null
  const holding = sameIdentity && (presented?.backend !== target || presented.computeBackend !== targetCompute)
  const renderProps: SurfaceProps = { ...props, view: renderView, requestedView: props.view, onRenderFailure }
  const heldProps: SurfaceProps = frame ? { ...props, ...frame, presentationEpoch: frame.epoch, grid: !!frame.grid, checkerboard: !!frame.checkerboard } : props
  const holdGpu = !!holding && presented?.backend === 'gpu'
  const holdReference = !!holding && presented?.backend === 'cpu'
  const gpuSelectionIdentity = visualFrame && (holdGpu || target === 'gpu' && !holdReference) && gpuSelection &&
    gpuSelection.documentId === visualFrame.document.id && gpuSelection.pageId === visualFrame.pageId &&
    gpuSelection.epoch === visualFrame.epoch ? gpuSelection.identity : undefined
  const publishedFrame = useMemo(() => referenceMoves && visualFrame ? { ...visualFrame, referenceMoves: true, preparingGpu: liveReference }
    : !visualFrame || visualFrame.gpuSelectionIdentity === gpuSelectionIdentity ? visualFrame
    : { ...visualFrame, gpuSelectionIdentity }, [visualFrame, gpuSelectionIdentity, referenceMoves, liveReference])
  useLayoutEffect(() => {
    props.onPresentation?.(publishedFrame || null)
  }, [publishedFrame, props.onPresentation])
  const renderFailed = failedPresentation?.contract === contract &&
    failedPresentation.view.x === props.view.x && failedPresentation.view.y === props.view.y &&
    failedPresentation.view.zoom === props.view.zoom
  // An out-and-back gesture can match the previous exact camera while the
  // canvas still displays a projected image. Only the visible frame can settle.
  const ready = !visualFrame?.preview && !renderFailed && !props.interactionPreview && (!holding || liveReference) && !(fallback && !fallback.committed) &&
    presentationMatches(frame || null, requested)
  const presentationState = renderFailed ? 'error' : ready ? 'ready' : visualFrame ? 'preview' : 'loading'
  const identifiedFrame = sameIdentity ? frame : undefined
  const gpuSources = new Set<BackendPreference>(target === 'gpu' ? [backend] : [])
  const referenceSources = new Set<BackendPreference>(target === 'cpu' ? [targetCompute] : [])
  if (holdGpu) gpuSources.add(presented!.computeBackend)
  if (holdReference) referenceSources.add(presented!.computeBackend)
  // Launch policy: until something displays this document, the exact CPU reference may.
  if (referenceFirst && !sameIdentity) referenceSources.add('cpu')
  // While that reference is mounted its status describes the displayed canvas.
  const referenceStatusOwns = target === 'gpu' && referenceSources.has('cpu')
  return (
    <div className="kernel-presentation"
      aria-busy={!ready && !renderFailed}
      data-fallback-phase={fallback ? fallback.committed ? 'cpu' : 'pending' : 'none'}
      data-fallback-reason={fallback?.reason}
      data-presentation-backend={sameIdentity ? presented?.backend : 'none'}
      data-presentation-ready={String(ready)}
      data-presentation-state={presentationState}
      data-displayed-document={identifiedFrame?.document.id}
      data-displayed-epoch={identifiedFrame?.epoch}
      data-camera-x={identifiedFrame?.view.x} data-camera-y={identifiedFrame?.view.y} data-camera-zoom={identifiedFrame?.view.zoom}
      data-preview-active={String(!!visualFrame?.preview)}
      data-visual-camera-x={visualFrame?.view.x} data-visual-camera-y={visualFrame?.view.y}
      data-pixel-ratio={identifiedFrame?.pixelRatio}
      data-display-capability={identifiedFrame?.displayCapability}
      data-requested-display-capability={displayCapability}
      data-requested-document={props.document.id} data-requested-epoch={props.presentationEpoch || 0}
      data-requested-camera-x={props.view.x} data-requested-camera-y={props.view.y}
      data-requested-camera-zoom={props.view.zoom} data-requested-pixel-ratio={dpr}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {/* Workspace chrome only: never paint this into a content canvas or
          document/export pixels. Transparent pages and a cold/failed renderer
          must still have a stable, opaque surface beneath their content,
          unless the caller explicitly requests transparent overlay compositing. */}
      {!props.transparent && <div className="kernel-workspace-backdrop" aria-hidden="true"
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundColor: 'var(--workspace-canvas, #f5f5f5)' }} />}
      {[...gpuSources].map((source) => {
        const held = holdGpu && presented?.computeBackend === source
        return <ProgressiveSurface key={`gpu:${source}`}
          {...(held ? heldProps : renderProps)}
          // Keep warming the last complete page instead of cancelling it on
          // every drag sample. Only a current exact frame can take over.
          document={liveReference && frame && props.interaction?.active && props.interaction.gestureKind === 'move'
            ? frame.document : (held ? heldProps : renderProps).document}
          locale={locale}
          // Keep the replacement drawable under the retained source during handoff.
          backend={source} paused={held || !!props.paused} releaseRetainedSource={held ? false : props.releaseRetainedSource} visible={true}
          statusHidden={referenceStatusOwns} referenceFirst={referenceFirst}
          // A covered compositor cannot display its private transform patches.
          // Leave edits on the visible CPU canvas until GPU takeover.
          interaction={referenceFirst && referenceStatusOwns ? undefined : props.interaction}
          onPresentation={onGpuPresentation}
          onFallback={onFallback}
        />
      })}
      {[...referenceSources].map((source) => {
        // Launch policy: the reference that displays while the GPU prepares
        // stays live, and its own failure does not fail the GPU target.
        const first = referenceFirst && source === 'cpu'
        const live = first && liveReference
        // Never re-feed the previous immutable revision through heldProps: an
        // edit keeps the same file id, so the CPU surface must receive the new
        // document props and replace its displayed frame (#5506).
        const held = holdReference && presented?.computeBackend === source && !live &&
          frame?.document === props.document
        return <ReferenceSurface key={`reference:${source}`}
          {...(held ? heldProps : first ? { ...renderProps, onRenderFailure: undefined } : renderProps)}
          paused={held || !!props.paused}
          releaseRetainedSource={held ? false : props.releaseRetainedSource}
          fallbackReason={fallback?.reason}
          interaction={referenceMoves && source === 'cpu' && !held ? props.interaction : undefined}
          referenceFirst={first}
          fallbackFrom={fallback?.from ?? (first ? backend : undefined)}
          visible={held || live || (!holding && (!fallback || fallback.committed))}
          backend={source}
          onPresentation={onReferencePresentation}
        />
      })}
      {!visualFrame && renderFailed && <div className="kernel-first-frame" role="status" aria-live="polite" aria-atomic="true"
        style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
          pointerEvents: 'none', fontSize: 12, color: '#bd3b54', padding: '0 24px', textAlign: 'center' }}>
        {(failedPresentation?.reason && firstFrameFailureText(failedPresentation.reason, locale)) || tr('画布暂未绘制完成')}
      </div>}
    </div>
  )
}
