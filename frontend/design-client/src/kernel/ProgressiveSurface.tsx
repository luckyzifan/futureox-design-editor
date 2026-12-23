import { committedViewport, retiresNavigationPreview } from './committed-viewport'
import { useLazyRef } from '../use-lazy-ref'
import { isHardwareAdapterDescription } from './hardware-adapter-description'
import { planAdaptivePanTiles } from './adaptive-pan-tiles'
import { navigationOverview, overviewWarmBatch } from './navigation-overview'
import { isKernelErrorCode, KERNEL_ERROR_CODES } from './error-codes'
import { NavigationIntentOwner } from './navigation-intent-owner'
import { NativeNavigationHandoff, reusableNativeNavigationPreview, type NativeNavigationCapture } from './native-navigation-handoff'
import { NavigationBudgetLatch } from './navigation-budget-latch'
import { NavigationRefinementScheduler, navigationRefinementBudgetMs } from './navigation-refinement'
import { navigationPreviewContinues, navigationPreviewScheduleKey } from './navigation-preview-schedule'
import { isOptInFlagEnabled } from './render-flag-policy'
import { NavigationCost } from './navigation-cost'
import { initializeKernelModule } from './module'
import { shouldAllowTransientDeviceRecovery, shouldUseExactCpuFallback } from './cpu-fallback'
import { renderFailureFields } from './render-failure-telemetry'
import { isRecoverablePreviewBudget } from './preview-budget-recovery'
import { allowsResidentSdr, usesDesktopDisplay, usesProgressiveNativeRepair } from './render-policy'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLiveAnimationSample } from '../live-animation-preview'
import type { SurfaceProps, PresentedFrame } from './Surface'
import { KernelClient, RETAINED_DOCUMENT_RELEASE_MS, currentTileSchedulePolicy, renderExecutionPolicy, type TileDamage, type TileResult } from './client'
import { takeWarmImportCanvas } from './import-canvas-warmup'
import { paintDamageIntersects } from './paint-damage'
import { rgba8ImageData } from './rgba8-image-data'
import { computeLocalizedDocumentDamage, tileOutsideDamage } from './tile-damage-reuse'
import { recordRenderDiagnostic, renderDiagnosticError, renderDiagnostics } from './render-diagnostics'
import type { BackendPreference } from './gpu/types'
import type { ColorPresenter } from './color-presenter'
import { FloatDisplayError, floatDisplayFailureReason } from './float-canvas-configuration'
import { bridgeDisplayCapability } from './host-display-policy'
import { displayPresentationPlan } from './display-presentation-plan'
import { TILE_SIDE, budgetTileLimit, displayTileBudget, lodBucketScale, tilesCoverBounds, type RasterTile } from './tile-cache'
import { clipAlignedTile, planTilesAligned, planTilesWithPrefetchRim, tilePrefetchRings } from './tile-plan-aligned'
import { preservesNativePanPhase, canvasLodScale, canvasRasterPlan, canvasRasterPhaseMatches, canvasSamplingScale, motionRasterScale, nativeTileMotionScale, gestureRasterScale, gestureViewportCapture } from './canvas-raster-plan'
import { needsEffectViewport, pageHasFilteredContent, pageHasSketchBackdrop } from './canvas-effect-sampling'
import { scenePoseSource } from '../pose-document'
import { frameTransform, presentationMatches, useDevicePixelRatio, useDisplayCapability } from './presentation'
import { LodSnapshotCache } from './lod-snapshot-cache'
import { viewportPreviewRole } from './frame-handoff'
import { acceptFrameClarity } from './frame-acceptance'
import { MAX_PREVIEW_SCALE_RATIO, previewCameraScaleWithinLimit, tileHasNativePhase, tileIntersectsView, tilePlacementAtView, tilePreviewContractMatches } from './tile-preview'
import { presentKernelStatus } from '../canvas-status-label'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import { fitBounds, MAX_CANVAS_ZOOM, type CanvasCamera } from '../canvas-camera'
import { boundsContain, intersectBounds } from './page-translation'
import { useRasterDensity } from './use-raster-density'
import { useZoomActivity, useCameraActivity } from './use-zoom-activity'
import { useSharpZoomActivity } from './use-sharp-zoom-activity'
import { useNavigationZoom } from './use-navigation-zoom'
import { inFlightPreviewCancelRatio, navigationPreviewDensity, zoomDetailInsteadOfViewportPreview } from './navigation-zoom'
import { focusTileDuringZoom, focusTilesDuringZoom, hasCachedMaximumZoomCoverage } from './zoom-underlay'
import { captureMostlyOffscreen, coversOutwardPreview, deferCoveredOutwardPreview, liveNavigationCapture, navigationCoverageBounds, navigationCoverageTiles, navigationHasCoverage, navigationCoverageFlight, navigationReadyDensity, previewUnderlayHides, retainedPressureError, retainedPreviewStatus, ZOOM_OUT_DETAIL_MIN_ZOOM, type NavigationCoverageFlight } from './navigation-coverage'
import { RenderMailbox } from './render-mailbox'
import { scheduleRasterMaintenance } from './idle-raster-maintenance'
import { panPrefetch } from './pan-prefetch'
import { tilePrepareViewport, tileBatchPrepareViewport } from './tile-prepare-viewport'
import { TileCompositeSurface } from './TileCompositeSurface'
import { ResidentCompositeSurface, type ProjectedPageOverview } from './ResidentCompositeSurface'
import { isolatedSrgbBoard } from './page-translation'
import { clippedBoardPrefetch, clippedBoardSource, clippedCommitTiles, tileOnBoardLattice } from './clipped-board-drag'
import { PresentationOwnership } from './presentation-ownership'
import { PageResidencyCache, pageResidencyScope, prioritizePageResidents } from './page-residency-cache'
import { DocumentResidencyCache, documentResidencyScope } from './document-residency-cache'
import { subscribeMemoryReclaim } from './memory-reclaim-bus'
import { pageEditScope } from '../page-edit-scope'
import { captureImmutable, immutableDocument, projectedNode, tableIdentity } from '../immutable-document'
import { equalValue } from '../document-patch'
import { BitmapRetirement } from './bitmap-retirement'
import { estimatedTileResidencyBytes, TileResidencyLedger, PAGE_MEMORY_POLICIES, pageResidencyBudget } from './page-memory-policy'
import { useRenderMemoryTier } from '../page-memory-preference'
import { isDisplayBudgetError } from './gpu/display-budget'
import { progressiveTileLayer } from './progressive-quality'
import { hasRetainedOverview, completeViewportBacking } from './overview-coverage'
import { allowsReducedSampling } from './render-quality'
import { sharpZoomScale, usesSharpZoom } from './gpu/sharp-zoom-policy'
import { CoverageRetention, hasNativeViewportSamples } from './coverage-retention'
import { visibleCompositeContributors, touchCompositeContributors, type CompositeCacheFrame, type CompositeCacheOwner } from './composite-cache-use'
import { isTileAdmissionBudgetError, planTileAdmission, residentTiles, retireRejectedTile, HandledTileDeliveryError,
  replacementTileBudget, tileAdmissionDiagnostic, TileAdmissionTracker, type TileAdmissionDiagnostic } from './tile-admission'
import { CompositeFrameWitness } from './composite-frame-witness'
import { prioritizeUncoveredTiles } from './coverage-priority'
import { selectCoverageUnderlay, selectSharperCoverage } from './coverage-stack'
import {
  prioritizeTileFill,
  rafTileFrameDriver,
  TileFillScheduler,
  tileFrameBudgetOptions,
  type TileFillCounters,
} from './tile-scheduler'
import { patternCameraPeriod, snapPatternAxis, tileComputationDependsOnCamera, tileComputationKey } from './tile-computation-key'
import { captureViewportPreview, reusableViewportPreview, viewportPreviewDeviceKey, viewportPreviewKey,
  type ViewportPreviewCacheEntry, type ViewportPreviewDevice, type ViewportPreviewIdentity } from './viewport-preview-cache'

let nextTerminalQualitySequence = 0
const NATIVE_HISTORY_MIN_SETTLE_MS = 1000

import { historyViewportMatches, nativeHistoryFrame, selectionSubtreeExceeds, tileWorldRect, type DisplayFrame, type PaintedTile } from './resident-frame-history'
export { tileWorldRect }

type DisplayOwner = {
  acquire: (canvas: HTMLCanvasElement) => Promise<ColorPresenter>
  dispose: () => void
}
function displayOwner(): DisplayOwner {
  let root: Promise<ColorPresenter> | undefined,
    disposed = false
  return {
    async acquire(canvas) {
      if (disposed) throw new Error('Display closed')
      root ??= import('./color-presenter').then(async ({ ColorPresenter }) => {
        const presenter = await ColorPresenter.create(
          document.createElement('canvas'),
          renderExecutionPolicy.hdrCompositing,
          renderExecutionPolicy.gpuAdapterPreference,
        )
        if (disposed) {
          presenter.dispose()
          throw new Error('Display closed')
        }
        return presenter
      })
      const pending = root
      try {
        return (await pending).fork(canvas)
      } catch (error) {
        // A rejected creation or lost shared device must not poison every
        // later request. Published forks keep their own reference while this
        // owner's failed root is retired; the current request still fails.
        if (root === pending) root = undefined
        void pending.then((presenter) => presenter.dispose(), () => {})
        throw error
      }
    },
    dispose() {
      disposed = true
      void root?.then(
        (p) => p.dispose(),
        () => {},
      )
    },
  }
}
const Tile = memo(function Tile({
  tile,
  color,
  owner,
  onReady,
  onGone,
  onError,
  onDisplayFailure,
  frame,
  active,
  layer,
  placement,
  underlay,
  publishLod,
  locale,
}: {
  locale: InterfaceLocale
  tile: PaintedTile
  color: SurfaceProps['document']['colorManagement']
  owner: DisplayOwner
  onReady: (id: string, serial: number, managed: boolean) => void
  onGone: (id: string, serial: number) => void
  onError: (id: string, serial: number, message: string) => void
  onDisplayFailure: (error: FloatDisplayError) => void
  frame: DisplayFrame | null
  active: boolean
  /** Completed-frame base, coarse fill, and current precision respectively. */
  layer?: number
  /** Temporary CSS geometry for completed or refining pixels, computed from
   * the live camera independently of the last committed exact frame. */
  placement?: { left: number; top: number; width: number; height: number }
  /** Per-tile coarse underlay (blitFromSourceTexture equivalent): the exact
   * tile shows its covering coarse bitmap until its own bytes land. */
  underlay?: { canvas: HTMLCanvasElement; sx: number; sy: number; sw: number; sh: number }
  /** The owner copies this producer canvas synchronously into an immutable
   * revision-scoped snapshot before the tile can unmount. */
  publishLod?: (revision: number, key: string, canvas: HTMLCanvasElement) => void
}) {
  const sdr = useRef<HTMLCanvasElement>(null),
    under = useRef<HTMLCanvasElement>(null),
    hdr = useRef<HTMLCanvasElement>(null)
  // Mipmap exact tiles carry pixels at their bucket scale, which can sit above
  // the committed frame's camera: committed placement maps tile device pixels
  // into the frame's CSS space by that ratio (identity when they match).
  const frameRatio = frame ? (frame.view.zoom * frame.dpr) / tile.zoom : 1
  const [ready, setReady] = useState<'sdr' | 'hdr' | null>(null)
  useLayoutEffect(() => {
    if (!underlay) return
    const canvas = under.current
    if (!canvas) return
    if (canvas.width !== tile.width) canvas.width = tile.width
    if (canvas.height !== tile.height) canvas.height = tile.height
    // The underlay only ever carries SDR byte frames (encoded sRGB primaries),
    // so it stays tagged `srgb`. The float presentation surface is the only one
    // that encodes into the host's wide-gamut space.
    const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' })
    if (!context) return
    context.imageSmoothingEnabled = false
    context.drawImage(
      underlay.canvas,
      underlay.sx, underlay.sy, underlay.sw, underlay.sh,
      0, 0, tile.width, tile.height,
    )
  }, [underlay, tile.width, tile.height])
  useEffect(() => {
    let alive = true,
      presenter: ColorPresenter | undefined
    const releasePresenter = () => {
      presenter?.dispose()
      presenter = undefined
    }
    void (async () => {
      try {
        let managed = false
        if (color) {
          if (!tile.linear) throw new Error('缺少浮点瓦片数据')
          presenter = await owner.acquire(hdr.current!)
          if (!alive) return
          await presenter.present(tile.linear, tile.width, tile.height, color)
          managed = true
        }
        if (!alive) return
        if (!managed) {
          const canvas = sdr.current!
          if (canvas.width !== tile.width) canvas.width = tile.width
          if (canvas.height !== tile.height) canvas.height = tile.height
          // SDR byte frame only: the worker emits sRGB-encoded bytes unless the
          // float/HDR presentation path produced this tile, in which case the
          // ColorPresenter (above) owns the presentation-space canvas instead.
          const context = canvas.getContext('2d', { alpha: true, colorSpace: 'srgb' })
          if (!context) throw new Error('无法创建瓦片表面')
          // Worker-decoded bitmaps keep the main thread to a GPU blit; the
          // byte fallback covers workers without ImageBitmap decoding.
          if (tile.bitmap) context.drawImage(tile.bitmap, 0, 0)
          else
            context.putImageData(rgba8ImageData(tile.bytes, tile.width, tile.height), 0, 0)
        }
        if (alive) {
          if (tile.lod === true && !managed && publishLod)
            publishLod(tile.revision, tile.key, sdr.current!)
          setReady(managed ? 'hdr' : 'sdr')
          onReady(tile.key, tile.serial, managed)
        }
      } catch (error) {
        releasePresenter()
        if (alive) {
          if (color && error instanceof FloatDisplayError) onDisplayFailure(error)
          else onError(tile.key, tile.serial, color ? '精确浮点瓦片绘制失败' : String(error))
        }
      } finally {
        if (!alive) releasePresenter()
      }
    })()
    return () => {
      alive = false
      onGone(tile.key, tile.serial)
      releasePresenter()
    }
  }, [tile, color, owner, onReady, onGone, onError, onDisplayFailure, publishLod])
  const displayed = color ? 'hdr' : 'sdr'
  return (
    <>
      {underlay && (
        <canvas
          ref={under}
          className="kernel-tile kernel-tile-underlay"
          aria-hidden={ready !== null}
          data-tile-underlay={tile.key}
          style={{
            position: 'absolute',
            ...(placement ?? {
              // Completed exact placement. Pending camera reprojection uses
              // the explicit preview placement without changing raster input.
              left: frame ? ((tile.x - (tile.phaseX || 0)) * frameRatio + frame.view.x * frame.dpr) / frame.dpr : 0,
              top: frame ? ((tile.y - (tile.phaseY || 0)) * frameRatio + frame.view.y * frame.dpr) / frame.dpr : 0,
              width: frame ? (tile.width * frameRatio) / frame.dpr : 0,
              height: frame ? (tile.height * frameRatio) / frame.dpr : 0,
            }),
            zIndex: (layer ?? 1) - 0.5,
            pointerEvents: 'none',
            visibility: active && ready === null ? 'visible' : 'hidden',
          }}
        />
      )}
      <canvas
        key={displayed}
        ref={displayed === 'hdr' ? hdr : sdr}
        className="kernel-tile"
        aria-hidden={ready !== displayed}
        aria-label={displayed === 'hdr'
          ? (locale === 'en' ? 'Wide-gamut HDR tile' : '广色域 HDR 显示瓦片')
          : (locale === 'en' ? 'Vector renderer tile' : '自研矢量渲染瓦片')}
        data-tile-key={tile.key}
        data-tile-revision={tile.revision}
        data-tile-serial={tile.serial}
        data-tile-zoom={tile.zoom}
        data-tile-x={tile.x}
        data-tile-y={tile.y}
        data-tile-phase-x={tile.phaseX || 0}
        data-tile-phase-y={tile.phaseY || 0}
        data-renderer={tile.backend}
        data-hybrid-effects={tile.hybridEffects || 0}
        data-tile-ms={(tile.milliseconds || 0).toFixed(2)}
        data-tile-compile-ms={tile.compileMs?.toFixed(2)}
        data-tile-graph-ms={tile.graphMs?.toFixed(2)}
        data-tile-finish-ms={tile.finishMs?.toFixed(2)}
        data-tile-checkpoint-ms={tile.checkpointMs?.toFixed(2)}
        data-lod={tile.lod ? 'coarse' : 'exact'}
        data-frame-visible={String(active && ready === displayed)}
        style={{
          position: 'absolute',
          // Explicit placement can temporarily rescale completed pixels.
          // Final exact tiles retain the renderer's original camera input.
          ...(placement ?? {
            left: frame ? ((tile.x - (tile.phaseX || 0)) * frameRatio + frame.view.x * frame.dpr) / frame.dpr : 0,
            top: frame ? ((tile.y - (tile.phaseY || 0)) * frameRatio + frame.view.y * frame.dpr) / frame.dpr : 0,
            width: frame ? (tile.width * frameRatio) / frame.dpr : 0,
            height: frame ? (tile.height * frameRatio) / frame.dpr : 0,
          }),
          zIndex: layer ?? (tile.lod ? 0 : 1),
          pointerEvents: 'none',
          visibility: active && ready === displayed ? 'visible' : 'hidden',
        }}
      />
    </>
  )
}, (prev, next) => {
  // Value comparison: tile objects are stable residents (mutated only to drop
  // their CPU payload); placement/underlay are rebuilt per render, so their
  // geometry fields and source identity are compared instead of identity.
  if (
    prev.locale !== next.locale || prev.tile !== next.tile || prev.color !== next.color || prev.owner !== next.owner ||
    prev.onReady !== next.onReady || prev.onGone !== next.onGone ||
    prev.onError !== next.onError || prev.onDisplayFailure !== next.onDisplayFailure || prev.publishLod !== next.publishLod ||
    prev.active !== next.active || prev.layer !== next.layer
  )
    return false
  const f = prev.frame, g = next.frame
  const frameEqual =
    (f === g) || (!!f && !!g && f.view.x === g.view.x && f.view.y === g.view.y &&
      f.view.zoom === g.view.zoom && f.dpr === g.dpr &&
      f.ids.has(next.tile.key) === g.ids.has(next.tile.key))
  if (!frameEqual) return false
  const p = prev.placement, q = next.placement
  const placementEqual = (p === q) || (!!p && !!q && p.left === q.left && p.top === q.top &&
    p.width === q.width && p.height === q.height)
  if (!placementEqual) return false
  const u = prev.underlay, v = next.underlay
  return (u === v) || (!!u && !!v && u.canvas === v.canvas && u.sx === v.sx && u.sy === v.sy &&
    u.sw === v.sw && u.sh === v.sh)
})

/** Keep an immutable completed frame as a camera-reprojected preview while
 * current tiles refine above it. Only a complete, synchronized plan certifies
 * the requested exact frame; temporary CSS transforms never change sampling. */
export function ProgressiveSurfaceImpl(
  props: SurfaceProps & {
    locale?: InterfaceLocale
    backend: BackendPreference
    onFallback: (message: string) => void
    paused?: boolean
    visible?: boolean
    /** Another surface displays this canvas while this one prepares: that
     * surface's status describes what is on screen. */
    statusHidden?: boolean
    releaseRetainedSource?: boolean
  },
) {
  const sourceAnimation = useLiveAnimationSample(props.animationSource)
  if (sourceAnimation && sourceAnimation !== props.animation) props = { ...props, animation: sourceAnimation }
  const { document: doc, pageId, view, width, height, backend } = props
  const locale = props.locale ?? interfacePreference.getSnapshot().locale
  const english = locale === 'en'
  const retainedEditing=(import.meta.env.VITE_DESIGN_RETAINED_INPUT_PRIORITY==='1'||
    import.meta.env.VITE_DESIGN_ACTIVE_GESTURE_PRIORITY!=='0'&&import.meta.env.VITE_DESIGN_RETAINED_INPUT_PRIORITY!=='0')&&!!props.interaction?.active&&
    props.interaction.document===doc&&!!props.interaction.control.current?.blocksCanvasRefinement?.(doc,props.interaction.selection,view)
  const capability = useDisplayCapability()
  const [rejectedDisplay, setRejectedDisplay] = useState<{ capability: string; reason: string }>()
  const displayFallback = rejectedDisplay && rejectedDisplay.capability === capability ? rejectedDisplay.reason : undefined
  const rejectDisplay = useMemo(() => (error: FloatDisplayError) => {
    setRejectedDisplay(previous => previous && previous.capability === capability ? previous
      : { capability, reason: floatDisplayFailureReason(error) })
  }, [capability])
  // HDR presentation follows the pinned host policy (default off). Managed
  // computation stays linear. A display rejection restarts the viewport with
  // encoded SDR output so tiles from the two display modes never mix.
  const hdrCompositing = renderExecutionPolicy.hdrCompositing && !displayFallback
  // Content-free display transport for this surface. A 10-bit host panel stays
  // `sdr8` unless the HDR launch bit selected the float transport: the WebGPU
  // canvas exposes no 10-bit format, so depth is reported, never claimed.
  const presentationPlan = displayPresentationPlan(bridgeDisplayCapability(), hdrCompositing)
  const previewPrecision = JSON.stringify([renderExecutionPolicy.desktopFullMath, renderExecutionPolicy.desktopDisplay,
    hdrCompositing, renderExecutionPolicy.imageMips, renderExecutionPolicy.imageAtlas])
  // Keep the mounted presentation surface during the format transition so
  // the previous complete tile set can cover the new viewport.
  const singleCanvas = typeof WebGL2RenderingContext !== 'undefined' &&
    !(renderExecutionPolicy.hdrCompositing && doc.colorManagement)
  const displayCapability = renderExecutionPolicy.hdrCompositing && doc.colorManagement ? capability : undefined
  const latestContext = useRef(props)
  latestContext.current = props
  const overviewPresentation = useRef<ProjectedPageOverview | undefined>(undefined)
  const client = useRef<KernelClient | null>(null)
  const [rasterClient, setRasterClient] = useState<KernelClient | null>(null)
  const residentDisplay = singleCanvas && allowsResidentSdr(renderExecutionPolicy, backend) && !!navigator.gpu &&
    import.meta.env.VITE_DESIGN_RESIDENT_DISPLAY !== '0'
  const rasterProfile = props.rasterProfile || doc.rasterProfile || (doc.colorManagement ? 'figma' : 'analytic')
  const residentEditHistory = import.meta.env.VITE_DESIGN_RESIDENT_HISTORY !== '0' && residentDisplay &&
    rasterProfile === 'analytic' && !doc.colorManagement && !props.grid && !props.checkerboard && !props.animation &&
    usesDesktopDisplay(renderExecutionPolicy, { renderIntent: 'canvas', rasterProfile, pixelPreview: props.pixelPreview })
  const historyLeaf = props.interaction?.selection.length === 1 ? projectedNode(doc,props.interaction.selection[0]) : undefined
  const nativeLeafHistory = import.meta.env.VITE_DESIGN_NATIVE_LEAF_HISTORY !== '0' && !!historyLeaf &&
    (historyLeaf.kind === 'vector' || historyLeaf.kind === 'text') && !historyLeaf.children.length &&
    historyLeaf.effects.every(effect => !effect.visible || effect.kind === 'inner-shadow')
  const [mailbox] = useState(() => new RenderMailbox())
  const [navigationRefinement] = useState(() => new NavigationRefinementScheduler(mailbox))
  const [translationRefinement] = useState(() => new NavigationRefinementScheduler(mailbox))
  const navigationScheduleOwned = useRef<string | null>(null)
  const navigationSchedulePending = useRef<string | null>(null)
  const navigationScheduleMounted = useRef(false)
  const navigationScheduleRuns = useRef(0)
  const navigationScheduleHolds = useRef(0)
  const cancelOverviewHold = useRef<(() => void) | undefined>(undefined)
  const tilesHost = useRef<HTMLDivElement>(null)
  type TranslationFill = {source:SurfaceProps['document'];offset:{x:number;y:number};sequence:number;failed:()=>void;region?:{x:number;y:number;width:number;height:number}}
  const translationCoverage = useRef<((request:TranslationFill)=>boolean) | undefined>(undefined)
  const boardTileFill = useRef<{token:number;state:'running'|'resident'|'rejected';keys:string[];coversBoard:boolean;target?:{x:number;y:number;width:number;height:number}} | undefined>(undefined)
  const translationRequest = useRef<TranslationFill | undefined>(undefined)
  const rasterOwner = useRef<object | null>(null)
  const fillOwner = useRef<{ contract: object; key: string } | null>(null)
  const previousFillView = useRef<SurfaceProps['view'] | undefined>(undefined)
  const coverageDirection = useRef<{ contract?: object; zoomOut: boolean; panActive?: boolean; adaptivePanHeld?: boolean }>({ zoomOut: false })
  const coverageGeneration = useRef(0)
  const coverageFlight = useRef<NavigationCoverageFlight<PaintedTile> | null>(null)
  /** World rect of the one native tile the navigation turn is drawing. */
  const refinementTile = useRef<{ x: number; y: number; width: number; height: number; density: number; cancelled?: boolean } | undefined>(undefined)
  const previewAdmission = useRef<{ contract?: object; key?: string; active: boolean }>({ active: false })
  const [navigationIntentOwner] = useState(() => new NavigationIntentOwner())
  const [nativeNavigationHandoff] = useState(() => new NativeNavigationHandoff())
  const [navigationCost] = useState(() => new NavigationCost())
  const [navigationBudgetLatch] = useState(() => new NavigationBudgetLatch())
  const startupPreviewAttempt = useRef<object | null>(null), transientLossRef = useRef({ count: 0, since: 0 })
  const [owner] = useState(displayOwner)
  const [tiles, setTiles] = useState<Map<string, PaintedTile>>(() => new Map())
  const tileRef = useRef(tiles),
    ready = useRef(new Set<string>())
  const presentationOwnership = useLazyRef(() => new PresentationOwnership())
  const previewDevice = useRef<{ client: object | null; key?: string }>({ client: null })
  const previewReuseSequence = useRef(0)
  const [bitmapRetirement] = useState(() => new BitmapRetirement()), [admissionTracker] = useState(() => new TileAdmissionTracker<PaintedTile>())
  // The last committed display can outlive same-key replacements in tileRef.
  // Keep its payload owners until React commits the successor display.
  const heldDisplay = useRef<DisplayFrame | null>(null)
  const editHistoryFrame = useRef<{ frame: DisplayFrame; witness: SurfaceProps['document'] } | null>(null)
  const memoryTier = useRenderMemoryTier()
  const memoryPolicy = PAGE_MEMORY_POLICIES[memoryTier]
  const [documentResidency] = useState(() => new DocumentResidencyCache<PaintedTile>(memoryPolicy.inactiveBytes, 4, tile => {
    bitmapRetirement.retire([tile], residentTiles(tileRef.current.values(), pageResidency.values(),
      documentResidency.values(), heldDisplay.current?.residents.values() || []))
  }))
  const [pageResidency] = useState(() => new PageResidencyCache<PaintedTile>(memoryPolicy.inactiveBytes, memoryPolicy.maxPages, tile => {
    bitmapRetirement.retire([tile], residentTiles(tileRef.current.values(), pageResidency.values(),
      documentResidency.values(), heldDisplay.current?.residents.values() || []))
  }, estimatedTileResidencyBytes))
  const restoredDocumentTiles = useRef<SurfaceProps['document'] | null>(null)
  const pageOwner = useRef({ document: doc, pageId, scope: '', docScope: '', synchronized: false })
  const outgoingCamera = useRef({ document: doc, pageId, view, width, height, renderScale: view.zoom })
  const presentationWaiters = useRef<Array<() => void>>([])
  const desired = useRef<string[]>([])
  const activePlanKey = useRef('')
  const overviewKeys = useRef(new Set<string>())
  const nativePageBacking = useRef<{ contract: object; keys: Set<string>; preparingFit?: boolean;
    fit?: { client: KernelClient; view: CanvasCamera; from: CanvasCamera; width: number; height: number; dpr: number } } | null>(null)
  const overviewReuses = useRef(0)
  const protectedKeys = useRef(new Set<string>())
  const coverageRetention = useLazyRef(() => new CoverageRetention())
  const coverageBootstrap = useRef(0)
  const revision = useRef(0),
    serial = useRef(0),
    navigation = useRef(0)
  const navigationTiming = useRef<{ key: string; started: number; firstDetailMs?: number; completeMs?: number }>({ key: '', started: 0 })
  const rasterTrace = useRef<{ kind: string; scale: number; cameraFallback?: boolean; tiles?: number; total: number; compile: number; graph: number; finish: number; checkpoint: number }[]>([])
  /** Document whose patch the worker has most recently applied (confirmed by
   * a damage report or a clean render). Residents are trusted until then. */
  const syncedDoc = useRef<SurfaceProps['document'] | null>(null)
  const lastSubmittedSyncDoc = useRef<SurfaceProps['document'] | null>(null)
  const moduleInitialized = useRef(false)
  const pendingLocalizedDamage = useRef<{
    client: KernelClient
    from: SurfaceProps['document']
    to: SurfaceProps['document']
    pageId: string
    scope: string
    damage: import('../model').Bounds | null
    lazyDamage?: boolean
    directTransition: boolean
    fullInvalidated: boolean
    workerBoundedDamage: boolean
    workerHadDamageBounds: boolean
    camera: { x: number; y: number; zoom: number }
    phase: { x: number; y: number }
    silentEvicted?: boolean
  } | null>(null)
  const pendingHistorySync = useRef<{ client: KernelClient; silentEvicted: boolean } | null>(null)
  const pendingReconcileSync = useRef<{ client: KernelClient } | null>(null)
  const lastExactPlanTiles = useRef<{
    pageId: string
    camera: { x: number; y: number; zoom: number }
    width: number
    height: number
    dpr: number
    tiles: RasterTile[]
  } | null>(null)
  type PreflightSync = {
    kind: 'history' | 'commit'
    client: KernelClient
    doc: SurfaceProps['document']
    pageId: string
    pageScope: string
    epoch: number | undefined
    backend: BackendPreference
    rasterProfile: SurfaceProps['rasterProfile']
    renderCamera: { x: number; y: number; zoom: number }
    width: number
    height: number
    dpr: number
    job: Promise<import('./client').KernelResult>
    retainedHistory?: typeof editHistoryFrame.current
    witnessVerified?: SurfaceProps['document']
    historyToken?: { client: KernelClient; silentEvicted: boolean }
    syncDamageState?: NonNullable<typeof pendingLocalizedDamage.current> | null
    bufferedTiles: TileResult[]
    disposed: boolean
    /** The mailbox turn already dispatched this scene to the worker. */
    submitted?: boolean
    dispose: () => void
  }
  const preflightSync = useRef<PreflightSync | null>(null)
  const focusCaptureAttempt = useRef<string | undefined>(undefined)
  const progressiveWarmAttempt = useRef<string | undefined>(undefined)
  // Immutable coarse canvases are borrowed by mounted Tiles. Cache eviction
  // never invalidates a render-selected source before its effect can draw it.
  const [lodSnapshots] = useState(() => new LodSnapshotCache())
  const [stats, setStats] = useState({
    actualBackend: '' as TileResult['backend'] | '',
    adapterDescription: '',
    rendered: 0,
    viewportRendered: 0,
    hits: 0,
    coarseHits: 0,
    ms: 0, compileMs: 0, graphMs: 0, finishMs: 0, checkpointMs: 0,
    pipelineWallMs: 0, preparationWaitMs: 0, overlappedPreparations: 0, frameResourceHits: 0, frameResourceBytes: 0,
    cacheBytes: 0,
    managed: false,
    complete: false,
    completeKey: '',
  })
  const deliveries = useRef<{ cancel?: () => void; backend?: TileResult['backend']; adapter?: string; rendered: number; viewport: number; hits: number }>({
    rendered: 0, viewport: 0, hits: 0,
  })
  const publishTileDeliveries = () => {
    const batch = deliveries.current
    batch.cancel?.()
    deliveries.current = { rendered: 0, viewport: 0, hits: 0 }
    if (batch.backend) setStats(previous => ({
      ...previous,
      actualBackend: batch.backend!,
      adapterDescription: batch.adapter || previous.adapterDescription,
      rendered: previous.rendered + batch.rendered,
      viewportRendered: previous.viewportRendered + batch.viewport,
      hits: previous.hits + batch.hits,
    }))
    setTiles(tileRef.current)
  }
  useEffect(() => () => deliveries.current.cancel?.(), [])
  const [failure, setFailure] = useState('')
  // Retained-pressure notices keep the localized copy without the red error styling.
  const [retainedStatus, setRetainedStatus] = useState('')
  const cacheAdmission = useRef({ reserveBytes: 0, admissionBudget: 0, activeHighWater: 0, totalHighWater: 0 })
  const [displayRetry, setDisplayRetry] = useState(0)
  const rejectedEdgeCrop = useRef('')
  const [sharpHeadroomBlocked, setSharpHeadroomBlocked] = useState<object | null>(null)
  const sequentialPending = useRef<{ contract: object; key: string; tile: RasterTile;
    scopeCurrent: () => boolean; cancel: () => void } | null>(null)
  const sequentialUnsupported = useRef<{ contract: object; captures: Set<string> } | null>(null)
  const sequentialRepair = useRef<{ contract: object; width: number; height: number; dpr: number; owner?: object } | null>(null)
  const displayRetries = useRef<{ key: string; attempts: number; timer?: ReturnType<typeof setTimeout> }>({ key: '', attempts: 0 })
  const [displayed, setDisplayed] = useState<DisplayFrame | null>(null)
  const [acceptedBacking, setAcceptedBacking] = useState<{ identity:string; client:KernelClient | null } | null>(null)
  const acknowledged = useRef<{view:SurfaceProps['view'];width:number;height:number;dpr:number;interaction:boolean;preview?:boolean;ids:Set<number>} | undefined>(undefined)
  const activePlan = useRef<DisplayFrame | null>(null)
  const [compositeCacheFrame] = useState(() => new CompositeFrameWitness<CompositeCacheFrame<PaintedTile> & {
    displayBudget: number; residencyBudget: number; displayed: DisplayFrame | null
  }>())
  const compositeCacheUse = useRef(() => {
    const frame = compositeCacheFrame.current, latest = latestContext.current
    if (!frame || frame.document !== latest.document || frame.pageId !== latest.pageId ||
        frame.epoch !== (latest.presentationEpoch || 0) || frame.backend !== latest.backend ||
        frame.client !== client.current || frame.resident &&
        (previewDevice.current.client !== frame.client || previewDevice.current.key !== frame.deviceKey)) return new Set<PaintedTile>()
    return visibleCompositeContributors(frame, frame, tileRef.current, ready.current)
  }).current
  const trimTileHistory = useRef((budget: number, document: SurfaceProps['document'], pinned: ReadonlySet<string>) => {
    if (estimatedTileResidencyBytes(tileRef.current.values()) <= budget) return
    const used = compositeCacheUse()
    if (used.size) { const prev = tileRef.current; tileRef.current = touchCompositeContributors(prev, used); admissionTracker.touch(prev, tileRef.current, used, true) }
    const ledger = new TileResidencyLedger(tileRef.current.values())
    const evicted = new Set<string>()
    for (const [key, tile] of tileRef.current) {
      if (ledger.bytes <= budget) break
      if (pinned.has(key) || coverageRetention.current.has(key) || used.has(tile)) continue
      if (tile.overview && tile.document === document) continue
      evicted.add(key)
      ledger.remove(tile)
    }
    if (evicted.size) dropTiles(key => evicted.has(key))
  }).current
  /** Active viewport-distance/frame-budget fill scheduler (tile-scheduler).
   * Replaced per render request; cancelled when the plan is superseded. */
  const activeFill = useRef<TileFillScheduler | null>(null)
  /** Last scheduler counter snapshot for the telemetry data attributes. */
  const scheduleCounters = useRef<TileFillCounters | null>(null)
  /** Failed payloads remain incomplete. Keep the previous complete frame until
   * a retry or another backend supplies every requested tile. */
  const failedTiles = useRef(new Set<string>())
  const commitReady = () => {
    const plan = activePlan.current
    const actual=acknowledged.current
    const presented = !residentDisplay || !!plan && !!actual && !actual.preview && !actual.interaction && actual.width===plan.width &&
      actual.height===plan.height && actual.dpr===plan.dpr && actual.view.x===plan.view.x && actual.view.y===plan.view.y &&
      actual.view.zoom===plan.view.zoom && [...plan.ids].every(key=>actual.ids.has(tileRef.current.get(key)?.gpuTile || -1))
    if (!navigationZoom.active && !latestContext.current.paused && syncedDoc.current === doc && plan && plan.key === frameKey && plan.document === doc &&
        presented && plan.ids.size && [...plan.ids].every((key) => ready.current.has(key))) {
      if (navigationTiming.current.key === plan.key && navigationTiming.current.completeMs === undefined)
        navigationTiming.current.completeMs = performance.now() - navigationTiming.current.started
      const residents = new Map([...plan.ids].flatMap((key) => {
        const tile = tileRef.current.get(key)
        return tile ? [[key, tile] as const] : []
      }))
      const settleMilliseconds = plan.settleMilliseconds ?? navigationTiming.current.completeMs
      setDisplayed(previous => previous?.key === plan.key && previous.document === doc &&
        [...residents].every(([key, value]) => previous.residents.get(key) === value)
        ? previous : { ...plan, residents, settleMilliseconds })
      // After an atomic resize/DPR swap the old full frame no longer needs
      // protection. Retire history now, rather than retaining a large-monitor
      // allocation above the new viewport's allowance until another delivery.
      const budget = displayTileBudget(plan.width, plan.height, plan.samplingDensity, plan.managed)
      const previousBacking = nativePageBacking.current
      if (previousBacking && (previousBacking.contract !== contract ||
          [...previousBacking.keys].some(key => !tileRef.current.has(key) || !ready.current.has(key)) ||
          estimatedTileResidencyBytes([...previousBacking.keys].flatMap(key => {
            const tile = tileRef.current.get(key); return tile ? [tile] : []
          })) > budget / 4)) {
        for (const key of previousBacking.keys) {
          const tile = tileRef.current.get(key); if (tile) tile.overview = false
        }
        nativePageBacking.current = null
      }
      if (nativePageBacking.current?.contract !== contract && props.overview &&
          props.overview.width > 0 && props.overview.height > 0 &&
          completeViewportBacking([...residents.values()], nativeVisibleTiles ? { x: -plan.view.x / plan.view.zoom, y: -plan.view.y / plan.view.zoom,
            width: plan.width / plan.view.zoom, height: plan.height / plan.view.zoom } : props.overview, plan.rasterScale,
            estimatedTileResidencyBytes(residents.values()), budget)) {
        // Keep at most one existing wide-view cohort for this content epoch.
        // It is not a whole-page certificate: overview reuse still checks the
        // actual world bounds, and presentation measures its real coverage.
        // Its pixels only fill gaps; current native tiles retain their normal
        // priority. Ordinary historical levels remain evictable as before.
        nativePageBacking.current = { contract, keys: new Set(residents.keys()) }
        for (const tile of residents.values()) tile.overview = true
      }
      coverageRetention.current.retain({ revision: plan.revision,
        bounds: { x: -plan.view.x / plan.view.zoom, y: -plan.view.y / plan.view.zoom,
          width: plan.width / plan.view.zoom, height: plan.height / plan.view.zoom },
        keys: plan.ids, bytes: estimatedTileResidencyBytes(residents.values()),
        native: residentDisplay && hasNativeViewportSamples(plan, [...residents.values()],
          progressiveNativeRepair && filteredContent && !cameraDependent && !props.animation)
          ? { view: plan.view, width: plan.width, height: plan.height, dpr: plan.dpr } : undefined,
      }, budget)
      if (import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS === '1' && residentDisplay && actual &&
          retiresNavigationPreview(residents.values()))
        dropTiles((key,tile)=>tile.document===doc && tile.revision===plan.revision && !!tile.viewportPreview &&
          !tile.committedViewport && !tile.overview && !tile.nativeCapture && key.startsWith('navigation-preview:') &&
          !plan.ids.has(key) && !protectedKeys.current.has(key) && !!tile.gpuTile && !actual.ids.has(tile.gpuTile))
      trimTileHistory(budget, doc, plan.ids)
    }
  }
  const incompleteFillRetry = useRef<string | undefined>(undefined)
  const commitRef = useRef(commitReady)
  commitRef.current = commitReady
  const cameraDependent = tileComputationDependsOnCamera({ rasterProfile,
    pixelPreview: props.pixelPreview, grid: props.grid, checkerboard: props.checkerboard }, !!doc.colorManagement)
  // Raster options can change without an authored document patch. They own
  // separate residents; a world key alone must not reuse another contract.
  const identity = JSON.stringify([doc.id, pageId, props.presentationEpoch || 0, backend,
    !!props.grid, !!props.checkerboard, props.pixelPreview || 0, rasterProfile, displayCapability, hdrCompositing])
  const pageScope = pageResidencyScope({ documentId: doc.id, sessionEpoch: props.presentationEpoch || 0, backend,
    grid: !!props.grid, checkerboard: !!props.checkerboard, pixelPreview: props.pixelPreview || 0,
    rasterProfile, displayCapability, hdrCompositing })
  const docScope = documentResidencyScope({ backend,
    grid: !!props.grid, checkerboard: !!props.checkerboard, pixelPreview: props.pixelPreview || 0,
    rasterProfile, displayCapability, hdrCompositing })
  const selectionCount = props.interaction?.selection.length ?? 0
  // A producer-owned transform snapshot preserves reachability and effects.
  const filterDocument = import.meta.env.VITE_DESIGN_RIGID_SIBLING_SELECTION === '1' &&
    props.interaction?.active && selectionCount > 16 && selectionCount <= 128
    ? scenePoseSource(doc)?.document ?? doc : doc
  const filteredContent = useMemo(() => pageHasFilteredContent(filterDocument, pageId),
    [filterDocument.nodes, filterDocument.pages, pageId])
  const sketchBackdropContent = useMemo(() => pageHasSketchBackdrop(filterDocument, pageId),
    [filterDocument.nodes, filterDocument.pages, pageId])
  const dpr = useDevicePixelRatio()
  const clippedBoardSetting = import.meta.env.VITE_DESIGN_CLIPPED_BOARD_DRAG
  const poseTransportSetting = import.meta.env.VITE_DESIGN_CLIPPED_POSE_CURVE_RESOURCES
  const defaultAt125Percent = clippedBoardSetting === undefined && view.zoom === 1.25 && dpr === 2
  const defaultClippedBoardDrag = clippedBoardSetting === undefined &&
    (poseTransportSetting === undefined || poseTransportSetting === '1') &&
    navigator.platform?.startsWith('Mac') === true && backend === 'webgpu' && rasterProfile === 'analytic' &&
    (view.zoom < 1 || defaultAt125Percent) && !allowsReducedSampling(view.zoom) &&
    usesDesktopDisplay(renderExecutionPolicy, { renderIntent: 'canvas', rasterProfile })
  const candidateBoardId = (clippedBoardSetting === '1' || defaultClippedBoardDrag) &&
    import.meta.env.VITE_DESIGN_RETAINED_TRANSLATION !== '0' && residentDisplay &&
    renderExecutionPolicy.desktopDisplay && !cameraDependent && !hdrCompositing &&
    !props.grid && !props.checkerboard && !props.pixelPreview && !props.animation &&
    props.interaction?.figmaBoardPreview && props.interaction.selection.length === 1
    ? props.interaction.selection[0] : undefined
  const candidateBoard = useMemo(() => candidateBoardId ? isolatedSrgbBoard(doc, pageId, candidateBoardId) : undefined,
    [doc, pageId, candidateBoardId])
  // At 125%, use the exact crop handoff only if the isolated board is clipped.
  const useClippedBoard = !defaultAt125Percent || !!candidateBoard &&
    !!clippedBoardSource(candidateBoard, { view, width, height, dpr })
  const clippedBoardId = useClippedBoard ? candidateBoardId : undefined
  const clippedBoard = useClippedBoard ? candidateBoard : undefined
  const sharpNavigation = import.meta.env.VITE_DESIGN_SHARP_ZOOM === '1' && usesSharpZoom(renderExecutionPolicy,
    { resident: residentDisplay, pixelPreview: props.pixelPreview, grid: props.grid, checkerboard: props.checkerboard }) &&
    rasterProfile !== 'figmaSoftware'
  const gestureHeadroom = import.meta.env.VITE_DESIGN_GESTURE_DENSITY_HEADROOM === '1' && residentDisplay && !cameraDependent &&
    !props.grid && !props.checkerboard && usesDesktopDisplay(renderExecutionPolicy,
      { renderIntent: 'canvas', rasterProfile, pixelPreview: props.pixelPreview })
  const nativeNavigation = import.meta.env.VITE_DESIGN_NATIVE_NAVIGATION === '1' &&
    import.meta.env.VITE_DESIGN_EXACT_CLAMP_PREFIX === '1' && residentDisplay && !sharpNavigation && !gestureHeadroom &&
    !props.interaction?.active && !props.grid && !props.checkerboard && usesDesktopDisplay(renderExecutionPolicy,
      { renderIntent: 'canvas', rasterProfile, pixelPreview: props.pixelPreview })
  // Scoped candidate: demand-driven physical-density tiles use the existing
  // regional compiler, mailbox, admission and presenter. Keep it opt-in until
  // real navigation/pressure acceptance; no old experimental math is enabled.
  const nativeVisibleTiles = import.meta.env.VITE_DESIGN_NATIVE_VISIBLE_TILES === '1' &&
    residentDisplay && !sharpNavigation && !gestureHeadroom && !nativeNavigation &&
    !hdrCompositing && !props.interaction?.active && !props.grid && !props.checkerboard && !props.pixelPreview &&
    usesDesktopDisplay(renderExecutionPolicy, { renderIntent: 'canvas', rasterProfile, pixelPreview: props.pixelPreview })
  const progressiveNativeRepair = usesProgressiveNativeRepair(renderExecutionPolicy, backend,
    import.meta.env.VITE_DESIGN_PROGRESSIVE_NATIVE_REPAIR,
    !nativeNavigation && !sharpNavigation && !gestureHeadroom && !nativeVisibleTiles)
  const latestNativeNavigation = useRef(nativeNavigation)
  latestNativeNavigation.current = nativeNavigation
  const navigationEnabled = singleCanvas && !props.paused && props.visible !== false &&
    !sharpNavigation && !gestureHeadroom && !nativeVisibleTiles && !props.interaction?.active && !props.grid && !props.checkerboard && !props.pixelPreview && !hdrCompositing
  const settleAtMaximumZoom = navigationEnabled && residentDisplay && progressiveNativeRepair && filteredContent && !cameraDependent
  const commandCamera = props.commandCamera && !props.panGestureActive && !props.paused
  const pacedFigmaZoom = cameraDependent && rasterProfile === 'figma' && !nativeNavigation &&
    !hdrCompositing && !props.grid && !props.checkerboard && !props.pixelPreview && !props.animation &&
    import.meta.env.VITE_DESIGN_RASTER_BACKPRESSURE !== '0' && import.meta.env.VITE_DESIGN_RASTER_QUEUE_PACING !== '0'
  const replayOwner = useRef<{doc: WeakRef<typeof doc>; pageId: string; client: WeakRef<KernelClient>; width:number; height:number; dpr:number} | undefined>(undefined)
  const viewportReplay = import.meta.env.VITE_DESIGN_VIEWPORT_SOLIDS === '1' && replayOwner.current?.doc.deref() === doc &&
    replayOwner.current.pageId === pageId && replayOwner.current.client.deref() === rasterClient &&
    replayOwner.current.width === width && replayOwner.current.height === height && replayOwner.current.dpr === dpr
  const navigationGesture = useNavigationZoom(view, identity, navigationEnabled && !commandCamera,
    residentDisplay && filteredContent, props.panGestureActive === true, nativeNavigation,
    {
      adaptiveQuiet: import.meta.env.VITE_DESIGN_NAVIGATION_ADAPTIVE_QUIET!=='0' && residentDisplay &&
        (!filteredContent || viewportReplay && !cameraDependent || (progressiveNativeRepair && !cameraDependent ? 'filtered'
          : pacedFigmaZoom ? 'camera-dependent' : false)),
      settleAtMaximumZoom, viewportReplay,
    })
  // The navigation state already knows this camera is final. The two-frame
  // activity signals must not restart its exact fill after it has begun.
  const settledMaximum = settleAtMaximumZoom && view.zoom === MAX_CANVAS_ZOOM &&
    !navigationGesture.active && !navigationGesture.suspended && !props.panGestureActive
  const frameZooming=useZoomActivity(view.zoom,identity) && !settledMaximum && !commandCamera
  const sharpZooming=useSharpZoomActivity(sharpNavigation?view.zoom:1,sharpNavigation?identity:'sharp-disabled')
  const zooming=sharpNavigation?sharpZooming&&!commandCamera:frameZooming
  const cameraMoving = useCameraActivity(view, identity) && !settledMaximum && !commandCamera
  const motionPreview=!sharpNavigation&&!gestureHeadroom&&!nativeVisibleTiles&&residentDisplay&&zooming&&!props.interaction?.active&&!props.grid&&!props.checkerboard&&!props.pixelPreview&&
    import.meta.env.VITE_DESIGN_VIEWPORT_PREVIEW!=='0'
  const lastIdentity = useRef(identity)
  const contract = useMemo(
    () => ({ revision: ++revision.current }),
    [
      // Names do not affect pixels. Preserve the raster epoch, but publish a
      // new document reference only after its worker synchronization completes.
      doc.id, doc.schemaVersion, tableIdentity(doc), doc.pages, doc.fonts,
      doc.designSystem, doc.colorManagement, doc.rasterProfile, doc.animations,
      pageId,
      backend,
      props.grid,
      props.checkerboard,
      props.pixelPreview,
      props.rasterProfile,
      props.presentationEpoch,
      displayCapability,
    ],
  )
  useLayoutEffect(() => {
    lodSnapshots.beginRevision(contract.revision)
  }, [contract.revision, lodSnapshots])
  const detailLevel = view.zoom * dpr
  const requestedView = props.requestedView || view
  const backing = nativePageBacking.current
  const fit = backing?.fit
  const atRequestedCamera = (camera: CanvasCamera) =>
    camera.x === requestedView.x && camera.y === requestedView.y && camera.zoom === requestedView.zoom
  const revealAtOpeningZoom = !!fit && fit.from.zoom === requestedView.zoom && !props.panGestureActive &&
    !!props.interaction?.selection.length && !props.interaction.active
  // A primed Fit can show its GPU residents directly. Warm browser copies
  // after its exact frame arrives, or as soon as another camera needs them.
  const fitHistoryPending = backing?.contract === contract && (backing.preparingFit ||
    fit && fit.client === rasterClient &&
    (atRequestedCamera(fit.from) || atRequestedCamera(fit.view) || revealAtOpeningZoom) &&
    !coverageRetention.current.nativeKeys(contract.revision, fit.view, fit.width, fit.height, fit.dpr))
  const primedFitKeys = fit && backing?.contract === contract && fit.client === rasterClient &&
    fit.width === width && fit.height === height && fit.dpr === dpr &&
    fit.view.x === view.x && fit.view.y === view.y && fit.view.zoom === view.zoom ? backing.keys : undefined
  // Only an existing exact viewport can skip the preview wait. Fit All may
  // use tiles prepared for this exact camera, pending the usual display ACK.
  const retainedNativeKeys = navigationGesture.active && residentDisplay && filteredContent &&
    !nativeNavigation && !cameraDependent && !props.panGestureActive && !props.animation &&
    syncedDoc.current === doc && view.x === requestedView.x && view.y === requestedView.y && view.zoom === requestedView.zoom
    ? coverageRetention.current.nativeKeys(contract.revision, view, width, height, dpr) ?? primedFitKeys : undefined
  const nativeReturnReady = !!retainedNativeKeys && previewDevice.current.client === rasterClient &&
    !!previewDevice.current.key && [...retainedNativeKeys].every(key => {
      const tile = tileRef.current.get(key)
      return tile?.document === doc && tile.revision === contract.revision && tile.zoom === detailLevel &&
        ready.current.has(key) && !!tile.gpuTile &&
        (retainedNativeKeys !== primedFitKeys || tileHasNativePhase(tile, view, dpr)) &&
        (tile.residentDevice ? tile.residentDevice.client === rasterClient && tile.residentDevice.key === previewDevice.current.key
          : retainedNativeKeys === primedFitKeys)
    })
  const navigationZoom = nativeReturnReady ? { ...navigationGesture, active: false, sample: undefined } : navigationGesture
  const latestNavigationZoom = useRef(navigationZoom)
  latestNavigationZoom.current = navigationZoom
  const debouncedDensity = useRasterDensity(detailLevel, identity)
  const stableDensity = commandCamera ? detailLevel : debouncedDensity
  // Camera motion starts useful raster work now. During zoom, a small density
  // headroom keeps completed work sharp across adjacent input frames. The
  // exact requested density replaces it once the camera settles.
  const nativeSampling = !!(props.pixelPreview || props.grid || props.checkerboard)
  // Filter support grows with density as well as viewport area. Rendering a
  // speculative larger density can cross the surface limit before the exact
  // requested density is even scheduled. Keep full screen density for these
  // documents, without oversampling a future camera that may never be used.
  const densityHeadroom = gestureHeadroom ? gestureRasterScale(view, dpr, width, height,
    { policy: renderExecutionPolicy, active: zooming && !props.interaction?.active,
      request: { renderIntent: 'canvas', rasterProfile, pixelPreview: props.pixelPreview } }) : undefined
  const samplingScale = nativeVisibleTiles ? zooming && !cameraDependent && sharpHeadroomBlocked !== contract
    ? nativeTileMotionScale(view, dpr, width, height) : detailLevel : densityHeadroom ?? (sharpNavigation ? zooming && !cameraDependent
    ? sharpZoomScale(view, dpr, width, height, { headroom: sharpHeadroomBlocked !== contract,
      hdr: hdrCompositing && !!doc.colorManagement }) : detailLevel
    : nativeSampling || filteredContent ? detailLevel : zooming && !cameraDependent && singleCanvas
    ? motionRasterScale(view, dpr, width, height)
    : canvasSamplingScale(view, dpr, width, height, stableDensity, hdrCompositing && !!doc.colorManagement))
  const samplingDpr = nativeSampling ? dpr : samplingScale / view.zoom
  // Pending work may temporarily clear activePlan. A completed frame still
  // owns the same exact sample lattice; don't switch that pan to phase zero.
  const panCandidates=import.meta.env.VITE_DESIGN_PAN_TILE_CONTINUATION!=='0'?[activePlan.current,displayed]:[activePlan.current]
  // contract.revision includes node/font/resource/color/profile changes; the
  // remaining fields prevent cross-page/session/backend/presentation reuse.
  const retainNativePanPhase = panCandidates.some(prior=>!zooming&&prior?.document===doc&&
    prior.revision===contract.revision&&prior.pageId===pageId&&prior.epoch===(props.presentationEpoch||0)&&
    prior.computeBackend===backend&&prior.displayCapability===displayCapability&&
    prior.managed===(hdrCompositing&&!!doc.colorManagement)&&preservesNativePanPhase(view,dpr,samplingScale,cameraDependent,prior))
  const rasterPlan = canvasRasterPlan(view, samplingDpr, width, height, {
    rasterProfile, pixelPreview: props.pixelPreview, checkerboard: props.checkerboard,
    grid: props.grid, hdr: hdrCompositing && !!doc.colorManagement,
    samplingScale: nativeSampling ? undefined : samplingScale,
    // Pointer release already carries the flushed final camera. The separate
    // two-frame activity signal must not insert a provisional phase before it.
    exactPhase: nativeReturnReady || (!cameraMoving && !zooming) || retainNativePanPhase ||
      (navigationZoom.panEnabled && !navigationZoom.active),
  })
  const renderScale = rasterPlan.scale
  const renderCamera = rasterPlan.camera
  const renderPhase = rasterPlan.phase
  const sequentialContext = useRef({ width, height, dpr, suspended: navigationZoom.suspended })
  sequentialContext.current = { width, height, dpr, suspended: navigationZoom.suspended }
  // Budget the sampled pixels, including density headroom and a held frame.
  const displayBudget = (() => {
    try {
      return Math.max(displayTileBudget(width, height, rasterPlan.density, hdrCompositing && !!doc.colorManagement),
        displayed ? displayTileBudget(displayed.width, displayed.height, displayed.samplingDensity || displayed.dpr, displayed.managed) : 0)
    }
    catch { return 128 * 1024 * 1024 }
  })()
  const residencyBudget = pageResidencyBudget(displayBudget, memoryTier)
  useLayoutEffect(() => {
    const previous = heldDisplay.current
    heldDisplay.current = displayed
    const history = editHistoryFrame.current?.frame, c = client.current, device = previewDevice.current
    if (residentEditHistory && c && device.client === c && device.key &&
        previous && displayed && previous.document !== displayed.document &&
        previous.document.id === displayed.document.id && previous.pageId === displayed.pageId &&
        previous.epoch === displayed.epoch && historyViewportMatches(previous, requestedView, width, height, dpr) &&
        (nativeLeafHistory || (previous.settleMilliseconds ?? 0) >= NATIVE_HISTORY_MIN_SETTLE_MS &&
          (displayed.settleMilliseconds ?? 0) >= NATIVE_HISTORY_MIN_SETTLE_MS) &&
        nativeHistoryFrame(previous, c, device.key, presentationOwnership.current)) {
      const priorTiles = [...previous.residents.values()]
      const inactive = [...priorTiles, ...pageResidency.values(), ...documentResidency.values()]
      // Reserve history for costly refreshes. Quick native repairs keep their
      // existing worker-owned backing. Active pixels take priority under pressure.
      if (estimatedTileResidencyBytes(priorTiles) <= displayBudget / 4 &&
          estimatedTileResidencyBytes(inactive) <= memoryPolicy.inactiveBytes &&
          estimatedTileResidencyBytes([...tileRef.current.values(), ...inactive]) <= residencyBudget) {
        // Local edits and paper-color projections can lack a deep-freeze
        // receipt. Preserve a value witness for those authored snapshots.
        const witness = immutableDocument(previous.document) ? previous.document : captureImmutable(previous.document)
        if (witness) editHistoryFrame.current = { frame: previous, witness }
      }
    } else if (history && (!residentEditHistory || !displayed || history.pageId !== displayed.pageId ||
        history.document.id !== displayed.document.id || history.epoch !== displayed.epoch ||
        !historyViewportMatches(history, requestedView, width, height, dpr))) {
      editHistoryFrame.current = null
    }
    if (previous && previous !== displayed)
      bitmapRetirement.retire(previous.residents.values(), residentTiles(tileRef.current.values(), pageResidency.values(),
        documentResidency.values(), displayed?.residents.values() || []))
  }, [displayed, bitmapRetirement, pageResidency, documentResidency, residentEditHistory, nativeLeafHistory, displayBudget, residencyBudget, memoryPolicy,
    requestedView.x, requestedView.y, requestedView.zoom, width, height, dpr])
  useLayoutEffect(() => {
    const trimmedDoc = documentResidency.configure(memoryPolicy.inactiveBytes, 4)
    const trimmedPage = pageResidency.configure(memoryPolicy.inactiveBytes, memoryPolicy.maxPages)
    if (trimmedDoc || trimmedPage) setTiles(new Map(tileRef.current))
  }, [pageResidency, documentResidency, memoryPolicy])
  useEffect(() => subscribeMemoryReclaim(() => {
    const hadCached = documentResidency.size > 0 || pageResidency.size > 0 ||
      !!editHistoryFrame.current || lodSnapshots.bytes > 0
    if (!hadCached) return
    documentResidency.clear()
    pageResidency.clear()
    editHistoryFrame.current = null
    lodSnapshots.clear()
    const retired = presentationOwnership.current.retireExcept([
      ...tileRef.current.values(),
      ...(heldDisplay.current?.residents.values() || []),
    ].map(tile => tile.gpuTile))
    if (retired.length) client.current?.releasePresented(retired)
  }), [documentResidency, pageResidency, lodSnapshots])
  // Both density and coverage are measured in world units. A high zoom alone
  // does not increase the number of device pixels needed to cover the screen.
  const maxTiles = budgetTileLimit(displayBudget, hdrCompositing && !!doc.colorManagement)
  const lodScale = canvasLodScale(view.zoom, dpr, width, height, maxTiles)
  // The coarse LOD layer quantizes onto its own bucket's pattern period; the
  // effect's render pass and the per-tile underlay key must share one value
  // or the snapshot borrow misses.
  const coarsePeriod = patternCameraPeriod(lodScale, {
    pixelPreview: props.pixelPreview, grid: props.grid, checkerboard: props.checkerboard, cameraDependent: cameraDependent,
  })
  const coarseCamera = { x: snapPatternAxis(Math.floor(view.x * dpr * (lodScale / detailLevel)), coarsePeriod),
    y: snapPatternAxis(Math.floor(view.y * dpr * (lodScale / detailLevel)), coarsePeriod), zoom: lodScale }
  const lodActive = !sharpNavigation && !gestureHeadroom && !nativeVisibleTiles && detailLevel / lodScale >= 1.02
  const buildFrameKey = () => JSON.stringify([
    contract.revision,
    width,
    height,
    view.x,
    view.y,
    view.zoom,
    dpr,
    renderScale,
    renderPhase.x,
    renderPhase.y,
  ])
  const frameKey = rasterClient?.traceMainThread?.(40,buildFrameKey) ?? buildFrameKey()
  // One running capture and one replaceable latest goal. Density changes do
  // not invalidate immutable same-content pixels already being generated.
  const sequentialGoal = useRef('')
  sequentialGoal.current = JSON.stringify([frameKey, zooming])
  if (navigationTiming.current.key !== frameKey)
    navigationTiming.current = { key: frameKey, started: performance.now() }
  const compositeOwner: CompositeCacheOwner & { displayBudget: number; residencyBudget: number; displayed: DisplayFrame | null } = {
    document: doc, revision: contract.revision, pageId,
    epoch: props.presentationEpoch || 0, backend, client: client.current, resident: residentDisplay,
    deviceKey: previewDevice.current.client === client.current ? previewDevice.current.key : undefined,
    visible: props.visible !== false && !props.paused,
    view: { ...requestedView }, width, height, dpr, displayBudget, residencyBudget, displayed }
  const phaseExact = canvasRasterPhaseMatches(view, dpr, renderScale, renderPhase)
  // Screen-ready is the shared receipt. Navigation, the document object and
  // the render camera catching the requested camera stay this surface's own
  // gates; a preview or a key from another phase cannot satisfy them.
  const clarity = acceptFrameClarity({
    sampleRevision: displayed?.document === doc ? displayed.revision : undefined,
    demandRevision: contract.revision,
    sampleCamera: displayed?.view,
    demandCamera: requestedView,
    nativeDensity: stableDensity === detailLevel && phaseExact,
    nativePhase: phaseExact && displayed?.key === frameKey,
    coverage: displayed && !displayed.preview ? 'full' : 'uncovered',
    generation: displayed?.key === frameKey ? 1 : 0,
    acceptedGeneration: 1,
  })
  const complete = !navigationZoom.active && displayed?.document === doc && syncedDoc.current === doc &&
    view.x === requestedView.x && view.y === requestedView.y && view.zoom === requestedView.zoom &&
    clarity.screenReady
  const terminalQualityState = useRef({ key: '', complete: false, sequence: 0 })
  if (complete && (!terminalQualityState.current.complete || terminalQualityState.current.key !== frameKey))
    terminalQualityState.current.sequence = ++nextTerminalQualitySequence
  terminalQualityState.current.complete = complete; terminalQualityState.current.key = frameKey
  const diagnosticPage = useRef({id:pageId,token:1})
  if(diagnosticPage.current.id!==pageId)diagnosticPage.current={id:pageId,token:diagnosticPage.current.token+1}
  const diagnosticContent = useRef({frame:displayed,at:performance.now()})
  if(diagnosticContent.current.frame!==displayed)diagnosticContent.current={frame:displayed,at:performance.now()}
  useEffect(()=>{
    rasterClient?.recordViewportDiagnostic({pageToken:diagnosticPage.current.token,
      phase:navigationZoom.suspended?3:navigationZoom.active?1:complete?4:2,
      navigating:navigationZoom.active,targetDensity:detailLevel,effectiveDensity:renderScale,
      phaseX:renderPhase.x,phaseY:renderPhase.y,finalComplete:complete,
      retainNativePanPhase:!!retainNativePanPhase,cameraDependent,samplingMode:rasterPlan.mode==='native'?1:2,
      qualityRevision:contract.revision,dpr,
      oldContentAgeMs:displayed?performance.now()-diagnosticContent.current.at:0,
      state:displayed?1:0,x:view.x,y:view.y,zoom:view.zoom,width,height,
      sceneReady:syncedDoc.current===doc})
  },[rasterClient,pageId,view.x,view.y,view.zoom,width,height,navigationZoom.active,navigationZoom.suspended,complete,detailLevel,renderScale,renderPhase.x,renderPhase.y,displayed,doc,retainNativePanPhase,cameraDependent,rasterPlan.mode,contract.revision,dpr])
  const requestedContract = {
    document: doc, pageId, epoch: props.presentationEpoch || 0, view: requestedView,
    width, height, pixelRatio: dpr, grid: props.grid, checkerboard: props.checkerboard,
    pixelPreview: props.pixelPreview, rasterProfile: props.rasterProfile,
    displayCapability, computeBackend: backend, managed: hdrCompositing && !!doc.colorManagement,
  }
  const reusableFrame = tilePreviewContractMatches(displayed ? {
    ...displayed, pixelRatio: displayed.dpr,
  } : null, requestedContract)
  // Scheduling evidence only: an acknowledged backing at the unchanged edit
  // viewport already supplies continuity. It remains the OLD document until
  // exact repair publishes the new one; it must never satisfy complete/ACK.
  const editBacking = displayed && !displayed.preview && displayed.document !== doc &&
    displayed.document.id === doc.id && displayed.document.rasterProfile === doc.rasterProfile &&
    displayed.document.colorManagement === doc.colorManagement &&
    tilePreviewContractMatches({ ...displayed, document: doc, pixelRatio: displayed.dpr }, requestedContract) &&
    displayed.view.x === requestedView.x && displayed.view.y === requestedView.y && displayed.view.zoom === requestedView.zoom
  const actualBacking = acknowledged.current, backingDevice = previewDevice.current
  const retainedEditViewport = residentDisplay && editBacking && actualBacking &&
    actualBacking.width === width && actualBacking.height === height && actualBacking.dpr === dpr &&
    actualBacking.view.x === requestedView.x && actualBacking.view.y === requestedView.y && actualBacking.view.zoom === requestedView.zoom &&
    backingDevice.client === client.current && !!backingDevice.key && displayed.residents.size > 0 &&
    [...displayed.residents.values()].every(tile => tile.gpuTile !== undefined &&
      tile.residentDevice?.client === client.current && tile.residentDevice.key === backingDevice.key)
  const readyHandler = useRef((id: string, serial: number, managed: boolean) => {
    if (tileRef.current.get(id)?.serial !== serial) return
    const tile = tileRef.current.get(id)!
    const empty = tile.bytes?.byteLength === 0 && tile.linear === undefined
    const alreadyReady = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && ready.current.has(id) && empty
    if (!empty) { tile.bytes = new Uint8Array(0); tile.linear = undefined; admissionTracker.refresh(tile) }
    ready.current.add(id)
    failedTiles.current.delete(id)
    if (!alreadyReady) setTiles(new Map(tileRef.current))
    commitRef.current()
    const nextComplete = desired.current.length > 0 && desired.current.every((key) => ready.current.has(key))
    setStats((s) =>
      alreadyReady && s.managed === managed && s.completeKey === activePlanKey.current && s.complete === nextComplete
        ? s
        : { ...s, managed, completeKey: activePlanKey.current, complete: nextComplete },
    )
  }).current
  const goneHandler = useRef((id: string, serial: number) => {
    if (tileRef.current.get(id)?.serial !== serial) return
    ready.current.delete(id)
    const capture = nativeNavigationHandoff.current
    if (capture?.state === 'delivered' && viewportPreviewKey(capture.identity) === id)
      nativeNavigationHandoff.finish(capture, false)
    if (desired.current.includes(id)) setStats((s) => (s.complete ? { ...s, complete: false } : s))
  }).current
  const publishLod = useRef((revision: number, key: string, canvas: HTMLCanvasElement) => {
    lodSnapshots.publish(revision, key, canvas)
  }).current
  const dropTiles = useRef((evict: (key: string, tile: PaintedTile) => boolean, silent = false) => {
    const victims = [...tileRef.current].filter(([key, tile]) => evict(key, tile))
    if (!victims.length) return false
    const map = new Map(tileRef.current)
    for (const [key] of victims) {
      map.delete(key)
      ready.current.delete(key)
    }
    bitmapRetirement.retire(victims.map(([, tile]) => tile), residentTiles(map.values(), pageResidency.values(),
      documentResidency.values(), heldDisplay.current?.residents.values() || []))
    admissionTracker.reset()
    tileRef.current = map
    if (!silent) setTiles(map)
    return true
  }).current
  const errorHandler = useRef((id: string, serial: number, message: string) => {
    if (tileRef.current.get(id)?.serial !== serial) return
    recordRenderDiagnostic({ kind: 'error', errorCode: renderDiagnosticError(message) })
    // Failed display payloads cannot be considered resident cache hits on a
    // subsequent request for the same camera. Unrelated old work cannot label
    // a newer completed frame as failed.
    dropTiles((_key, tile) => tile.key === id)
    const capture = nativeNavigationHandoff.current
    if (capture && viewportPreviewKey(capture.identity) === id) nativeNavigationHandoff.finish(capture, false)
    if (desired.current.includes(id)) {
      // A missing display tile cannot certify a complete frame. Retain the
      // published residents and report the failure without publishing a hole.
      failedTiles.current.add(id)
      setStats((s) => ({
        ...s,
        complete: false,
      }))
      setRetainedStatus('')
      setFailure(message)
      latestContext.current.onRenderFailure?.()
      if (shouldUseExactCpuFallback(latestContext.current.backend, message)) {
        clearTimeout(displayRetries.current.timer)
        latestContext.current.onFallback(String(message))
        return
      }
      const key = activePlanKey.current
      if (displayRetries.current.key !== key) {
        clearTimeout(displayRetries.current.timer)
        displayRetries.current = { key, attempts: 0 }
      }
      const retry = displayRetries.current, token = navigation.current
      if (retry.attempts < 2 && retry.timer === undefined) {
        retry.attempts++
        retry.timer = setTimeout(() => {
          retry.timer = undefined
          if (navigation.current === token && client.current && failedTiles.current.size)
            setDisplayRetry(value => value + 1)
        }, 250)
      }
    }
  }).current
  const damageHandler = useRef((damage: TileDamage) => {
    // Returning to the already displayed document only levels the worker
    // scene; its inverse patch damage must not evict those valid residents.
    if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        pendingReconcileSync.current?.client === client.current) return
    const local = pendingLocalizedDamage.current
    const matchesLocal = !!local && client.current === local.client &&
      pageOwner.current.scope === local.scope && pageOwner.current.pageId === local.pageId
    const historySync = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
      pendingHistorySync.current?.client === client.current ? pendingHistorySync.current : null
    const deferRepaint = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && (matchesLocal || !!historySync)
    const markSilent = (dropped: boolean) => {
      if (!dropped || !deferRepaint) return
      if (matchesLocal && local) local.silentEvicted = true
      if (historySync) historySync.silentEvicted = true
    }
    // Patch damage arrives before the request's tiles: evict stale residents
    // so replacements are accepted and untouched ones keep their pixels.
    if (damage.full) {
      if (matchesLocal && damage.reason === 'propagation-chain' && local.lazyDamage && !local.damage) {
        local.damage = computeLocalizedDocumentDamage(local.from, local.to, local.pageId)
        local.lazyDamage = false
      }
      if (matchesLocal && local.damage && damage.reason === 'propagation-chain') {
        coverageRetention.current.clear()
        markSilent(dropTiles((_key, tile) =>
          tile.document !== local.from ||
          !!tile.viewportPreview || !!tile.lod || !!tile.committedViewport ||
          !tileOutsideDamage(tile, local.damage!), deferRepaint))
        return
      }
      if (local) {
        local.fullInvalidated = true
        local.lazyDamage = false
      }
      if (restoredDocumentTiles.current === pageOwner.current.document) {
        restoredDocumentTiles.current = null
        coverageRetention.current.clear()
        markSilent(dropTiles((_key, tile) => tile.document !== pageOwner.current.document, deferRepaint))
        return
      }
      pageResidency.clear(); documentResidency.evictDocument(pageOwner.current.document.id); coverageRetention.current.clear(); markSilent(dropTiles(() => true, deferRepaint))
    } else {
      if (matchesLocal && local.directTransition) {
        local.workerBoundedDamage = true
        if (damage.bounds || damage.rects?.length) local.workerHadDamageBounds = true
      }
      const narrow = matchesLocal && local.directTransition && damage.nativeDisplay?.zoom === local.camera.zoom &&
        damage.nativeDisplay.x === local.camera.x && damage.nativeDisplay.y === local.camera.y
        ? damage.nativeDisplay : undefined
      // The worker supplied complete same-density damage. The generic
      // document envelope still applies to every other sampling lattice.
      if (narrow && local) {
        local.damage = null
        local.lazyDamage = false
      } else if (matchesLocal && local.lazyDamage && !local.damage) {
        local.damage = computeLocalizedDocumentDamage(local.from, local.to, local.pageId)
        local.lazyDamage = false
      }
      markSilent(dropTiles((_key, tile) => {
        const r = tileWorldRect(tile)
        const sameNativeTile = local && narrow && tile.document === local.from && !tile.viewportPreview && !tile.lod &&
          !tile.committedViewport && tile.backend === 'webgpu' && !!tile.gpuTile && tile.zoom === narrow.zoom &&
          (tile.phaseX ?? 0) === local.phase.x && (tile.phaseY ?? 0) === local.phase.y
        if (paintDamageIntersects(sameNativeTile ? { full:false, rects:narrow.rects } : damage,
          [r.x, r.y, r.width, r.height])) return true
        if (matchesLocal && local.damage &&
            (tile.viewportPreview || tile.lod || tile.committedViewport || !tileOutsideDamage(tile, local.damage))) return true
        return false
      }, deferRepaint))
    }
  }).current
  useEffect(() => {
    client.current = takeWarmImportCanvas(props.navigationInputOwner, doc.id) ??
      new KernelClient({ gpuContention: props.gpuFallbackOnBusy ? 'fallback' : 'queue' })
    previewDevice.current = { client: client.current }
    navigationIntentOwner.reset(client.current)
    setRasterClient(client.current)
    client.current.onDamage = damageHandler
    return () => {
      clearTimeout(displayRetries.current.timer)
      nativeNavigationHandoff.invalidate()
      navigationIntentOwner.reset({})
      client.current?.dispose()
      client.current = null
      previewDevice.current = { client: null }
      presentationOwnership.current.clear()
      preflightSync.current?.dispose()
      preflightSync.current = null
      pendingHistorySync.current = null
      pendingReconcileSync.current = null
      editHistoryFrame.current = null
      owner.dispose()
      lodSnapshots.clear()
      bitmapRetirement.retire([...tileRef.current.values(), ...pageResidency.values(),
        ...documentResidency.values(), ...(heldDisplay.current?.residents.values() || [])], [])
      heldDisplay.current = null
      pageResidency.clear()
      documentResidency.clear()
    }
  }, [owner, lodSnapshots, damageHandler, navigationIntentOwner, nativeNavigationHandoff, props.gpuFallbackOnBusy])
  useEffect(() => {
    if (!props.releaseRetainedSource) return
    const timer = window.setTimeout(() => client.current?.releaseRetainedDocument(), RETAINED_DOCUMENT_RELEASE_MS)
    return () => window.clearTimeout(timer)
  }, [props.releaseRetainedSource])
  useEffect(() => {
    if (rasterClient && props.navigationInputOwner && !props.paused && props.visible !== false)
      return rasterClient.bindNavigationInput(props.navigationInputOwner)
  }, [rasterClient, props.navigationInputOwner, props.paused, props.visible])
  // A camera sample replaces only waiting work. Cancelling an already running
  // same-content capture at each sample can starve continuous navigation when
  // rendering takes longer than the sampling interval. Content/owner, extent,
  // visibility still invalidate its pixel ownership. Running captures retain
  // their original camera across quiet/release unless a narrower old zoom-out
  // capture is explicitly revoked. They never become exact ACKs.
  useEffect(() => {
    const c = client.current
    return () => {
      coverageGeneration.current++
      coverageFlight.current = null
      if (c && client.current === c) navigationIntentOwner.reset(c)
      nativeNavigationHandoff.invalidate()
      sequentialPending.current?.cancel()
      sequentialPending.current = null
      sequentialRepair.current = null
      if (previewAdmission.current.contract === contract && previewAdmission.current.active)
        previewAdmission.current.key = undefined
    }
  }, [contract, doc, width, height, dpr, navigationZoom.suspended,
    props.paused, props.visible, nativeNavigation, navigationIntentOwner, nativeNavigationHandoff])
  useLayoutEffect(() => {
    const old = pageOwner.current
    const local = pageResidency.size && old.scope === pageScope && old.document !== doc && old.document.pages === doc.pages
      ? pageEditScope(old.document, doc) : undefined
    const invalidated = pageResidency.synchronize(doc, pageScope, local?.pageId)
    documentResidency.synchronize(doc.id, doc, docScope)
    const synchronized = old.scope === pageScope && (syncedDoc.current === doc || (!invalidated && old.synchronized))
    if (local) for (const tile of pageResidency.values()) {
      // Only the inactive, proved-unchanged page owners are rebound. Any
      // whole-viewport cache receipt belongs to the original rendering request.
      tile.document = doc
      tile.viewportCache = undefined
      tile.previewSource = undefined
    }
    if (lastIdentity.current !== identity) {
      const device = previewDevice.current
      const activeDeviceKey = residentDisplay && client.current && device.client === client.current ? device.key : undefined
      // Take the destination first: admitting the outgoing page must not evict
      // the very page being revisited. A local edit only preserves pages
      // certified independent of its modified nodes and resources.
      let restored = pageResidency.take(pageId)
      let restoredFromDocument = false
      if (!restored && activeDeviceKey && old.document.id !== doc.id && immutableDocument(doc)) {
        const parked = documentResidency.take(doc.id, pageId, doc, docScope, activeDeviceKey)
        if (parked?.length && parked.every(tile =>
          tile.document === doc && tile.gpuTile !== undefined &&
          tile.residentDevice?.client === client.current && tile.residentDevice.key === activeDeviceKey)) {
          restored = parked
          restoredFromDocument = true
        }
      }
      const sameDocSwitch = !invalidated && old.document === doc && old.scope === pageScope && syncedDoc.current === doc
      const crossDocSwitch = !!activeDeviceKey && old.document !== doc && old.document.id !== doc.id &&
        old.docScope === docScope && immutableDocument(old.document) && syncedDoc.current === old.document
      const candidates = sameDocSwitch
        ? [...tileRef.current.values()].filter(tile => ready.current.has(tile.key) && tile.document === doc)
        : crossDocSwitch
          ? [...tileRef.current.values()].filter(tile =>
              ready.current.has(tile.key) && tile.document === old.document && tile.gpuTile !== undefined &&
              tile.residentDevice?.client === client.current && tile.residentDevice.key === activeDeviceKey)
          : []
      const outgoingDoc = sameDocSwitch ? doc : old.document
      const outgoingDisplayed = heldDisplay.current?.document === outgoingDoc && heldDisplay.current.pageId === old.pageId
        ? [...heldDisplay.current.residents.values()] : []
      const outgoingPlan = activePlan.current?.document === outgoingDoc && activePlan.current.pageId === old.pageId
        ? [...activePlan.current.ids].flatMap(key => {
            const tile = tileRef.current.get(key)
            return tile ? [tile] : []
          }) : []
      const priorCamera = outgoingCamera.current.document === outgoingDoc && outgoingCamera.current.pageId === old.pageId
        ? outgoingCamera.current
        : heldDisplay.current?.document === outgoingDoc && heldDisplay.current.pageId === old.pageId
          ? { view: heldDisplay.current.view, width: heldDisplay.current.width, height: heldDisplay.current.height, renderScale: heldDisplay.current.rasterScale }
          : activePlan.current?.document === outgoingDoc && activePlan.current.pageId === old.pageId
            ? { view: activePlan.current.view, width: activePlan.current.width, height: activePlan.current.height, renderScale: activePlan.current.rasterScale }
            : undefined
      const priorViewport = priorCamera && priorCamera.width > 0 && priorCamera.height > 0 && priorCamera.view.zoom > 0
        ? {
            x: -priorCamera.view.x / priorCamera.view.zoom,
            y: -priorCamera.view.y / priorCamera.view.zoom,
            width: priorCamera.width / priorCamera.view.zoom,
            height: priorCamera.height / priorCamera.view.zoom,
          }
        : undefined
      if (sameDocSwitch) {
        const retain = candidates.length
          ? prioritizePageResidents({
              candidates,
              displayed: outgoingDisplayed,
              activePlan: outgoingPlan,
              viewport: priorViewport,
              scale: priorCamera?.renderScale,
              byteLimit: pageResidency.limit,
            })
          : []
        if (retain.length) pageResidency.store(old.pageId, retain,
          estimatedTileResidencyBytes(retain))
      } else if (crossDocSwitch && candidates.length) {
        const availableInactive = Math.max(0, memoryPolicy.inactiveBytes - pageResidency.bytes)
        const retain = availableInactive > 0
          ? prioritizePageResidents({
              candidates,
              displayed: outgoingDisplayed,
              activePlan: outgoingPlan,
              viewport: priorViewport,
              scale: priorCamera?.renderScale,
              byteLimit: availableInactive,
            })
          : []
        if (retain.length) {
          documentResidency.store(old.document.id, old.pageId, old.document, docScope, activeDeviceKey, retain, availableInactive)
        }
      }
      if (old.document.id !== doc.id) {
        editHistoryFrame.current = null
        lodSnapshots.clear()
      }
      restoredDocumentTiles.current = restoredFromDocument ? doc : null
      const retained = new Set([...pageResidency.values(), ...documentResidency.values()])
      coverageRetention.current.clear()
      dropTiles((_key, tile) => !retained.has(tile))
      const map = new Map((restored || []).map(tile => {
        // Pixels and serial stay unchanged, preserving the existing compositor
        // upload. Only the new active raster contract's bookkeeping changes.
        tile.revision = contract.revision
        return [tile.key, tile] as const
      }))
      admissionTracker.reset()
      tileRef.current = map
      ready.current = new Set(map.keys())
      activePlan.current = null
      acknowledged.current = undefined
      // A cold page may be superseded before its first worker request. An
      // unchanged document and raster scope retain the prior acknowledgement.
      syncedDoc.current = synchronized ? doc : null
      lastSubmittedSyncDoc.current = syncedDoc.current
      setTiles(map)
      setDisplayed(null)
      lastIdentity.current = identity
    }
    pageOwner.current = { document: doc, pageId, scope: pageScope, docScope, synchronized }
  }, [identity, doc, pageScope, docScope, residentDisplay, memoryPolicy.inactiveBytes, contract.revision, dropTiles, pageResidency, documentResidency])
  const preflightContext = useRef({
    doc, pageId, pageScope, view, requestedView, renderCamera, renderPhase, renderScale,
    width, height, dpr, backend, rasterProfile, residentDisplay, residentEditHistory,
    nativeLeafHistory, hdrCompositing, requestedContract, cameraMoving, zooming,
    filteredContent, sketchBackdropContent, historyLeaf,
    navigationZoomActive: navigationZoom.active, navigationZoomSuspended: navigationZoom.suspended,
    grid: props.grid, checkerboard: props.checkerboard, pixelPreview: props.pixelPreview,
    animation: props.animation, paused: props.paused, visible: props.visible,
    panGestureActive: props.panGestureActive, presentationEpoch: props.presentationEpoch,
    progressiveBlurRepair: props.progressiveBlurRepair, zoomFocusCapture: props.zoomFocusCapture,
    progressiveBlurWarm: props.progressiveBlurWarm,
  })
  preflightContext.current = {
    doc, pageId, pageScope, view, requestedView, renderCamera, renderPhase, renderScale,
    width, height, dpr, backend, rasterProfile, residentDisplay, residentEditHistory,
    nativeLeafHistory, hdrCompositing, requestedContract, cameraMoving, zooming,
    filteredContent, sketchBackdropContent, historyLeaf,
    navigationZoomActive: navigationZoom.active, navigationZoomSuspended: navigationZoom.suspended,
    grid: props.grid, checkerboard: props.checkerboard, pixelPreview: props.pixelPreview,
    animation: props.animation, paused: props.paused, visible: props.visible,
    panGestureActive: props.panGestureActive, presentationEpoch: props.presentationEpoch,
    progressiveBlurRepair: props.progressiveBlurRepair, zoomFocusCapture: props.zoomFocusCapture,
    progressiveBlurWarm: props.progressiveBlurWarm,
  }
  useLayoutEffect(() => {
    if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC === '0' || !props.subscribeDocumentCommits) return
    const available = (ctx: typeof preflightContext.current) =>
      !ctx.paused && ctx.visible !== false && !ctx.navigationZoomActive && !ctx.navigationZoomSuspended &&
      !ctx.cameraMoving && !ctx.zooming && !ctx.panGestureActive && !ctx.hdrCompositing && !ctx.animation &&
      ctx.width > 0 && ctx.height > 0
    const preparation = props.prepareStroke
    if (preparation) preparation.current = geometry => {
      const ctx = preflightContext.current
      if (!available(ctx) || syncedDoc.current !== ctx.doc || lastSubmittedSyncDoc.current !== ctx.doc ||
          preflightSync.current || pageOwner.current.scope !== ctx.pageScope || pageOwner.current.pageId !== ctx.pageId) return
      client.current?.prepareStretch(geometry)
    }
    const scheduleReconcile = (
      target: SurfaceProps['document'],
      ctx: typeof preflightContext.current,
      c: KernelClient,
    ): PreflightSync => {
      const reconcileToken = { client: c }
      pendingReconcileSync.current = reconcileToken
      const entry: PreflightSync = {
        kind: 'commit', client: c, doc: target, pageId: ctx.pageId, pageScope: ctx.pageScope,
        epoch: ctx.presentationEpoch, backend: ctx.backend, rasterProfile: ctx.rasterProfile,
        renderCamera: { ...ctx.renderCamera }, width: ctx.width, height: ctx.height, dpr: ctx.dpr,
        syncDamageState: null, bufferedTiles: [], disposed: false, submitted: false,
        job: Promise.resolve() as unknown as Promise<import('./client').KernelResult>,
        dispose: () => {
          entry.disposed = true
          if (pendingReconcileSync.current === reconcileToken) pendingReconcileSync.current = null
          for (const tile of entry.bufferedTiles.splice(0)) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
          }
        },
      }
      entry.job = mailbox.runImmediate(() => !entry.disposed && !latestContext.current.paused && client.current === c, () => {
        entry.submitted = true
        lastSubmittedSyncDoc.current = target
        const clearReconcile = () => {
          if (pendingReconcileSync.current === reconcileToken) pendingReconcileSync.current = null
        }
        const job = c.render(target, {
          pageId: ctx.pageId, width: Math.ceil(ctx.width * ctx.dpr), height: Math.ceil(ctx.height * ctx.dpr),
          view: ctx.renderCamera, transparent: false, grid: ctx.grid, checkerboard: ctx.checkerboard,
          pixelPreview: ctx.pixelPreview || undefined, rasterProfile: ctx.rasterProfile,
          tileViewport: [], renderIntent: 'canvas',
          ...(ctx.presentationEpoch === undefined ? {} : {
            tileOwner: { documentId: target.id, sessionEpoch: ctx.presentationEpoch },
          }),
        }, false, ctx.backend, false, false, undefined, tile => {
          if (entry.disposed) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
            return
          }
          entry.bufferedTiles.push(tile)
        })
        job.then(() => {
          clearReconcile()
          if (!entry.disposed && client.current === c && syncedDoc.current === null &&
              lastSubmittedSyncDoc.current === target) syncedDoc.current = target
        }, () => {
          clearReconcile()
          if (client.current === c && lastSubmittedSyncDoc.current === target) lastSubmittedSyncDoc.current = null
        })
        return job
      })
      const clearToken = () => {
        if (pendingReconcileSync.current === reconcileToken) pendingReconcileSync.current = null
        if (preflightSync.current === entry) preflightSync.current = null
      }
      void entry.job.then(clearToken, clearToken)
      return entry
    }
    const unsubscribe = props.subscribeDocumentCommits(event => {
      const c = client.current, ctx = preflightContext.current
      if (!c || !available(ctx)) return
      const nextDoc = event.document
      if (event.pageId !== ctx.pageId || nextDoc.id !== ctx.doc.id || event.session !== (ctx.presentationEpoch || 0)) return
      const pendingPreflight = preflightSync.current
      if (nextDoc === syncedDoc.current) {
        const stalePreflight = pendingPreflight && pendingPreflight.doc !== nextDoc ? pendingPreflight : undefined
        const divergent = !!stalePreflight?.submitted || lastSubmittedSyncDoc.current !== nextDoc
        if (stalePreflight) {
          stalePreflight.dispose()
          if (preflightSync.current === stalePreflight) preflightSync.current = null
          pendingHistorySync.current = null
        }
        if (divergent) {
          // A fast undo/redo returned to the scene the main thread already
          // displays while a preflight may have advanced the worker elsewhere.
          // Drop that result and level the worker back to this exact document.
          if (pendingPreflight && preflightSync.current === pendingPreflight) {
            pendingPreflight.dispose()
            preflightSync.current = null
          }
          pendingHistorySync.current = null
          syncedDoc.current = null
          lastSubmittedSyncDoc.current = null
          pendingLocalizedDamage.current = null
          preflightSync.current = scheduleReconcile(nextDoc, ctx, c)
        }
        return
      }
      if (nextDoc === lastSubmittedSyncDoc.current) {
        if (!pendingPreflight || pendingPreflight.doc === nextDoc) return
        const submitted = !!pendingPreflight.submitted
        pendingPreflight.dispose()
        if (preflightSync.current === pendingPreflight) preflightSync.current = null
        pendingHistorySync.current = null
        if (submitted) {
          syncedDoc.current = null
          lastSubmittedSyncDoc.current = null
          pendingLocalizedDamage.current = null
          preflightSync.current = scheduleReconcile(nextDoc, ctx, c)
        }
        return
      }
      preflightSync.current?.dispose()
      preflightSync.current = null
      pendingHistorySync.current = null
      if (event.kind === 'undo' || event.kind === 'redo') {
        const retained = editHistoryFrame.current
        const history = retained?.frame
        const device = previewDevice.current
        if (ctx.residentEditHistory && history?.document === nextDoc && device.client === c && device.key &&
            tilePreviewContractMatches({ ...history, pixelRatio: history.dpr }, { ...ctx.requestedContract, document: nextDoc }) &&
            historyViewportMatches(history, ctx.requestedView, ctx.width, ctx.height, ctx.dpr) &&
            ctx.renderScale === history.rasterScale &&
            nativeHistoryFrame(history, c, device.key, presentationOwnership.current) &&
            equalValue(retained?.witness, nextDoc)) {
          c.cancelTileFill()
          c.cancelPreview()
          if (!latestContext.current.interaction?.active) c.cancelPreview('interaction')
          const historyToken = { client: c, silentEvicted: false }
          const entry: PreflightSync = {
            kind: 'history', client: c, doc: nextDoc, pageId: ctx.pageId, pageScope: ctx.pageScope,
            epoch: ctx.presentationEpoch, backend: ctx.backend, rasterProfile: ctx.rasterProfile,
            renderCamera: { ...ctx.renderCamera }, width: ctx.width, height: ctx.height, dpr: ctx.dpr,
            retainedHistory: retained, witnessVerified: nextDoc, historyToken, bufferedTiles: [], disposed: false,
            job: Promise.resolve() as unknown as Promise<import('./client').KernelResult>,
            dispose: () => {
              entry.disposed = true
              if (pendingHistorySync.current === historyToken) pendingHistorySync.current = null
              if (historyToken.silentEvicted) setTiles(new Map(tileRef.current))
            },
          }
          entry.job = mailbox.runImmediate(() => !entry.disposed && !latestContext.current.paused && client.current === c, () => {
            entry.submitted = true
            pendingHistorySync.current = historyToken
            const clearHistory = () => {
              if (pendingHistorySync.current === historyToken) pendingHistorySync.current = null
            }
            const job = c.render(nextDoc, {
              pageId: ctx.pageId, width: Math.ceil(ctx.width * ctx.dpr), height: Math.ceil(ctx.height * ctx.dpr),
              view: ctx.renderCamera, transparent: false, grid: false, rasterProfile: ctx.rasterProfile,
              tileViewport: [], renderIntent: 'canvas', synchronizeCanvasOnly: true,
              ...(ctx.presentationEpoch === undefined ? {} : {
                tileOwner: { documentId: nextDoc.id, sessionEpoch: ctx.presentationEpoch },
              }),
            }, false, ctx.backend, false, false)
            job.then(clearHistory, clearHistory)
            return job
          })
          void entry.job.catch(() => {})
          preflightSync.current = entry
          return
        }
      }
      if (syncedDoc.current !== ctx.doc || lastSubmittedSyncDoc.current !== ctx.doc ||
          pageOwner.current.scope !== ctx.pageScope || pageOwner.current.pageId !== ctx.pageId ||
          ctx.zoomFocusCapture || ctx.progressiveBlurWarm) return
      const localState = {
        client: c,
        from: ctx.doc,
        to: nextDoc,
        pageId: ctx.pageId,
        scope: ctx.pageScope,
        damage: null as import('../model').Bounds | null,
        lazyDamage: true,
        directTransition: true,
        fullInvalidated: false,
        workerBoundedDamage: false,
        workerHadDamageBounds: false,
        camera: { ...ctx.renderCamera },
        phase: { ...ctx.renderPhase },
        silentEvicted: false,
      }
      const savedPlan = lastExactPlanTiles.current
      const canonical = import.meta.env.VITE_DESIGN_WHOLE_VIEWPORT_REFINE !== '0' && ctx.residentDisplay &&
        ctx.backend === 'webgpu' && !ctx.hdrCompositing && !ctx.grid && !ctx.checkerboard && !ctx.pixelPreview &&
        Math.ceil(ctx.width * ctx.dpr) * Math.ceil(ctx.height * ctx.dpr) <= 4_194_304 &&
        needsEffectViewport(ctx.filteredContent, ctx.sketchBackdropContent, ctx.historyLeaf, event.kind !== 'edit')
      const repairTiles = !canonical && ctx.residentDisplay && ctx.backend === 'webgpu' && ctx.rasterProfile === 'analytic' &&
        !ctx.grid && !ctx.checkerboard && !ctx.pixelPreview && ctx.renderScale <= 64 &&
        savedPlan && savedPlan.pageId === ctx.pageId && savedPlan.width === ctx.width &&
        savedPlan.height === ctx.height && savedPlan.dpr === ctx.dpr &&
        savedPlan.camera.x === ctx.renderCamera.x && savedPlan.camera.y === ctx.renderCamera.y &&
        savedPlan.camera.zoom === ctx.renderCamera.zoom && savedPlan.tiles.length > 0 && savedPlan.tiles.length <= 64
        ? savedPlan.tiles : undefined
      c.cancelTileFill()
      c.cancelPreview()
      const bufferedTiles: TileResult[] = []
      const entry: PreflightSync = {
        kind: 'commit', client: c, doc: nextDoc, pageId: ctx.pageId, pageScope: ctx.pageScope,
        epoch: ctx.presentationEpoch, backend: ctx.backend, rasterProfile: ctx.rasterProfile,
        renderCamera: { ...ctx.renderCamera }, width: ctx.width, height: ctx.height, dpr: ctx.dpr,
        syncDamageState: localState, bufferedTiles, disposed: false,
        job: Promise.resolve() as unknown as Promise<import('./client').KernelResult>,
        dispose: () => {
          entry.disposed = true
          if (pendingLocalizedDamage.current === localState) pendingLocalizedDamage.current = null
          if (localState.silentEvicted) setTiles(new Map(tileRef.current))
          for (const tile of bufferedTiles.splice(0)) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
          }
        },
      }
      entry.job = mailbox.runImmediate(() => !entry.disposed && !latestContext.current.paused && client.current === c, () => {
        entry.submitted = true
        pendingLocalizedDamage.current = localState
        lastSubmittedSyncDoc.current = nextDoc
        const clearPending = () => {
          if (pendingLocalizedDamage.current === localState) pendingLocalizedDamage.current = null
        }
        const job = c.render(nextDoc, {
          pageId: ctx.pageId, width: Math.ceil(ctx.width * ctx.dpr), height: Math.ceil(ctx.height * ctx.dpr),
          view: ctx.renderCamera, transparent: false, grid: ctx.grid, checkerboard: ctx.checkerboard,
          pixelPreview: ctx.pixelPreview || undefined, rasterProfile: ctx.rasterProfile,
          tileViewport: [], ...(repairTiles ? { canonicalRepairTiles: repairTiles } : {}),
          ...(canonical && { wholeViewportCommit: true, wholeViewportOrigin: { x: ctx.requestedView.x * ctx.dpr, y: ctx.requestedView.y * ctx.dpr } }),
          renderIntent: 'canvas',
          ...(ctx.progressiveBlurRepair && { progressiveBlurRepair: true }),
          ...(ctx.presentationEpoch === undefined ? {} : {
            tileOwner: { documentId: nextDoc.id, sessionEpoch: ctx.presentationEpoch },
          }),
        }, false, ctx.backend, false, false, undefined, tile => {
          if (entry.disposed) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
            return
          }
          bufferedTiles.push(tile)
        })
        job.then(clearPending, clearPending)
        return job
      })
      void entry.job.catch(() => {})
      preflightSync.current = entry
    })
    return () => {
      if (preparation) preparation.current = null
      unsubscribe()
    }
  }, [props.subscribeDocumentCommits, props.prepareStroke, mailbox])
  useLayoutEffect(() => {
    outgoingCamera.current = { document: doc, pageId, view, width, height, renderScale }
  }, [doc, pageId, view.x, view.y, view.zoom, width, height, renderScale])
  navigationSchedulePending.current = navigationPreviewScheduleKey({
    holdEnabled: isOptInFlagEnabled(import.meta.env, 'VITE_DESIGN_NAVIGATION_SCHEDULE_HOLD'),
    active: navigationZoom.active,
    suspended: navigationZoom.suspended,
    sampleSequence: navigationZoom.sample?.sequence,
    zoomingIn: navigationZoom.zoomingIn,
    zoomingOut: navigationZoom.zoomingOut,
    panAfterZoomOut: navigationZoom.panAfterZoomOut,
    panGestureActive: props.panGestureActive === true,
    identity,
    revision: contract.revision,
    width, height, dpr,
    x: view.x, y: view.y, zoom: view.zoom,
  })
  useEffect(() => {
    navigationScheduleMounted.current = true
    return () => { navigationScheduleMounted.current = false }
  }, [])
  useEffect(() => {
    const publishCounts = () => {
      const node = tilesHost.current
      if (!node) return
      node.dataset.navigationScheduleRuns = String(navigationScheduleRuns.current)
      node.dataset.navigationScheduleHolds = String(navigationScheduleHolds.current)
    }
    // A later camera frame of this same sample must not abort the GPU viewport
    // redraw already queued. Stillness and a new sample still release it.
    const releaseSchedule = () => {
      const owned = navigationScheduleOwned.current
      if (navigationScheduleMounted.current && navigationSchedulePending.current === owned && owned !== null) return
      navigationScheduleOwned.current = null
      cancelOverviewHold.current?.()
      cancelOverviewHold.current = undefined
      navigationRefinement.update()
      translationRefinement.update()
      translationCoverage.current = undefined
      navigation.current++
      for (const wake of presentationWaiters.current.splice(0)) wake()
      activeFill.current?.cancel()
    }
    const c = client.current
    if (!c || width <= 0 || height <= 0) {
      if (navigationScheduleOwned.current !== null) releaseSchedule()
      return () => { releaseSchedule() }
    }
    const scheduleKey = navigationSchedulePending.current
    if (navigationPreviewContinues(navigationScheduleOwned.current, scheduleKey)) {
      const pendingPreflight = preflightSync.current
      if (pendingPreflight && !pendingPreflight.disposed) {
        pendingPreflight.dispose()
        preflightSync.current = null
      }
      navigationScheduleHolds.current++
      previousFillView.current = view
      publishCounts()
      return () => { releaseSchedule() }
    }
    navigationScheduleOwned.current = scheduleKey
    navigationScheduleRuns.current++
    publishCounts()
    const candidatePreflight = preflightSync.current
    const compatiblePreflight = candidatePreflight && !candidatePreflight.disposed &&
      candidatePreflight.client === c &&
      candidatePreflight.pageId === pageId && candidatePreflight.pageScope === pageScope &&
      candidatePreflight.epoch === props.presentationEpoch && candidatePreflight.backend === backend &&
      candidatePreflight.rasterProfile === rasterProfile &&
      candidatePreflight.width === width && candidatePreflight.height === height && candidatePreflight.dpr === dpr &&
      candidatePreflight.renderCamera.x === renderCamera.x && candidatePreflight.renderCamera.y === renderCamera.y &&
      candidatePreflight.renderCamera.zoom === renderCamera.zoom &&
      !navigationZoom.active && !cameraMoving && !zooming && !props.paused && props.visible !== false && !props.interaction?.active
      ? candidatePreflight : null
    // A stroke selects its new layer before the backing switches to the new
    // document. The selection-only render still describes the old backing.
    // Keep the submitted patch and its damage receipt until the document
    // catches up. Never acknowledge the new revision from this intermediate render.
    if (compatiblePreflight?.kind === 'commit' &&
        compatiblePreflight.syncDamageState?.from === doc && syncedDoc.current === doc &&
        compatiblePreflight.doc === props.interaction?.document &&
        !props.panGestureActive && !props.animation && !hdrCompositing) {
      return () => { releaseSchedule() }
    }
    const matchedPreflight = compatiblePreflight?.doc === doc ? compatiblePreflight : null
    if (matchedPreflight) {
      preflightSync.current = null
    } else if (candidatePreflight) {
      candidatePreflight.dispose()
      preflightSync.current = null
    }
    const token = ++navigation.current
    navigationRefinement.update()
    translationRefinement.update()
    translationCoverage.current = undefined
    nativeNavigationHandoff.stopWaiting()
    coverageRetention.current.trim(contract.revision, displayBudget, tileRef.current)
    const previousView = previousFillView.current
    previousFillView.current = view
    if (coverageDirection.current.contract !== contract) coverageDirection.current = { contract, zoomOut: false }
    const flippedToZoomOut = !!previousView && previousView.zoom !== view.zoom &&
      view.zoom < previousView.zoom && !coverageDirection.current.zoomOut
    if (previousView && previousView.zoom !== view.zoom) coverageDirection.current.zoomOut = view.zoom < previousView.zoom
    const zoomOutCoverage = coverageDirection.current.zoomOut
    const releasedPan = coverageDirection.current.panActive && !props.panGestureActive
    coverageDirection.current.panActive = props.panGestureActive
    const unfilteredDesktop = renderExecutionPolicy.desktopDisplay && rasterProfile === 'analytic' &&
      !doc.colorManagement && !filteredContent
    const panDevice = previewDevice.current.client === c ? previewDevice.current.key : undefined
    const adaptiveFrame = import.meta.env.VITE_DESIGN_ADAPTIVE_PAN_TILES === '1' &&
      unfilteredDesktop && residentDisplay && backend === 'webgpu' && !hdrCompositing &&
      !zooming && !cameraDependent && !sharpNavigation && !nativeVisibleTiles && !retainedEditViewport &&
      !props.interaction?.active && !props.animation && !props.grid && !props.checkerboard && !props.pixelPreview &&
      detailLevel > 1 / 8 && detailLevel <= 1 && reusableFrame && displayed && !displayed.preview &&
      displayed.revision === contract.revision && displayed.width === width && displayed.height === height &&
      displayed.view.zoom === view.zoom && displayed.view.zoom === requestedView.zoom && syncedDoc.current === doc &&
      lastSubmittedSyncDoc.current === doc && !!panDevice &&
      (displayed.adaptivePan || [...displayed.residents.values()].some(tile => tile.committedViewport)) &&
      [...displayed.residents.values()].every(tile => tileRef.current.get(tile.key) === tile &&
        ready.current.has(tile.key) && tile.document === doc && tile.revision === contract.revision &&
        (tile.committedViewport || !tile.viewportPreview && !tile.lod) &&
        Number.isSafeInteger(tile.gpuTile) && tile.gpuTile! > 0 &&
        tile.residentDevice?.client === c && tile.residentDevice.key === panDevice &&
        tileHasNativePhase(tile, displayed.view, dpr)) ? displayed : undefined
    const heldPan = !!adaptiveFrame && !!props.panGestureActive && !navigationZoom.active &&
      !props.paused && props.visible !== false && import.meta.env.VITE_DESIGN_PAN_PRESENT_PREVIEW !== '0' &&
      Math.max(0, width - Math.abs(requestedView.x - adaptiveFrame.view.x)) *
        Math.max(0, height - Math.abs(requestedView.y - adaptiveFrame.view.y)) >= width * height / 2
    const wasHeldPan = coverageDirection.current.adaptivePanHeld
    coverageDirection.current.adaptivePanHeld = heldPan
    if (heldPan) {
      // The compositor already moves the ACKed viewport during hand pans.
      // Let one exact repair own the released camera instead of competing
      // with batches for intermediate pointer positions or the idle rim.
      if (!wasHeldPan) {
        c.cancelTileFill()
        c.cancelPreview()
        navigationIntentOwner.reset(c)
        previewAdmission.current.active = false
        activePlan.current = null
        desired.current = []
        setStats(s => s.complete ? { ...s, complete: false } : s)
      }
      return
    }
    const generation = coverageGeneration.current
    // Panning within a density does not invalidate world pixels. Finish the
    // running batch; discard queued old plans and admit the latest view.
    const stableWorldFill=import.meta.env.VITE_DESIGN_PAN_TILE_CONTINUATION!=='0'&&!cameraDependent&&!nativeSampling
    const fillKey = navigationZoom.active ? `navigation-preview:${width}:${height}:${dpr}` :
      JSON.stringify([renderScale,stableWorldFill?renderPhase.x:renderCamera.x,stableWorldFill?renderPhase.y:renderCamera.y,
        width,height,dpr,!!props.paused,!!props.progressiveBlurRepair])
    const repair = sequentialRepair.current
    const repairScope = repair?.contract === contract && repair.width === width && repair.height === height && repair.dpr === dpr &&
      !props.paused && props.visible !== false && !navigationZoom.suspended
    if (repair && !repairScope) sequentialRepair.current = null
    if (fillOwner.current?.contract !== contract || fillOwner.current.key !== fillKey) {
      // A declined optional capture owes one real native batch a turn. Camera
      // changes may supersede its queued successors, not cancel that batch.
      if (!repairScope && !matchedPreflight) c.cancelTileFill(undefined, navigationZoom.active ? view.zoom * dpr : renderScale, navigationZoom.active && zoomOutCoverage)
      fillOwner.current = { contract, key: fillKey }
    } else if (flippedToZoomOut && navigationZoom.active && !repairScope) {
      // Immediate 0ms wheel reversal preempts inward focal tile preparation so
      // the worker is free for outward/resting settle without backlog (#1507).
      c.cancelTileFill(undefined, view.zoom * dpr, true)
    }
    if (activePlanKey.current !== frameKey) incompleteFillRetry.current = undefined
    activePlanKey.current = frameKey
    if (rasterOwner.current !== contract) {
      if (!matchedPreflight) c.cancelPreview()
      rasterOwner.current = contract
    }
    const runningNavigation = nativeNavigationHandoff.current
    const retainNavigation = nativeNavigation && runningNavigation?.identity.client === c &&
      runningNavigation.identity.document === doc && runningNavigation.identity.revision === contract.revision
    if (previewAdmission.current.active && !navigationZoom.active) {
      const flight = coverageFlight.current
      if (flight?.contract === contract && flight.generation === generation) {
        flight.cancelObsoleteZoomOut(requestedView, width, height)
        // After an outward navigation and pointer release, the pending old
        // crop would finish ahead of a second capture of the final camera.
        // Keep displayed pixels and yield the old crop at its original fence.
        if (releasedPan && zoomOutCoverage && requestedView.zoom < 1 && residentDisplay && !nativeNavigation)
          flight.cancelShiftedPan(requestedView, width, height)
      }
      if (retainNavigation || coverageFlight.current?.contract === contract) mailbox.discardSuperseded()
      else if (navigationZoom.suspended || props.visible===false || props.paused) c.cancelPreview()
      else navigationIntentOwner.reset(c)
    }
    previewAdmission.current.active = navigationZoom.active
    desired.current = []
    if (!navigationZoom.active) activePlan.current = null
    const deferIncompleteStats = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && !!matchedPreflight
    if (!deferIncompleteStats) setStats((s) => (s.complete ? { ...s, complete: false } : s))
    // Complete independently retained pixels already own this gesture. Stop
    // the previous commit's CPU preparation/upload, not merely its next tile.
    // Releasing the gesture changes this dependency and resumes exact repair.
    if(retainedEditing){c.cancelTileFill();c.cancelPreview();return () => { releaseSchedule() }}
    if (props.paused || navigationZoom.suspended || props.visible === false && sharpNavigation &&
        (import.meta.env.VITE_DESIGN_SEQUENTIAL_DISPLAY === '1' ||
          import.meta.env.VITE_DESIGN_ORIGINAL_VIEWPORT_CAPTURE === '1')) return () => { releaseSchedule() }
    setFailure(prev => (prev ? '' : prev))
    setRetainedStatus(prev => (prev ? '' : prev))
    recordRenderDiagnostic({ kind: 'request', zoom: view.zoom, dpr,
      requestedDensity: view.zoom * dpr, sampledDensity: renderScale })
    const viewport = {
      x: -view.x / view.zoom,
      y: -view.y / view.zoom,
      width: width / view.zoom,
      height: height / view.zoom,
    }
    const sameContent = () =>
      !latestContext.current.paused &&
      rasterOwner.current === contract &&
      client.current === c &&
      latestContext.current.document === doc &&
      latestContext.current.pageId === pageId &&
      latestContext.current.presentationEpoch === props.presentationEpoch &&
      latestContext.current.backend === backend
    const current = () => sameContent() && navigation.current === token
    const render = (...args: Parameters<KernelClient['render']>) => mailbox.run(current, () => c.render(...args))
    const eligibleHistory = () => {
      const retained = editHistoryFrame.current
      const history = retained?.frame
      const device = previewDevice.current
      if (residentEditHistory && history?.document === doc && device.client === c && device.key &&
          !props.interaction?.active && !navigationZoom.active && !cameraMoving &&
          !props.panGestureActive && props.visible !== false && tilePreviewContractMatches(
            { ...history, pixelRatio: history.dpr }, requestedContract) &&
          historyViewportMatches(history, requestedView, width, height, dpr) && renderScale === history.rasterScale &&
          nativeHistoryFrame(history, c, device.key, presentationOwnership.current) &&
          (matchedPreflight?.witnessVerified === doc || equalValue(retained?.witness, doc)))
        return { retained, history, device }
    }
    let localHistoryToken: { client: KernelClient; silentEvicted: boolean } | undefined
    const synchronizeHistory = () => {
      if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0') {
        const token = { client: c, silentEvicted: false }
        localHistoryToken = token
        return mailbox.runImmediate(current, () => {
          pendingHistorySync.current = token
          const clearHistory = () => {
            if (pendingHistorySync.current === token) pendingHistorySync.current = null
          }
          const job = c.render(doc, {
            pageId, width: Math.ceil(width * dpr), height: Math.ceil(height * dpr),
            view: renderCamera, transparent: false, grid: false, rasterProfile,
            tileViewport: [], renderIntent: 'canvas', synchronizeCanvasOnly: true,
            ...(props.presentationEpoch === undefined ? {} : {
              tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
            }),
          }, false, backend, false, false)
          job.then(clearHistory, clearHistory)
          return job
        })
      }
      return render(doc, {
        pageId, width: Math.ceil(width * dpr), height: Math.ceil(height * dpr),
        view: renderCamera, transparent: false, grid: false, rasterProfile,
        tileViewport: [], renderIntent: 'canvas', synchronizeCanvasOnly: true,
        ...(props.presentationEpoch === undefined ? {} : {
          tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
        }),
      }, false, backend, false, false)
    }
    // An exact retained undo does not need navigation and fill planning.
    // Start its authoritative mutation while this turn sets up those paths.
    const earlyHistory = matchedPreflight?.kind === 'history'
      ? eligibleHistory()
      : import.meta.env.VITE_DESIGN_NATIVE_HISTORY_EARLY_SYNC !== '0' &&
        nativeLeafHistory && renderScale <= 2 ? eligibleHistory() : undefined
    const earlySync = earlyHistory && (matchedPreflight?.kind === 'history' ? matchedPreflight.job : synchronizeHistory())
    if (earlySync) void earlySync.catch(() => {})
    const validCoverage = () => navigationCoverageTiles(tileRef.current.values(), ready.current, {
      document: doc, revision: contract.revision, resident: residentDisplay, client: c,
      device: previewDevice.current.client === c ? previewDevice.current.key : undefined,
    })
    const hasReadyCoverage = () => navigationHasCoverage(validCoverage(), requestedView, width, height,
      navigationReadyDensity(requestedView.zoom, dpr, width, height, nativeNavigation))
    const hasContinuityBacking = () => navigationHasCoverage(validCoverage(), requestedView, width, height)
    const subUnitCoveredZoomIn = navigationZoom.active && navigationZoom.zoomingIn === true &&
      view.zoom < 1 && residentDisplay && !nativeNavigation && !hdrCompositing &&
      !props.interaction?.active && !!navigationZoom.sample && !cameraDependent &&
      !props.panGestureActive && syncedDoc.current === doc && !!displayed &&
      !previewCameraScaleWithinLimit(displayed.view.zoom, requestedView.zoom) && hasContinuityBacking()
    const movingDetailAvailable = (navigationZoom.active && view.zoom >= 1 && residentDisplay && !nativeNavigation &&
      dpr > navigationPreviewDensity(dpr, width, height) &&
      !hdrCompositing && !props.interaction?.active && !!navigationZoom.sample) || subUnitCoveredZoomIn
    const movingFigma = cameraDependent && rasterProfile === 'figma' && residentDisplay &&
      navigationZoom.active && !nativeNavigation && !props.panGestureActive &&
      !props.grid && !props.checkerboard && !props.pixelPreview &&
      !props.interaction?.active && !props.animation && !hdrCompositing
    const movingFigmaOut = movingFigma && navigationZoom.zoomingOut && zoomOutCoverage
    const coveredFigmaReversal = (tiles: ReturnType<typeof validCoverage>, minimum = 0) =>
      movingFigmaOut && syncedDoc.current === doc && coversOutwardPreview(tiles, requestedView, width, height,
        navigationReadyDensity(requestedView.zoom, dpr, width, height), minimum)
    // An outward high-zoom gesture can already be covered by its wider
    // same-revision residents. Give exact tiles the raster turn instead of
    // starting a large filter graph for each intermediate viewport.
    const coveredHighZoomOut = movingDetailAvailable && zoomOutCoverage && filteredContent &&
      requestedView.zoom >= ZOOM_OUT_DETAIL_MIN_ZOOM && hasContinuityBacking()
    // After a real hand-pan displacement, an owned resident union can keep the
    // live camera covered while one native tile starts instead of a stale crop.
    const coveredOutwardPan = movingDetailAvailable && navigationZoom.panAfterZoomOut &&
      filteredContent && !cameraDependent && syncedDoc.current === doc &&
      view.x === requestedView.x && view.y === requestedView.y && view.zoom === requestedView.zoom &&
      hasContinuityBacking()
    const detailInsteadOfPreview = subUnitCoveredZoomIn || coveredHighZoomOut || coveredOutwardPan || movingDetailAvailable && zoomDetailInsteadOfViewportPreview({
      navigating: true, displayedZoom: displayed?.view.zoom, requestedZoom: requestedView.zoom,
    }) && hasContinuityBacking()
    // At quiet, a same-owner coarse image already supplies continuity. Spend
    // the next turn on exact detail, not a second intermediate-resolution copy.
    // This does not authorize skipping the sharper moving-camera preview.
    const hasRepairBacking = () => progressiveNativeRepair&&
      residentDisplay&&!navigationZoom.active&&syncedDoc.current===doc&&
      navigationHasCoverage(validCoverage(),requestedView,width,height)
    // Once input has settled, already covering same-owner pixels can stay
    // visible while the exact lattice starts. An undelivered whole-viewport
    // preview capture cannot certify native readiness and would only delay
    // those exact tiles, including at the same camera zoom or after reversal.
    if (!nativeNavigation && residentDisplay && !navigationZoom.active && syncedDoc.current === doc &&
        !props.paused && !navigationZoom.suspended && props.visible !== false && hasContinuityBacking()) {
      const flight = coverageFlight.current
      if (flight?.contract === contract && flight.generation === generation)
        flight.cancelForNative()
    }
    // A large reversal can leave a costly zoom-in capture occupying the sole
    // raster lane after its crop stopped covering the current view. Keep
    // accepted pixels, but revoke that optional job without waiting for quiet.
    // Cold views tolerate small reversals; a fourfold change makes the old
    // crop too narrow even before replacement coverage has arrived.
    {
      const flight = coverageFlight.current
      if (flight?.contract === contract && flight.generation === generation) {
        if (coveredHighZoomOut) flight.cancelForNative()
        else if (navigationZoom.active && zoomOutCoverage)
          // A covered hand pan or resident-covered outward reversal already owns
          // the wider viewport; its remaining zoom-in pixels cannot cover the view.
          flight.cancelObsoleteZoomOut(requestedView, width, height, coveredOutwardPan || hasContinuityBacking() ? 1 : 4)
        if (coveredOutwardPan) flight.cancelShiftedPan(requestedView, width, height)
        // A zoom-in capture more than the preview ratio behind the live camera
        // can only be stretched. Yield the raster channel to closer tiles.
        // A reverse tick can still need a wider capture to fill uncovered
        // pixels. Let that capture finish before promoting finer detail.
        if (!zoomOutCoverage && (hasContinuityBacking() || !flight.coversViewport(requestedView, width, height)))
          flight.cancelStaleZoomIn(requestedView, inFlightPreviewCancelRatio({
            navigating: detailInsteadOfPreview, displayedZoom: displayed?.view.zoom, requestedZoom: requestedView.zoom,
          }))
        // A small pan keeps the running capture. A same-zoom pan that leaves
        // most of the newest viewport outside it yields while the gesture is
        // still active; waiting for quiet left the picture on the pre-pan camera.
        // A zoom sample that has not caught up yields the same way once its
        // picture has left the live viewport.
        flight.cancelMissedViewport(requestedView, width, height, 0.5, navigationZoom.active)
      }
      // One in-flight native tile may finish when it is still on screen.
      // After a long pan or >2× zoom divergence it belongs to an obsolete
      // camera/density: yielding it lets the live camera use the raster channel.
      const refining = refinementTile.current
      if (refining && !refining.cancelled) {
        const targetDensity = requestedView.zoom * dpr
        const settledMismatchCovered = !navigationZoom.active &&
          (Math.abs(refining.density - renderScale) > 1e-6 ||
            requestedView.zoom === MAX_CANVAS_ZOOM && refining.density < targetDensity) &&
          hasContinuityBacking()
        const refinementDiverged = navigationZoom.active && Number.isFinite(targetDensity) && targetDensity > 0 &&
          (targetDensity > refining.density * MAX_PREVIEW_SCALE_RATIO * (1 + 1e-6) ||
            refining.density > targetDensity * MAX_PREVIEW_SCALE_RATIO * (1 + 1e-6))
        if (settledMismatchCovered || refinementDiverged || captureMostlyOffscreen(refining, requestedView, width, height)) {
          // Cancel the older tile's CPU preparation as well as its fill.
          // Later pointer samples must not cancel this same owner again.
          refining.cancelled = true
          c.cancelTileFill(refining.density)
        }
      }
    }
    const pendingCoverage = () => {
      const flight = coverageFlight.current, tile = flight?.tile
      // Avoid duplicating an import already in flight, without marking it ready.
      return !!flight && flight.contract === contract && flight.generation === coverageGeneration.current && !!tile &&
        tileRef.current.get(tile.key) === tile && navigationHasCoverage([tile], requestedView, width, height)
    }
    const repairCurrent = () => {
      const repair = sequentialRepair.current, latest = sequentialContext.current
      return !!repair && repair.contract === contract && sameContent() && latestContext.current.visible !== false &&
        repair.width === latest.width && repair.height === latest.height && repair.dpr === latest.dpr && !latest.suspended
    }
    const atomicViewportRefine = import.meta.env.VITE_DESIGN_ATOMIC_VIEWPORT_REFINE !== '0'
    // Desktop WebGPU with atomic exact refinement renders all visible exact
    // native-DPR tiles in one batch and swaps them atomically. Skip a separate
    // sub-1x startup/cold continuity pass so cold open goes straight to crisp
    // exact pixels without flashing or paying for a throwaway blurry render.
    const directDesktopExactStartup = residentDisplay && renderExecutionPolicy.desktopDisplay && backend === 'webgpu' && atomicViewportRefine
    // A new document with no pixels gets one complete viewport preview before
    // progressive detail. Revisited cameras and edits with retained coverage
    // do not pay for a second full-scene render.
    const hasCurrentIntersectingTile = () => [...tileRef.current.values()].some(tile =>
      tile.document === doc && tile.revision === contract.revision &&
      ready.current.has(tile.key) && tileIntersectsView(tile, requestedView, { width, height }))
    const needsStartupPreview = !directDesktopExactStartup && !sharpNavigation && !nativeVisibleTiles && singleCanvas && !hdrCompositing && !props.grid && !props.checkerboard &&
      !props.pixelPreview && !reusableFrame && !retainedEditViewport && startupPreviewAttempt.current !== contract &&
      !hasCurrentIntersectingTile()
    // After high-zoom input stops, an unfinished optional filtered capture
    // would serialize ahead of the native tile plan, then be drawn again.
    // Keep cold-start/acknowledged pixels and the original completion fence.
    if (!needsStartupPreview && !nativeNavigation && residentDisplay && filteredContent &&
        renderExecutionPolicy.desktopFullMath && renderExecutionPolicy.desktopDisplay && backend === 'webgpu' &&
        !navigationZoom.active && !cameraMoving && !props.panGestureActive && !props.interaction?.active &&
        !hdrCompositing && !props.pixelPreview && !props.animation && requestedView.zoom >= 8) {
      const flight = coverageFlight.current
      if (flight?.contract === contract && flight.generation === generation) flight.cancelForNative()
    }
    const receive = (tile: TileResult & { viewportCache?: ViewportPreviewCacheEntry; nativeNavigationDevice?: string; previewSource?: PaintedTile['previewSource'] }, deferPublish = false) => {
      if (!sameContent()) {
        try { retireRejectedTile(tile, residentTiles(tileRef.current.values(), pageResidency.values(),
          documentResidency.values(), heldDisplay.current?.residents.values() || []), bitmapRetirement, ids => c.releasePresented(ids)) }
        catch (error) { throw new HandledTileDeliveryError(error) }
        return
      }
      recordRenderDiagnostic({ kind: 'tile', zoom: view.zoom, dpr,
        requestedDensity: view.zoom * dpr, sampledDensity: tile.zoom,
        cacheHits: tile.cached ? 1 : 0, cacheMisses: tile.cached ? 0 : 1,
        totalMs: tile.milliseconds, compileMs: tile.compileMs, graphMs: tile.graphMs,
        finishMs: tile.finishMs, checkpointMs: tile.checkpointMs })
      if (import.meta.env.DEV) {
        rasterTrace.current.push({kind:tile.viewportPreview?'preview':tile.prefetch?'prefetch':'tile',scale:tile.zoom,cameraFallback:tile.cameraFallback,
          total:tile.milliseconds||0,compile:tile.compileMs||0,graph:tile.graphMs||0,finish:tile.finishMs||0,checkpoint:tile.checkpointMs||0})
        if(rasterTrace.current.length>256)rasterTrace.current.shift()
      }
      if (tile.committedViewport) replayOwner.current = tile.viewportReplay ? { doc:new WeakRef(doc),pageId,client:new WeakRef(c),width,height,dpr } : undefined
      const entry: PaintedTile = {
        ...tile,
        overview: overviewKeys.current.has(tile.key) || nativePageBacking.current?.contract === contract && nativePageBacking.current.keys.has(tile.key),
        revision: contract.revision,
        serial: ++serial.current,
        document: doc,
        // Without the HDR policy bit the worker returns encoded SDR bytes,
        // including after managed linear computation; claiming color here would
        // make the painter demand float data that cannot arrive.
        color: hdrCompositing ? doc.colorManagement : undefined,
        ...(tile.viewportPreview || tile.zoom !== renderScale ? { lod: true } : {}),
      }
      if (!tile.viewportPreview && !tile.prefetch && tile.zoom === renderScale && navigationTiming.current.firstDetailMs === undefined)
        navigationTiming.current.firstDetailMs = performance.now() - navigationTiming.current.started
      const cacheContext = compositeCacheFrame.current
      const cacheDisplayed = cacheContext?.displayed ?? displayed
      const cacheBudget = cacheContext?.displayBudget ?? displayBudget
      const cacheResidencyBudget = cacheContext?.residencyBudget ?? residencyBudget
      const used = compositeCacheUse()
      const capture = nativeNavigationHandoff.current
      const liveView = latestContext.current.requestedView || latestContext.current.view
      const awaitedNative = nativeNavigation && capture && nativeNavigationHandoff.waitingFor(capture) &&
        tile.key === viewportPreviewKey(capture.identity) &&
        Object.is(capture.identity.view.x, liveView.x * dpr) && Object.is(capture.identity.view.y, liveView.y * dpr) &&
        Object.is(capture.identity.view.zoom, liveView.zoom * dpr)
      const awaitedCoverage = tile.viewportPreview && coverageFlight.current?.contract === contract &&
        coverageFlight.current.generation === coverageGeneration.current &&
        navigationHasCoverage([tile], liveView, width, height)
      // Quiet/release changed the effect token, not the usefulness of a running
      // capture covering the latest target. Only that covering same-owner
      // result may borrow replacement headroom; a narrow old crop may not.
      const foreground = (current() || !!awaitedNative || !!awaitedCoverage) && !tile.prefetch &&
        (desired.current.includes(tile.key) || !!tile.viewportPreview)
      const allowance = replacementTileBudget(cacheBudget, cacheResidencyBudget,
        { width, height, dpr, bytesPerPixel: residentDisplay ? 4 : hdrCompositing && !!doc.colorManagement ? 28 : 8 }, foreground)
      const heldSources = residentTiles(cacheDisplayed?.residents.values() || [], heldDisplay.current?.residents.values() || [])
      const reportAdmission = (detail: TileAdmissionDiagnostic, rejected: boolean, totalBytes = 0) => {
        cacheAdmission.current.reserveBytes = allowance.reserveBytes
        cacheAdmission.current.admissionBudget = allowance.budgetBytes
        try { c.recordViewportDiagnostic?.({ surfaceProposedBytes: detail.proposedBytes, surfaceBudgetBytes: detail.budgetBytes,
          surfaceSteadyBudgetBytes: cacheBudget, surfaceTotalBudgetBytes: cacheResidencyBudget,
          surfaceReserveBytes: detail.reserveBytes, surfaceHeldCount: detail.heldCount, surfaceUsedCount: detail.usedCount,
          surfacePinnedCount: detail.pinnedCount, surfaceIncomingBytes: detail.incomingBytes,
          surfaceRejected: Number(rejected), surfaceTotalBytes: totalBytes,
          surfaceHighWaterBytes: cacheAdmission.current.activeHighWater }) }
        catch { /* Optional numeric telemetry cannot change payload ownership. */ }
      }
      let admission: ReturnType<typeof planTileAdmission<PaintedTile>>
      try {
        admission = planTileAdmission(tileRef.current, entry, { budget: allowance.budgetBytes,
          reserveBytes: allowance.reserveBytes, used, held: heldSources, tracker: admissionTracker,
          pinned: (key, old) => protectedKeys.current.has(key) || !!cacheDisplayed?.ids.has(key) ||
            coverageRetention.current.has(key) || !!old.overview && old.document === doc })
      } catch (error) {
        const detail = tileAdmissionDiagnostic(error)
        if (detail) reportAdmission(detail, true)
        // Both streamed tiles and completed viewport captures reach this
        // boundary. Keep all earlier successful deliveries intact and dispose
        // only unshared incoming resources; transport must not dispose again.
        let cleanupError: unknown
        try { retireRejectedTile(tile, residentTiles(tileRef.current.values(), pageResidency.values(),
          documentResidency.values(), heldDisplay.current?.residents.values() || []), bitmapRetirement, ids => c.releasePresented(ids)) }
        catch (failure) { cleanupError = failure }
        // Optional old-camera/prefetch work cannot cancel the newer required
        // fill merely because it no longer fits its steady history allowance.
        if (detail && !foreground && cleanupError === undefined) return
        throw new HandledTileDeliveryError(error, cleanupError)
      }
      const { map, retired, held } = admission
      // World-canonical re-delivery and eviction become visible together only
      // after the entire protected set has passed the existing byte budget.
      presentationOwnership.current.track(tile.gpuTile)
      const residentGpuReady = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        residentDisplay && !hdrCompositing && Number.isSafeInteger(tile.gpuTile) && tile.gpuTile! > 0 &&
        (tile.bytes?.byteLength ?? 0) === 0
      if (residentGpuReady) ready.current.add(tile.key)
      else ready.current.delete(tile.key)
      failedTiles.current.delete(tile.key)
      for (const old of retired) if (map.get(old.key) !== old) ready.current.delete(old.key)
      tileRef.current = map
      const completionErrors: unknown[] = []
      // Inactive pages are lower priority than the active viewport. Their
      // estimates share a bounded surface ceiling, separate from the active planner.
      let totalBytes = admission.bytes
      try {
        const history = editHistoryFrame.current?.frame
        documentResidency.trim(memoryPolicy.inactiveBytes, parked =>
          estimatedTileResidencyBytes(residentTiles(pageResidency.values(), parked)) > memoryPolicy.inactiveBytes ||
          admissionTracker.bytesWith(pageResidency.values(), parked, history?.residents.values() || []) > cacheResidencyBudget)
        if (history && (estimatedTileResidencyBytes(residentTiles(pageResidency.values(), documentResidency.values(), history.residents.values())) > pageResidency.limit ||
            admissionTracker.bytesWith(pageResidency.values(), documentResidency.values(), history.residents.values()) > cacheResidencyBudget)) editHistoryFrame.current = null
        pageResidency.trim(pageResidency.limit, inactive => {
          totalBytes = admissionTracker.bytesWith(inactive, documentResidency.values(), editHistoryFrame.current?.frame.residents.values() || [])
          return totalBytes > cacheResidencyBudget
        })
        if (!pageResidency.size) totalBytes = editHistoryFrame.current || documentResidency.size
          ? admissionTracker.bytesWith(documentResidency.values(), editHistoryFrame.current?.frame.residents.values() || []) : admission.bytes
      }
      catch (error) { completionErrors.push(error) }
      cacheAdmission.current.activeHighWater = Math.max(cacheAdmission.current.activeHighWater, admission.bytes)
      cacheAdmission.current.totalHighWater = Math.max(cacheAdmission.current.totalHighWater, totalBytes)
      reportAdmission(admission.diagnostic, false, totalBytes)
      try {
        bitmapRetirement.retire(retired, residentTiles(map.values(), pageResidency.values(),
          documentResidency.values(), heldDisplay.current?.residents.values() || []))
      }
      catch (error) { completionErrors.push(error) }
      // Retirement failure cannot leave React on the old map or authorize the
      // transport to destroy an incoming handle the surface now owns.
      const delivery = deliveries.current
      delivery.backend = tile.backend
      if (isHardwareAdapterDescription(tile.description)) delivery.adapter = tile.description
      delivery.rendered += Number(!tile.cached)
      delivery.viewport += Number(!tile.cached && !tile.prefetch && !entry.lod)
      delivery.hits += Number(!!tile.cached)
      try {
        // Visible tiles and terminal captures can close a presentation
        // fence. Only speculative rim work joins the frame-cadence batch.
        const backing = heldDisplay.current
        if (deferPublish) { /* Caller batches delivery publication after restamp. */ }
        else if (!tile.prefetch || tile.viewportPreview || tile.committedViewport || !backing || backing.preview ||
            backing.document !== doc || backing.pageId !== pageId) publishTileDeliveries()
        else delivery.cancel ??= rafTileFrameDriver.scheduleFrame(publishTileDeliveries)
      }
      catch (error) { completionErrors.push(error) }
      if (completionErrors.length) throw new HandledTileDeliveryError(completionErrors[0],
        completionErrors.length > 1 ? new AggregateError(completionErrors.slice(1), 'Additional tile retirement failures') : undefined)
      return map.get(entry.key) === entry ? entry : undefined
    }
    const previewSource = (camera: SurfaceProps['view']): PaintedTile['previewSource'] => Object.freeze({
      contract, generation, client: c, view: Object.freeze({ ...camera }), width, height, dpr,
      precision: previewPrecision, profile: rasterProfile,
      device: previewDevice.current.client === c ? previewDevice.current.key : undefined,
    })
    const previewIdentity = (lane: ViewportPreviewIdentity['lane'], camera: SurfaceProps['view'], w: number, h: number): ViewportPreviewIdentity => ({
      lane, client: c, document: doc, revision: contract.revision, pageId, sessionEpoch: props.presentationEpoch || 0,
      dpr, backend, profile: rasterProfile, capability: displayCapability,
      precision: JSON.stringify([renderExecutionPolicy.desktopFullMath, renderExecutionPolicy.desktopDisplay,
        renderExecutionPolicy.hdrCompositing, renderExecutionPolicy.imageMips, renderExecutionPolicy.imageAtlas]),
      width: w, height: h, view: camera,
    })
    const cachedPreview = (identity: ViewportPreviewIdentity) => {
      if (!residentDisplay || syncedDoc.current !== doc || previewDevice.current.client !== c) return
      const tile = tileRef.current.get(viewportPreviewKey(identity))
      return tile && reusableViewportPreview(tile, identity, ready.current.has(tile.key), previewDevice.current.key) ? tile : undefined
    }
    const touchPreviews = (reused: PaintedTile[]) => {
      const prev = tileRef.current, touched = new Map(prev)
      for (const tile of reused) { touched.delete(tile.key); touched.set(tile.key, tile) }
      tileRef.current = touched; admissionTracker.touch(prev, touched, reused)
      previewReuseSequence.current++
      setTiles(touched)
      setStats(value => ({ ...value, hits: value.hits + reused.length }))
      recordRenderDiagnostic({ kind: 'cache', zoom: view.zoom, dpr,
        requestedDensity: view.zoom * dpr, sampledDensity: Math.min(...reused.map(tile => tile.zoom)),
        cacheHits: reused.length, cacheMisses: 0 })
    }
    const physW = Math.ceil(width * dpr), physH = Math.ceil(height * dpr)
    const physicalCamera = { x: view.x * dpr, y: view.y * dpr, zoom: view.zoom * dpr }
    // Unmanaged analytic pages with Sketch backdrop blurs rely on crop-anchored
    // prefix-sum backdrop passes whose 1-LSB rounding and peak intermediate surfaces
    // depend on the 512px tile lattice; keep them on atomic tiled refinement while
    // keeping sRGB Figma/Sketch shadow, layer-blur, and instance pages on wholeViewportCommit.
    const wholeViewportExactEffects = !!doc.colorManagement || rasterProfile !== 'analytic' || !sketchBackdropContent
    const wholeViewportCropX = renderCamera.x - physicalCamera.x
    const wholeViewportCropY = renderCamera.y - physicalCamera.y
    const wholeViewportCropAligned =
      Number.isSafeInteger(Math.round(wholeViewportCropX)) &&
      Number.isSafeInteger(Math.round(wholeViewportCropY)) &&
      Math.abs(Math.round(wholeViewportCropX) - wholeViewportCropX) <= 1e-7 &&
      Math.abs(Math.round(wholeViewportCropY) - wholeViewportCropY) <= 1e-7
    // A deeply minified overview packs many world cells into one screen.
    // Start with reusable world tiles so the first pan only fills exposed
    // cells. Filtered and color-managed pages keep their shared effect halo.
    const reuseOverviewTiles = unfilteredDesktop && detailLevel <= 1 / 8
    // Large selections or complex artboard/container transforms (>16 subtree
    // nodes) can invalidate the full visible tile cohort. After synchronization,
    // allow the existing 75% miss test to choose one exact capture, even when
    // the previous edit frame still covers the viewport.
    const batchEdit = unfilteredDesktop && selectionCount <= 4096 &&
      (selectionCount > 16 || selectionSubtreeExceeds(doc, props.interaction?.selection, 16))
    const rigidBatchEdit = unfilteredDesktop && selectionCount > 16 && selectionCount <= 128
    const canReuseCommittedViewport = import.meta.env.VITE_DESIGN_WHOLE_VIEWPORT_REFINE !== '0' &&
      wholeViewportExactEffects && wholeViewportCropAligned &&
      residentDisplay && backend === 'webgpu' && !hdrCompositing &&
      (!cameraMoving || (!navigationZoom.active && !props.interaction?.active && !retainedEditViewport)) &&
      !zooming && !props.panGestureActive && !nativeVisibleTiles && !sharpNavigation && !cameraDependent &&
      !props.grid && !props.checkerboard && !props.pixelPreview && !props.animation &&
      phaseExact && renderScale === detailLevel && stableDensity === detailLevel &&
      physW >= 1 && physH >= 1 && physW <= 4096 && physH <= 4096 && physW * physH <= 4_194_304
    const canWholeViewportRefineBase = canReuseCommittedViewport && !cameraMoving &&
      !reuseOverviewTiles && !navigationZoom.active && !props.interaction?.active && (!retainedEditViewport || batchEdit)
    const matchingCommittedViewport = () => {
      const device = previewDevice.current
      if (!canReuseCommittedViewport || (syncedDoc.current !== doc && restoredDocumentTiles.current !== doc) || device.client !== c || !device.key) return undefined
      return committedViewport(tileRef.current.values(), tile => tile.document===doc &&
        tile.revision===contract.revision && tile.gpuTile!==undefined && Number.isSafeInteger(tile.gpuTile) &&
        tile.gpuTile>0 && ready.current.has(tile.key) &&
        (!tile.residentDevice || (tile.residentDevice.client===c && tile.residentDevice.key===device.key)),
        physicalCamera,physW,physH)
    }
    const request = async (plan: RasterTile[], preparePlan: RasterTile[],
      prefetch: { rim: RasterTile[]; cacheLimitSkipped: number; protect?: boolean }, bootstrapCoverage?: () => Promise<void>,
      focus?: SurfaceProps['overview'],
      clippedCommit = false, deferPrefetch = false, allowWholeViewport = false) => {
      const orderVisibleWork = (tiles: RasterTile[], priorities?: Map<RasterTile, import('./tile-cache').TileFillPriority>) => {
        const residents = validCoverage()
        if (!focus) return prioritizeUncoveredTiles(tiles, residents, viewport, priorities)
        const { onScreen, offScreen } = prioritizeTileFill(tiles, focus)
        return prioritizeUncoveredTiles([...onScreen, ...offScreen], residents, focus, priorities)
      }
      const cachedWhole = !clippedCommit ? matchingCommittedViewport() : undefined
      if (cachedWhole && activePlan.current?.key === frameKey) {
        const prev = tileRef.current, touched = new Map(prev)
        for (const tile of cachedWhole) { touched.delete(tile.key); touched.set(tile.key,tile) }
        tileRef.current = touched; admissionTracker.touch(prev, touched, cachedWhole)
        desired.current = cachedWhole.map(tile=>tile.key)
        activePlan.current.ids = new Set(desired.current)
        protectedKeys.current = new Set(desired.current)
        previewReuseSequence.current++
        setTiles(touched)
        setStats((s) => ({ ...s, hits: s.hits + 1, completeKey: frameKey, complete: true }))
        commitRef.current()
        return
      }
      protectedKeys.current = new Set([...plan, ...(prefetch.protect ? prefetch.rim : [])].map((t) => t.key))
      // Idle prefetch stays evictable. During pan, the bounded leading edge is
      // briefly protected too, so cache pressure cannot evict each new tile
      // just before it enters the viewport.
      const isResident = (t: RasterTile) => !!tileRef.current.has(t.key) && !!ready.current.has(t.key)
      const resident = plan.filter(isResident)
      // Touch on-screen residents, not prefetch hits. Insertion-only eviction
      // otherwise discards frequently revisited zoom levels before cold rim tiles.
      if (resident.length) {
        const prev = tileRef.current, touched = new Map(prev), keys: string[] = []
        for (const tile of resident) {
          const value = touched.get(tile.key)!
          touched.delete(tile.key); touched.set(tile.key, value); keys.push(tile.key)
        }
        tileRef.current = touched; admissionTracker.touch(prev, touched, keys)
        setTiles(touched)
      }
      const missing = plan.filter((t) => !isResident(t))
      recordRenderDiagnostic({ kind: 'cache', zoom: view.zoom, dpr,
        requestedDensity: view.zoom * dpr, sampledDensity: renderScale,
        cacheHits: resident.length, cacheMisses: missing.length })
      const rimMissing = prefetch.rim.filter((t) => !isResident(t))
      const rimResident = prefetch.rim.length - rimMissing.length
      if (resident.length + rimResident)
        setStats((s) => ({ ...s, hits: s.hits + resident.length + rimResident }))
      // Camera revisits with an unchanged document and full residency (plan
      // and rim) commit from existing pixels alone; no worker round trip is
      // needed. Rim tiles warmed by an earlier prefetch count as hits.
      if (!missing.length && !rimMissing.length && !prefetch.cacheLimitSkipped) {
        commitRef.current()
        return
      }
      if (!missing.length) commitRef.current()
      if (allowWholeViewport && canWholeViewportRefineBase && !focus && !clippedCommit &&
          plan.length >= 4 && missing.length >= Math.max(4, Math.ceil(plan.length * 0.75)) &&
          activePlan.current?.key === frameKey) {
        const bufferedWhole: TileResult[] = []
        let wholeResult: import('./client').KernelResult | undefined
        try {
          wholeResult = await mailbox.run(current, () => c.render(
            doc,
            {
              pageId,
              width: physW,
              height: physH,
              view: renderCamera,
              transparent: false,
              grid: props.grid, checkerboard: props.checkerboard,
              pixelPreview: props.pixelPreview || undefined,
              rasterProfile,
              tileViewport: [],
              wholeViewportCommit: true,
              wholeViewportOrigin: { x: physicalCamera.x, y: physicalCamera.y },
              renderIntent: 'canvas',
              ...(props.presentationEpoch === undefined ? {} : {
                tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
              }),
            },
            false,
            backend,
            false,
            false,
            undefined,
            tile => { bufferedWhole.push(tile) },
          ))
        } catch (error) {
          for (const tile of bufferedWhole.splice(0)) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
          }
          throw error
        }
        if (!current()) {
          for (const tile of bufferedWhole.splice(0)) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
          }
          return
        }
        if (wholeResult?.retainedCommit) {
          const committedKeys = new Set<string>()
          for (const tile of bufferedWhole.splice(0)) {
            receive(tile, true)
            if (tile.committedViewport) committedKeys.add(tile.key)
          }
          const committed = [...committedKeys].map(key => tileRef.current.get(key)).filter((tile): tile is PaintedTile =>
            !!tile && tile.document === doc && tile.revision === contract.revision && tile.zoom >= detailLevel * .999)
          if (committed.length === committedKeys.size && committed.length && tilesCoverBounds(committed, viewport) &&
              activePlan.current?.key === frameKey) {
            syncedDoc.current = doc
            desired.current = committed.map(tile => tile.key)
            activePlan.current.ids = new Set(desired.current)
            protectedKeys.current = new Set(desired.current)
            publishTileDeliveries()
            setStats(s => ({
              ...s,
              ms: wholeResult!.milliseconds,
              compileMs: wholeResult!.compileMs || 0,
              graphMs: wholeResult!.graphMs || 0,
              finishMs: wholeResult!.finishMs || 0,
              checkpointMs: wholeResult!.checkpointMs || 0,
              completeKey: frameKey,
              complete: true,
            }))
            commitRef.current()
            return
          }
          publishTileDeliveries()
        } else {
          for (const tile of bufferedWhole.splice(0)) {
            tile.bitmap?.close()
            if (tile.gpuTile) c.releasePresented([tile.gpuTile])
          }
        }
      }
      const retryIncompleteFrame = () => {
        if (!sameContent() || latestContext.current.visible === false || latestContext.current.interaction?.active) return
        const live = activePlan.current
        if (live?.key !== frameKey || live.document !== doc || live.revision !== contract.revision ||
            incompleteFillRetry.current === live.key || [...live.ids].every(key => ready.current.has(key))) return
        incompleteFillRetry.current = live.key
        setDisplayRetry(value => value + 1)
      }
      const submitChunk = async (chunk: RasterTile[]) => {
        // A prefetch-only chunk is best-effort cache warming, like the coarse
        // LOD layer: a failed off-screen raster must not fail the canvas
        // whose on-screen tiles are the certification path. Cancellation
        // rejections land here too and are absorbed once the superseding plan
        // has already cancelled this scheduler.
        const prefetchOnly = chunk.length > 0 && chunk.every((t) => t.prefetch === true)
        const repair = !prefetchOnly && repairCurrent() && !sequentialRepair.current!.owner ? sequentialRepair.current : undefined
        const repairOwner = repair ? {} : undefined
        if (repair) repair.owner = repairOwner
        const ownsRepair = () => !!repair && sequentialRepair.current === repair && repair.owner === repairOwner && repairCurrent()
        let submittedRepair = false, completedRepair = false
        let deferredVisibleDeliveries = false
        const batchAtomicVisible = atomicViewportRefine && residentDisplay && !hdrCompositing &&
          !prefetchOnly && !navigationZoom.active && !props.interaction?.active && chunk.length > 1
        let result: Awaited<ReturnType<typeof c.render>> | undefined
        try {
          result = await mailbox.run(repair ? ownsRepair : current, () => {
            // A previous in-flight batch may have delivered these tiles while
            // this latest plan waited for the worker. Do not rasterize twice.
            const pending = chunk.filter(tile => !isResident(tile))
            if (!pending.length) return Promise.resolve(undefined)
            const priorities = new Map<RasterTile, import('./tile-cache').TileFillPriority>()
            const ordered = orderVisibleWork(pending, priorities)
            if (repair) submittedRepair = true
            return c.render(
            doc,
            {
              pageId,
              width: Math.ceil(width * dpr),
              height: Math.ceil(height * dpr),
              view: renderCamera,
              transparent: false,
              grid: props.grid, checkerboard: props.checkerboard,
              pixelPreview: props.pixelPreview || undefined,
              rasterProfile,
              tileViewport: ordered,
              sdrTilePresentation: doc.colorManagement && displayFallback ? true : undefined,
              ...(clippedCommit && !prefetchOnly ? { clippedCommitTiles: true } : {}),
              ...(prefetchOnly ? {} : { tileFillPriorities: ordered.map(tile => priorities.get(tile)!) }),
              tilePrepareViewport: import.meta.env.VITE_DESIGN_PREPARE_CACHE === '0' ? undefined :
                nativeVisibleTiles ? tilePrepareViewport(ordered, renderCamera) :
                  tileBatchPrepareViewport(!prefetchOnly && resident.length ? missing : preparePlan, prefetch.rim, ordered, renderCamera),
              renderIntent: 'canvas',
              ...(props.presentationEpoch === undefined ? {} : {
                tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
              }),
            },
            false,
            backend,
            false,
            false,
            undefined,
            batchAtomicVisible ? tile => {
              const defer = !tile.prefetch && !tile.viewportPreview && !tile.committedViewport &&
                Number.isSafeInteger(tile.gpuTile) && tile.gpuTile! > 0 && (tile.bytes?.byteLength ?? 0) === 0
              receive(tile, defer)
              if (defer) {
                deferredVisibleDeliveries = true
                if (desired.current.length > 0 && desired.current.every(key => ready.current.has(key))) {
                  deferredVisibleDeliveries = false
                  publishTileDeliveries()
                }
              }
            } : receive,
          )
          })
          completedRepair = true
        } catch (error) {
          if (prefetchOnly) {
            if (import.meta.env.DEV) console.debug('[tile-scheduler] prefetch chunk dropped', error)
            return
          }
          // A cancelled required batch can leave the current camera without
          // a completion or any input to wake its exact scheduler.
          if (current() && !latestNavigationZoom.current.active && String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))
            retryIncompleteFrame()
          throw error
        } finally {
          if (repair && sequentialRepair.current === repair && repair.owner === repairOwner) {
            delete repair.owner
            if (submittedRepair) {
              const wakeLatest = completedRepair && repairCurrent()
              sequentialRepair.current = null
              if (wakeLatest) setDisplayRetry(value => value + 1)
            }
          }
          // Speculative rim tiles publish together. Settle their batched
          // deliveries before checking readiness or scheduling the next chunk.
          if (sameContent() && (deliveries.current.cancel ||
              (deferredVisibleDeliveries && (!current() || desired.current.every(key => ready.current.has(key)))))) {
            deferredVisibleDeliveries = false
            publishTileDeliveries()
          }
        }
        // A late batch may have finished after the same camera was rescheduled.
        if (result && !prefetchOnly && !current()) retryIncompleteFrame()
        if (current() && result) {
          syncedDoc.current = doc
          commitRef.current()
          setStats((s) => ({
            ...s,
            ms: result.milliseconds,
            compileMs: result.compileMs, graphMs: result.graphMs || 0,
            pipelineWallMs: result.pipelineWallMs || 0, preparationWaitMs: result.preparationWaitMs || 0,
            overlappedPreparations: s.overlappedPreparations + (result.overlappedPreparations || 0), frameResourceHits: s.frameResourceHits + (result.frameResourceHits || 0),
            frameResourceBytes: result.frameResourceBytes || 0,
            finishMs: result.finishMs || 0, checkpointMs: result.checkpointMs || 0,
            cacheBytes: result.tileCacheBytes || 0,
          }))
        }
      }
      // When the visible view is already ready, finish its bounded leading
      // edge in one interruptible worker batch. Submitting only one offscreen
      // tile per superseded camera plan can starve the other edge rows.
      if (prefetch.protect && !missing.length) {
        if (rimMissing.length) await submitChunk(rimMissing)
        return
      }
      // Viewport-distance priority + per-frame budget (see tile-scheduler.ts):
      // on-screen tiles submit in full,
      // exempt from the budget; off-screen tiles defer frame by frame under
      // the 16 ms / 2-rasterization budget without ever dropping a request.
      // The fill set is viewport misses plus prefetch-rim misses — the rim is
      // geometrically outside the viewport, so the scheduler's two phases
      // deliver every on-screen tile first and pace the rim with the budget.
      activeFill.current?.cancel()
      const createScheduler = (base?: TileFillCounters) => new TileFillScheduler({
        // Keep the preparation worker available for the pointer-up outline.
        suppressPrefetch: props.hasLiveStroke,
        submit: async tiles => {
          // Batch protocol/serialization overhead. The worker yields at every
          // completed tile for latest poses and cancellation of stale cameras.
          const batch = import.meta.env.VITE_DESIGN_TILE_BATCH === '1' || nativeVisibleTiles && (cameraMoving || zooming) ? 1 : cameraMoving && !zooming ? 4 : 32
          // Rank the full center-out queue before slicing: a visible hole in
          // a later batch must beat already-covered center refinement. Keep
          // the submit-time residency check for tiles delivered while waiting
          // on the mailbox, and leave the shared prepare/halo extent intact.
          // A single batch is ranked inside the mailbox against fresh
          // residents. Avoid doing the same union sweep before waiting.
          const ordered = tiles.length <= batch ? tiles : orderVisibleWork(tiles)
          for (let i = 0; i < ordered.length && current(); i += batch)
            await submitChunk(ordered.slice(i, i + batch))
        },
        viewport,
        budget: tileFrameBudgetOptions(currentTileSchedulePolicy()),
        onCutoff: (reason, counters) => {
          scheduleCounters.current = base ? {
            frames: base.frames + counters.frames,
            onScreenSubmitted: base.onScreenSubmitted + counters.onScreenSubmitted,
            offScreenSubmitted: base.offScreenSubmitted + counters.offScreenSubmitted,
            deferredTiles: base.deferredTiles + counters.deferredTiles,
            cacheSkippedTiles: base.cacheSkippedTiles + counters.cacheSkippedTiles,
            cutoffs: {
              offscreenHitBudget: base.cutoffs.offscreenHitBudget + counters.cutoffs.offscreenHitBudget,
              offscreenHitCacheLimit: base.cutoffs.offscreenHitCacheLimit + counters.cutoffs.offscreenHitCacheLimit,
              completedScreenTiles: counters.cutoffs.completedScreenTiles || base.cutoffs.completedScreenTiles,
            },
          } : { ...counters, cutoffs: { ...counters.cutoffs } }
          if (import.meta.env.DEV) console.debug('[tile-scheduler]', reason, {
            frames: scheduleCounters.current.frames,
            deferred: scheduleCounters.current.deferredTiles,
            cacheSkipped: scheduleCounters.current.cacheSkippedTiles,
          })
        },
      })
      const deferBackgroundRim = deferPrefetch && !prefetch.protect && (rimMissing.length > 0 || !!bootstrapCoverage)
      const scheduler = createScheduler()
      activeFill.current = scheduler
      try {
        // Rim tiles the planner dropped for the cache allowance are accounted
        // once per plan (Figma offscreenHitCacheLimit_ parity); the event is
        // recorded even when no tile is left to fill.
        if (prefetch.cacheLimitSkipped) scheduler.recordOffscreenCacheLimitSkips(prefetch.cacheLimitSkipped)
        if (deferBackgroundRim) {
          if (missing.length) await scheduler.fill(missing)
        } else if (missing.length || rimMissing.length) {
          await scheduler.fill(bootstrapCoverage ? missing : [...missing, ...rimMissing])
        }
      } finally {
        scheduleCounters.current = {
          ...scheduler.counters,
          cutoffs: { ...scheduler.counters.cutoffs },
        }
        if (activeFill.current === scheduler) activeFill.current = null
      }
      if (!deferBackgroundRim) {
        if (current() && bootstrapCoverage) await bootstrapCoverage()
        return
      }
      if (!current()) return
      commitRef.current()
      setStats((s) => ({
        ...s,
        completeKey: activePlanKey.current,
        complete: desired.current.every((key) => ready.current.has(key)),
      }))
      const baseCounters: TileFillCounters = {
        ...scheduler.counters,
        cutoffs: { ...scheduler.counters.cutoffs },
      }
      const planPresented = () => {
        if (!residentDisplay || latestContext.current.visible === false || latestContext.current.paused) return true
        const livePlan = activePlan.current, actual = acknowledged.current
        return !!livePlan && livePlan.key === frameKey && !!actual && !actual.preview && !actual.interaction &&
          actual.width === livePlan.width && actual.height === livePlan.height && actual.dpr === livePlan.dpr &&
          actual.view.x === livePlan.view.x && actual.view.y === livePlan.view.y && actual.view.zoom === livePlan.view.zoom &&
          [...livePlan.ids].every(key => actual.ids.has(tileRef.current.get(key)?.gpuTile || -1))
      }
      const waitForVisiblePresentation = () => new Promise<void>(resolve => {
        if (!current()) { resolve(); return }
        let settled = false
        let cancelFirstFrame: (() => void) | undefined
        let cancelSecondFrame: (() => void) | undefined
        const finish = () => {
          if (settled) return
          settled = true
          cancelFirstFrame?.()
          cancelSecondFrame?.()
          const at = presentationWaiters.current.indexOf(onWake)
          if (at >= 0) presentationWaiters.current.splice(at, 1)
          resolve()
        }
        const onWake = () => {
          if (!current() || planPresented()) finish()
        }
        if (residentDisplay && !planPresented()) {
          presentationWaiters.current.push(onWake)
          cancelFirstFrame = rafTileFrameDriver.scheduleFrame(() => {
            cancelFirstFrame = undefined
            if (!current() || planPresented()) { finish(); return }
            cancelSecondFrame = rafTileFrameDriver.scheduleFrame(() => {
              cancelSecondFrame = undefined
              finish()
            })
          })
        } else {
          cancelFirstFrame = rafTileFrameDriver.scheduleFrame(() => {
            cancelFirstFrame = undefined
            finish()
          })
        }
      })
      void (async () => {
        await waitForVisiblePresentation()
        if (!current()) return
        if (rimMissing.length) {
          const rimScheduler = createScheduler(baseCounters)
          activeFill.current = rimScheduler
          try {
            await rimScheduler.fill(rimMissing)
          } catch (error) {
            if (import.meta.env.DEV) console.debug('[tile-scheduler] background prefetch dropped', error)
          } finally {
            scheduleCounters.current = {
              frames: baseCounters.frames + rimScheduler.counters.frames,
              onScreenSubmitted: baseCounters.onScreenSubmitted + rimScheduler.counters.onScreenSubmitted,
              offScreenSubmitted: baseCounters.offScreenSubmitted + rimScheduler.counters.offScreenSubmitted,
              deferredTiles: baseCounters.deferredTiles + rimScheduler.counters.deferredTiles,
              cacheSkippedTiles: baseCounters.cacheSkippedTiles + rimScheduler.counters.cacheSkippedTiles,
              cutoffs: {
                offscreenHitBudget: baseCounters.cutoffs.offscreenHitBudget + rimScheduler.counters.cutoffs.offscreenHitBudget,
                offscreenHitCacheLimit: baseCounters.cutoffs.offscreenHitCacheLimit + rimScheduler.counters.cutoffs.offscreenHitCacheLimit,
                completedScreenTiles: rimScheduler.counters.cutoffs.completedScreenTiles || baseCounters.cutoffs.completedScreenTiles,
              },
            }
            if (activeFill.current === rimScheduler) activeFill.current = null
          }
        }
        if (current() && bootstrapCoverage) await bootstrapCoverage()
      })()
    }
    const failed = (error: unknown) => {
      if (!current()) return
      if (/device lost|GPU device|has been lost|设备已丢失|上下文已丢失|worker.*(?:failed|error)|渲染线程(?:失败|未就绪|消息解码失败)/i.test(String(error))) {
        coverageGeneration.current++
        coverageFlight.current = null
        previewDevice.current = { client: c }
        pageResidency.clear()
        documentResidency.clear()
        setTiles(new Map(tileRef.current))
      }
      recordRenderDiagnostic({ kind: 'error', zoom: view.zoom, dpr,
        requestedDensity: view.zoom * dpr, errorCode: renderDiagnosticError(error) })
      if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) return
      // A retained camera image may cover the request. An empty or unrelated
      // tile cannot hide a failed first frame or suppress backend recovery.
      // Pressure on a covered display keeps the localized retained-picture
      // notice in the ordinary status style instead of a red error.
      if (retainedPressureError(error) && hasReadyCoverage()) {
        setFailure('')
        setRetainedStatus(retainedPreviewStatus(error))
        return
      }
      setRetainedStatus('')
      // Recovery changes the renderer, not the fact that this GPU request failed.
      // Keep failure observers informed before handing off to the CPU surface.
      latestContext.current.onRenderFailure?.()
      if (shouldUseExactCpuFallback(backend, error) && !shouldAllowTransientDeviceRecovery(transientLossRef.current, backend, error))
        props.onFallback(String(error))
      else setFailure(String(error))
    }
    translationCoverage.current = request => {
      const region = request.region
      if (region && (![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
          region.width <= 0 || region.height <= 0 || [region.x, region.y, region.width, region.height].some(value => Math.abs(value) > 16_000_000))) return false
      const deviceOffset = [request.offset.x * dpr * view.zoom, request.offset.y * dpr * view.zoom]
      if (!residentDisplay || cameraDependent || hdrCompositing || props.grid || props.checkerboard || props.pixelPreview ||
          request.source !== doc || !latestContext.current.interaction?.active || !current() ||
          !deviceOffset.every(value => Number.isFinite(value) && Math.abs(value) < 4_000_000 &&
            (region !== undefined || renderExecutionPolicy.desktopDisplay && rasterProfile === 'figmaSubpixel' || Number.isSafeInteger(value)))) return false
      const shifted = { x: -view.x / view.zoom - request.offset.x, y: -view.y / view.zoom - request.offset.y,
        width: width / view.zoom, height: height / view.zoom }
      const needed = region ? intersectBounds(region, shifted) : undefined
      if (region && !needed) return false
      const prior = boardTileFill.current
      if (region && prior?.token === request.sequence) {
        if (prior.state === 'rejected') return false
        if (prior.coversBoard) return true
        if (prior.state === 'running') {
          translationRequest.current = request
          return true
        }
        if (prior.target && needed && boundsContain(prior.target, needed)) return true
      }
      translationRequest.current = request
      const scope = `${contract.revision}:${token}`
      const scheduleKey = region && needed
        ? `${request.sequence}:${Math.round(needed.x)}:${Math.round(needed.y)}:${Math.round(needed.width)}:${Math.round(needed.height)}`
        : request.sequence
      const rejectBoard = () => {
        if (!region) return
        boardTileFill.current = { token: request.sequence, state: 'rejected', keys: [], coversBoard: false }
        request.failed()
      }
      if (region) boardTileFill.current = { token: request.sequence, state: 'running', keys: [], coversBoard: false, target: prior?.token === request.sequence ? prior.target : undefined }
      translationRefinement.update({scope,sequence:scheduleKey,current:()=>current()&&latestContext.current.interaction?.active===true,
        failed: error=>{recordRenderDiagnostic({kind:'error',errorCode:renderDiagnosticError(error)});if(region)boardTileFill.current={token:request.sequence,state:'rejected',keys:[],coversBoard:false};request.failed()},
        run: async()=>{
          await initializeKernelModule()
          if(!current()){
            if (region && boardTileFill.current?.token === request.sequence && boardTileFill.current.state === 'running')
              boardTileFill.current = undefined
            return
          }
          const native=canvasRasterPlan(view,dpr,width,height,{rasterProfile,exactPhase:true})
          const limit=budgetTileLimit(displayBudget,false)
          // A retained move only samples the intersection with this viewport.
          const target = needed ?? shifted
          const coversBoard = !!region && boundsContain(target, region)
          let planned
          try { planned=planTilesAligned(target,native.scale,limit,native.phase) }
          catch (error) {
            if (region) { rejectBoard(); return }
            throw error
          }
          const plan=planned.map(tile=>({...tile,key:tileComputationKey(tile,native.camera,false)}))
          const missing=plan.filter(tile=>{const resident=tileRef.current.get(tile.key)
            return !resident||resident.document!==doc||resident.revision!==contract.revision||!ready.current.has(tile.key)})
          if (region) boardTileFill.current = { token: request.sequence, state: 'running', keys: plan.map(tile => tile.key), coversBoard, target }
          if(!missing.length){
            const filling = boardTileFill.current
            if (region && filling && filling.token === request.sequence)
              boardTileFill.current = { ...filling, state: 'resident' }
            return
          }
          if (region) for (const tile of missing) protectedKeys.current.add(tile.key)
          await c.render(doc,{pageId,width:Math.ceil(width*dpr),height:Math.ceil(height*dpr),view:native.camera,
            transparent:false,grid:false,checkerboard:false,rasterProfile,renderIntent:'canvas',tileViewport:missing,
            tilePrepareViewport:tilePrepareViewport(plan,native.camera),
            ...(props.presentationEpoch===undefined?{}:{tileOwner:{documentId:doc.id,sessionEpoch:props.presentationEpoch}})},
            false,backend,false,false,undefined,receive)
          if (!region || boardTileFill.current?.token !== request.sequence) return
          const dropped = missing.some(tile => tileRef.current.get(tile.key)?.document !== doc)
          boardTileFill.current = dropped
            ? { token: request.sequence, state: 'rejected', keys: [], coversBoard: false }
            : { token: request.sequence, state: 'resident', keys: plan.map(tile => tile.key), coversBoard, target }
          if (dropped) request.failed()
        }})
      const turn = translationRefinement.request()
      if (region) void turn.then(completed => {
        const fill = boardTileFill.current
        if (!completed || !current() || fill?.token !== request.sequence || fill.state !== 'resident') return
        // Only the most recent demand can schedule a follow-up for this gesture.
        const pending = translationRequest.current
        if (pending?.region && pending !== request && pending.sequence === request.sequence)
          translationCoverage.current?.(pending)
      })
      return true
    }
    const pendingTranslation=translationRequest.current
    if(pendingTranslation&&!translationCoverage.current(pendingTranslation))translationRequest.current=undefined
    // Filtered navigation used to return after CSS-density continuity for the
    // entire held gesture. Give actual screen-density work a bounded turn,
    // without turning every intermediate camera into an unbounded tile fill.
    const coalescedInwardRefinement = movingDetailAvailable && navigationZoom.zoomingIn === true &&
      !cameraDependent && !props.panGestureActive && syncedDoc.current === doc && hasContinuityBacking()
    if (movingDetailAvailable && (filteredContent || detailInsteadOfPreview || coalescedInwardRefinement) && navigationZoom.sample) {
      const refinementScope = JSON.stringify([contract.revision, width, height, dpr, generation,
        previewDevice.current.client === c ? previewDevice.current.key : undefined])
      // Coalesce inward zoom focal checkpoints to ~1.41× half-octave steps so
      // continuous 120Hz wheel ticks promote crisp cursor-focal patches (#59)
      // without flooding the worker with 20+ immediately-superseded densities (#1507).
      const zoomBand = Math.floor(Math.log2(Math.max(requestedView.zoom, 1e-4)) * 2)
      const panCellX = Math.round(-requestedView.x / Math.max(1e-4, requestedView.zoom * 192))
      const panCellY = Math.round(-requestedView.y / Math.max(1e-4, requestedView.zoom * 192))
      const refinementSequence = (detailInsteadOfPreview && filteredContent || coalescedInwardRefinement) && !zoomOutCoverage
        ? `focal:${zoomBand}:${panCellX}:${panCellY}`
        : navigationZoom.sample.sequence
      navigationCost.reset(refinementScope)
      // One display frame of the host-reported refresh rate (144 Hz panels no
      // longer burst across 2-3 frames), exactly 16 ms when the host reported
      // no frequency. Read per demand so a cross-display move re-derives it.
      navigationRefinement.update({ continuous: !coalescedInwardRefinement || zoomOutCoverage,
        budgetMs: navigationRefinementBudgetMs(currentTileSchedulePolicy().displayFrequencyHz), scope: refinementScope, sequence: refinementSequence,
        current: () => current() && latestNavigationZoom.current.active && !latestNavigationZoom.current.suspended &&
          latestContext.current.visible !== false && coverageGeneration.current === generation,
        failed,
        run: async () => {
          await initializeKernelModule()
          if (!sameContent() || !latestNavigationZoom.current.active || latestNavigationZoom.current.suspended ||
              latestContext.current.visible === false || coverageGeneration.current !== generation ||
              sequentialContext.current.width !== width || sequentialContext.current.height !== height || sequentialContext.current.dpr !== dpr) return
          const target = latestContext.current.requestedView || latestContext.current.view
          const heldAtRun = displayed?.view
          if (target.zoom < 1 && !(heldAtRun && target.zoom > heldAtRun.zoom && !previewCameraScaleWithinLimit(heldAtRun.zoom, target.zoom))) return
          // A moving Figma camera assigns a new dither key at every step.
          // A covered outward view already has continuity. Keep the ordinary
          // viewport preview eligible, but don't occupy its GPU queue with a
          // full native tile for an intermediate phase.
          const resident = validCoverage()
          const sameCamera = target.zoom === requestedView.zoom && target.x === requestedView.x && target.y === requestedView.y
          const coveredMotion = movingFigma && sameCamera && syncedDoc.current === doc && filteredContent &&
            navigationHasCoverage(resident, target, width, height)
          if (target.zoom < ZOOM_OUT_DETAIL_MIN_ZOOM && movingFigmaOut && sameCamera &&
              (coveredMotion || coveredFigmaReversal(resident))) return
          // Native density, unchanged four-sample/render policy and canonical
          // moving-camera phase. Final native-phase certification stays below.
          const native = canvasRasterPlan(target, dpr, width, height, { rasterProfile, exactPhase: false })
          const bounds = { x: -target.x / target.zoom, y: -target.y / target.zoom,
            width: width / target.zoom, height: height / target.zoom }
          const fullTiles = planTilesAligned(bounds, native.scale, budgetTileLimit(displayTileBudget(width, height, dpr, false), false), native.phase)
          // Use a smaller exact crop for one interruptible detail turn on a
          // filtered page. The full settled tile plan keeps its own keys.
          const candidates = filteredContent && !zoomOutCoverage && target.zoom > 1 && target.zoom < 2 && !cameraDependent ? fullTiles.flatMap(tile => {
            const gutter = tile.gutter ?? 1
            const side = (tile.width - 2 * gutter) / 2
            return [0, 1].flatMap(y => [0, 1].map(x => ({
              ...tile, key: `${tile.key}/${x}:${y}`, x: tile.x + x * side, y: tile.y + y * side,
              width: side + 2 * gutter, height: side + 2 * gutter,
            })))
          }) : fullTiles
          const plan = candidates
            .map(tile => ({ ...tile, key: tileComputationKey(tile, native.camera, cameraDependent) }))
          const missing = prioritizeTileFill(plan.filter(tile => {
            const existing = tileRef.current.get(tile.key)
            // Import-pending pixels already own this key. Do not duplicate
            // their raster work merely because presentation has not ACKed it.
            return !existing || existing.document !== doc || existing.revision !== contract.revision
          }), bounds).onScreen
          const priorities = new Map<RasterTile, import('./tile-cache').TileFillPriority>()
          const ordered = prioritizeUncoveredTiles(missing, resident.filter(tile => tile.zoom >= native.scale), bounds, priorities)
          const held = displayed?.view
          const focusFigma = coveredMotion && navigationZoom.zoomingIn
          const focalPatch = held && (filteredContent || coalescedInwardRefinement) &&
            (!cameraDependent || focusFigma) && !zoomOutCoverage && target.zoom > held.zoom
            ? (filteredContent
                ? (() => {
                    const single = focusTileDuringZoom(ordered, target, held, { width, height })
                    return single ? [single] : []
                  })()
                : focusTilesDuringZoom(ordered, target, held, { width, height }, { maxTiles: 2, side: 256 }))
                .filter(candidate => !tileRef.current.has(candidate.key))
            : []
          // A precise focus crop inherits its parent camera, sample phase
          // and gutter. Neither a cache hit nor a missing anchor should fall
          // through to a speculative full-size tile on this covered turn.
          if (focusFigma && !focalPatch.length) return
          // During a warm revisit the same anchor already has maximum-zoom
          // texture coverage. Keep the covering preview and let the resident
          // tiles follow the input without adding a focus render to the
          // presentation device's GPU queue.
          if (focalPatch.length && held && progressiveNativeRepair && !props.panGestureActive && syncedDoc.current === doc &&
              hasCachedMaximumZoomCoverage(resident.filter(tile => !tile.viewportPreview), target, held, { width, height, dpr }) &&
              navigationHasCoverage(resident, target, width, height)) return
          // Sample a bounded cursor-focal patch around the wheel anchor first.
          // Its keys are distinct from parent tiles so the settled plan still fills them.
          const fallbackTile = focalPatch.length ? undefined : navigationCost.choose(ordered, priorities)
          const batch = focalPatch.length ? focalPatch : (fallbackTile ? [fallbackTile] : [])
          if (!batch.length) return
          for (const item of focalPatch) priorities.set(item, 0)
          const primary = batch[0]
          const batchKeys = new Set(batch.map(item => item.key))
          // Keep existing finite halo/preparation and GPU/cache admission.
          const protectedAtStart = protectedKeys.current
          for (const item of batch) protectedAtStart.add(item.key)
          const deviceAtStart = previewDevice.current.client === c ? previewDevice.current.key : undefined
          let delivered = false
          const gutter = primary.gutter ?? 1
          const tileBounds = primary.zoom > 0 ? {
            density: primary.zoom,
            x: (primary.x + gutter - (primary.phaseX ?? 0)) / primary.zoom,
            y: (primary.y + gutter - (primary.phaseY ?? 0)) / primary.zoom,
            width: (primary.width - 2 * gutter) / primary.zoom,
            height: (primary.height - 2 * gutter) / primary.zoom,
          } : undefined
          if (tileBounds && [tileBounds.x, tileBounds.y, tileBounds.width, tileBounds.height].every(Number.isFinite) &&
              tileBounds.width > 0 && tileBounds.height > 0) refinementTile.current = tileBounds
          const receiveRefinement = (result: TileResult) => {
            if (sameContent() && coverageGeneration.current === generation &&
                (!deviceAtStart || previewDevice.current.client === c && previewDevice.current.key === deviceAtStart)) {
              navigationCost.record(refinementScope,result.key,result.milliseconds)
              receive(result)
              if (batchKeys.has(result.key)) {
                delivered = true
                if (tileBounds && refinementTile.current === tileBounds) refinementTile.current = undefined
              }
              return
            }
            // Content, suspension and actual device replacement revoke late
            // delivery. A pan alone does not: its world tile remains history.
            try { retireRejectedTile(result, residentTiles(tileRef.current.values(), pageResidency.values(),
              documentResidency.values(), heldDisplay.current?.residents.values() || []), bitmapRetirement, ids => c.releasePresented(ids)) }
            catch (error) { throw new HandledTileDeliveryError(error) }
          }
          try {
            await c.render(doc, { pageId, width: Math.ceil(width * dpr), height: Math.ceil(height * dpr),
              view: native.camera, transparent: false, grid: false, rasterProfile,
              tileViewport: batch, tileFillPriorities: batch.map(item => priorities.get(item) ?? 0),
              // Keep preparation local to the bounded focal patch when the
              // next input may already use a different camera.
              tilePrepareViewport: import.meta.env.VITE_DESIGN_PREPARE_CACHE === '0' ? undefined :
                tilePrepareViewport(batch, native.camera),
              renderIntent: 'canvas',
              ...(props.presentationEpoch === undefined ? {} : {
                tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
              }),
            }, false, backend, false, false, undefined, receiveRefinement)
            if (sameContent() && coverageGeneration.current === generation) syncedDoc.current = doc
            // A completed focal patch yields immediately until the next zoom band.
            return !focalPatch.length && delivered && missing.length > batch.length
          } finally {
            for (const item of batch) protectedAtStart.delete(item.key)
            if (tileBounds && refinementTile.current === tileBounds) refinementTile.current = undefined
          }
        },
      })
    }
    if (!navigationZoom.active) navigationBudgetLatch.clear()
    let runAttempts = 0
    let navigationRequest: string | undefined
    let navigationIntent: string | undefined
    const run = async () => {
      let croppedVisibleTiles = false
      let navigationAdmission: typeof previewAdmission.current | undefined
      let navigationCapture: NativeNavigationCapture | undefined
      let runningCoverage: NavigationCoverageFlight<PaintedTile> | undefined
      try {
        const restore = earlyHistory ?? eligibleHistory()
        if (restore) {
          const { retained, history, device } = restore
          const activeHistoryToken = matchedPreflight?.kind === 'history' ? matchedPreflight.historyToken : undefined
          try {
            await (earlySync ?? synchronizeHistory())
          } catch (error) {
            if (activeHistoryToken?.silentEvicted || localHistoryToken?.silentEvicted) setTiles(new Map(tileRef.current))
            throw error
          }
          if (!current()) {
            if (activeHistoryToken?.silentEvicted || localHistoryToken?.silentEvicted) setTiles(new Map(tileRef.current))
            return
          }
          syncedDoc.current = doc
          lastSubmittedSyncDoc.current = doc
          if (restoredDocumentTiles.current === doc) restoredDocumentTiles.current = null
          if (editHistoryFrame.current === retained && !latestContext.current.animation && previewDevice.current.client === c &&
              previewDevice.current.key === device.key &&
              (matchedPreflight?.witnessVerified === doc || equalValue(retained?.witness, doc))) {
            const restored = new Map([...history.residents].map(([key, tile]) => [
              key, { ...tile, document: doc, revision: contract.revision, overview: false,
                viewportCache: undefined, previewSource: undefined },
            ]))
            editHistoryFrame.current = null
            const previousTiles = tileRef.current
            admissionTracker.reset()
            tileRef.current = restored
            desired.current = [...restored.keys()]
            ready.current = new Set(desired.current)
            protectedKeys.current = new Set(desired.current)
            failedTiles.current.clear()
            activePlan.current = { ...history, document: doc, key: frameKey, revision: contract.revision,
              ids: new Set(desired.current), residents: new Map() }
            previewReuseSequence.current++
            bitmapRetirement.retire(previousTiles.values(), residentTiles(restored.values(), pageResidency.values(),
              documentResidency.values(), heldDisplay.current?.residents.values() || []))
            setTiles(restored)
            setStats(s => ({ ...s, hits: s.hits + restored.size, completeKey: frameKey, complete: true }))
            commitRef.current()
            return
          }
          if (activeHistoryToken?.silentEvicted || localHistoryToken?.silentEvicted) setTiles(new Map(tileRef.current))
        }
        const extent = props.overview
        const baseOverview = extent && navigationOverview(extent, Math.min(1,renderScale), props.overviewNodes)
        const overview = overviewPresentation.current
        // An already visible projection plus the full same-owner page cache
        // can bridge the native tile fill. The receipt does not claim exact
        // viewport coverage, and this only skips optional preview renders.
        const reusePageOverview = !!extent && !!overview && progressiveNativeRepair && residentDisplay &&
          props.visible !== false && reusableFrame && !cameraDependent && !props.interaction?.active &&
          !props.interactionPreview && !!displayed && requestedView.zoom < displayed.view.zoom &&
          overview.client === c && overview.document === doc && overview.pageId === pageId && overview.revision === contract.revision &&
          overview.width === width && overview.height === height && overview.dpr === dpr &&
          overview.view.x === requestedView.x && overview.view.y === requestedView.y && overview.view.zoom === requestedView.zoom &&
          hasRetainedOverview(tileRef.current.values(), ready.current, doc, contract.revision, extent,
            navigationReadyDensity(requestedView.zoom, dpr, width, height))
        const fillOverview = async (seed = false) => {
          if (!baseOverview || !current() || !extent) return
          if (viewportReplay && !props.panGestureActive && syncedDoc.current===doc && hasReadyCoverage()) return
          const {tiles:baseTiles,view:camera} = baseOverview
          let missing = baseTiles.filter(tile => !ready.current.has(tile.key) || tileRef.current.get(tile.key)?.document !== doc)
          if (seed) {
            // On reversal, the previous zoom levels often still cover the
            // live view. Don't start an entire page render ahead of the
            // camera's own preview. A newly exposed strip fails this proof.
            if (navigationZoom.active && zoomOutCoverage && !nativeNavigation && reusableFrame &&
                !props.panGestureActive && syncedDoc.current === doc) {
              // The overview only supplies continuity. Preview and final
              // detail still have their own, stricter density checks.
              const tiles = validCoverage()
              if (!cameraDependent || (movingFigmaOut && filteredContent)) {
                if (navigationHasCoverage(tiles.filter(tile => !tile.viewportPreview),
                    requestedView, width, height, camera.zoom)) return
              } else if (coveredFigmaReversal(tiles, camera.zoom)) return
            }
            missing = overviewWarmBatch(missing,view,width,height,tile=>tileIntersectsView(tile,view,{width,height}))
            if (!missing.length) return
          }
          if (!missing.length) return
          if (hasRetainedOverview(tileRef.current.values(),ready.current,doc,contract.revision,extent,camera.zoom)) {
            overviewReuses.current++
            return
          }
          if (overviewKeys.current.size>128) {
            for (const key of overviewKeys.current) if (!tileRef.current.has(key)) overviewKeys.current.delete(key)
          }
          for (const tile of baseTiles) overviewKeys.current.add(tile.key)
          await render(doc,{pageId,width:Math.ceil(extent.width*camera.zoom)+2,height:Math.ceil(extent.height*camera.zoom)+2,
            view:camera,transparent:false,grid:props.grid,checkerboard:props.checkerboard,rasterProfile,renderIntent:'preview',
            coverageTiles:true,tileViewport:missing,tilePrepareViewport:tilePrepareViewport(missing,camera),
            ...(props.presentationEpoch === undefined ? {} : {tileOwner:{documentId:doc.id,sessionEpoch:props.presentationEpoch}})},
            false,backend,false,false,undefined,receive)
        }
        let primedFit = false
        const primeFitViewport = async () => {
          if (!extent || !filteredContent || backend !== 'webgpu' || props.checkerboard || props.animation) return false
          const target = fitBounds(extent, { width, height })
          if (!allowsReducedSampling(target.zoom)) return false
          const lattice = canvasRasterPlan(target, dpr, width, height, { rasterProfile, exactPhase: true })
          const world = navigationCoverageBounds(target, width, height)
          const budget = displayTileBudget(width, height, dpr, false)
          const plan = planTilesAligned(world, lattice.scale, budgetTileLimit(budget, false), lattice.phase)
            .map(tile => ({ ...tile, key: tileComputationKey(tile, lattice.camera, false) }))
          const bytes = plan.reduce((sum, tile) => sum + tile.width * tile.height * 4, 0)
          if (!completeViewportBacking(plan, world, lattice.scale, bytes, budget)) return false
          const previous = nativePageBacking.current
          if (previous?.contract === contract && previous.fit?.client === c &&
              previous.fit.width === width && previous.fit.height === height && previous.fit.dpr === dpr &&
              previous.fit.view.x === target.x && previous.fit.view.y === target.y && previous.fit.view.zoom === target.zoom &&
              plan.every(tile => ready.current.has(tile.key) && tileRef.current.get(tile.key)?.revision === contract.revision))
            return true
          // Prime the same lattice used by Fit All. The current camera keeps
          // its own plan, and the warmed tiles still need a display receipt.
          const cohort: NonNullable<typeof nativePageBacking.current> = {
            contract, keys: new Set(plan.map(tile => tile.key)), preparingFit: true,
          }
          // Layout can resize before the first frame. Let the new camera own
          // the backing; the cancelled job may only retire its own claims.
          if (previous?.contract === contract) for (const key of previous.keys) {
            if (cohort.keys.has(key)) continue
            const tile = tileRef.current.get(key)
            if (tile?.revision === contract.revision) tile.overview = overviewKeys.current.has(key)
          }
          nativePageBacking.current = cohort
          try {
            const missing = plan.filter(tile => !ready.current.has(tile.key) ||
              tileRef.current.get(tile.key)?.revision !== contract.revision)
            if (missing.length) {
              await render(doc, { pageId, width: Math.ceil(width * dpr), height: Math.ceil(height * dpr),
                view: lattice.camera, transparent: false, grid: false, rasterProfile, renderIntent: 'canvas',
                tileViewport: missing, tilePrepareViewport: tilePrepareViewport(plan, lattice.camera),
                ...(props.presentationEpoch === undefined ? {} : {
                  tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
                }),
              }, false, backend, false, false, undefined, receive)
            }
            if (!current() || nativePageBacking.current !== cohort) return false
            const residents = plan.flatMap(tile => {
              const cached = tileRef.current.get(tile.key)
              return cached?.document === doc && cached.revision === contract.revision && cached.gpuTile ? [cached] : []
            })
            if (residents.length !== plan.length || estimatedTileResidencyBytes(residents) > budget / 4) return false
            for (const tile of residents) tile.overview = true
            cohort.fit = { client: c, view: target, from: view, width, height, dpr }
            cohort.preparingFit = false
            syncedDoc.current = doc
            return true
          } finally {
            if (!cohort.fit && nativePageBacking.current === cohort) {
              for (const key of cohort.keys) {
                const tile = tileRef.current.get(key)
                if (tile?.revision === contract.revision) tile.overview = overviewKeys.current.has(key)
              }
              nativePageBacking.current = null
            }
          }
        }
        const pageFitsView = !!extent && viewport.x <= extent.x && viewport.y <= extent.y &&
          viewport.x + viewport.width >= extent.x + extent.width &&
          viewport.y + viewport.height >= extent.y + extent.height
        const restoredExactTiles = !displayed && (syncedDoc.current === doc || restoredDocumentTiles.current === doc)
          ? [...tileRef.current.values()].filter(tile =>
              tile.document === doc && tile.revision === contract.revision &&
              ready.current.has(tile.key) && !tile.viewportPreview && !tile.lod &&
              tile.zoom >= renderScale * 0.999 &&
              (!residentDisplay || (tile.gpuTile !== undefined &&
                (!tile.residentDevice || (tile.residentDevice.client === c && tile.residentDevice.key === previewDevice.current.key)))))
          : []
        const restoredEdgeBounds = view.zoom < 1 && phaseExact && renderScale === detailLevel && !cameraDependent
          ? {
              x: -Math.floor(view.x * dpr) / renderScale,
              y: -Math.floor(view.y * dpr) / renderScale,
              width: Math.ceil(width * dpr) / renderScale,
              height: Math.ceil(height * dpr) / renderScale,
            }
          : undefined
        const restoredCoversViewport = restoredExactTiles.length > 0 &&
          (tilesCoverBounds(restoredExactTiles, viewport, renderScale * 0.999) ||
            (!!restoredEdgeBounds && tilesCoverBounds(restoredExactTiles, restoredEdgeBounds, renderScale * 0.999)))
        const adaptivePan = adaptiveFrame && !props.panGestureActive && phaseExact && renderScale === detailLevel &&
          physW >= 1 && physH >= 1 && physW <= 4096 && physH <= 4096 && physW * physH <= 4_194_304 &&
          rejectedEdgeCrop.current !== frameKey &&
          (adaptiveFrame.view.x !== view.x || adaptiveFrame.view.y !== view.y) &&
          preservesNativePanPhase(view, dpr, renderScale, cameraDependent, adaptiveFrame)
          ? planAdaptivePanTiles({ x: -Math.floor(physicalCamera.x), y: -Math.floor(physicalCamera.y), w: physW, h: physH },
            adaptiveFrame.residents.values(), renderScale, renderPhase, budgetTileLimit(displayBudget, false), displayBudget)
          : undefined
        let coldOverview: (() => Promise<void>) | undefined
        // The first ready frame can immediately be followed by a wheel burst.
        // Seed bounded local coverage before capture/viewport-cache early returns,
        // including the latest zoom-out target. Edits retain the settle lane and
        // do not pay for a page overview on pointer release.
        if (!adaptivePan && residentDisplay && !restoredCoversViewport && (!pageFitsView || !!displayed) && !reusePageOverview && !nativeReturnReady && !coveredHighZoomOut && !sharpNavigation && !nativeVisibleTiles && !props.grid && !props.checkerboard &&
            !props.pixelPreview && !props.interaction?.active && !retainedEditViewport && (!navigationZoom.active || zoomOutCoverage) &&
            (!settledMaximum || !hasRepairBacking()) &&
            (!displayed || (displayed.document === doc && displayed.revision === contract.revision && previousView &&
              (previousView.x !== view.x || previousView.y !== view.y || previousView.zoom !== view.zoom)))) {
          // Fill bounded page coverage during the first desktop render so
          // zooming out can fill the exposed world from this same revision.
          // Later cameras and active gestures still seed only a local batch.
          const primePage = renderExecutionPolicy.desktopDisplay && props.visible !== false &&
            !displayed && !navigationZoom.active && !props.interaction?.selection.length && !cameraDependent &&
            baseOverview && baseOverview.tiles.length > 2 && baseOverview.tiles.length <= 16 &&
            allowsReducedSampling(baseOverview.view.zoom / dpr)
          const seed = async () => {
            primedFit = !!primePage && await primeFitViewport()
            if (!primedFit && current()) await fillOverview(true)
          }
          // Never block settled zoom/pan/open behind a monolithic whole-page overview.
          // Warm page coverage in background maintenance after visible exact pixels settle.
          if (!navigationZoom.active) coldOverview = seed
          else try { await seed() } catch (error) { if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) return }
          if (!current()) return
        }
        const nativeDevice = previewDevice.current.client === c ? previewDevice.current.key : undefined
        // A previously ACKed exact frame can repair a pure device-pixel pan
        // with its existing native tile plan. A whole capture would evict
        // those reusable pixels, then raster the same viewport a second time.
        // Zoom, fractional phase, preview baselines and foreign owners retain
        // the existing capture path and complete-frame presentation gate.
        const nativePanRepair=residentDisplay&&!zooming&&cameraMoving&&reusableFrame&&
          !props.interaction?.active&&!props.grid&&!props.checkerboard&&!props.pixelPreview&&
          displayed&&!displayed.preview&&displayed.document===doc&&displayed.revision===contract.revision&&
          syncedDoc.current===doc&&!!nativeDevice&&displayed.residents.size>0&&
          preservesNativePanPhase(view,dpr,renderScale,cameraDependent,displayed)&&
          [...displayed.residents.values()].every(tile=>tile.zoom===detailLevel&&tileHasNativePhase(tile,view,dpr)&&ready.current.has(tile.key)&&
            Number.isSafeInteger(tile.gpuTile)&&tile.gpuTile!>0&&
            tile.residentDevice?.client===c&&tile.residentDevice.key===nativeDevice)
        if (nativePanRepair || adaptivePan) {
          navigationIntentOwner.reset(c)
          previewAdmission.current.active = false
        }
        if (navigationZoom.active && !nativePanRepair && !adaptivePan) {
          const sample = navigationZoom.sample
          if (!sample) return
          if (reusePageOverview || viewportReplay && reusableFrame && !nativeNavigation && !cameraDependent &&
              !props.panGestureActive && syncedDoc.current === doc && hasReadyCoverage()) {
            navigationIntentOwner.reset(c)
            return
          }
          if (detailInsteadOfPreview) {
            // The stale whole-frame capture was already yielded. A capture that
            // is still inside the preview ratio keeps the channel until it
            // lands; another full-viewport preview would only restart it.
            void navigationRefinement.request()
            return
          }
          // The 160 ms sample can still describe the pre-pan camera, or an
          // earlier zoom step. Rasterize the live camera once that picture
          // has left the viewport. A pure zoom-out keeps the sample.
          const captureView = liveNavigationCapture(sample.view, requestedView, width, height, 0.5, navigationZoom.zoomingOut && !hasContinuityBacking())
          const ratio = navigationPreviewDensity(dpr, width, height, nativeNavigation, captureView.zoom), scale = captureView.zoom * ratio
          const w = Math.max(1, Math.ceil(width * ratio)), h = Math.max(1, Math.ceil(height * ratio))
          const camera = { x: captureView.x * ratio, y: captureView.y * ratio, zoom: scale }
          const identity = previewIdentity('navigation-preview', camera, w, h), cached = cachedPreview(identity)
          if (cached) {
            // Keep the real acknowledged payload; resubmit its presentation at
            // the latest input instead of producing the same pixels again.
            navigationIntentOwner.reset(c)
            previewAdmission.current = { contract, key: cached.key, active: true }
            desired.current = [cached.key]
            protectedKeys.current = new Set(desired.current)
            activePlan.current = { key: frameKey, revision: contract.revision, document: doc, view: { ...captureView },
              dpr, width, height, rasterScale: scale, samplingDensity: ratio, samplingMode: 'native', pageId,
              epoch: props.presentationEpoch || 0, grid: false, pixelPreview: props.pixelPreview,
              rasterProfile: props.rasterProfile, managed: false, displayCapability, computeBackend: backend,
              ids: new Set([cached.key]), residents: new Map() }
            touchPreviews([cached])
            void navigationRefinement.request()
            return
          }
          // Do not duplicate a capture that can finish over release or quiet.
          const pendingNative = nativeNavigation ? nativeNavigationHandoff.forIdentity(identity) : undefined
          if (pendingNative && (pendingNative.state === 'running' || tileRef.current.has(viewportPreviewKey(identity)))) {
            const finishing = coverageFlight.current
            if (pendingNative.state === 'running' && finishing?.cancellationRequested &&
                finishing.contract === contract && finishing.generation === generation) {
              // A quiet zoom-out may revoke this capture before its rejection
              // settles. If input immediately returns to its camera, do not
              // suppress the latest goal forever behind that revoked owner.
              const device = previewDevice.current.key
              await finishing.done
              if (current() && coverageGeneration.current === generation && latestNativeNavigation.current &&
                  latestContext.current.visible !== false && !latestNavigationZoom.current.suspended &&
                  latestNavigationZoom.current.active && latestNavigationZoom.current.sample?.sequence === sample.sequence &&
                  previewDevice.current.client === c && previewDevice.current.key === device &&
                  nativeNavigationHandoff.current === pendingNative)
                setDisplayRetry(value => value + 1)
            }
            return
          }
          const currentDevice = previewDevice.current
          const nativeResidents = residentDisplay && currentDevice.client === c && currentDevice.key
            ? [...tileRef.current.values()].filter(tile =>
            tile.document === doc && tile.revision === contract.revision && ready.current.has(tile.key) &&
            tile.residentDevice?.client === c && tile.residentDevice.key === currentDevice.key &&
            tile.gpuTile !== undefined && tile.zoom >= detailLevel &&
            tileIntersectsView(tile, view, { width, height })) : []
          if (syncedDoc.current === doc && nativeResidents.length && tilesCoverBounds(nativeResidents, viewport, detailLevel)) {
            // A coarse refresh cannot improve already covering screen-density
            // pixels. Reproject those live residents and keep final native
            // phase repair on the ordinary settled path; this is no exact
            // certificate for another camera or a lower-density texture.
            navigationIntentOwner.reset(c)
            previewAdmission.current = { contract, key: 'native-covered-navigation', active: true }
            touchPreviews(nativeResidents)
            return
          }
          // A coarse overview supplies continuity, not navigation-tier detail.
          // Skip expensive filtered captures only when retained pixels cover
          // the viewport at the sampling density this sample would produce.
          // Keep low-density pixels visible while that bounded refresh runs.
          const retained = !nativeNavigation ? validCoverage() : []
          const coalescedWithinPreviewLimit = syncedDoc.current === doc && !cameraDependent && !props.panGestureActive &&
            retained.some(tile => !tile.viewportPreview) &&
            tilesCoverBounds(retained.filter(tile => !tile.viewportPreview &&
              tile.zoom * MAX_PREVIEW_SCALE_RATIO > detailLevel + 1e-6), viewport)
          if (retained.length && (coveredFigmaReversal(retained) || coalescedWithinPreviewLimit ||
              filteredContent && tilesCoverBounds(retained, viewport, navigationReadyDensity(captureView.zoom,dpr,width,height)))) {
            // Only the optional continuity capture is superseded. A channel-
            // wide cancel also revokes the native tile currently filling this
            // same camera, repeatedly starving detail during continuous zoom.
            if (previewAdmission.current.key !== 'covered-navigation') navigationIntentOwner.reset(c)
            previewAdmission.current = { contract, key: 'covered-navigation', active: true }
            void navigationRefinement.request()
            return
          }
          if (movingDetailAvailable && !cameraDependent && !props.panGestureActive &&
              requestedView.x === view.x && requestedView.y === view.y && requestedView.zoom === view.zoom &&
              deferCoveredOutwardPreview(filteredContent ? retained : [], captureView.zoom, requestedView, width, height, navigationZoom.zoomingOut)) {
            void navigationRefinement.request()
            return
          }
          // Continuous zoom and filtered pan keep bounded continuity captures;
          // native detail receives a separate single-tile fairness turn.
          navigationIntent = JSON.stringify([captureView.x, captureView.y, captureView.zoom, width, height, dpr, ratio, rasterProfile])
          if (navigationBudgetLatch.blocked(contract, navigationIntent, displayRetry)) {
            // Refusing the optional full-frame capture must not consume the
            // sampled camera's independent bounded native-detail turn.
            void navigationRefinement.request()
            return
          }
          navigationRequest = JSON.stringify([sample.sequence, captureView.x, captureView.y, captureView.zoom, width, height, dpr])
          if (previewAdmission.current.contract === contract && previewAdmission.current.key === navigationRequest) return
          const admission = { contract, key: navigationRequest, active: true }
          navigationAdmission = admission
          previewAdmission.current = admission
          const ownsScope = () => sameContent() && latestContext.current.visible !== false &&
            (nativeNavigation ? latestNativeNavigation.current && (!navigationCapture?.device ||
              previewDevice.current.client === c && previewDevice.current.key === navigationCapture.device) :
              coverageGeneration.current === generation) && !latestNavigationZoom.current.suspended &&
            sequentialContext.current.width === width && sequentialContext.current.height === height &&
            sequentialContext.current.dpr === dpr
          const requested = () => ownsScope() && latestNavigationZoom.current.active && latestNavigationZoom.current.sample?.sequence === sample.sequence &&
            previewAdmission.current === admission
          activePlan.current = {
            key: frameKey, revision: contract.revision, document: doc, view: { ...captureView }, dpr, width, height,
            rasterScale: scale, samplingDensity: ratio, samplingMode: 'native', pageId,
            epoch: props.presentationEpoch || 0, grid: false, pixelPreview: props.pixelPreview,
            rasterProfile: props.rasterProfile, managed: false, displayCapability, computeBackend: backend,
            ids: new Set(), residents: new Map(),
          }
          const options = {
            pageId, width: w, height: h,
            view: camera,
            transparent: false, grid: false, checkerboard: props.checkerboard, rasterProfile, livePreview: true, renderIntent: 'preview' as const,
            // Keep the same physical camera when a whole-frame halo cannot
            // fit: the worker already assembles bounded regions privately.
            ...(nativeNavigation || ratio === dpr && residentDisplay &&
              usesDesktopDisplay(renderExecutionPolicy,{renderIntent:'preview',rasterProfile})
              ? { previewTileFallback: true } : {}),
          }
          // Begin ownership only when the latest queued goal actually starts.
          // An intermediate sample must not abort the useful capture ahead of
          // it merely by joining the mailbox. Settle before the mailbox starts
          // its successor, while retaining this completion's own camera below.
          const result = await mailbox.run(requested, async () => {
            const intent = navigationIntentOwner.begin(c, { sequence: sample.sequence }, options)!
            runningCoverage = navigationCoverageFlight<PaintedTile>(contract, generation, {
              zoom: captureView.zoom, rasterScale: scale, bounds: { x: -camera.x / scale, y: -camera.y / scale,
                width: w / scale, height: h / scale }, cancel: intent.cancel,
            })
            coverageFlight.current = runningCoverage
            if (nativeNavigation) navigationCapture = nativeNavigationHandoff.start(identity,
              previewDevice.current.client === c ? previewDevice.current.key : undefined)
            try {
              const result = await c.render(doc, options, false, backend, false, false, undefined, undefined, intent.signal)
              if (!intent.current()) {
                result.bitmap?.close(); if (result.gpuTile) c.releasePresented([result.gpuTile])
                throw Error(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
              }
              return result
            }
            finally { intent.settle() }
          })
          if (!ownsScope()) {
            if (navigationCapture) nativeNavigationHandoff.finish(navigationCapture, false)
            result.bitmap?.close(); if (result.gpuTile) c.releasePresented([result.gpuTile]); return
          }
          syncedDoc.current = doc
          // A completed older sample remains real same-content cache history,
          // with its own sampling camera/density. It never takes ownership of
          // the latest active plan or certifies its native-phase readiness.
          // Keep the last acknowledged preview while the new one imports; the
          // ordinary byte-budgeted LRU bounds this compatible history.
          const delivered = receive({ key: residentDisplay ? viewportPreviewKey(identity) : `navigation-preview:${contract.revision}:${serial.current + 1}`, x: -captureView.x * ratio,
            y: -captureView.y * ratio, width: w, height: h, zoom: scale, gutter: 0, viewportPreview: true,
            previewSource: previewSource(captureView),
            ...(residentDisplay ? { viewportCache: captureViewportPreview(identity) } : {}),
            ...(navigationCapture?.device && result.backend === 'webgpu' ? { nativeNavigationDevice: navigationCapture.device } : {}),
            bytes: result.bytes, bitmap: result.bitmap, gpuTile: result.gpuTile, backend: result.backend,
            description: result.description || '', milliseconds: result.milliseconds, cached: false })
          if (runningCoverage && delivered) runningCoverage.tile = delivered
          if (navigationCapture) nativeNavigationHandoff.finish(navigationCapture, !!delivered && result.backend === 'webgpu')
          if (delivered) void navigationRefinement.request()
          return
        }
        if (nativeNavigation && phaseExact && renderScale === detailLevel &&
            Object.is(view.x, requestedView.x) && Object.is(view.y, requestedView.y) && Object.is(view.zoom, requestedView.zoom)) {
          const camera = { x: view.x * dpr, y: view.y * dpr, zoom: detailLevel }
          const identity = previewIdentity('navigation-preview', camera, Math.ceil(width * dpr), Math.ceil(height * dpr))
          const device = previewDevice.current.client === c ? previewDevice.current.key : undefined
          const tile = cachedPreview(identity)
          if (tile && reusableNativeNavigationPreview(tile, identity, ready.current.has(tile.key), device)) {
            // This is the very same physical camera, sample phase and actual
            // presenter owner, not a density/coverage approximation. Keep the
            // original payload/key and native sampling mode through the ACK.
            desired.current = [tile.key]
            protectedKeys.current = new Set(desired.current)
            activePlan.current = { key: frameKey, revision: contract.revision, document: doc, view: { ...view },
              dpr, width, height, rasterScale: detailLevel, samplingDensity: dpr, samplingMode: 'native', pageId,
              epoch: props.presentationEpoch || 0, grid: false, pixelPreview: props.pixelPreview,
              rasterProfile: props.rasterProfile, managed: false, displayCapability, computeBackend: backend,
              ids: new Set(desired.current), residents: new Map() }
            touchPreviews([tile])
            commitRef.current()
            return
          }
          const pending = nativeNavigationHandoff.matching(identity, device)
          if (pending && (pending.state === 'running' || tileRef.current.has(viewportPreviewKey(identity)))) {
            // Only an exact current-camera job may defer a duplicate native
            // fill. Different cameras continue the normal serialized plan.
            nativeNavigationHandoff.wait(pending, () => {
              const latest = latestContext.current.requestedView || latestContext.current.view
              if (current() && Object.is(view.x, latest.x) && Object.is(view.y, latest.y) && Object.is(view.zoom, latest.zoom))
                setDisplayRetry(value => value + 1)
            })
            return
          }
        }
        let sequentialCapture: { ratio: number; w: number; h: number; x: number; y: number; key: string;
          camera: SurfaceProps['view']; identity: ViewportPreviewIdentity } | undefined
        if (sharpNavigation && zooming && !repairCurrent() && (import.meta.env.VITE_DESIGN_SEQUENTIAL_DISPLAY === '1' ||
            import.meta.env.VITE_DESIGN_ORIGINAL_VIEWPORT_CAPTURE === '1')) {
          if (gestureHeadroom && syncedDoc.current === doc && previewDevice.current.client === c && previewDevice.current.key) {
            const resident = [...tileRef.current.values()].filter(tile => tile.document === doc && tile.revision === contract.revision &&
              ready.current.has(tile.key) && tile.gpuTile !== undefined && tile.residentDevice?.client === c &&
              tile.residentDevice.key === previewDevice.current.key && tile.zoom >= renderScale &&
              tileIntersectsView(tile, view, { width, height }))
            if (resident.length && tilesCoverBounds(resident, viewport, renderScale)) {
              // A completed world window already owns every requested sample
              // at this prospective density. Do not recapture it because the
              // screen-space camera or viewport pixel size changed within a rung.
              sequentialPending.current?.cancel(); sequentialPending.current = null
              navigationIntentOwner.reset(c)
              desired.current = resident.map(tile => tile.key)
              protectedKeys.current = new Set(desired.current)
              activePlan.current = { key: frameKey, revision: contract.revision, document: doc, view: { ...view },
                dpr, width, height, rasterScale: renderScale, samplingDensity: renderScale / view.zoom, samplingMode: rasterPlan.mode,
                pageId, epoch: props.presentationEpoch || 0, grid: false, pixelPreview: props.pixelPreview,
                rasterProfile: props.rasterProfile, managed: false, displayCapability, computeBackend: backend,
                ids: new Set(desired.current), residents: new Map() }
              touchPreviews(resident); commitRef.current()
              return
            }
          }
          const worldCapture = gestureHeadroom ? gestureViewportCapture(view, dpr, width, height, renderScale) : undefined
          const ratio = renderScale / view.zoom
          const w = worldCapture?.tile.w ?? Math.ceil(width * ratio), h = worldCapture?.tile.h ?? Math.ceil(height * ratio)
          const camera = worldCapture?.camera ?? { x: view.x * ratio, y: view.y * ratio, zoom: renderScale }
          const x = worldCapture?.tile.x ?? -view.x * ratio, y = worldCapture?.tile.y ?? -view.y * ratio
          const identity = previewIdentity('sequential-viewport', camera, w, h), cached = cachedPreview(identity)
          if (cached) {
            sequentialPending.current?.cancel(); sequentialPending.current = null
            navigationIntentOwner.reset(c)
            desired.current = [cached.key]
            protectedKeys.current = new Set(desired.current)
            activePlan.current = { key: frameKey, revision: contract.revision, document: doc, view: { ...view },
              dpr, width, height, rasterScale: cached.zoom, samplingDensity: ratio, samplingMode: 'native',
              pageId, epoch: props.presentationEpoch || 0, grid: false, pixelPreview: props.pixelPreview,
              rasterProfile: props.rasterProfile, managed: false, displayCapability, computeBackend: backend,
              ids: new Set(desired.current), residents: new Map() }
            touchPreviews([cached]); commitRef.current()
            return
          }
          sequentialCapture = { ratio, w, h, x, y, camera, identity,
            key: JSON.stringify([renderScale, camera.x, camera.y, w, h, width, height, dpr]) }
        }
        if (sequentialCapture && !(sequentialUnsupported.current?.contract === contract &&
            sequentialUnsupported.current.captures.has(sequentialCapture.key))) {
          const { w, h, x, y, camera, identity, key: captureKey } = sequentialCapture
          const workKey = JSON.stringify([width, height, dpr])
          const capturedGoal = sequentialGoal.current
          const pending = sequentialPending.current
          const sameScope = pending?.contract === contract && pending.key === workKey && pending.scopeCurrent()
          const tile: RasterTile = sameScope ? pending.tile : {
            key: viewportPreviewKey(identity), x, y, width: w, height: h, zoom: renderScale, gutter: 0,
          }
          // A pending capture retains its own immutable camera. Keep the live
          // plan on the latest camera, and certify it only if those pixels can
          // actually cover that camera. Reprojection cannot create detail.
          const useful = tilesCoverBounds([tile], viewport, detailLevel)
          desired.current = useful ? [tile.key] : []
          // Replace the native plan's old protection even when this running
          // capture cannot cover the latest camera. Keep its one immutable
          // payload protected until completion hands off to the latest goal.
          protectedKeys.current = new Set([tile.key])
          activePlan.current = { key: frameKey, revision: contract.revision, document: doc, view: { ...view },
            dpr, width, height, rasterScale: tile.zoom, samplingDensity: tile.zoom / view.zoom, samplingMode: 'native',
            pageId, epoch: props.presentationEpoch || 0, grid: false, pixelPreview: props.pixelPreview,
            rasterProfile: props.rasterProfile, managed: false, displayCapability, computeBackend: backend,
            ids: new Set(desired.current), residents: new Map() }
          if (sameScope) return
          const options = { pageId, width: w, height: h,
            view: camera,
            transparent: false, grid: false, rasterProfile, livePreview: true, renderIntent: 'preview' as const,
            sequentialViewport: true }
          const intent = navigationIntentOwner.begin(c, { sequence: token }, options)!
          const admission = { contract, key: workKey, tile, cancel: intent.cancel, scopeCurrent: () => false as boolean }
          const requested = () => {
            const latest = sequentialContext.current
            return sameContent() && latestContext.current.visible !== false &&
              sequentialPending.current === admission && intent.current() &&
              latest.width === width && latest.height === height && latest.dpr === dpr && !latest.suspended
          }
          admission.scopeCurrent = requested
          sequentialPending.current = admission
          let wakeNativeFallback = false
          try {
            const result = await mailbox.run(requested,
              () => c.render(doc, options, false, backend, false, false, undefined, undefined, intent.signal))
            if (!requested()) { result.bitmap?.close(); if (result.gpuTile) c.releasePresented([result.gpuTile]); return }
            syncedDoc.current = doc
            receive({ ...tile, viewportPreview: true, previewSource: previewSource(view), viewportCache: captureViewportPreview(identity), bytes: result.bytes, bitmap: result.bitmap,
              gpuTile: result.gpuTile, backend: result.backend, description: result.description || '',
              milliseconds: result.milliseconds, cached: false })
            return
          } catch (error) {
            if (!isKernelErrorCode(error, KERNEL_ERROR_CODES.SEQUENTIAL_DISPLAY_UNSUPPORTED)) throw error
            if (!sameContent()) return
            if (!repairCurrent()) sequentialRepair.current = { contract, width, height, dpr }
            if (sequentialUnsupported.current?.contract !== contract)
              sequentialUnsupported.current = { contract, captures: new Set() }
            const rejected = sequentialUnsupported.current.captures
            rejected.add(captureKey)
            // Halo/source admission depends on the captured camera as well
            // as density. Remember only exact rejections, with bounded history.
            while (rejected.size > 64) rejected.delete(rejected.values().next().value!)
            // Only explicit capability rejection falls through to native
            // tiles. Budget, device and cancellation errors keep their normal
            // error/recovery handling and are never silently downgraded.
            if (!current()) { wakeNativeFallback = true; return }
          } finally {
            if (sequentialPending.current === admission) {
              sequentialPending.current = null
              // The last camera may have arrived while this capture was still
              // running, including the quiet transition. Wake once even when
              // no further wheel event will rerun the effect. A completed old
              // density remains useful history; it never certifies a newer
              // density unless the actual tile covers that native viewport.
              if (sameContent() && latestContext.current.visible !== false && intent.current() &&
                  (wakeNativeFallback || sequentialGoal.current !== capturedGoal))
                setDisplayRetry(value => value + 1)
            }
            intent.settle()
          }
        }
        // Planning now calls Rust on the main thread. Its module must be
        // initialized before the first blank frame, independently of the worker.
        if (!moduleInitialized.current) {
          await initializeKernelModule()
          moduleInitialized.current = true
        }
        if (!current()) return
        const budget = displayTileBudget(width, height, rasterPlan.density, hdrCompositing && !!doc.colorManagement)
        // Prefetch rim (Figma off-screen prefetch parity, see tile-plan-aligned
        // .ts): the exact plan keeps its viewport-only semantics for frame
        // completion; rim tiles ride the same request as budget-gated
        // off-screen work. rings=0 reproduces the pre-rim plan byte-for-byte.
        const planCurrentTiles = ()=>planTilesWithPrefetchRim(viewport, renderScale, budgetTileLimit(
          budget, hdrCompositing && !!doc.colorManagement), renderPhase, tilePrefetchRings(currentTileSchedulePolicy()))
        const planned = c.traceMainThread?.(41,planCurrentTiles) ?? planCurrentTiles()
        // Stable world samples reuse pixels within a density level; native
        // pixel/chrome paths retain their explicit camera phase.
        const rekey = (tile: RasterTile) => ({ ...tile, key: tileComputationKey(tile, renderCamera, cameraDependent) })
        // A same-content backing already follows the minified camera. Repair
        // cold edges on its native lattice while retaining the full prepare guard.
        const edgeViewport = view.zoom < 1 && progressiveNativeRepair && reusableFrame && residentDisplay && phaseExact &&
          renderScale === detailLevel &&
          rejectedEdgeCrop.current !== frameKey &&
          !cameraDependent && !navigationZoom.active && !props.interaction?.active &&
          !retainedEditViewport && syncedDoc.current === doc && hasContinuityBacking()
          ? { x: -Math.floor(view.x * dpr), y: -Math.floor(view.y * dpr), w: Math.ceil(width * dpr), h: Math.ceil(height * dpr) }
          : undefined
        const clippedCamera = { view, width, height, dpr }
        const bands = clippedBoardId && backend === 'webgpu' && rasterProfile === 'analytic' &&
          usesDesktopDisplay(renderExecutionPolicy, { renderIntent: 'canvas', rasterProfile }) &&
          !cameraMoving && !navigationZoom.active && !zooming && !props.interaction?.active &&
          renderScale === detailLevel && phaseExact &&
          rejectedEdgeCrop.current !== frameKey &&
          props.interaction?.control.current?.boardCommit?.(doc, pageId, clippedCamera)
          ? clippedCommitTiles({
            x: -Math.floor(renderCamera.x), y: -Math.floor(renderCamera.y),
            w: Math.ceil(width * dpr), h: Math.ceil(height * dpr),
          }, renderScale, renderPhase)
          : undefined
        const fullPlan = (bands ?? planned.viewport).map(rekey)
        const prevSyncedDoc = syncedDoc.current
        const canLocalizedReuse = !!prevSyncedDoc && prevSyncedDoc !== doc &&
          pageOwner.current.scope === pageScope && pageOwner.current.pageId === pageId
        const lazyLocalizedDamage = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0'
        const preflightDamageState = lazyLocalizedDamage &&
          matchedPreflight && !matchedPreflight.disposed &&
          matchedPreflight.syncDamageState?.from === prevSyncedDoc &&
          matchedPreflight.syncDamageState?.to === doc &&
          matchedPreflight.syncDamageState?.pageId === pageId
          ? matchedPreflight.syncDamageState
          : null
        let cachedLocalizedDamage: import('../model').Bounds | null | undefined =
          !canLocalizedReuse ? null
          : preflightDamageState && !preflightDamageState.lazyDamage ? preflightDamageState.damage
          : lazyLocalizedDamage ? undefined
          : computeLocalizedDocumentDamage(prevSyncedDoc, doc, pageId)
        const resolveLocalizedDamage = (): import('../model').Bounds | null => {
          if (cachedLocalizedDamage !== undefined) return cachedLocalizedDamage
          cachedLocalizedDamage = prevSyncedDoc ? computeLocalizedDocumentDamage(prevSyncedDoc, doc, pageId) : null
          return cachedLocalizedDamage
        }
        const restoredEdgeViewport = !edgeViewport && !displayed && (syncedDoc.current === doc || restoredDocumentTiles.current === doc) &&
          view.zoom < 1 && progressiveNativeRepair && residentDisplay && phaseExact &&
          renderScale === detailLevel && rejectedEdgeCrop.current !== frameKey &&
          !cameraDependent && !navigationZoom.active && !props.interaction?.active && !retainedEditViewport
          ? { x: -Math.floor(view.x * dpr), y: -Math.floor(view.y * dpr), w: Math.ceil(width * dpr), h: Math.ceil(height * dpr) }
          : undefined
        const localizedEdgeViewport = !edgeViewport && !restoredEdgeViewport && canLocalizedReuse &&
          (lazyLocalizedDamage || !!cachedLocalizedDamage) &&
          view.zoom < 1 && progressiveNativeRepair && residentDisplay && phaseExact &&
          renderScale === detailLevel && rejectedEdgeCrop.current !== frameKey &&
          !cameraDependent && !navigationZoom.active && !props.interaction?.active
          ? { x: -Math.floor(view.x * dpr), y: -Math.floor(view.y * dpr), w: Math.ceil(width * dpr), h: Math.ceil(height * dpr) }
          : undefined
        const plan = adaptivePan ? [...adaptivePan.retained, ...adaptivePan.exposed] : bands ? fullPlan : fullPlan.map((full, index) => {
          const existing = tileRef.current.get(full.key)
          if (existing?.document === doc && existing.revision === contract.revision && ready.current.has(full.key)) return full
          if (edgeViewport) {
            if (existing?.document === doc && existing.revision === contract.revision) return full
            const tile = planned.viewport[index]
            const cropped = clipAlignedTile(tile, edgeViewport)
            if (cropped === tile) return full
            croppedVisibleTiles = true
            return rekey(cropped)
          }
          if (restoredEdgeViewport) {
            const tile = planned.viewport[index]
            const cropped = clipAlignedTile(tile, restoredEdgeViewport)
            if (cropped !== tile) {
              const candidate = rekey(cropped)
              const cached = tileRef.current.get(candidate.key)
              if (cached?.document === doc && cached.revision === contract.revision && ready.current.has(candidate.key)) {
                croppedVisibleTiles = true
                return candidate
              }
            }
          }
          if (localizedEdgeViewport && prevSyncedDoc) {
            const tile = planned.viewport[index]
            const cropped = clipAlignedTile(tile, localizedEdgeViewport)
            if (cropped !== tile) {
              const candidate = rekey(cropped)
              const cached = tileRef.current.get(candidate.key)
              if (cached?.document === prevSyncedDoc && ready.current.has(candidate.key) &&
                  !cached.viewportPreview && !cached.lod && !cached.committedViewport) {
                const damage = resolveLocalizedDamage()
                if (damage && tileOutsideDamage(cached, damage)) {
                  croppedVisibleTiles = true
                  return candidate
                }
              }
            }
          }
          return full
        })
        if (bands || adaptivePan) croppedVisibleTiles = true
        const rim = planned.rim.map(rekey)
        const clippedSource = clippedBoard && !cameraMoving && !navigationZoom.active && !zooming &&
          !props.interaction?.active && renderScale === detailLevel && phaseExact
          ? clippedBoardSource(clippedBoard, clippedCamera) : undefined
        const boardRim = clippedSource ? clippedBoardPrefetch(clippedSource, clippedCamera,
          [...planned.viewport, ...planned.rim], Math.max(0, budgetTileLimit(budget, false) - plan.length)).map(rekey) : []
        const prefetch = adaptivePan ? { rim: [], cacheLimitSkipped: 0 }
          : props.progressiveBlurRepair || props.interaction?.selection.length || zooming || nativeVisibleTiles && cameraMoving
          ? {rim:boardRim,cacheLimitSkipped:0}
          : cameraMoving ? { rim: cameraDependent ? [] : panPrefetch(rim, previousView, view, viewport), cacheLimitSkipped: 0, protect: true }
          : { rim, cacheLimitSkipped: planned.cacheLimitSkipped }
        // Keep the original exact partition through the first commit and the request.
        const restoredViewport = !navigationZoom.active && !props.interaction?.active && !adaptivePan && !bands &&
          !matchedPreflight && !retainedEditViewport && !props.zoomFocusCapture && !props.progressiveBlurWarm
          ? matchingCommittedViewport() : undefined
        desired.current = (restoredViewport ?? plan).map(t => t.key)
        if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' && !adaptivePan && !bands && plan.length > 0 && plan.length <= 64) {
          lastExactPlanTiles.current = { pageId, camera: { ...renderCamera }, width, height, dpr, tiles: plan }
        }
        failedTiles.current.clear()
        activePlan.current = {
          ...(adaptivePan && { adaptivePan: true }),
          key: frameKey, revision: contract.revision, document: doc, view: { ...view }, dpr, width, height,
          rasterScale: renderScale, samplingDensity: rasterPlan.density, samplingMode: rasterPlan.mode,
          pageId, epoch: props.presentationEpoch || 0, grid: props.grid, checkerboard: props.checkerboard,
          pixelPreview: props.pixelPreview, rasterProfile: props.rasterProfile,
          managed: hdrCompositing && !!doc.colorManagement, displayCapability, computeBackend: backend,
          ids: new Set(desired.current),
          residents: new Map(),
        }
        commitRef.current()
        // Acknowledge damage before selecting misses, including cancelled edits.
        const focus = renderScale >= 32 ? props.zoomFocusCapture : undefined
        const captureFocus = focus && focusCaptureAttempt.current !== frameKey ? focus : undefined
        const warm = !props.progressiveBlurDragActive && !cameraMoving && !navigationZoom.active &&
          displayed?.document === doc && displayed.rasterScale === renderScale && props.progressiveBlurWarm
        const warmKey = warm ? JSON.stringify([pageId,props.presentationEpoch,renderCamera,width,height,warm]) : undefined
        if (!props.progressiveBlurWarm) progressiveWarmAttempt.current = undefined
        const warmCapture = warm && progressiveWarmAttempt.current !== warmKey ? warm : undefined
        const preflightCommit = matchedPreflight?.kind === 'commit' && !captureFocus && !warmCapture ? matchedPreflight : null
        const canWholeViewportRefine = canWholeViewportRefineBase && !adaptivePan && !bands && !captureFocus && !warmCapture &&
          (!matchedPreflight || batchEdit && !!preflightCommit) && plan.length >= 4
        const canSyncRigidRepair = import.meta.env.VITE_DESIGN_RIGID_SIBLING_SELECTION === '1' &&
          canWholeViewportRefine && rigidBatchEdit && !preflightCommit
        // The final pose can already be synchronized, with only its old
        // viewport acknowledged. Give repair the same priority as a commit.
        const repairSyncedSelection = canSyncRigidRepair && retainedEditViewport &&
          syncedDoc.current === doc && lastSubmittedSyncDoc.current === doc && !matchingCommittedViewport() &&
          plan.some(tile => {
            const resident = tileRef.current.get(tile.key)
            return resident?.document !== doc || resident.revision !== contract.revision || !ready.current.has(tile.key)
          })
        // The remaining gesture tile batch competes with the exact release
        // capture. Stop its preparation at this density, keeping any residents.
        if (repairSyncedSelection) c.cancelTileFill(renderScale)
        let wholeViewportAttempted = false
        if (syncedDoc.current !== doc || lastSubmittedSyncDoc.current !== doc || captureFocus || warmCapture ||
            preflightCommit || repairSyncedSelection) {
          if (captureFocus) focusCaptureAttempt.current = frameKey
          if (warmCapture) progressiveWarmAttempt.current = warmKey
          const committedKeys = new Set<string>()
          let syncDamageState: NonNullable<typeof pendingLocalizedDamage.current> | null = preflightCommit?.syncDamageState ?? null
          const bufferedSyncTiles: TileResult[] = []
          const batchSyncTiles = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0'
          const restoredCommitted = restoredDocumentTiles.current === doc ? matchingCommittedViewport() : undefined
          const allPlanRestored = !!restoredCommitted || (plan.length > 0 && plan.every(tile => {
            const resident = tileRef.current.get(tile.key)
            return resident?.document === doc && resident.revision === contract.revision && ready.current.has(tile.key)
          }))
          const inlineRepairTiles = !allPlanRestored && batchSyncTiles && residentDisplay && backend === 'webgpu' &&
            rasterProfile === 'analytic' && !props.grid && !props.checkerboard && !props.pixelPreview &&
            !hdrCompositing && !props.animation && renderScale <= 64 && !bands && plan.length > 0 && plan.length <= 64
            ? plan : undefined
          const filteredCommit = canReuseCommittedViewport && !bands && !captureFocus && !warmCapture &&
            needsEffectViewport(filteredContent, sketchBackdropContent, historyLeaf, true)
          const syncWholeViewport = !allPlanRestored && (filteredCommit || canWholeViewportRefine && !canLocalizedReuse) && !preflightCommit && !repairSyncedSelection
          // Without a native repair proof, keep the ordinary miss test.
          const syncRigidRepair = canSyncRigidRepair && !syncWholeViewport
          if (syncWholeViewport) wholeViewportAttempted = true
          let synchronized: import('./client').KernelResult
          try {
            synchronized = preflightCommit
              ? await preflightCommit.job
              : await mailbox.run(current, () => {
                  const wasDirectSyncTransition = !!prevSyncedDoc && lastSubmittedSyncDoc.current === prevSyncedDoc
                  const deferLocalDamage = lazyLocalizedDamage && wasDirectSyncTransition && cachedLocalizedDamage === undefined
                  const localState = canLocalizedReuse && prevSyncedDoc
                    ? {
                        client: c,
                        from: prevSyncedDoc,
                        to: doc,
                        pageId,
                        scope: pageScope,
                        damage: deferLocalDamage ? null : resolveLocalizedDamage(),
                        lazyDamage: deferLocalDamage,
                        directTransition: wasDirectSyncTransition,
                        fullInvalidated: false,
                        workerBoundedDamage: false,
                        workerHadDamageBounds: false,
                        camera: {...renderCamera},
                        phase: {...renderPhase},
                      }
                    : null
                  syncDamageState = localState
                  pendingLocalizedDamage.current = localState
                  lastSubmittedSyncDoc.current = doc
                  const clearPending = () => {
                    if (pendingLocalizedDamage.current === localState) pendingLocalizedDamage.current = null
                  }
                  const job = c.render(doc, { pageId, width: Math.ceil(width * dpr), height: Math.ceil(height * dpr),
                    view: renderCamera, transparent: false, grid: props.grid, checkerboard: props.checkerboard,
                    pixelPreview: props.pixelPreview || undefined, rasterProfile, tileViewport: [],
                    ...(inlineRepairTiles && !syncWholeViewport ? { canonicalRepairTiles: inlineRepairTiles } : {}),
                    ...(syncWholeViewport ? { wholeViewportCommit: true, wholeViewportOrigin: { x: physicalCamera.x, y: physicalCamera.y } } : {}),
                    ...(syncRigidRepair ? { selectionViewportCommit: true,
                      wholeViewportOrigin: { x: physicalCamera.x, y: physicalCamera.y } } : {}),
                    renderIntent: 'canvas',
                    ...(captureFocus && { zoomFocusCapture: captureFocus }),
                    ...(props.progressiveBlurRepair && { progressiveBlurRepair: true }),
                    ...(warmCapture && { progressiveBlurWarm: warmCapture }),
                    ...(props.presentationEpoch === undefined ? {} : {
                      tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
                    }),
                  }, false, backend, false, false, undefined, tile => {
                    if (batchSyncTiles) {
                      bufferedSyncTiles.push(tile)
                    } else {
                      receive(tile)
                      if (tile.committedViewport) committedKeys.add(tile.key)
                    }
                  })
                  job.then(clearPending, clearPending)
                  return job
                })
          } catch (error) {
            preflightCommit?.dispose()
            if (syncDamageState?.silentEvicted) setTiles(new Map(tileRef.current))
            for (const tile of bufferedSyncTiles.splice(0)) {
              tile.bitmap?.close()
              if (tile.gpuTile) c.releasePresented([tile.gpuTile])
            }
            throw error
          }
          const resolvedSyncDamage = syncDamageState as NonNullable<typeof pendingLocalizedDamage.current> | null
          if (!current()) {
            preflightCommit?.dispose()
            if (resolvedSyncDamage?.silentEvicted) setTiles(new Map(tileRef.current))
            for (const tile of bufferedSyncTiles.splice(0)) {
              tile.bitmap?.close()
              if (tile.gpuTile) c.releasePresented([tile.gpuTile])
            }
            return
          }
          const incomingSyncTiles = preflightCommit ? preflightCommit.bufferedTiles.splice(0) : bufferedSyncTiles.splice(0)
          syncedDoc.current = doc
          lastSubmittedSyncDoc.current = doc
          if (restoredDocumentTiles.current === doc) restoredDocumentTiles.current = null
          if (synchronized.retainedCommit) {
            for (const tile of incomingSyncTiles) {
              receive(tile, true)
              if (tile.committedViewport) committedKeys.add(tile.key)
            }
            const committed = [...committedKeys].map(key => tileRef.current.get(key)).filter((tile): tile is PaintedTile =>
              !!tile && tile.document === doc && tile.revision === contract.revision && tile.zoom >= detailLevel * .999)
            if (committed.length === committedKeys.size && committed.length && tilesCoverBounds(committed, viewport) && activePlan.current?.key === frameKey) {
              desired.current = committed.map(tile => tile.key); activePlan.current.ids = new Set(desired.current); protectedKeys.current = new Set(desired.current)
              if (incomingSyncTiles.length) publishTileDeliveries()
              setStats(s => ({ ...s, ms: synchronized.milliseconds, compileMs: synchronized.compileMs || 0, graphMs: synchronized.graphMs || 0, finishMs: synchronized.finishMs || 0, completeKey: frameKey, complete: true }))
              commitRef.current()
              return
            }
            if (incomingSyncTiles.length) publishTileDeliveries()
          }
          let restamped = false
          if (resolvedSyncDamage) {
            if (resolvedSyncDamage.lazyDamage && !resolvedSyncDamage.damage && !resolvedSyncDamage.fullInvalidated) {
              resolvedSyncDamage.damage = computeLocalizedDocumentDamage(
                resolvedSyncDamage.from, resolvedSyncDamage.to, resolvedSyncDamage.pageId)
              resolvedSyncDamage.lazyDamage = false
            }
            if (resolvedSyncDamage.fullInvalidated || (!resolvedSyncDamage.damage && !resolvedSyncDamage.workerBoundedDamage)) {
              dropTiles((_key, tile) => tile.document !== doc)
            } else {
              if (resolvedSyncDamage.damage) {
                dropTiles((_key, tile) =>
                  tile.document === resolvedSyncDamage.from && (
                    !!tile.viewportPreview || !!tile.lod || !!tile.committedViewport ||
                    !tileOutsideDamage(tile, resolvedSyncDamage.damage!)
                  ))
              } else if (resolvedSyncDamage.workerHadDamageBounds) {
                dropTiles((_key, tile) =>
                  tile.document === resolvedSyncDamage.from &&
                  (!!tile.viewportPreview || !!tile.lod || !!tile.committedViewport))
              }
              const expectedColor = hdrCompositing ? doc.colorManagement : undefined
              for (const tile of tileRef.current.values()) {
                if (tile.document !== resolvedSyncDamage.from || !ready.current.has(tile.key)) continue
                if (tile.viewportPreview || tile.lod || tile.committedViewport) continue
                if (resolvedSyncDamage.damage && !tileOutsideDamage(tile, resolvedSyncDamage.damage)) continue
                if (tile.color !== expectedColor) continue
                if (residentDisplay) {
                  if (!Number.isSafeInteger(tile.gpuTile) || tile.gpuTile! <= 0) continue
                  if (tile.residentDevice &&
                      (previewDevice.current.client !== c || !previewDevice.current.key ||
                        tile.residentDevice.client !== c || tile.residentDevice.key !== previewDevice.current.key)) {
                    continue
                  }
                }
                tile.document = doc
                tile.revision = contract.revision
                tile.viewportCache = undefined
                tile.previewSource = undefined
                restamped = true
              }
            }
          }
          for (const tile of incomingSyncTiles) {
            receive(tile, true)
            if (tile.committedViewport) committedKeys.add(tile.key)
          }
          if (restamped) previewReuseSequence.current++
          const allDesiredReady = desired.current.length > 0 && desired.current.every(key => ready.current.has(key))
          if (incomingSyncTiles.length) publishTileDeliveries()
          else if (restamped || resolvedSyncDamage?.silentEvicted) setTiles(new Map(tileRef.current))
          commitRef.current()
          if (allDesiredReady) {
            setStats(s => (s.completeKey === activePlanKey.current && s.complete
              ? s : { ...s, completeKey: activePlanKey.current, complete: true }))
          } else if (deferIncompleteStats) {
            setStats(s => (s.complete ? { ...s, complete: false } : s))
          }
        }
        const finishingCoverage = coverageFlight.current
        if (finishingCoverage?.contract === contract && finishingCoverage.generation === generation) {
          if (!navigationZoom.active && !finishingCoverage.tile &&
              (!finishingCoverage.coversViewport(view, width, height)
                ? finishingCoverage.cancelForNative()
                : (canWholeViewportRefine || hasContinuityBacking() || !!retainedEditViewport) &&
                  finishingCoverage.cancelForNative(detailLevel))) {
            // An obsolete navigation preview from a prior pan/zoom step must
            // not stall the settled exact commit behind it.
          } else {
            await finishingCoverage.done
            if (!current()) return
          }
        }
        const needsStartupPreviewNow = needsStartupPreview && !canWholeViewportRefine && !hasCurrentIntersectingTile()
        if (needsStartupPreviewNow && !pendingCoverage()) {
          startupPreviewAttempt.current = contract
          const ratio = navigationPreviewDensity(dpr, width, height), scale = view.zoom * ratio
          const w = Math.max(1, Math.ceil(width * ratio)), h = Math.max(1, Math.ceil(height * ratio))
          try {
            const result = await render(doc, { pageId, width: w, height: h,
              view: { x: view.x * ratio, y: view.y * ratio, zoom: scale },
              transparent: false, grid: false, rasterProfile, livePreview: true, renderIntent: 'preview',
            }, false, backend, false)
            if (!sameContent()) {
              result.bitmap?.close(); if (result.gpuTile) c.releasePresented([result.gpuTile]); return
            }
            receive({ key: `startup-preview:${contract.revision}`, x: -view.x * ratio, y: -view.y * ratio,
              width: w, height: h, zoom: scale, gutter: 0, viewportPreview: true,
              previewSource: previewSource(view),
              bytes: result.bytes, bitmap: result.bitmap, gpuTile: result.gpuTile, backend: result.backend,
              description: result.description || '', milliseconds: result.milliseconds, cached: false })
          } catch (error) {
            if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) {
              if (!current()) return
            } else if (/device lost|GPU device|has been lost|设备已丢失|recovery failed/i.test(String(error)) ||
              !isRecoverablePreviewBudget(error) && !retainedPressureError(error) && !isDisplayBudgetError(error) &&
              !/PREVIEW_BUDGET|GPU.*(?:budget|预算)|Invalid GPU viewport|GPU 区域超过安全限制/i.test(String(error))) throw error
            // The worker preserves existing residents on this optional failure.
            // Keep the UI placeholder until the atomic exact frame is ready.
          }
          if (!current()) return
        }
        // A tiny intersecting high-zoom crop cannot cover a newly exposed
        // zoom-out viewport. Admit one bounded continuity capture at any zoom,
        // distinct from low-zoom LOD and final/native sampling policy. No retry
        // ladder progressively degrades it; exact repair follows immediately.
        const coldDesktopExactStartup = directDesktopExactStartup && !reusableFrame && !displayed && !hasCurrentIntersectingTile()
        // On a settled desktop WebGPU frame the exact native tile plan starts
        // immediately below. A preview-density whole-viewport continuity capture
        // would occupy the same serialized worker before those tiles and then be
        // replaced; the first exact tile supplies sharper continuity instead.
        const settledNativeTilesImmediate = residentDisplay && backend === 'webgpu' && progressiveNativeRepair &&
          !hdrCompositing && syncedDoc.current === doc && !navigationZoom.active && !cameraMoving && !zooming &&
          !props.panGestureActive && !props.interaction?.active && !props.animation &&
          !!displayed && !displayed.preview && displayed.document === doc && displayed.revision === contract.revision &&
          displayed.epoch === (props.presentationEpoch || 0) && displayed.pageId === pageId &&
          displayed.width === width && displayed.height === height && displayed.dpr === dpr &&
          renderScale === detailLevel && stableDensity === detailLevel && phaseExact && plan.length > 0 &&
          (previewCameraScaleWithinLimit(displayed.view.zoom, requestedView.zoom) || hasContinuityBacking())
        const continuityAllowed = !adaptivePan && !coldDesktopExactStartup && !settledNativeTilesImmediate && !canWholeViewportRefine && !retainedEditViewport && !nativePanRepair && !sharpNavigation && !gestureHeadroom && !nativeNavigation && !nativeVisibleTiles && singleCanvas &&
          !hdrCompositing && !props.grid && !props.checkerboard && !props.pixelPreview && !props.interaction?.active
        const previewDensity = residentDisplay && renderExecutionPolicy.desktopDisplay && backend === 'webgpu'
          ? navigationPreviewDensity(dpr, width, height, false, requestedView.zoom)
          : navigationPreviewDensity(dpr, width, height)
        // Revealing a selection at the opening zoom already has a retained
        // frame and the primed page. Fill the exact tiles once when a whole
        // viewport capture would repeat work at the same sampling density.
        const revealWithNativeTiles = revealAtOpeningZoom && fitHistoryPending && backing && reusableFrame && displayed && !displayed.preview &&
          renderScale === view.zoom * previewDensity && previewDevice.current.client === c && !!previewDevice.current.key &&
          [...backing.keys].every(key => {
            const tile = tileRef.current.get(key)
            return tile?.document === doc && tile.revision === contract.revision && !!tile.gpuTile && ready.current.has(key) &&
              (!tile.residentDevice || tile.residentDevice.client === c && tile.residentDevice.key === previewDevice.current.key)
          })
        if (!needsStartupPreviewNow && continuityAllowed && !reusePageOverview && !revealWithNativeTiles &&
            !hasReadyCoverage() && !hasRepairBacking() && !pendingCoverage() && !plan.every(tile => tileRef.current.has(tile.key) && ready.current.has(tile.key))) {
          const target = { ...requestedView }, ratio = previewDensity
          const w = Math.max(1, Math.ceil(width * ratio)), h = Math.max(1, Math.ceil(height * ratio))
          const stillRequested = () => {
            const next = latestContext.current.requestedView || latestContext.current.view
            return current() && next.x === target.x && next.y === target.y && next.zoom === target.zoom
          }
          try {
            const result = await mailbox.run(stillRequested, () => {
              const controller = new AbortController()
              runningCoverage = navigationCoverageFlight<PaintedTile>(contract, generation, {
                zoom: target.zoom,
                bounds: { x: -target.x / target.zoom, y: -target.y / target.zoom, width: width / target.zoom, height: height / target.zoom },
                cancel: () => controller.abort(),
              })
              coverageFlight.current = runningCoverage
              return c.render(doc, { pageId, width: w, height: h,
              view: { x: target.x * ratio, y: target.y * ratio, zoom: target.zoom * ratio },
              transparent: false, grid: false, rasterProfile, livePreview: true, renderIntent: 'preview',
            }, false, backend, false, false, undefined, undefined, controller.signal)
            })
            if (!sameContent() || coverageGeneration.current !== generation) {
              result.bitmap?.close(); if (result.gpuTile) c.releasePresented([result.gpuTile]); return
            }
            const delivered = receive({ key: `coverage-preview:${contract.revision}:${serial.current + 1}`, x: -target.x * ratio, y: -target.y * ratio,
              width: w, height: h, zoom: target.zoom * ratio, gutter: 0, viewportPreview: true,
              previewSource: previewSource(target),
              bytes: result.bytes, bitmap: result.bitmap, gpuTile: result.gpuTile, backend: result.backend,
              description: result.description || '', milliseconds: result.milliseconds, cached: false })
            if (runningCoverage && delivered) runningCoverage.tile = delivered
            runningCoverage?.finish()
          } catch (error) {
            runningCoverage?.finish()
            if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) {
              if (!current()) return
            } else if (/device lost|GPU device|has been lost|设备已丢失|recovery failed/i.test(String(error)) ||
                !isRecoverablePreviewBudget(error) && !retainedPressureError(error) && !isDisplayBudgetError(error) &&
                !/PREVIEW_BUDGET|GPU.*(?:budget|预算)/i.test(String(error))) throw error
          }
        }
        // A bounded page overview covers large zoom-outs and previously unseen
        // portions of a board. It owns real world pixels, not a viewport crop.
        // Preserve it through cache pressure until its content is invalidated.
        const currentCoverage = () => reusePageOverview || hasReadyCoverage() || pendingCoverage() || hasRepairBacking()
        // A committed drag keeps its kernel-rendered interaction layer above
        // the previous complete page until exact tiles take over. That is
        // already a covering preview; don't queue an overview and another LOD
        // ahead of the missing detail. Other edits need normal coverage.
        const movement = props.interaction
        const gestureCoverage = !!movement && movement.document === doc && !!movement.control.current?.isActive() &&
          movement.control.current.covers(doc,movement.selection,view) && !!displayed &&
          displayed.document.id===doc.id && displayed.pageId===pageId && displayed.epoch===(props.presentationEpoch||0) &&
          tilesCoverBounds([...displayed.residents.values()],viewport)
        const hasCoverage = currentCoverage() || gestureCoverage
        const warmOverview = () => {
          if (baseOverview && baseOverview.tiles.some(tile=>!ready.current.has(tile.key))) {
            cancelOverviewHold.current = scheduleRasterMaintenance([baseOverview],coldOverview ?? (()=>fillOverview()),
              () => current() && plan.every(tile => ready.current.has(tile.key)),
              () => { if (import.meta.env.DEV) console.debug('[overview] optional maintenance dropped') })
          }
        }
        // Visible pixels always start before whole-page maintenance. Retained
        // residents and progressive exact deliveries remain on screen while
        // cold areas fill; never clear them to wait for an overview.
        if (!current()) return
        // A retained frame already covering the new viewport is the preview.
        // Do not rasterize another coarse frame before starting missing detail.
        const retainedCoverage = reusableFrame && displayed &&
          tilesCoverBounds([...displayed.residents.values()], viewport, displayed.rasterScale)
        // A previous document's retained image cannot start coarse work ahead
        // of the new document's first native-density frame.
        const canFillCoarse = !adaptivePan && !canWholeViewportRefine && (!directDesktopExactStartup || (reusableFrame && displayed && !displayed.preview))
        if (canFillCoarse && displayed && allowsReducedSampling(view.zoom) && lodActive && !retainedCoverage && !hasCoverage && !currentCoverage()) {
          try {
            // Coarse bucket layer first: a world-aligned grid (phase 0) whose
            // camera view is rescaled into the bucket's pixel space, so the
            // per-tile compile stays self-consistent at the coarse zoom.
            const coarse = planTilesAligned(viewport, lodScale, budgetTileLimit(
              budget, hdrCompositing && !!doc.colorManagement), { x: 0, y: 0 })
              .map(tile => ({ ...tile, key: tileComputationKey(tile, coarseCamera, cameraDependent) }))
            const coarseResident = coarse.filter(
              (t) => tileRef.current.has(t.key) && ready.current.has(t.key),
            )
            // The transient coarse layer shares the exact layer's viewport-distance
            // order (on-screen first, nearest first); it stays one request.
            const coarseRank = prioritizeTileFill(
              coarse.filter((t) => !tileRef.current.has(t.key) || !ready.current.has(t.key)),
              viewport,
            )
            const coarseMissing = coarseRank.onScreen
            if (coarseResident.length)
              setStats((s) => ({ ...s, coarseHits: s.coarseHits + coarseResident.length }))
            if (coarseMissing.length && current())
              await render(
                doc,
                {
                  pageId,
                  width: Math.ceil(width * dpr),
                  height: Math.ceil(height * dpr),
                  view: coarseCamera,
                  transparent: false,
                  grid: props.grid, checkerboard: props.checkerboard,
                  pixelPreview: props.pixelPreview || undefined,
                  rasterProfile,
                  // The worker streams and checks cancellation after each
                  // tile. One batch shares preparation across the whole view.
                  tileViewport: coarseMissing,
                  tilePrepareViewport: tilePrepareViewport(coarseMissing, coarseCamera),
                  renderIntent: 'preview',
                  ...(props.presentationEpoch === undefined ? {} : {
                    tileOwner: { documentId: doc.id, sessionEpoch: props.presentationEpoch },
                  }),
                },
                false,
                backend,
                false,
                false,
                undefined,
                receive,
              )
          } catch {
            // The coarse layer is transient acceleration; only the exact
            // plan may fail the canvas.
          }
        }
        if (!current()) return
        const bootstrap = !canWholeViewportRefine && !coldOverview && !restoredCoversViewport && !primedFit && !sharpNavigation && !nativeVisibleTiles && !displayed && residentDisplay && !cameraDependent &&
          baseOverview && !pageFitsView && !props.interaction?.active && coverageBootstrap.current !== contract.revision ? async () => {
            try {
              await fillOverview()
              if (baseOverview.tiles.every(tile=>ready.current.has(tile.key))) coverageBootstrap.current = contract.revision
            } catch (error) {
              if (import.meta.env.DEV) console.debug('[coverage] startup overview unavailable', String(error))
            }
          } : undefined
// With page continuity already displayed, refine the content before
        // the empty pasteboard. This changes order only; every tile remains.
        await request(plan, adaptivePan?.exposed ?? fullPlan, prefetch, bootstrap,
          reusePageOverview && pageFitsView ? extent : undefined, !!bands, !prefetch.protect && !boardRim.length,
          canWholeViewportRefine && !wholeViewportAttempted)
        // A selected object is about to move (or is warming its live scene).
        // A monolithic overview tile cannot be preempted inside WASM, so do
        // not put it behind selection warm-up and ahead of the first pose.
        if (!adaptivePan && !canWholeViewportRefine && !primedFit && !sharpNavigation && !nativeVisibleTiles && !pageFitsView && !cameraMoving && !props.progressiveBlurRepair &&
            !props.interaction?.selection.length && current()) warmOverview()
        if (current()) {
          const nextComplete = desired.current.every((key) => ready.current.has(key))
          setStats((s) =>
            s.completeKey === activePlanKey.current && s.complete === nextComplete
              ? s
              : { ...s, completeKey: activePlanKey.current, complete: nextComplete },
          )
        }
      } catch (error) {
        if (navigationCapture) nativeNavigationHandoff.finish(navigationCapture, false)
        if (croppedVisibleTiles && current() &&
            (isRecoverablePreviewBudget(error) || retainedPressureError(error) || isDisplayBudgetError(error))) {
          // A narrow crop can miss the normal filter's surface admission.
          // Retry this camera with its original full cells at the same density.
          rejectedEdgeCrop.current = frameKey
          setDisplayRetry(value => value + 1)
          return
        }
        const headroomFailure = renderFailureFields(error)
        const speculativeLimit = headroomFailure.failureCategory === 2 &&
          [40, 41, 42].includes(headroomFailure.failureCode)
        if ((sharpNavigation || nativeVisibleTiles) && renderScale > detailLevel && sharpHeadroomBlocked !== contract &&
            current() && headroomFailure.failureCategory !== 1 && headroomFailure.failureCategory !== 4 &&
            !/device lost|GPU device|has been lost|设备已丢失|PREVIEW_CANCELLED/i.test(String(error)) &&
            (isDisplayBudgetError(error) || isRecoverablePreviewBudget(error) ||
              headroomFailure.failureCategory === 3 || speculativeLimit)) {
          // Speculation may exceed a filter's halo/working-set budget. Retry at
          // the current physical density, never at a low-resolution preview.
          setSharpHeadroomBlocked(contract)
          return
        }
        // An aborted A can reject after a newer A reused the same sample/size
        // key. Cleanup belongs to this admission object, even after finally
        // has settled its presentation intent.
        if (navigationAdmission && previewAdmission.current === navigationAdmission) {
          if (navigationIntent) navigationBudgetLatch.reject(contract, navigationIntent, displayRetry, error)
          previewAdmission.current.key = undefined
        }
        // A bounded navigation preview is optional. Preserve current resident
        // pixels under pressure; only final exact refinement is authoritative.
        if (navigationZoom.active && !/device lost|GPU device|has been lost|设备已丢失|recovery failed/i.test(String(error)) &&
          (isRecoverablePreviewBudget(error) || retainedPressureError(error) || isDisplayBudgetError(error) ||
            /PREVIEW_BUDGET|GPU.*(?:budget|预算)|Invalid GPU viewport|GPU 区域超过安全限制/i.test(String(error)))) {
          // A whole-viewport halo can exceed admission while one regional
          // native tile still fits. Keep the same quality and byte budgets;
          // let the existing one-turn scheduler resolve the latest visible
          // miss instead of leaving continuity failure to starve detail.
          void navigationRefinement.request()
          return
        }
        // Cached pages are expendable under device pressure, before retiring
        // current-page coverage or retrying an exact visible request.
        const tileBudgetError = isDisplayBudgetError(error) || isTileAdmissionBudgetError(error)
        const retiredPages = current() && tileBudgetError && (pageResidency.size > 0 || documentResidency.size > 0 || !!editHistoryFrame.current)
        if (retiredPages) {
          editHistoryFrame.current = null
          documentResidency.clear()
          pageResidency.clear()
          setTiles(new Map(tileRef.current))
        }
        // Reclaim only history; the last displayed frame and incoming visible
        // tiles stay pinned. Retry once after React has presented/released the
        // retired handles, without increasing the device budget.
        const used = compositeCacheUse()
        if (current() && tileBudgetError && runAttempts++ < 1 &&
          (retiredPages || dropTiles((key, tile) => !protectedKeys.current.has(key) && !(compositeCacheFrame.current?.displayed ?? displayed)?.ids.has(key) &&
            !coverageRetention.current.has(key) && !used.has(tile) && !tile.overview))) {
          requestAnimationFrame(() => { if (current()) void run() })
          return
        }
        failed(error)
        // A transient worker/GPU failure must not pin the canvas on the
        // previous document's pixels until the next camera move; retry the
        // same plan a bounded number of times before leaving the error up.
        if (current() && /device lost|GPU device|设备已丢失|上下文已丢失|worker.*(?:failed|error)|渲染线程(?:失败|未就绪|消息解码失败)/i.test(String(error)) && runAttempts++ < 2)
          setTimeout(() => { if (current()) void run() }, 500)
      } finally {
        runningCoverage?.finish()
      }
    }
    // Figma mP defers density changes by two observed frames. Translation
    // does not reset that countdown and exposed tiles start immediately.
    void run()
    return () => { releaseSchedule() }
  }, [
    doc,
    pageId,
    backend,
    contract,
    width,
    height,
    view.x,
    view.y,
    view.zoom,
    props.grid,
    props.checkerboard,
    props.pixelPreview,
    props.rasterProfile,
    props.maxPixelRatio,
    props.paused,
    props.visible,
    props.interaction?.active,
    props.panGestureActive,
    residentEditHistory,
    retainedEditing,
    props.interaction?.selection.join(','),
    clippedBoard,
    motionPreview,
    nativeNavigation,
    nativeVisibleTiles,
    progressiveNativeRepair,
    settledMaximum,
    sharpNavigation,
    zooming,
    cameraMoving,
    displayRetry,
    residencyBudget,
    dpr,
    stableDensity,
    // Zoom may settle while panning stays active and density admission has
    // already caught up. The final exact-scale plan still needs scheduling,
    // including bitmap/WebGL paths whose motionPreview flag never changes.
    renderScale,
    renderPhase.x,
    renderPhase.y,
    nativeReturnReady,
    navigationZoom.active,
    navigationZoom.panAfterZoomOut,
    navigationZoom.sample?.sequence,
    navigationZoom.suspended,
    mailbox,
    navigationIntentOwner,
    navigationRefinement,
    translationRefinement,
    nativeNavigationHandoff,
    props.overview?.x,
    props.overview?.y,
    props.overview?.width,
    props.overview?.height,
    props.zoomFocusCapture,
    props.progressiveBlurRepair,
    props.progressiveBlurWarm,
  ])
  useEffect(() => {
    if (!residentDisplay || !complete || !displayed || hdrCompositing || navigationZoom.suspended ||
        cameraMoving || props.panGestureActive || props.interaction?.active || props.interactionPreview ||
        props.animation || props.paused || props.visible === false) return
    const token = navigation.current
    const timer = setTimeout(() => {
      const current = latestContext.current
      if (navigation.current !== token || heldDisplay.current !== displayed || current.document !== doc ||
          current.panGestureActive || current.interaction?.active || current.interactionPreview ||
          current.animation || current.paused || current.visible === false) return
      // Leave room for a replacement frame and for the cached wide view.
      // Standby history can use the rest of the steady budget during input.
      trimTileHistory(Math.floor(displayBudget / 2), doc, new Set([...displayed.ids, ...protectedKeys.current, ...overviewKeys.current]))
    }, 1000)
    return () => clearTimeout(timer)
  }, [residentDisplay, complete, displayed, hdrCompositing, navigationZoom.suspended, cameraMoving,
    props.panGestureActive, props.interaction?.active, props.interactionPreview, props.animation, props.paused, props.visible,
    tiles, displayBudget, doc, trimTileHistory])
  // Cached canvases stay mounted offscreen, so a revisit does not repaint pixels.
  const activeResidents = [...new Set([...tiles.values(), ...(displayed?.residents.values() || [])])]
  const inactiveResidents = pageOwner.current.document === doc && pageOwner.current.scope === pageScope
    ? pageResidency.values() : []
  const inactiveSet = new Set(inactiveResidents)
  const visible = [...new Set([...activeResidents, ...inactiveResidents])]
  useLayoutEffect(() => {
    const history = editHistoryFrame.current?.frame
    const trimmedDoc = documentResidency.trim(memoryPolicy.inactiveBytes, parked =>
      estimatedTileResidencyBytes([...inactiveResidents, ...parked]) > memoryPolicy.inactiveBytes ||
      estimatedTileResidencyBytes([...activeResidents, ...inactiveResidents, ...parked]) > residencyBudget)
    if (history && (estimatedTileResidencyBytes([...inactiveResidents, ...documentResidency.values(), ...history.residents.values()]) > pageResidency.limit ||
        estimatedTileResidencyBytes([...activeResidents, ...inactiveResidents, ...documentResidency.values(), ...history.residents.values()]) > residencyBudget))
      editHistoryFrame.current = null
    if (pageResidency.trim(pageResidency.limit, inactive =>
      estimatedTileResidencyBytes([...activeResidents, ...inactive, ...documentResidency.values()]) > residencyBudget) || trimmedDoc)
      setTiles(new Map(tileRef.current))
  })
  useLayoutEffect(() => {
    // Child layout effects have already queued their new display frame. Keep
    // both rendered residents and deliveries newer than this React render.
    const retired = presentationOwnership.current.retireExcept(
      [...visible, ...documentResidency.values(), ...tileRef.current.values(), ...(editHistoryFrame.current?.frame.residents.values() || [])].map(tile => tile.gpuTile),
    )
    if (retired.length) client.current?.releasePresented(retired)
  })
  const plan = activePlan.current
  const currentPlan = !!plan && plan.key === frameKey && plan.document === doc &&
    plan.pageId === pageId && plan.epoch === (props.presentationEpoch || 0)
  // Publish the target lattice together, including on camera-only changes.
  const fullPlanReady = currentPlan && !!plan?.ids.size && [...plan.ids].every(key=>ready.current.has(key)) && syncedDoc.current===doc
  // A clipped edit replaces only part of the viewport. Its unaffected pixels
  // still belong to the last exact frame at this camera, even when a cached
  // continuity image also covers the screen.
  const keepEditBase = residentDisplay && (props.interaction?.active || props.interactionPreview) &&
    displayed && !displayed.preview && (reusableFrame || retainedEditViewport) &&
    displayed.view.x === requestedView.x && displayed.view.y === requestedView.y && displayed.view.zoom === requestedView.zoom
  // A viewport preview is an atomic replacement only when it is the first
  // picture or the previous picture is another revision. Same-revision
  // residents and partial sharp regions stay in this composite. An exact
  // sample must not become the only image and then hand the old frame back
  // on the next wheel tick. Import-ready is not displayed, and geometric
  // coverage is not quality.
  let backingUncovered: boolean | undefined
  const previewCandidate = (tile: PaintedTile, exact: boolean) => {
    if (!tile.viewportPreview) return false
    const capture = tile.previewSource, device = previewDevice.current
    if (!(residentDisplay && !hdrCompositing && !fullPlanReady && !keepEditBase && props.visible !== false && !props.paused && !navigationZoom.suspended)) return false
    if (!(!displayed || !reusableFrame || navigationZoom.active || (!exact && (backingUncovered ??= !navigationHasCoverage(displayed.residents.values(), requestedView, width, height))))) return false
    if (!(tile.backend === 'webgpu' && tileRef.current.get(tile.key) === tile &&
      tile.document === doc && tile.revision === contract.revision && ready.current.has(tile.key) &&
      Number.isSafeInteger(tile.gpuTile) && tile.gpuTile! > 0 && capture?.contract === contract &&
      capture.generation === coverageGeneration.current && capture.client === client.current &&
      device.client === capture.client && (!capture.device || capture.device === device.key) &&
      capture.width === width && capture.height === height && capture.dpr === dpr &&
      capture.precision === previewPrecision && capture.profile === rasterProfile)) return false
    if (exact) return Object.is(capture.view.x, requestedView.x) && Object.is(capture.view.y, requestedView.y) &&
      Object.is(capture.view.zoom, requestedView.zoom) && navigationHasCoverage([tile], requestedView, width, height)
    return tileIntersectsView(tile, requestedView, { width, height })
  }
  const previewReplacement = [...visible].reverse().find(tile => previewCandidate(tile, true))
  const heldPreviews = visible.filter(tile => previewCandidate(tile, false))
  const replacementFrame: DisplayFrame | undefined = previewReplacement ? {
    preview: true, key: `preview-frame:${contract.revision}:${previewReplacement.serial}`,
    revision: contract.revision, document: doc, view: { ...requestedView }, dpr, width, height,
    rasterScale: previewReplacement.zoom, samplingDensity: previewReplacement.zoom / requestedView.zoom,
    samplingMode: 'native', pageId, epoch: props.presentationEpoch || 0,
    grid: false, pixelPreview: props.pixelPreview, rasterProfile: props.rasterProfile,
    managed: false, computeBackend: backend, displayCapability,
    ids: new Set([previewReplacement.key]), residents: new Map([[previewReplacement.key, previewReplacement]]),
  } : undefined
  const canRefine = !displayed || reusableFrame || fullPlanReady
  const startupPreview = !displayed && visible.some(tile => tile.viewportPreview &&
    tile.document === doc && tile.revision === contract.revision && ready.current.has(tile.key))
  const atomicViewportRefineRender = import.meta.env.VITE_DESIGN_ATOMIC_VIEWPORT_REFINE !== '0'
  const atomicZoomJump = !navigationZoom.active && import.meta.env.VITE_DESIGN_PROGRESSIVE_NATIVE_REPAIR !== '1' &&
    !!displayed && !previewCameraScaleWithinLimit(displayed.view.zoom, requestedView.zoom)
  const partialDetail=progressiveNativeRepair&&!atomicZoomJump&&(!atomicViewportRefineRender||navigationZoom.active)&&residentDisplay&&reusableFrame&&currentPlan&&
    !hdrCompositing&&!cameraDependent&&!props.grid&&!props.checkerboard&&!props.pixelPreview&&!props.interaction?.active&&syncedDoc.current===doc
  const partialFrame = (tile: PaintedTile, nativeDensity: boolean) => acceptFrameClarity({
    sampleRevision: tile.document === doc ? tile.revision : undefined,
    demandRevision: contract.revision,
    sampleCamera: requestedView,
    demandCamera: requestedView,
    nativeDensity,
    nativePhase: tileHasNativePhase(tile, requestedView, dpr),
    coverage: 'partial',
    generation: 1,
    acceptedGeneration: 1,
  }).partialSharp
  const clippedTranslationItems = fullPlanReady && clippedBoard &&
      clippedBoardSource(clippedBoard, {view: requestedView, width, height, dpr})
    ? visible.filter(tile => {
      if (tileRef.current.get(tile.key) !== tile || tile.document !== doc || tile.revision !== contract.revision ||
          !ready.current.has(tile.key) || !tile.gpuTile || tile.viewportPreview ||
          !tileOnBoardLattice(tile, requestedView, dpr) || tile.residentDevice &&
          (tile.residentDevice.client !== rasterClient || tile.residentDevice.key !== previewDevice.current.key)) return false
      if (plan?.ids.has(tile.key)) return true
      const pad = TILE_SIDE / (2 * dpr)
      return tile.prefetch && tileIntersectsView(tile,
        { ...requestedView, x: requestedView.x + pad, y: requestedView.y + pad },
        { width: width + 2 * pad, height: height + 2 * pad })
    }).map(tile => ({tile,active:true,layer:0}))
    : undefined
  const fineTile = (tile: PaintedTile) => tileRef.current.get(tile.key) === tile &&
    (fullPlanReady||partialDetail&&partialFrame(tile, tile.zoom>=detailLevel)&&
      !!tile.gpuTile&&previewDevice.current.client===rasterClient&&!!previewDevice.current.key&&
      (!tile.residentDevice||tile.residentDevice.client===rasterClient&&tile.residentDevice.key===previewDevice.current.key))&&
    !!plan?.ids.has(tile.key) && ready.current.has(tile.key) &&
    (syncedDoc.current === doc || tile.document === doc)
  // A lower-density preview may also hand off as a whole viewport. A cache
  // hit or a single LOD tile does not authorize a patchwork over the backing.
  const coarse = !fullPlanReady && !keepEditBase && canRefine && lodActive ? visible.filter(tile =>
    !inactiveSet.has(tile) && tileRef.current.get(tile.key) === tile && tile.lod === true &&
    tile.document === doc && tile.revision === contract.revision && tile.zoom === lodScale &&
    ready.current.has(tile.key) && tileIntersectsView(tile,requestedView,{width,height})) : []
  const coarseCohort = coarse.length && navigationHasCoverage(coarse, requestedView, width, height)
    ? new Set(coarse) : undefined
  const previews = !fullPlanReady && !keepEditBase && !coarseCohort && canRefine ? visible.filter(tile =>
    !inactiveSet.has(tile) && (!plan?.ids.has(tile.key) || tile.viewportPreview) && tileRef.current.get(tile.key) === tile &&
    tile.document === doc && tile.revision === contract.revision && ready.current.has(tile.key) &&
    tileIntersectsView(tile, requestedView, { width, height })).reverse() : []
  // A whole capture from the previous camera can still be projected during a
  // reversal. Keep that single image while a wider replacement is uploading.
  const cachedViewport = previews.find(tile => navigationHasCoverage([tile], requestedView, width, height)) ??
    (!displayed ? previews.find(tile => tile.viewportPreview) : undefined)
  const cachedPreviewTile = (tile: PaintedTile) => tile === cachedViewport
  // A full coarse cohort still has to cover before it replaces a retained frame.
  // Until that frame exists, an intersecting coarse tile follows the requested
  // camera instead of dropping its placement. The bucket scale is the cached
  // preview density; dynamic LOD can stay at the exact density while that
  // exact frame is still pending.
  const coarseBucket = lodBucketScale(detailLevel)
  const coarsePreview = !coarseCohort && !displayed && !cachedViewport && !previewReplacement &&
    !fullPlanReady && canRefine && !sharpNavigation && !gestureHeadroom && !nativeVisibleTiles
    ? visible.filter(tile => {
        const bucket = tile.zoom === coarseBucket && coarseBucket < detailLevel
        const scheduled = lodActive && tile.zoom === lodScale
        return (bucket || scheduled) && !inactiveSet.has(tile) && tileRef.current.get(tile.key) === tile &&
          tile.lod === true && tile.document === doc && tile.revision === contract.revision &&
          ready.current.has(tile.key) && tileIntersectsView(tile, requestedView, { width, height })
      }) : []
  const coarsePreviewSet = new Set(coarsePreview)
  const coarseTile = (tile: PaintedTile) => !!coarseCohort?.has(tile) || coarsePreviewSet.has(tile)
  const baseTile = (tile: PaintedTile) => !fullPlanReady && !coarseCohort && !cachedViewport &&
    displayed?.residents.get(tile.key) === tile
  // A covering viewport preview used to clear this flag and take the whole
  // frame. The published residents are still the picture; the preview may
  // only fill what they do not paint.
  const displayedResident = (tile: PaintedTile) => !fullPlanReady && !coarseCohort && !inactiveSet.has(tile) &&
    displayed?.residents.get(tile.key) === tile && !tile.viewportPreview
  // The previous frame is one camera. Zoom-out and a pan during zoom expose
  // world the frame does not own. Ready overview and coarser tiles already in
  // memory paint those pixels in the same present; they are not a new density.
  const continuityPlan = (() => {
    const none = { tiles: [] as PaintedTile[], sharper: [] as PaintedTile[] }
    if (fullPlanReady || !residentDisplay) return none
    const shown = visible.filter(tile => !inactiveSet.has(tile) && (fineTile(tile) || baseTile(tile) || displayedResident(tile) || coarseTile(tile) || cachedPreviewTile(tile)))
    const world = { x: -requestedView.x / requestedView.zoom, y: -requestedView.y / requestedView.zoom,
      width: width / requestedView.zoom, height: height / requestedView.zoom }
    const device = previewDevice.current
    if (device.client !== rasterClient || !device.key) return none
    // A whole-viewport preview has its own admission. A mismatched capture must
    // not sneak back in as underlay; ordinary world tiles are the coverage stack.
    const candidates = visible.filter(tile => !tile.viewportPreview && !inactiveSet.has(tile) && tileRef.current.get(tile.key) === tile &&
      (!atomicViewportRefineRender || navigationZoom.active || !plan?.ids.has(tile.key)) &&
      tile.document === doc && tile.revision === contract.revision && ready.current.has(tile.key) &&
      tile.gpuTile !== undefined && (!tile.residentDevice ||
        tile.residentDevice.client === rasterClient && tile.residentDevice.key === device.key))
    const zoomingOut = !!displayed && requestedView.zoom < displayed.view.zoom
    // During a reversal the last exact camera can still be farther in than
    // the live one. Keep the outward coverage fallback, but let ready sharper
    // residents replace that fallback while the actual input moves inward.
    const zoomingIn = progressiveNativeRepair && navigationZoom.active &&
      navigationZoom.zoomingIn && !cameraDependent && !props.panGestureActive
    // Publish ready screen-density regions during zoom-in, including the first
    // small step over a retained frame. Zoom-out keeps its coverage path.
    const size = { width, height, dpr: progressiveNativeRepair &&
      (navigationZoom.active || !!displayed && requestedView.zoom > displayed.view.zoom) && !cameraDependent ? dpr : undefined }
    const shownContributors = atomicZoomJump ? compositeCacheUse() : undefined
    const sharperCandidates = shownContributors ? candidates.filter(tile => shownContributors.has(tile)) : candidates
    if (tilesCoverBounds(shown, world)) {
      if (zoomingOut && !zoomingIn) return none
      const sharper = selectSharperCoverage(sharperCandidates, requestedView, size, shown)
      return { tiles: sharper, sharper }
    }
    const under = selectCoverageUnderlay(candidates, requestedView, { width, height, dpr }, shown, 24, zoomingOut)
    if (zoomingOut && !zoomingIn) return { tiles: under, sharper: [] as PaintedTile[] }
    const sharper = selectSharperCoverage(sharperCandidates, requestedView, size, [...shown, ...under], 24 - under.length)
    return { tiles: [...under, ...sharper], sharper }
  })()
  const continuityUnderlay = continuityPlan.tiles
  const continuityKeys = new Set(continuityUnderlay.map(tile => tile.key))
  const sharperKeys = new Set(continuityPlan.sharper.map(tile => tile.key))
  const previewTile = previewReplacement ?? heldPreviews[heldPreviews.length - 1]
  const stackShows = (tile: PaintedTile) => !inactiveSet.has(tile) && !heldPreviews.includes(tile) &&
    (fineTile(tile) || displayedResident(tile) || baseTile(tile) || coarseTile(tile) || cachedPreviewTile(tile) || continuityKeys.has(tile.key))
  const sameRevisionShown = previewTile ? visible.filter(tile => stackShows(tile) && !tile.viewportPreview &&
    !previewUnderlayHides(tile, previewTile)) : []
  const shownZoom = sameRevisionShown.reduce((max, tile) => Math.max(max, tile.zoom), 0)
  const previewRole = viewportPreviewRole({
    preview: !!previewTile,
    exact: !!previewReplacement && previewTile === previewReplacement,
    foreignShown: !!previewTile && visible.some(tile => stackShows(tile) && previewUnderlayHides(tile, previewTile)),
    sameRevisionDetail: sameRevisionShown.length,
    sharperThanShown: shownZoom > 0 && !!previewTile && previewTile.zoom > shownZoom &&
      !previewCameraScaleWithinLimit(shownZoom, previewTile.zoom),
  })
  const keepShownPreview = previewRole === 'under' || previewRole === 'above'
  // One frame description owns both actual composition and cache-use proof.
  // Intersecting history that contributes no physical fragment stays evictable.
  const panMarginActive = !!props.panGestureActive && singleCanvas && residentDisplay && fullPlanReady &&
    !hdrCompositing && !cameraDependent && !props.interaction?.active && syncedDoc.current === doc &&
    previewDevice.current.client === rasterClient && !!previewDevice.current.key
  const compositeItems = visible.map(tile => {
    // A different revision still starts from a cleared target. Same-revision
    // detail stays above a hole-filling preview, or under a strictly finer one.
    if (previewRole === 'exclusive') return { tile, gutter: tile.gutter ?? 1, active: tile === previewReplacement, layer: 2 }
    if (keepShownPreview && previewTile && previewUnderlayHides(tile, previewTile))
      return { tile, gutter: tile.gutter ?? 1, active: false, layer: 0 }
    const fine = !inactiveSet.has(tile) && fineTile(tile), base = !inactiveSet.has(tile) && baseTile(tile),
      coarse = !inactiveSet.has(tile) && coarseTile(tile), cached = !inactiveSet.has(tile) && cachedPreviewTile(tile),
      continuity = continuityKeys.has(tile.key)
    const panMargin = !fine && panMarginActive && tileRef.current.get(tile.key) === tile &&
      tile.document === doc && tile.revision === contract.revision && ready.current.has(tile.key) &&
      !!tile.gpuTile && !tile.viewportPreview && !tile.lod && tile.zoom === detailLevel &&
      tileHasNativePhase(tile, requestedView, dpr) &&
      (!tile.residentDevice || tile.residentDevice.client === rasterClient && tile.residentDevice.key === previewDevice.current.key) &&
      tileIntersectsView(tile, { ...requestedView, x: requestedView.x + 112, y: requestedView.y + 48 }, { width: width + 224, height: height + 96 })
    const held = keepShownPreview ? heldPreviews.find(item => item === tile) : undefined
    const previewAbove = !!held && shownZoom > 0 && held.zoom > shownZoom && !previewCameraScaleWithinLimit(shownZoom, held.zoom)
    const previewUnder = !!held && !previewAbove
    const residentKept = keepShownPreview && displayedResident(tile)
    let layer = previewUnder ? 0 : progressiveTileLayer({ fine: fine || panMargin, cached: cached || residentKept, coarse, refining: !complete && canRefine, cameraDependent,
      nativeDensity: tile.zoom >= requestedView.zoom * dpr,
      nativePhase:tileHasNativePhase(tile,requestedView,dpr),
      sameContent: tile.document === doc && tile.revision === contract.revision,
      sharperThanPreview: sharperKeys.has(tile.key) || previewAbove })
    if (keepShownPreview && !previewAbove && !previewUnder && layer < 1) layer = 1
    return { tile, gutter: tile.gutter ?? 1, active: fine || panMargin || base || coarse || cached || continuity || previewAbove || previewUnder || residentKept, layer }
  })
  useLayoutEffect(() => {
    // Publish owner, camera, items and budget atomically after child layout
    // queued this exact frame. An interrupted render cannot replace only its
    // owner and make a still-displayed hole-filling source look unused.
    compositeCacheFrame.commit(compositeOwner, !singleCanvas ? null : !residentDisplay
      ? { ...compositeOwner, items: compositeItems } : undefined)
  })
  const lodVisibleCount = visible.filter((tile) => coarseTile(tile) && ready.current.has(tile.key)).length
  const fineVisibleCount = visible.filter((tile) => fineTile(tile) &&
    tileIntersectsView(tile, requestedView, { width, height })).length
  const cachedPreviewCount = visible.filter(cachedPreviewTile).length
  const baseVisibleCount = visible.filter((tile) => displayed?.residents.get(tile.key) === tile).length
  // Camera reprojection is a CSS placement of already-sampled pixels: it does
  // not depend on the frame matching the requested document contract. Without
  // the base-resident term, any edit/resize/dpr change froze the published
  // camera on the old frame until a full exact plan committed — the "zoom has
  // no effect" regression. Stale-document pixels reprojected at the live
  // camera are strictly closer to intent than a frozen viewport.
  const cameraPreview = props.visible !== false && !props.paused && !complete &&
    (reusableFrame || lodVisibleCount > 0 || fineVisibleCount > 0 || cachedPreviewCount > 0 || baseVisibleCount > 0)
  const commitTile = residentDisplay && fullPlanReady && plan.ids.size === 1
    ? tileRef.current.get(plan.ids.values().next().value!) : undefined
  const exactPlanTilesReady = residentDisplay && fullPlanReady && !!plan &&
    !navigationZoom.active && props.visible !== false && !props.paused && !props.interaction?.active &&
    (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' || !keepEditBase) &&
    phaseExact && stableDensity === detailLevel && plan.width === width && plan.height === height && plan.dpr === dpr &&
    plan.view.x === requestedView.x && plan.view.y === requestedView.y && plan.view.zoom === requestedView.zoom &&
    view.x === requestedView.x && view.y === requestedView.y && view.zoom === requestedView.zoom &&
    previewDevice.current.client === rasterClient &&
    [...plan.ids].every(key => {
      const tile = tileRef.current.get(key)
      return !!tile && Number.isSafeInteger(tile.gpuTile) && tile.gpuTile! > 0 &&
        tile.document === doc && tile.revision === contract.revision &&
        (tile.committedViewport || !tile.viewportPreview && !tile.lod) && tile.zoom >= detailLevel * 0.999 &&
        (!tile.residentDevice || (!!previewDevice.current.key && tile.residentDevice.client === rasterClient && tile.residentDevice.key === previewDevice.current.key))
    })
  // The worker can deliver a native viewport for the committed document in
  // one tile, or a complete native tile cohort on cold/revisited pages. Stage
  // that source as exact so the first compositor ACK finishes the plan without
  // queuing a duplicate full-screen composite. commitReady still requires ACK.
  const exactCommitPlan = ((plan && commitTile?.committedViewport && commitTile.gpuTile &&
    commitTile.document === doc && commitTile.revision === contract.revision &&
    Math.abs(commitTile.zoom - requestedView.zoom * dpr) <= 1e-6 * Math.max(1, requestedView.zoom * dpr) && commitTile.gutter === 0 &&
    Math.abs(commitTile.x - -requestedView.x * dpr) <= 1e-4 && Math.abs(commitTile.y - -requestedView.y * dpr) <= 1e-4 &&
    commitTile.width === Math.ceil(width * dpr) && commitTile.height === Math.ceil(height * dpr) &&
    !navigationZoom.active && props.visible !== false && !props.paused && !props.interaction?.active &&
    phaseExact && stableDensity === detailLevel && plan.width === width && plan.height === height && plan.dpr === dpr &&
    plan.view.x === requestedView.x && plan.view.y === requestedView.y && plan.view.zoom === requestedView.zoom) || exactPlanTilesReady)
    ? plan : undefined
  const previewPresentation = !!cameraPreview && !exactCommitPlan
  const visual = exactCommitPlan || (previewRole === 'exclusive' ? replacementFrame : undefined) ||
    (cameraPreview && plan ? (reusableFrame ? displayed : plan) : displayed)
  // Keep child layout anchored to the completed camera. A gesture changes one
  // compositor transform, instead of every resident canvas's layout rectangle.
  const placementView = displayed?.view || view
  const cameraTransform = frameTransform(requestedView, placementView)
  const previewCameraOk = previewCameraScaleWithinLimit(placementView.zoom, requestedView.zoom)
  const presentation = visual ? {
    view: previewPresentation ? requestedView : visual.view,
    document: visual.document, pageId: visual.pageId, epoch: visual.epoch,
    width: visual.width, height: visual.height, pixelRatio: visual.dpr, managed: visual.managed,
    grid: visual.grid, checkerboard: visual.checkerboard, pixelPreview: visual.pixelPreview, rasterProfile: visual.rasterProfile,
    displayCapability: visual.displayCapability, computeBackend: visual.computeBackend, preview: previewPresentation,
  } : null
  const observeBacking = (frame: PresentedFrame | null | undefined) => {
    if (!frame || frame.document.id !== doc.id || frame.computeBackend && frame.computeBackend !== backend ||
        !presentationMatches(frame, { document:frame.document, pageId, epoch:props.presentationEpoch || 0,
          view:frame.view, width, height, pixelRatio:dpr, grid:props.grid, checkerboard:props.checkerboard,
          pixelPreview:props.pixelPreview, rasterProfile, animation:props.animation, displayCapability })) return
    const owner = client.current
    setAcceptedBacking(old => old?.identity === identity && old.client === owner ? old : { identity, client:owner })
  }
  const hasAcceptedBacking = singleCanvas && acceptedBacking?.identity === identity && acceptedBacking.client === rasterClient
  const retainedFrame = !!displayed || hasAcceptedBacking || cachedPreviewCount > 0 || !!previewReplacement
  const retainHistoryTiles = residentEditHistory && (nativeLeafHistory || !!editHistoryFrame.current ||
    (heldDisplay.current?.settleMilliseconds ?? 0) >= NATIVE_HISTORY_MIN_SETTLE_MS)
  useLayoutEffect(() => {
    // Offscreen GPU submission is asynchronous. Only its reply can publish
    // the camera; synchronous CSS/WebGL placement keeps this immediate path.
    if (!residentDisplay && !singleCanvas) props.onPresentation?.(presentation)
  }, [visual, previewPresentation, requestedView, props.onPresentation, residentDisplay, singleCanvas])
  return (
    <>
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          background: doc.pages.find((p) => p.id === pageId)?.background || '#f5f5f5',
          visibility: props.visible === false ? 'hidden' : 'visible',
        }}
      />
      <div
        ref={tilesHost}
        className="kernel-tiles" data-raster-planner="rust" data-checkerboard={String(!!props.checkerboard)}
        aria-hidden="true"
        data-sampling-mode={displayed?.samplingMode ?? rasterPlan.mode}
        data-raster-profile={rasterProfile}
        data-sampling-scale={displayed?.rasterScale ?? renderScale}
        data-sampling-density={displayed?.samplingDensity ?? rasterPlan.density}
        data-native-pixel-ready={String(complete && rasterPlan.mode === 'native')}
        data-raster-phase-exact={String(phaseExact)}
        data-startup-preview={String(startupPreview)}
        data-renderer={stats.actualBackend || 'initializing'}
        data-tile-count={tiles.size}
        data-page-cache-bytes={pageResidency.bytes}
        data-page-cache-pages={pageResidency.size}
        data-page-cache-hits={pageResidency.hits}
        data-page-cache-misses={pageResidency.misses}
        data-page-cache-evictions={pageResidency.evictions}
        data-page-cache-tier={memoryTier}
        data-page-residency-estimated-budget={residencyBudget}
        data-cache-hits={stats.hits}
        data-tiles-rendered={stats.rendered}
        data-viewport-tiles-rendered={stats.viewportRendered}
        data-cache-bytes={stats.cacheBytes}
        data-tile-schedule-frames={scheduleCounters.current?.frames ?? 0}
        data-tile-schedule-onscreen={scheduleCounters.current?.onScreenSubmitted ?? 0}
        data-tile-schedule-offscreen={scheduleCounters.current?.offScreenSubmitted ?? 0}
        data-tile-schedule-deferred={scheduleCounters.current?.deferredTiles ?? 0}
        data-tile-budget-cutoffs={scheduleCounters.current?.cutoffs.offscreenHitBudget ?? 0}
        data-tile-budget-completions={scheduleCounters.current?.cutoffs.completedScreenTiles ?? 0}
        data-tile-budget-cache-cutoffs={scheduleCounters.current?.cutoffs.offscreenHitCacheLimit ?? 0}
        data-tile-cache-skipped-tiles={scheduleCounters.current?.cacheSkippedTiles ?? 0}
        data-tile-prefetch-rings={tilePrefetchRings(currentTileSchedulePolicy())}
        data-resident-bytes={estimatedTileResidencyBytes([...visible, ...documentResidency.values()])}
        data-resident-budget={residencyBudget}
        data-active-resident-budget={displayBudget}
        data-cache-steady-budget={displayBudget}
        data-cache-staging-limit={cacheAdmission.current.reserveBytes}
        data-cache-admission-budget={cacheAdmission.current.admissionBudget}
        data-cache-active-bytes={estimatedTileResidencyBytes(activeResidents)}
        data-cache-active-highwater={cacheAdmission.current.activeHighWater}
        data-cache-total-highwater={cacheAdmission.current.totalHighWater}
        data-refine-ms={stats.ms.toFixed(2)}
        data-raster-trace={import.meta.env.DEV ? JSON.stringify(rasterTrace.current) : undefined}
        data-navigation-ms={navigationTiming.current.completeMs?.toFixed(2)}
        data-first-detail-ms={navigationTiming.current.firstDetailMs?.toFixed(2)}
        data-compile-ms={stats.compileMs.toFixed(2)}
        data-pipeline-wall-ms={stats.pipelineWallMs.toFixed(2)}
        data-preparation-wait-ms={stats.preparationWaitMs.toFixed(2)}
        data-overlapped-preparations={stats.overlappedPreparations}
        data-frame-resource-hits={stats.frameResourceHits}
        data-frame-resource-bytes={stats.frameResourceBytes}
        data-graph-ms={stats.graphMs.toFixed(2)}
        data-finish-ms={stats.finishMs.toFixed(2)}
        data-checkpoint-ms={stats.checkpointMs.toFixed(2)}
        data-detail-ready={String(!props.paused && complete)}
        data-frame-publication={displayed ? displayed.preview ? 'preview' : 'complete' : 'pending'}
        data-retained-commit={String(!!displayed && [...displayed.residents.values()].some(tile => tile.committedViewport))}
        data-retained-page-commit={String(!!displayed && [...displayed.residents.values()].some(tile => tile.committedViewport && tile.description==='retained native page translation'))}
        data-lod-scale={lodActive ? lodScale : 0}
        data-lod-tiles={lodVisibleCount}
        data-lod-cache-bytes={lodSnapshots.bytes}
        data-lod-cache-budget={lodSnapshots.maxBytes}
        data-lod-cache-hits={stats.coarseHits}
        data-preview-active={String(cameraPreview)}
        data-progressive-tiles={fineVisibleCount}
        data-failed-tiles={failedTiles.current.size}
        data-cached-preview-tiles={cachedPreviewCount}
        data-coverage-underlay={continuityUnderlay.length}
        data-overview-tiles={visible.filter(tile => tile.overview && ready.current.has(tile.key)).length}
        data-overview-reuses={overviewReuses.current}
        data-resident-eligible={String(residentDisplay)}
        data-resident-reason={!singleCanvas ? 'single-canvas-unavailable' : !allowsResidentSdr(renderExecutionPolicy, backend) ? 'policy-or-backend' : !navigator.gpu ? 'webgpu-unavailable' : import.meta.env.VITE_DESIGN_RESIDENT_DISPLAY === '0' ? 'disabled' : 'eligible'}
        data-motion-preview={String(motionPreview)}
        data-motion-raster-scale={renderScale}
        data-camera-moving={String(cameraMoving)}
        data-navigation-pending-age-ms={navigationZoom.pendingAgeMs}
        data-navigation-zoom-active={String(navigationZoom.active)}
        data-navigation-schedule-runs={navigationScheduleRuns.current}
        data-navigation-schedule-holds={navigationScheduleHolds.current}
        data-native-navigation={String(nativeNavigation)}
        data-native-visible-tiles={String(nativeVisibleTiles)}
        data-navigation-zoom-sequence={navigationZoom.sample?.sequence || 0}
        data-viewport-preview-tiles={visible.filter(tile=>tile.viewportPreview&&cachedPreviewTile(tile)).length}
        data-native-capture-tiles={visible.filter(tile=>tile.nativeCapture&&ready.current.has(tile.key)).length}
        data-display-mode={singleCanvas ? 'single-gpu-canvas' : 'managed-tiles'}
        data-display-depth={presentationPlan.mode}
        data-display-bits={presentationPlan.bits}
        data-gpu-adapter={stats.adapterDescription || undefined}
        data-display-fallback={doc.colorManagement ? displayFallback : undefined}
        data-revision={displayed?.revision || 0}
        data-camera-x={displayed?.view.x ?? view.x}
        data-camera-y={displayed?.view.y ?? view.y}
        data-camera-zoom={displayed?.view.zoom ?? view.zoom}
        data-requested-camera-x={requestedView.x}
        data-requested-camera-y={requestedView.y}
        data-requested-camera-zoom={requestedView.zoom}
        data-requested-revision={contract.revision}
        data-pixel-ratio={displayed?.dpr || dpr}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          transformOrigin: '0 0',
          transform: singleCanvas || !(previewCameraOk || retainedFrame) ? undefined : `translate(${cameraTransform.x}px,${cameraTransform.y}px) scale(${cameraTransform.scale})`,
          // Upload/acknowledge tiles while hidden. The first visible canvas
          // must have a complete acknowledged viewport, including on a page
          // change. Later camera previews keep the previous complete frame,
          // including a jump past the preview scale limit. Hiding that bitmap
          // before a closer frame covers is the blank pasteboard. Readiness
          // counters cannot hide its backbuffer.
          visibility: props.visible === false || !retainedFrame ? 'hidden' : 'visible',
          pointerEvents: 'none',
        }}
      >
        {singleCanvas ? (() => {
          const CompositeSurface = residentDisplay && rasterClient ? ResidentCompositeSurface : TileCompositeSurface
          return <CompositeSurface key={residentDisplay && rasterClient ? 'resident' : 'bitmap'} client={rasterClient!}
            ariaLabel={english ? 'GPU compositing canvas' : 'GPU 合成画布'}
          navigationInputOwner={props.navigationInputOwner}
          subscribeHistoryChanges={props.subscribeHistoryChanges}
          {...(residentDisplay ? { reuseSequence: previewReuseSequence.current, overviewPresentation,
            progressiveBlurDragActive: props.progressiveBlurDragActive,
            panGestureActive: props.panGestureActive, livePanCamera: props.livePanCamera } : {})}
          items={compositeItems}
          {...(retainHistoryTiles
            ? { parentOwnsResidentTile: (id: number) => presentationOwnership.current.has(id) }
            : {})}
          onCompositeItems={residentDisplay ? items => compositeCacheFrame.stage(compositeOwner, {
            ...compositeOwner,
            // Interaction-owned captures have separate lifetime accounting.
            // Retained page/board moves alias these exact live page sources.
            items: items.flatMap(item => {
              const tile = tileRef.current.get(item.tile.key)
              return tile === item.tile ? [{ ...item, tile,
                placement: item.placement ? { ...item.placement } : undefined,
                clip: item.clip ? { ...item.clip } : undefined }] : []
            }),
          }) : undefined}
          view={requestedView} width={width} height={height} dpr={dpr} retainedZoom={displayed?.view.zoom}
          presentation={presentation}
          overview={props.overview}
          overviewTiles={[...new Set([...overviewKeys.current,...(!fitHistoryPending ? backing?.keys || [] : [])])].flatMap(key=>{
            const tile=tileRef.current.get(key)
            return tile && tile.document===doc && tile.revision===contract.revision && ready.current.has(key) &&
              previewDevice.current.client===rasterClient && !!previewDevice.current.key &&
              (!tile.residentDevice || tile.residentDevice.client===rasterClient && tile.residentDevice.key===previewDevice.current.key) ? [tile] : []
          })}
          allowPanPreview={import.meta.env.VITE_DESIGN_PAN_PRESENT_PREVIEW!=='0'}
          commandCamera={commandCamera}
          preserveZoomBasis={props.interaction?.figmaBoardPreview}
          zoomInputActive={navigationGesture.active} viewportReplay={viewportReplay}
          panBacking={reusableFrame&&displayed&&!displayed.preview?displayed:undefined}
          onTranslatedCoverage={residentDisplay ? (source,offset,sequence,failed,region)=>translationCoverage.current?.({source,offset,sequence,failed,region})===true : undefined}
          onComposited={residentDisplay ? undefined : frame => { observeBacking(frame); props.onPresentation?.(frame) }}
          terminalQuality={complete ? { qualitySequence: terminalQualityState.current.sequence,
            qualityRevision: contract.revision, pageToken: diagnosticPage.current.token } : undefined}
          overlay={props.overlay}
          sourceDocument={doc} presentationEpoch={props.presentationEpoch} contentRevision={contract.revision} translationItems={visible.filter(tile=>syncedDoc.current===doc&&ready.current.has(tile.key)&&
            partialFrame(tile, tile.zoom===detailLevel)&&
            (!fullPlanReady||props.interaction?.active||!plan||plan.ids.has(tile.key)))
            .map(tile=>({tile,active:true,layer:0}))} clippedTranslationItems={clippedTranslationItems}
          allowPageTranslation={!props.grid&&!props.checkerboard&&!props.pixelPreview}
          interaction={navigationZoom.active ? undefined : props.interaction?{...props.interaction,navigating:cameraMoving}:undefined} pageId={pageId} rasterProfile={rasterProfile} backend={backend}
          settledDocument={fullPlanReady ? doc : undefined}
          onPresented={(frame,source,device?: ViewportPreviewDevice)=>{
            observeBacking(source)
            const deviceKey = viewportPreviewDeviceKey(device), c = client.current, ids = new Set(frame.ids)
            if (deviceKey && device?.client === c) {
              const previousDevice = previewDevice.current
              if (previousDevice.client === c && previousDevice.key && previousDevice.key !== deviceKey) {
                editHistoryFrame.current = null
                coverageGeneration.current++
                coverageFlight.current = null
                previewAdmission.current.key = undefined
                navigationIntentOwner.reset(c!)
                setDisplayRetry(value => value + 1)
                const capture = nativeNavigationHandoff.current
                if (capture) nativeNavigationHandoff.finish(capture, false)
                nativeNavigationHandoff.invalidate()
              }
              let changed = false, stale = false
              for (const tile of tileRef.current.values()) {
                if (tile.gpuTile === undefined || !ids.has(tile.gpuTile) || !ready.current.has(tile.key)) {
                  if (tile.residentDevice?.client === c && tile.residentDevice.key !== deviceKey) stale = true
                  continue
                }
                if (tile.residentDevice?.client !== c || tile.residentDevice.key !== deviceKey) {
                  tile.residentDevice = { client: c, key: deviceKey }; changed = true
                }
                if (tile.viewportCache?.identity.client === c && tile.viewportCache.device !== deviceKey) {
                  tile.viewportCache = { ...tile.viewportCache, device: deviceKey }; changed = true
                }
              }
              previewDevice.current = { client: c, key: deviceKey }
              // Retire stale owners only. Unacknowledged incoming tiles have no device yet.
              if (stale) dropTiles((_key, tile) => tile.residentDevice?.client === c && tile.residentDevice.key !== deviceKey)
              if (changed) setTiles(new Map(tileRef.current))
              const capture = nativeNavigationHandoff.current
              if (capture?.state === 'delivered') {
                const tile = tileRef.current.get(viewportPreviewKey(capture.identity))
                if (!tile) nativeNavigationHandoff.finish(capture, false)
                else if (reusableNativeNavigationPreview(tile, capture.identity, ready.current.has(tile.key), deviceKey))
                  nativeNavigationHandoff.wake(capture)
              }
            }
            if (renderDiagnostics.recording) {
              // Acknowledged texture density alone does not certify output quality.
              const densities = [...tileRef.current.values()]
                .filter(tile => tile.gpuTile !== undefined && ids.has(tile.gpuTile))
                .map(tile => tile.zoom)
              recordRenderDiagnostic({ kind: 'present', zoom: frame.view.zoom, dpr: frame.dpr,
                requestedDensity: requestedView.zoom * dpr,
                publishedDensity: densities.length ? Math.min(...densities) : undefined })
            }
            const latestView = latestContext.current.requestedView || latestContext.current.view
            if (previewRole === 'exclusive' && previewReplacement && replacementFrame && source?.document === doc && source.preview &&
                source.pageId === pageId && source.epoch === (props.presentationEpoch || 0) &&
                latestContext.current.document === doc && latestContext.current.pageId === pageId &&
                latestContext.current.backend === backend && latestContext.current.presentationEpoch === props.presentationEpoch &&
                Object.is(latestView.x, requestedView.x) && Object.is(latestView.y, requestedView.y) &&
                Object.is(latestView.zoom, requestedView.zoom) &&
                sequentialContext.current.width === width && sequentialContext.current.height === height && sequentialContext.current.dpr === dpr &&
                !frame.interaction && frame.width === width && frame.height === height && frame.dpr === dpr &&
                Object.is(frame.view.x, requestedView.x) && Object.is(frame.view.y, requestedView.y) &&
                Object.is(frame.view.zoom, requestedView.zoom) && frame.ids.includes(previewReplacement.gpuTile!) &&
                deviceKey && device?.client === client.current &&
                (!previewReplacement.previewSource?.device || previewReplacement.previewSource.device === deviceKey) &&
                previewReplacement.previewSource?.contract === contract &&
                previewReplacement.previewSource.client === client.current &&
                previewReplacement.previewSource.precision === previewPrecision && previewReplacement.previewSource.profile === rasterProfile &&
                previewReplacement.previewSource.generation === coverageGeneration.current &&
                tileRef.current.get(previewReplacement.key) === previewReplacement && ready.current.has(previewReplacement.key)) {
              // ACK owns the publication and retirement boundary. A raced
              // exact completion is never downgraded back to a preview.
              setDisplayed(previous => previous?.document === doc && previous.revision === contract.revision &&
                !previous.preview ? previous : replacementFrame)
            }
            acknowledged.current = { ...frame, ids }; commitRef.current()
            for (const wake of [...presentationWaiters.current]) wake()
            if(source){
              const unverifiedExact = exactCommitPlan === plan && !source.preview &&
                !(plan && !frame.preview && !frame.interaction && frame.width === plan.width && frame.height === plan.height &&
                  frame.dpr === plan.dpr && frame.view.x === plan.view.x && frame.view.y === plan.view.y &&
                  frame.view.zoom === plan.view.zoom && [...plan.ids].every(key => acknowledged.current?.ids.has(tileRef.current.get(key)?.gpuTile || -1)))
              props.onPresentation?.(unverifiedExact ? { ...source, preview: true } : source)
            }
          }}
          onReady={readyHandler} onGone={goneHandler} onError={errorHandler}
          onFailure={message => {
            editHistoryFrame.current = null
            const capture = nativeNavigationHandoff.current
            if (capture) {
              nativeNavigationHandoff.finish(capture, false)
              nativeNavigationHandoff.invalidate()
              if (client.current) navigationIntentOwner.reset(client.current)
            }
            previewDevice.current = { client: client.current }
            const errorCode = renderDiagnosticError(message)
            recordRenderDiagnostic({ kind: 'error', zoom: requestedView.zoom, dpr,
              requestedDensity: requestedView.zoom * dpr, errorCode })
            if (import.meta.env.DEV && import.meta.env.VITE_DESIGN_TRACE_PASSES === 'tile') console.debug('DESIGN_PRESENTATION_FAILURE '+errorCode)
            setFailure(message); props.onRenderFailure?.()
            if (message.startsWith('PREPARATION_RESET:')) setDisplayRetry(v => v + 1); else if (residentDisplay || backend === 'auto' || shouldUseExactCpuFallback(backend, message)) props.onFallback(`PREVIEW_CPU_FALLBACK: ${message}`) }}
        /> })() : visible.map((tile) => {
          const fineVisible = !inactiveSet.has(tile) && fineTile(tile)
          const baseVisible = !inactiveSet.has(tile) && baseTile(tile)
          const lodVisible = !inactiveSet.has(tile) && coarseTile(tile)
          const cachedVisible = !inactiveSet.has(tile) && cachedPreviewTile(tile)
          const sharperVisible = sharperKeys.has(tile.key)
          // Per-tile coarse underlay: map this exact tile's device rect into
          // its covering coarse bitmap (same world, TILE_SIDE grid at the
          // bucket scale, minus the one-pixel gutter).
          let underlay: { canvas: HTMLCanvasElement; sx: number; sy: number; sw: number; sh: number } | undefined
          // The LOD layer already previews this world region while its coarse
          // tiles are visible; a second nearest-neighbor copy under the fine
          // tile doubles the same content with a different resampling kernel
          // (half-pixel ghosting during refinement). Underlays only fill when
          // the coarse layer itself has nothing on screen.
          if (tile.lod !== true && tile.revision === contract.revision && lodActive && !stats.complete && !tile.color && lodVisibleCount === 0) {
            const r = lodScale / renderScale
            const lx = Math.floor((tile.x * r) / TILE_SIDE)
            const ly = Math.floor((tile.y * r) / TILE_SIDE)
            const coarseKey = tileComputationKey({ ...tile,
              key: `${lodScale}:0:0:${lx}:${ly}` }, coarseCamera, cameraDependent)
            const canvas = lodSnapshots.borrow(tile.revision, coarseKey)
            if (canvas) {
              const sx = tile.x * r - (lx * TILE_SIDE - 1)
              const sy = tile.y * r - (ly * TILE_SIDE - 1)
              underlay = { canvas, sx, sy, sw: tile.width * r, sh: tile.height * r }
            }
          }
          return (
            <Tile
              locale={locale}
              key={`${tile.key}/${tile.serial}`}
              tile={tile}
              color={tile.color}
              owner={owner}
              onReady={readyHandler}
              onGone={goneHandler}
              onError={errorHandler}
              onDisplayFailure={rejectDisplay}
              frame={displayed}
              active={props.visible !== false && (fineVisible || baseVisible || lodVisible || cachedVisible || sharperVisible)}
              layer={fineVisible ? 3 : sharperVisible ? 2.5 : cachedVisible ? 2 : lodVisible ? 1 : 0}
              placement={fineVisible || lodVisible || baseVisible || cachedVisible || sharperVisible
                ? tilePlacementAtView(tile, placementView) : undefined}
              underlay={underlay}
              publishLod={tile.lod === true ? publishLod : undefined}
            />
          )
        })}
      </div>
      {!props.paused && !props.statusHidden && (!props.suppressLoadingPlaceholder || failure || retainedStatus) && <div
        className={`kernel-status ${failure ? 'error' : ''}`}
        role="status"
        title={failure ? presentKernelStatus(failure, locale) : `${english ? 'Canvas detail' : '画布高清显示'}${stats.adapterDescription ? ` · ${stats.adapterDescription}` : ''}`}
        style={{
          position: 'absolute',
          right: 14,
          top: 'var(--kernel-status-top, 12px)',
          fontSize: 10,
          color: failure ? '#bd3b54' : 'var(--kernel-status-ink, #777c8e)',
          pointerEvents: 'auto',
          zIndex: 4,
        }}
      >
        {failure ? presentKernelStatus(failure, locale) : retainedStatus ? presentKernelStatus(retainedStatus, locale) : (() => {
          const backend = stats.actualBackend === 'webgl2' ? 'WebGL 2' : 'WebGPU'
          const phase = props.interaction?.active
            ? (english ? 'Preview' : '编辑预览')
            : complete && previewCameraOk
              ? (english ? 'Sharp' : '清晰')
              : (english ? 'Rendering' : '计算中')
          return `${backend} · ${phase}${stats.managed ? (english ? ' · Float' : ' · 浮点') : ''}`
        })()}

      </div>}
    </>
  )
}

/** Memoized: pointer/hover churn in the hosting canvas must not re-render
 * the tile layer, and tile commits must not re-render through changed props. */
export const ProgressiveSurface = memo(ProgressiveSurfaceImpl, (prev, next) =>
  prev.locale === next.locale &&
  prev.document === next.document &&
  prev.pageId === next.pageId &&
  prev.width === next.width &&
  prev.height === next.height &&
  prev.view.x === next.view.x &&
  prev.view.y === next.view.y &&
  prev.view.zoom === next.view.zoom &&
  prev.grid === next.grid &&
  prev.checkerboard === next.checkerboard &&
  prev.pixelPreview === next.pixelPreview &&
  prev.rasterProfile === next.rasterProfile &&
  prev.zoomFocusCapture === next.zoomFocusCapture &&
  prev.progressiveBlurRepair === next.progressiveBlurRepair &&
  prev.progressiveBlurWarm === next.progressiveBlurWarm &&
  prev.progressiveBlurDragActive === next.progressiveBlurDragActive &&
  prev.animation === next.animation &&
  prev.animationSource === next.animationSource &&
  prev.interaction === next.interaction &&
  prev.overlay === next.overlay &&
  prev.presentationEpoch === next.presentationEpoch &&
  prev.paused === next.paused &&
  prev.suppressLoadingPlaceholder === next.suppressLoadingPlaceholder &&
  prev.visible === next.visible &&
  prev.statusHidden === next.statusHidden &&
  prev.backend === next.backend &&
  prev.maxPixelRatio === next.maxPixelRatio &&
  prev.onPresentation === next.onPresentation &&
  prev.onFallback === next.onFallback &&
  prev.onRenderFailure === next.onRenderFailure &&
  prev.navigationInputOwner === next.navigationInputOwner &&
  prev.gpuFallbackOnBusy === next.gpuFallbackOnBusy &&
  prev.commandCamera === next.commandCamera &&
  prev.panGestureActive === next.panGestureActive &&
  prev.livePanCamera === next.livePanCamera &&
  (prev.requestedView || prev.view).x === (next.requestedView || next.view).x &&
  (prev.requestedView || prev.view).y === (next.requestedView || next.view).y &&
  (prev.requestedView || prev.view).zoom === (next.requestedView || next.view).zoom &&
  prev.overviewNodes === next.overviewNodes &&
  (prev.overview?.x ?? 0) === (next.overview?.x ?? 0) &&
  (prev.overview?.y ?? 0) === (next.overview?.y ?? 0) &&
  (prev.overview?.width ?? 0) === (next.overview?.width ?? 0) &&
  (prev.overview?.height ?? 0) === (next.overview?.height ?? 0)
)
