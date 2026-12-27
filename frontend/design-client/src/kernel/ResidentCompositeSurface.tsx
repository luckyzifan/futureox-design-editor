import { queuePanReceipt, type PanDelivery, type PanReceipt } from './native-pan-delivery'
import { canRevealAcceptedBitmap, supersededMotionPreview } from './native-resident-return'
import { motionChromeSupported, nativeZoomSupplies, previewDetailCovers } from './native-motion-projection'
import { packResidentItems } from './gpu/resident-frame-transport'
import { residentTileChanges } from './resident-tile-ownership'
import { useLazyRef } from '../use-lazy-ref'
import { CameraCadence, ZoomInputCadence } from './camera-cadence'
import { currentTileSchedulePolicy } from './tile-schedule-source'
import { desktopClippedViewportReuse } from './clipped-board-drag'
import { createHandoffTrace, gestureCode, type HandoffTrace } from './handoff-trace'
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { PresentedFrame } from './Surface'
import type { SurfaceProps } from './Surface'
import { ResidentPresentation, type ResidentAcknowledgement } from './resident-presentation'
import { subscribeMemoryReclaim } from './memory-reclaim-bus'
import { registerContentPlane } from './content-plane'
import { displaySurfaceSpaceCode } from './display-presentation-plan'
import { rasterCanvasCssSize } from './presentation'
import type { CanvasCamera } from '../canvas-camera'
import type { Bounds, DesignDocument } from '../model'
import { renderExecutionPolicy, type KernelClient, type KernelOptions } from './client'
import type { BackendPreference } from './gpu/types'
import type { CompositeItem } from './gpu/tile-compositor'
import type { ResidentFrame } from './gpu/resident-presenter'
import { residentFrameSignature, sameResidentFrame } from './gpu/resident-frame'
import type { GpuMoveControl, InteractionProps } from './interaction-layers'
import { InteractionRenderer } from './interaction-renderer'
import { PageTranslation } from './page-translation'
import { liveInteractionStack } from './resident-layer-stack'
import { settleResidentImport } from './resident-import-ownership'
import { viewportPreviewDeviceKey, type ViewportPreviewDevice } from './viewport-preview-cache'
import {allowIncompletePanPreview,suppressCameraPreviewForZoom,type PanPreviewBacking} from './pan-preview'
import { previewCameraScaleWithinLimit, zoomOutBeyondPreview } from './tile-preview'
import { tilesCoverBounds } from './tile-cache'
import { allowsReducedSampling } from './render-quality'
import { directWorkerCanvas } from './gpu/worker-offscreen-presenter'
import {CameraReprojection,atomicPresentationContext,coalescedSameZoomPan,consumePresentationBitmap,keepCompleteCameraBacking,nativePanBackingCovers,subscribeCoalescedPan,type PanFollowOwner} from './camera-reprojection'
import { canDeferActiveZoomComposite, canProjectCoalescedZoom, keepReversibleZoomBasis, redundantActiveZoomComposite } from './navigation-backing'

const activeAffineGesture = (interaction?: InteractionProps) =>
  !!interaction?.active && !!interaction.gestureKind && interaction.gestureKind !== 'move'

export type ProjectedPageOverview = {
  client: KernelClient
  document: DesignDocument
  pageId: string
  revision: number
  view: CanvasCamera
  width: number
  height: number
  dpr: number
}

export function ResidentCompositeSurface(props: {
  ariaLabel?: string
  client: KernelClient
  items: CompositeItem[]
  /** Tile deliveries may outlive their visible compositor item. */
  parentOwnsResidentTile?: (id: number) => boolean
  view: CanvasCamera
  width: number
  height: number
  dpr: number
  /** Reusing pixels may still need a fresh submission/input acknowledgement. */
  reuseSequence?: number
  progressiveBlurDragActive?: boolean
  interaction?: InteractionProps
  pageId: string
  rasterProfile: KernelOptions['rasterProfile']
  backend: BackendPreference
  settledDocument?: DesignDocument
  onReady: (key: string, serial: number, managed: boolean) => void
  sourceDocument: DesignDocument
  presentationEpoch?: number
  contentRevision: number
  translationItems: CompositeItem[]
  clippedTranslationItems?: CompositeItem[]
  allowPageTranslation: boolean
  onGone: (key: string, serial: number) => void
  onError?: (key: string, serial: number, message: string) => void
  onFailure: (message: string) => void
  terminalQuality?: ResidentFrame['terminalQuality']
  presentation: PresentedFrame | null
  allowPanPreview?:boolean
/** Zoom of the picture already on screen, when this surface has not accepted one yet. */
  retainedZoom?: number
  panGestureActive?:boolean
  commandCamera?:boolean
  livePanCamera?:SurfaceProps['livePanCamera']
  preserveZoomBasis?: boolean
  viewportReplay?: boolean
  zoomInputActive?: boolean
  overview?: import('../model').Bounds
  overviewTiles?: readonly (import('./tile-cache').RasterTile & {gpuTile?:number})[]
  overviewPresentation?: RefObject<ProjectedPageOverview | undefined>
  panBacking?:PanPreviewBacking
  overlay?: SurfaceProps['overlay']
  onReveal?: (source: PresentedFrame) => void
  onPresented?: (frame: ResidentAcknowledgement, source?: PresentedFrame, device?: ViewportPreviewDevice, projectedOnly?: boolean) => void
  /** Actual queued page/movement composition, retaining the source objects.
   * This is not a GPU completion or a rendered-pixel quality certificate. */
  onCompositeItems?: (items: readonly CompositeItem[]) => void
  onTranslatedCoverage?: (source:DesignDocument,offset:{x:number;y:number},sequence:number,failed:()=>void,region?:Bounds)=>boolean
  subscribeHistoryChanges?: SurfaceProps['subscribeHistoryChanges']
  /** Editor camera publication. Coalesced pan samples project through it
   * without waiting for the next committed render. */
  navigationInputOwner?: object
}) {
  const trace=useRef<HandoffTrace|null>(null)
  if(!trace.current)trace.current=createHandoffTrace()
  const lastOwnerKind=useRef(0)
  const canvas = useRef<HTMLCanvasElement>(null),
    latest = useRef(props)
  latest.current = props
  const host = useRef<HTMLDivElement>(null)
  const interaction = useRef<InteractionRenderer | null>(null),
    published = useLazyRef(() => new Map<number, { key: string; gpuTile: number }>())
  const pageTranslation = useRef<PageTranslation | null>(null),
    usePageTranslation = useRef(false)
  const standbyControl = useRef<GpuMoveControl | null>(null)
  const repaint = useRef(() => {}),
    attached = useRef(false)
  const importing = useLazyRef(() => new Map<number, object>())
  const importSession = useRef<object>({})
  const interactionStarted = useRef(false)
  const interactionOwner = useRef<{ client: KernelClient; documentId: string; epoch?: number } | undefined>(undefined)
  const inputTrace = useRef<{ sequence: number; latency: number }[]>([])
  const inputScope=useLazyRef(() => crypto.randomUUID()),inputOwner=useRef('')
  const cadence = useMemo(() => import.meta.env.VITE_DESIGN_CAMERA_CADENCE !== '0' ? new CameraCadence() : undefined, [])
  const zoomCadence = useMemo(() => import.meta.env.VITE_DESIGN_GPU_ZOOM !== '0' ? new ZoomInputCadence() : undefined, [])
  const lastFrameSignature = useRef('')
  const lastSentFrame = useRef<{ frame: ResidentFrame; reuseSequence?: number } | null>(null)
  const appliedBitmap = useRef<{ actual: ResidentAcknowledgement; sent: NonNullable<typeof lastSentFrame.current>; projected: boolean } | undefined>(undefined)
  const deferredZoomSubmission = useRef(false)
  const deferredPanBacking = useRef(false)
  const lastPublishedProjection = useRef<{ backing: ResidentAcknowledgement; x: number; y: number; zoom: number } | undefined>(undefined)
  const panDelivery = useRef<PanDelivery | undefined>(undefined)
  const presentation = useLazyRef(() => new ResidentPresentation())
  const actualPresentation=useRef<ResidentAcknowledgement|undefined>(undefined)
  const acceptedChrome=useRef<{source:PresentedFrame;actual:ResidentAcknowledgement;client:KernelClient}|undefined>(undefined)
  const cameraProjection=useRef<CameraReprojection|undefined>(undefined)
  const atomicCanvas=useRef(false)
  const acceptedCamera=useRef<{source:PresentedFrame;actual:ResidentAcknowledgement;client:KernelClient;device?:ViewportPreviewDevice}|undefined>(undefined)
  const historyScope = useMemo(() => ({}), [props.client, props.sourceDocument, props.pageId, props.contentRevision,
    props.presentation?.epoch, props.rasterProfile, props.dpr, props.presentation?.displayCapability,
    props.presentation?.managed, props.presentation?.grid, props.presentation?.checkerboard, props.presentation?.pixelPreview,
    props.presentation?.animation])
  const currentHistoryScope = useRef(historyScope)
  currentHistoryScope.current = historyScope
const panOwner = props.navigationInputOwner as PanFollowOwner | undefined
  // A gesture samples the same page repeatedly. Recheck the identity, not
  // just the index, so page moves and replacements cannot reuse a stale fill.
  const gapPageIndex = useRef(0)
  const pageGapColor = (p: typeof props) => {
    const pages = p.sourceDocument.pages
    if (!pages?.length) return undefined
    if (pages[gapPageIndex.current]?.id !== p.pageId)
      gapPageIndex.current = pages.findIndex(page => page.id === p.pageId)
    return pages[gapPageIndex.current]?.background
  }
  const projectLivePan=(live: CanvasCamera)=>{
    const p = latest.current, committed = p.view, backing = acceptedCamera.current, projection = cameraProjection.current
    // The declarative anchor can stay fixed while a native pan is covered.
    // Returning to that anchor must still unproject the last moved pose.
    const sameZoom = coalescedSameZoomPan(live, committed) ||
      (p.panGestureActive && projection?.nativeProjected && !projection.hasNativePose(live) &&
        live.zoom === committed.zoom && live.x === committed.x && live.y === committed.y)
    const visualAllowed = canProjectVisual(p, backing)
    if (!visualAllowed || !projection || !backing) return
    const sameDoc = backing.source.document === p.sourceDocument
    // A wheel or pan publishes the input synchronously, then republishes it
    // when that exact camera commits. Only skip the second camera listener.
    // Layout and real worker receipts still revalidate the backing and SVG.
    if (sameDoc && !p.commandCamera && !panOwner?.isCommandView?.(live) &&
        projection.hasNativePose(live) && canvas.current?.isConnected) return
    projection.history.bind(currentHistoryScope.current)
    // Project directly from a verified native crop above the resident
    // backing's preview limit. Do not wait for a React commit on reversal.
    const detail = !sameZoom && import.meta.env.VITE_DESIGN_SHARED_MOTION === '1' &&
      sameDoc && !!p.zoomInputActive && !p.terminalQuality && !p.commandCamera &&
      !panOwner?.isCommandView?.(live) && !!canvas.current?.parentElement &&
      live.zoom > backing.actual.view.zoom && canProject(p,backing) &&
      previewDetailCovers(canvas.current.parentElement, live, p.width, p.height, p.dpr)
    if (!sameZoom && !detail && (!sameDoc || !canProjectCoalescedZoom(
      backing.actual, live, committed, p.width, p.height,
      live.zoom < backing.actual.view.zoom && !!p.overview &&
        ((import.meta.env.VITE_DESIGN_SHARED_MOTION === '1' && !!canvas.current?.parentElement &&
          !p.commandCamera && !panOwner?.isCommandView?.(live) &&
          nativeZoomSupplies(canvas.current.parentElement,live,p.width,p.height,p.dpr)) ||
         projection.history.canProject(backing.actual, { view: live, width: p.width, height: p.height }, p.overview)),
    ))) return
    // DOM only. A GPU submit still belongs to the committed frame, so the
    // present queue is not filled with samples the browser will coalesce.
    const commandJump = sameDoc && !!panOwner?.isCommandView?.(live) && !p.panGestureActive
    const projected = projection.update(backing.actual, live, p.width, p.height, true, sameDoc ? p.overview : undefined, false, commandJump, pageGapColor(p), p.dpr)
    const nativePanCovers = sameDoc && !p.overlay?.commands.measurements?.length &&
      backing.source.gpuOverlayIdentity === p.overlay?.uiIdentity &&
      nativePanBackingCovers(backing.actual, live, p.width, p.height, p.dpr)
    if (sameDoc && p.panGestureActive && projected.active && projected.changed && !nativePanCovers) {
      lastPublishedProjection.current = { backing: backing.actual, x: projected.view.x, y: projected.view.y, zoom: projected.view.zoom }
      const actual = { ...backing.actual, view: projected.view, width: p.width, height: p.height, dpr: p.dpr, preview: true }
      publishCameraFrame(actual, { ...backing.source, view: projected.view, width: p.width, height: p.height, pixelRatio: p.dpr, preview: true }, backing.device, projection.nativeProjected)
    }
  }
  const projectLivePanRef = useRef(projectLivePan)
  projectLivePanRef.current = projectLivePan
  useEffect(() => subscribeCoalescedPan(panOwner, view => projectLivePanRef.current(view)), [panOwner])
  const cancelPanDelivery = () => {
    if(panDelivery.current)cancelAnimationFrame(panDelivery.current.handle)
    panDelivery.current=undefined
  }
  const publishCameraFrame = (frame: ResidentAcknowledgement,source?: PresentedFrame,device?: ViewportPreviewDevice, projectedOnly=false) => {
    const p=latest.current
    if (import.meta.env.VITE_DESIGN_PAN_COALESCE_ACK !== '0' && p.panGestureActive && !frame.interaction && source) {
      const existing = panDelivery.current
      if (existing) {
        queuePanReceipt(existing, {client:p.client,frame,source,device,projectedOnly})
        return
      }
      const handle=requestAnimationFrame(()=>{
        const batch=panDelivery.current
        panDelivery.current=undefined
        const deliver = (receipt: PanReceipt) => {
          const next = latest.current, owner = receipt.source
          if (receipt.client === next.client && next.panGestureActive && owner.document === next.sourceDocument &&
              owner.pageId === next.pageId && owner.epoch === next.presentation?.epoch)
            next.onPresented?.(receipt.frame,owner,receipt.device,receipt.projectedOnly)
        }
        if (batch) {
          deliver(batch)
          if (batch.projection && attached.current && !panDelivery.current) deliver(batch.projection)
        }
      })
      panDelivery.current={handle,client:p.client,frame,source,device,projectedOnly}
      return
    }
    cancelPanDelivery()
    p.onPresented?.(frame,source,device,projectedOnly)
  }
  const sameBackingContract = (p: typeof props, backing: typeof acceptedCamera.current): boolean =>
    atomicCanvas.current && !!backing &&
    backing.client === p.client && backing.source.document.id === p.sourceDocument.id && backing.source.pageId === p.pageId &&
    backing.source.epoch === (p.presentation?.epoch ?? p.presentationEpoch) && backing.source.rasterProfile === p.rasterProfile &&
    (backing.actual.dpr === p.dpr || backing.actual.preview === true) && backing.source.displayCapability === p.presentation?.displayCapability &&
    !p.presentation?.managed && !p.presentation?.grid && !p.presentation?.checkerboard && !p.presentation?.pixelPreview &&
    backing.source.animation === p.presentation?.animation &&
    !backing.source.managed && !backing.source.grid && !backing.source.checkerboard && !backing.source.pixelPreview
  const canProject = (p: typeof props, backing: typeof acceptedCamera.current) =>
    !!backing && sameBackingContract(p, backing) && backing.source.document === p.sourceDocument &&
    p.allowPanPreview === true && !backing.actual.interaction && !p.interaction?.active
  // Visual-only CSS camera reprojection may follow live zoom/pan on the
  // still-visible pre-edit bitmap (same document id) while the edited revision
  // renders, without claiming content authority or deferring the new revision (#6751).
  const canProjectVisual = (p: typeof props, backing: typeof acceptedCamera.current) =>
    !!backing && sameBackingContract(p, backing) && p.allowPanPreview === true &&
    !backing.actual.interaction && !p.interaction?.active
  const projectCamera=(newBacking=false)=>{
    const p=latest.current,backing=acceptedCamera.current
    const live = p.panGestureActive && p.livePanCamera?.effectiveView()
    const view = live && live.zoom === p.view.zoom ? live : p.view
    const sameContract = sameBackingContract(p, backing)
    const allowed=canProject(p,backing)
    const visualAllowed=allowed || canProjectVisual(p,backing)
    // Starting an edit on the same backing must not snap the still-visible
    // canvas backward before the first interaction receipt arrives; however,
    // clear svg.stage.style.transform immediately so selection chrome never
    // double-scales, and always flush full reprojection/gaps when the page,
    // document, epoch, dpr, or display mode contract changes (#6563).
    const projection = cameraProjection.current
    projection?.history.bind(currentHistoryScope.current)
    if (canvas.current && (p.livePanCamera || p.zoomInputActive)) {
      const safeCssScale = !backing || p.view.zoom <= backing.actual.view.zoom * 16
      const willChange = (p.panGestureActive || p.zoomInputActive) && visualAllowed && safeCssScale ? 'transform' : ''
      if (canvas.current.style.willChange !== willChange) canvas.current.style.willChange = willChange
    }
    if (p.overviewPresentation) p.overviewPresentation.current = undefined
    if (!visualAllowed && !newBacking) {
      if (sameContract) {
        if (p.interaction?.active) projection?.clearStageTransform()
        return
      }
      projection?.update(backing?.actual, view, p.width, p.height, false, p.overview, false, false, pageGapColor(p), p.dpr)
      return
    }
    const commandJump = allowed && !!p.commandCamera && !p.panGestureActive
    const gapColor = pageGapColor(p)
    const followed = !p.livePanCamera ? panOwner?.effectiveView?.() : undefined
    // A committed pose can trail the camera already projected by input. In
    // that case never switch the layer back to the older pose for one task.
    const currentPose = followed && !newBacking && allowed && projection?.nativeProjected &&
      import.meta.env.VITE_DESIGN_SHARED_MOTION === '1' && !p.commandCamera && !p.terminalQuality &&
      (p.panGestureActive || p.zoomInputActive) && !panOwner?.isCommandView?.(followed) &&
      projection.hasNativePose(followed) ? followed : view
    const projected = projection?.update(backing?.actual,currentPose,p.width,p.height,visualAllowed,allowed ? p.overview : undefined,false,commandJump,gapColor,p.dpr)
    const shown = projected?.view ?? view
    if (p.overviewPresentation && allowed && projected?.active && p.overview && allowsReducedSampling(shown.zoom) &&
        projection?.history.canProject(backing!.actual, p, p.overview)) {
      p.overviewPresentation.current = { client: p.client, document: p.sourceDocument, pageId: p.pageId, revision: p.contentRevision,
        view: shown, width: p.width, height: p.height, dpr: p.dpr }
    }
    // A render of the committed camera must not pull the picture back over a
    // newer same-zoom sample that has not reached this snapshot yet.
    if (followed && followed !== currentPose && projection && backing && visualAllowed &&
        (coalescedSameZoomPan(followed, p.view) ||
          (allowed && canProjectCoalescedZoom(backing.actual, followed, p.view, p.width, p.height,
            followed.zoom !== p.view.zoom && followed.zoom < backing.actual.view.zoom && !!p.overview &&
            projection.history.canProject(backing.actual, { view: followed, width: p.width, height: p.height }, p.overview))))) {
      const followedCommandJump = allowed && (!!panOwner?.isCommandView?.(followed) || !!p.commandCamera) && !p.panGestureActive
      projection.update(backing.actual, followed, p.width, p.height, true, allowed ? p.overview : undefined, false, followedCommandJump, gapColor, p.dpr)
    }
    return { ...projected, allowed, view: shown }
  }
  repaint.current = () => {
    if (!attached.current) return
    const p = latest.current,
      moving = !activeAffineGesture(p.interaction) && (usePageTranslation.current || pageTranslation.current?.handingOff && !interaction.current?.ready)
        ? pageTranslation.current : interaction.current?.isRetainedBoardStandby ? null : interaction.current
    const ownerKind=moving===pageTranslation.current?1:2
    trace.current!.record(1,activeAffineGesture(p.interaction)?1:usePageTranslation.current?2:pageTranslation.current?.handingOff&&!interaction.current?.ready?3:0,{
      handoffGesture:gestureCode(p.interaction?.gestureKind),handoffActive:Number(!!p.interaction?.active),handoffOwnerKind:ownerKind,handoffPreviousOwnerKind:lastOwnerKind.current})
    lastOwnerKind.current=ownerKind
    const owner=`${inputScope.current}:${moving===pageTranslation.current?'page':'layer'}:${p.interaction?.epoch??0}`
    if(owner!==inputOwner.current){
      inputOwner.current=owner;inputTrace.current=[]
      if(canvas.current){canvas.current.dataset.inputTrace='[]';canvas.current.dataset.contentSequence='0'}
    }
    p.client.presentationInputOwner=owner
    const warmClipped = desktopClippedViewportReuse(renderExecutionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_IDLE_CAPTURE) && moving === pageTranslation.current
      ? interaction.current?.tiles.filter(tile=>!!tile.gpuTile) : undefined
    const ownership = residentTileChanges(p.items, moving?.tiles, warmClipped, published.current)
    if (ownership) for (let index = 0; index < ownership.tiles.length; index++) {
      const tile = ownership.tiles[index]
      if (published.current.has(tile.serial)) continue
      if (!tile.gpuTile) {
        if (importing.current.has(tile.serial)) continue
        if (!tile.bitmap && tile.bytes.byteLength !== tile.width * tile.height * 4) {
          p.onFailure(`GPU 驻留显示缺少纹理或像素: ${tile.key}`)
          return
        }
        const token = {}, session = importSession.current
        importing.current.set(tile.serial, token)
        const owns = () => {
          const current = latest.current
          const active = !activeAffineGesture(current.interaction) && (usePageTranslation.current || pageTranslation.current?.handingOff && !interaction.current?.ready)
            ? pageTranslation.current : interaction.current
          return attached.current && importSession.current === session && current.client === p.client &&
            (current.items.some(item => item.tile === tile) || !!active?.tiles.includes(tile))
        }
        void settleResidentImport(p.client.importPresentation(tile), owns,
          id => { tile.gpuTile = id; repaint.current() },
          id => p.client.releasePresented([id]),
          error => { if (owns()) latest.current.onFailure(String(error)) },
          () => {
            // An older completion must not clear a new session's import.
            if (importing.current.get(tile.serial) === token) importing.current.delete(tile.serial)
          })
        continue
      }
      published.current.set(tile.serial, { key: tile.key, gpuTile: tile.gpuTile })
      if (index < ownership.pageCount) p.onReady(tile.key, tile.serial, false)
    }
    const overviewHistory = p.allowPanPreview && !p.interaction?.active &&
      p.overviewTiles?.length && typeof p.client.copyNavigationTile === 'function' ? cameraProjection.current?.history : undefined
    overviewHistory?.bind(currentHistoryScope.current)
    const commitReadyToPresent = !p.interaction?.active && p.settledDocument === p.sourceDocument &&
      !!p.presentation && p.presentation.document === p.sourceDocument && !p.presentation.preview &&
      p.items.some(item => item.active && item.tile.gpuTile !== undefined &&
        (item.tile as unknown as { document?: DesignDocument }).document === p.sourceDocument)
    const translation = pageTranslation.current
    const liveDocument = translation?.handingOff ? p.interaction?.document : undefined
    const moved = commitReadyToPresent ? undefined : (translation && moving === translation
      ? translation.items(p.view, liveDocument)
      : moving?.items(p.view))
    const projected=projectCamera(),camera=acceptedCamera.current
    if (camera && projected?.allowed && cameraProjection.current?.nativeProjected &&
        appliedBitmap.current?.actual === camera.actual) appliedBitmap.current.projected = true
    const nativePan = p.panGestureActive && !!camera && !!projected?.allowed && !moved &&
      !p.overlay?.commands.measurements?.length &&
      camera.source.gpuOverlayIdentity === p.overlay?.uiIdentity &&
      nativePanBackingCovers(camera.actual, p.view, p.width, p.height, p.dpr)
    if (projected?.active && projected.allowed && camera && !moved && !nativePan) {
      const prev = lastPublishedProjection.current
      const viewChanged = projected.changed || !prev || prev.backing !== camera.actual ||
        prev.x !== projected.view.x || prev.y !== projected.view.y || prev.zoom !== projected.view.zoom
      if (viewChanged) {
        lastPublishedProjection.current = { backing: camera.actual, x: projected.view.x, y: projected.view.y, zoom: projected.view.zoom }
        // This receipt describes a DOM projection of previously accepted pixels,
        // not a new worker submission. Exact readiness explicitly excludes it.
        const actual={...camera.actual,view:projected.view,width:p.width,height:p.height,dpr:p.dpr,preview:true}
        publishCameraFrame(actual,{...camera.source,view:projected.view,width:p.width,height:p.height,pixelRatio:p.dpr,preview:true},camera.device, cameraProjection.current?.nativeProjected)
      }
    } else {
      lastPublishedProjection.current = undefined
    }
    // While this exact projected pose owns the visible pixels, compiling
    // the same preview behind it would only delay the handoff. Never
    // suppress an edit, release, changed content, or explicit reuse ACK.
    if (!ownership && cameraProjection.current?.nativeProjected && projected?.active && projected.allowed &&
        motionChromeSupported(p.overlay?.commands) && !p.progressiveBlurDragActive &&
        camera && !moved && (p.panGestureActive || p.zoomInputActive && p.presentation?.preview) && !p.interaction?.active &&
        !p.commandCamera && !p.terminalQuality && !p.presentation?.animation &&
        camera.source.document === p.sourceDocument && p.presentation?.document === p.sourceDocument &&
        lastSentFrame.current && lastSentFrame.current.reuseSequence === p.reuseSequence) {
      if (p.panGestureActive) deferredPanBacking.current = true
      else deferredZoomSubmission.current = true
      cadence?.cancel()
      return
    }
    const items =
      moved && moving?.mode === 'live-kernel'
        ? liveInteractionStack(p.items, moved)
        : moved || p.items
    // Retained layers authorize a transparent background, not an incomplete
    // cohort. Bitmap imports finish independently; publishing their filtered
    // subset would clear the previous page between arrivals. Keep its owners
    // until every active replacement source has reached the display device.
    if (moved && moving?.mode !== 'live-kernel' && items.some(item => item.active && !item.tile.gpuTile)) return
    const scopedOverlay = p.presentation && p.overlay &&
      p.overlay.pageId === p.presentation.pageId && p.overlay.epoch === p.presentation.epoch ? p.overlay : undefined
    // A retained capture can replay only the complete chrome snapshot that was
    // observed with its own document, never inverse-warp a newer world AABB.
    const capturedOverlay = scopedOverlay && moved && moving===interaction.current
      ? interaction.current?.capturedOverlay(scopedOverlay.document,scopedOverlay.pageId,scopedOverlay.epoch,scopedOverlay.commands,scopedOverlay.uiIdentity) : undefined
    const sourceOverlay = scopedOverlay?.document === p.presentation?.document ? scopedOverlay?.commands : undefined
    // A capture owns the entire chrome decision, including a failed proof.
    // Do not fall back to inverse-projecting newer commands after rejection.
    const overlay=capturedOverlay ? capturedOverlay.commands : (sourceOverlay?(moved?moving?.overlay(sourceOverlay):sourceOverlay):undefined)
    const heldChrome=acceptedChrome.current
    const holdMove=moving===interaction.current&&(interaction.current?.holdingMoveCapture||
      !!moved&&interaction.current?.holdingReleasedMove&&!p.interaction?.active)
    if(holdMove&&!overlay&&
        scopedOverlay?.uiIdentity&&heldChrome&&heldChrome.client===p.client&&
        (heldChrome.source.gpuOverlayIdentity===scopedOverlay.uiIdentity||
          !!scopedOverlay.chromeHoldIdentity&&heldChrome.source.gpuOverlayHoldIdentity===scopedOverlay.chromeHoldIdentity)&&
        heldChrome.source.document.id===scopedOverlay.document.id&&heldChrome.source.pageId===scopedOverlay.pageId&&
        heldChrome.source.epoch===scopedOverlay.epoch&&heldChrome.source.rasterProfile===p.rasterProfile&&
        heldChrome.actual.width===p.width&&heldChrome.actual.height===p.height&&heldChrome.actual.dpr===p.dpr&&
        heldChrome.actual.view.x===p.view.x&&heldChrome.actual.view.y===p.view.y&&heldChrome.actual.view.zoom===p.view.zoom) {
      // Keep the already acknowledged backbuffer (pixels AND chrome) during
      // capture/commit handoff, rather than a chrome-less intermediate frame.
      // This publishes no new pose/document proof. A complete page, changed UI,
      // camera or owner ends the hold through the ordinary guarded submission.
      return
    }
    // The accepted bitmap already covers this camera. Skip a submission that
    // would be discarded, keeping current selection ownership and measure UI.
    const activeCompositeItems = !moved ? items.filter(item => item.active) : []
    const activePlainItems = activeCompositeItems.length > 0 &&
      activeCompositeItems.every(item => item.tile.gpuTile !== undefined && !item.placement && !item.clip && !item.blend)
    const exceedsSafeCssScale = !moved && !!camera && !camera.actual.interaction &&
      p.view.zoom > camera.actual.view.zoom * 16
    const canReuseZoomBacking = !moved && !exceedsSafeCssScale && p.zoomInputActive && projected?.active && projected.allowed &&
      !overlay?.measurements?.length &&
      camera && camera.client === p.client &&
      camera.source.document === p.sourceDocument && camera.source.pageId === p.pageId &&
      camera.source.epoch === p.presentation?.epoch &&
      Boolean(camera.actual.gpuOverlay) === Boolean(overlay) &&
      camera.source.gpuSelectionIdentity === (overlay?.selection ? scopedOverlay?.selectionIdentity : undefined) &&
      activePlainItems
    let deferZoomComposite = false, fullyProjected = false
    if (canReuseZoomBacking && camera) {
      const target = { view: p.view, width: p.width, height: p.height, dpr: p.dpr }
      const tiles = activeCompositeItems.map(item => ({ gpuTile: item.tile.gpuTile!, zoom: item.tile.zoom }))
      fullyProjected = redundantActiveZoomComposite(camera.actual, target, tiles)
      deferZoomComposite = fullyProjected ||
        canDeferActiveZoomComposite(camera.actual, target, tiles, () =>
          !!p.overview && !!cameraProjection.current?.history.canProject(camera.actual, target, p.overview),
          p.viewportReplay ? () => !!p.overview && !!cameraProjection.current?.history.coversPage(camera.actual,target,p.overview) : undefined)
    }
    const narrowCandidate: ResidentAcknowledgement = {
      view: p.view, width: p.width, height: p.height, dpr: p.dpr, interaction: false, ids: [],
    }
    const deferNarrowFrame = !moved && p.preserveZoomBasis && p.zoomInputActive && projected?.active && projected.allowed &&
      !overlay?.measurements?.length &&
      camera && camera.source.document === p.sourceDocument &&
      camera.source.gpuSelectionIdentity === (overlay?.selection ? scopedOverlay?.selectionIdentity : undefined) &&
      keepReversibleZoomBasis(camera.actual, narrowCandidate, p,
        cameraProjection.current?.history.reversibleBasis(camera.actual, narrowCandidate, p.overview))
    // Past the 2× preview ratio during active zoom-in, CameraReprojection already
    // holds camera.actual while keepCompleteCameraBacking discards any preview
    // composite that lacks a sharper focal tile (zoomUnderlay) or native density.
    const deferDiscardedPreviewComposite = !moved && !exceedsSafeCssScale && p.zoomInputActive && projected?.active && projected.allowed &&
      !overlay?.measurements?.length &&
      camera && camera.client === p.client && !camera.actual.interaction &&
      (!camera.actual.preview || (camera.actual.zoomUnderlay === true && !(camera.actual.previewGaps?.length))) &&
      camera.source.document === p.sourceDocument && camera.source.pageId === p.pageId &&
      camera.source.epoch === p.presentation?.epoch &&
      camera.source.gpuSelectionIdentity === (overlay?.selection ? scopedOverlay?.selectionIdentity : undefined) &&
      p.view.zoom > camera.actual.view.zoom &&
      !previewCameraScaleWithinLimit(camera.actual.view.zoom, p.view.zoom) &&
      activePlainItems &&
      activeCompositeItems.every(item =>
        item.tile.zoom <= camera.actual.view.zoom * camera.actual.dpr * (1 + 1e-6) ||
        camera.actual.ids.includes(item.tile.gpuTile!))
    const activeRepairItems = p.progressiveBlurDragActive && !moved ? activeCompositeItems : undefined
    // The last complete bitmap can remain on screen while the next repair
    // arrives. Repainting the same viewport would queue another full copy.
    // Only a newly composed bitmap can acknowledge the new snapshot.
    const holdRepairBacking = activeRepairItems?.length && camera?.client === p.client && !camera.actual.preview &&
      camera.source.document.id === p.sourceDocument.id && p.presentation?.document.id === p.sourceDocument.id &&
      camera.source.pageId === p.pageId && camera.source.epoch === p.presentation.epoch &&
      camera.actual.width === p.width && camera.actual.height === p.height && camera.actual.dpr === p.dpr &&
      camera.actual.view.x === p.view.x && camera.actual.view.y === p.view.y && camera.actual.view.zoom === p.view.zoom &&
      camera.actual.ids.length === activeRepairItems.length && activeRepairItems.every((item,i)=>
        camera.actual.ids[i] === item.tile.gpuTile && !item.placement && !item.clip && !item.blend) &&
      (!camera.actual.gpuOverlay || camera.source.gpuOverlayIdentity === p.overlay?.uiIdentity)
    const cameraMatchesTarget = !!camera &&
      camera.actual.width === p.width && camera.actual.height === p.height && camera.actual.dpr === p.dpr &&
      camera.actual.view.x === p.view.x && camera.actual.view.y === p.view.y && camera.actual.view.zoom === p.view.zoom
    // Inline edits can settle a draft before the selection chrome adopts it.
    // Holding the old chrome after that point would also block the draft's ACK.
    const holdCommitTransition = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
      atomicCanvas.current && !p.progressiveBlurDragActive && !p.zoomInputActive && !p.panGestureActive &&
      !!camera && camera.client === p.client && cameraMatchesTarget &&
      !(camera.actual.interaction && !moved) &&
      camera.source.document.id === p.sourceDocument.id &&
      camera.source.pageId === p.pageId &&
      camera.source.epoch === (p.presentation?.epoch ?? p.presentationEpoch) &&
      ((!p.interaction?.active && p.settledDocument !== p.sourceDocument &&
        (p.presentation?.document !== p.sourceDocument ||
          (!!p.presentation?.preview &&
            (camera.source.document !== p.sourceDocument || camera.actual.interaction)) ||
          (!!scopedOverlay && scopedOverlay.document.id === p.sourceDocument.id &&
            scopedOverlay.document !== p.sourceDocument && !!camera.actual.gpuOverlay))) ||
        (!p.interaction?.active && !!moved && moving === interaction.current && !!interaction.current?.holdingReleasedMove &&
          p.settledDocument !== p.sourceDocument) ||
        (!!p.interaction?.active && !moved && p.settledDocument !== p.sourceDocument &&
          (p.presentation?.document !== p.sourceDocument ||
            (!!p.presentation?.preview && camera.source.document !== p.sourceDocument))))
    // Only queue navigation while the live camera already has verified
    // pixels. New content, repair, exact and interactive frames bypass it.
    const paced = cadence && !moved && !p.commandCamera && !p.interaction?.active &&
      (p.panGestureActive || p.zoomInputActive) && projected?.active && projected.allowed &&
      !overlay?.measurements?.length && !p.terminalQuality && camera?.client === p.client &&
      p.presentation?.document === p.sourceDocument && !p.presentation?.animation
    if (!paced) cadence?.cancel()
    // Keep the immediate DOM pose until the GPU acknowledges this camera.
    // Submit only if the resident textures themselves cover every pixel.
    // History covering a margin does not prove the worker can draw it.
    const denseZoom = zoomCadence?.update(currentHistoryScope.current,!!p.zoomInputActive && !p.panGestureActive,
      p.view.zoom,performance.now(),currentTileSchedulePolicy().displayFrequencyHz)
    // A new camera is already visible when the immutable backing fully covers
    // it. Do not re-blit an identical, no-sharper tile stack just because
    // input is dense. Commands, content, overlay changes and release bypass it.
    const onlyProjection = fullyProjected && lastSentFrame.current?.reuseSequence === p.reuseSequence && !camera?.actual.preview &&
      !camera?.actual.gpuOverlay && !overlay && camera?.source.document === p.presentation?.document &&
      p.presentation?.preview && !p.presentation.animation && !p.terminalQuality && !p.commandCamera
    // Only suppress an otherwise deferrable camera sample. The document,
    // editing and terminal checks below still own all required deliveries.
    const gpuZoom = denseZoom && !onlyProjection && !cameraProjection.current?.nativeProjected && atomicCanvas.current &&
      deferZoomComposite && !deferNarrowFrame && !deferDiscardedPreviewComposite && !p.panGestureActive &&
      !p.commandCamera && !p.interaction?.active && !p.terminalQuality && p.presentation?.preview && !p.presentation.animation &&
      camera && camera.actual.dpr === p.dpr && camera.actual.view.zoom!==p.view.zoom &&
      previewCameraScaleWithinLimit(camera.actual.view.zoom,p.view.zoom) &&
      tilesCoverBounds(activeCompositeItems.map(t=>t.tile), {
        x:-p.view.x/p.view.zoom, y:-p.view.y/p.view.zoom, width:p.width/p.view.zoom, height:p.height/p.view.zoom })
    if (deferNarrowFrame || deferZoomComposite && !gpuZoom || deferDiscardedPreviewComposite) deferredZoomSubmission.current = true
    else if (nativePan) deferredPanBacking.current = true
    else if (!holdRepairBacking && !holdCommitTransition) {
      if (paced && cadence?.defer(currentHistoryScope.current, currentTileSchedulePolicy().displayFrequencyHz,
          performance.now(), () => repaint.current())) return
      if (deferredZoomSubmission.current || deferredPanBacking.current) {
        const clearSignature = deferredPanBacking.current || !cameraMatchesTarget
        deferredZoomSubmission.current = false
        deferredPanBacking.current = false
        if (clearSignature) { lastFrameSignature.current = ''; lastSentFrame.current = null }
      }
      const interactionDocument = moved && moving === interaction.current
        ? interaction.current?.displayedDocument
        : undefined
      const stagedSource = p.presentation ? {
        ...p.presentation,
        ...(interactionDocument ? { interactionDocument } : {}),
        gpuOverlay: !!overlay,
        gpuOverlayIdentity: overlay ? scopedOverlay?.uiIdentity : undefined,
        gpuOverlayHoldIdentity: overlay ? scopedOverlay?.chromeHoldIdentity : undefined,
        gpuSelectionIdentity: overlay?.selection ? scopedOverlay?.selectionIdentity : undefined,
        gpuOverlayCapture: overlay ? capturedOverlay?.cohort : undefined,
      } : null
      let presentationId: string | undefined
      try { presentationId = presentation.current.stage(stagedSource) }
      catch (error) { p.onFailure(String(error)); return }
      // The white camera-preview fill is a same-zoom pan strip. Submitting it
      // after the zoom has changed clears the accepted picture and leaves every
      // tile that has not arrived as an empty region. A return past 2× and a
      // smaller wheel step are the same clear; atomic presentation does not
      // make that submit safe.
      const heldZoom=acceptedCamera.current?.actual.view.zoom??actualPresentation.current?.view.zoom??p.retainedZoom??0
      const commandHold=(!!p.commandCamera&&!p.panGestureActive)||!!cameraProjection.current?.holdingCommandJump
      const panPreview=!commandHold&&heldZoom>0&&!suppressCameraPreviewForZoom(heldZoom,p.view.zoom)&&!zoomOutBeyondPreview(heldZoom,p.view.zoom)&&!moved&&allowIncompletePanPreview({allowed:p.allowPanPreview &&
        (atomicCanvas.current || actualPresentation.current?.view.zoom===p.view.zoom),frame:p.presentation,
        document:p.sourceDocument,revision:p.contentRevision,pageId:p.pageId,width:p.width,height:p.height,dpr:p.dpr,items:p.items,backing:p.panBacking})
      const backingDensity = camera && !camera.actual.interaction ? camera.actual.view.zoom * camera.actual.dpr : 0
      const sharperFocalTiles = backingDensity > 0 && p.view.zoom > (camera?.actual.view.zoom ?? 0)
        ? activeCompositeItems
            .filter(item => item.tile.gpuTile !== undefined && !item.placement && !item.clip && !item.blend &&
              item.tile.zoom > backingDensity * (1 + 1e-6))
            .map(item => item.tile)
        : []
      const hasSharperFocalTile = sharperFocalTiles.length > 0
      const activeWorld = { x: -p.view.x / p.view.zoom, y: -p.view.y / p.view.zoom, width: p.width / p.view.zoom, height: p.height / p.view.zoom }
      const zoomUnderlay = (!moved && !panPreview && ((hasSharperFocalTile &&
        !tilesCoverBounds(sharperFocalTiles, activeWorld)) || exceedsSafeCssScale)) || undefined
      const frame: ResidentFrame = {
        presentationId, ...(gpuZoom ? { zoomSample:true } : {}),
        overlayPoseSlot:overlay?capturedOverlay?.overlayPoseSlot:undefined,
        terminalQuality: !moved && !panPreview && p.client.presentationDiagnosticsEnabled() ? p.terminalQuality : undefined,
        overlay,
        view: p.view,
        width: p.width,
        height: p.height,
        dpr: p.dpr,
        interaction: !!moved,
        zoomUnderlay,
        panGesture: (!moved && p.panGestureActive &&
          (projected?.allowed || !!canvas.current && directWorkerCanvas(canvas.current)) &&
          camera?.actual.view.zoom === p.view.zoom &&
          (import.meta.env.VITE_DESIGN_PAN_BITMAP_PIPELINE === '1' ||
            (renderExecutionPolicy.desktopDisplay && import.meta.env.VITE_DESIGN_NATIVE_PAN_BACKING !== '0'))) || undefined,
        gestureGuides:!!p.interaction?.active && p.interaction.gestureKind === 'move',
        allowEmpty: !!moved && moving === interaction.current && moving?.mode !== 'live-kernel',
        cameraPreview: panPreview ? { anchor: p.items.find(item => item.tile.gpuTile)?.tile.gpuTile || 0 } : undefined,
        allowBackground: !!moved && moving === pageTranslation.current || !moved && p.allowPageTranslation && p.items.every(i=>!i.active || (
          (i.tile as unknown as {document?:DesignDocument;revision?:number}).document===p.sourceDocument &&
          (i.tile as unknown as {revision?:number}).revision===p.contentRevision)),
        backgroundTranslation: moved && moving === pageTranslation.current ? pageTranslation.current?.backgroundTranslation : undefined,
        backgroundBoard: moved && moving === pageTranslation.current ? pageTranslation.current?.backgroundBoard : undefined,
        linearBlend:
          !!moved && moving?.mode === 'retained-layers' && !!p.interaction?.document.colorManagement,
        backgroundLinear: moving?.backgroundLinear,
        pageBackground: moving && moving === interaction.current && moving.mode !== 'live-kernel' ? moving.pageBackground : undefined,
        input: moved&&moving ? {...moving.presentedInput,owner} : undefined,
        items: packResidentItems(items),
      }
      // Pointer updates do not change a dependent snapshot until the next
      // sample completes. Do not fill the GPU queue with identical old pixels.
      // An ACK can change projected.active while the same wheel camera
      // is still current. Deduplicate the pass across that role change,
      // without ever suppressing a settled request or a new tile cohort.
      const activeSample = import.meta.env.VITE_DESIGN_GPU_ZOOM !== '0' && p.zoomInputActive &&
        p.presentation?.preview && !frame.interaction && !frame.terminalQuality && !p.panGestureActive
      const candidateFrame: ResidentFrame = activeSample && !frame.zoomSample ? { ...frame, zoomSample: true as const } : frame
      const installed = appliedBitmap.current
      if (installed?.projected && camera && installed.actual === camera.actual &&
          actualPresentation.current === installed.actual && stagedSource && p.onReveal &&
          !p.panGestureActive && !p.zoomInputActive && !p.interaction?.active && !moved &&
          !p.progressiveBlurDragActive && !p.commandCamera && !projected?.active &&
          !cameraProjection.current?.nativeProjected && sameBackingContract(p, camera) &&
          p.settledDocument === p.sourceDocument && camera.source.document === p.sourceDocument &&
          installed.sent.reuseSequence === p.reuseSequence && canvas.current?.isConnected &&
          canvas.current.width === Math.ceil(p.width*p.dpr) && canvas.current.height === Math.ceil(p.height*p.dpr) &&
          !canvas.current.style.transform && canRevealAcceptedBitmap(installed.actual, camera.source,
            installed.sent.frame, candidateFrame, stagedSource)) {
        installed.projected = false
        cancelPanDelivery()
        p.onReveal(camera.source)
      }
      let duplicate = false
      if (lastSentFrame.current) {
        duplicate = lastSentFrame.current.reuseSequence === p.reuseSequence &&
          sameResidentFrame(lastSentFrame.current.frame, candidateFrame)
      } else if (lastFrameSignature.current) {
        const baseSignature = residentFrameSignature(candidateFrame)
        const signature = p.reuseSequence ? `${baseSignature}/reuse:${p.reuseSequence}` : baseSignature
        duplicate = signature === lastFrameSignature.current
        if (duplicate) lastSentFrame.current = { frame: candidateFrame, reuseSequence: p.reuseSequence }
      }
      if (!duplicate) {
        lastSentFrame.current = { frame: candidateFrame, reuseSequence: p.reuseSequence }
        lastFrameSignature.current = ''
        if (paced) cadence?.sent(currentHistoryScope.current, presentationId, p.view, performance.now())
        // The comparison key is not evidence of coverage. When a new
        // texture or exposed edge is needed, preserve the delivery contract
        // selected by the resident compositor even if a native basis exists.
        p.client.present(frame)
        p.onCompositeItems?.(items)
      }
    }
    // Publish the requested camera before any optional GPU-to-browser copy.
    // Hold overview copy while preview/zoom/pan gestures are active or across a
    // document switch so GPU->ImageBitmap copies never contend with live frames.
    const holdOverviewWarm = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
      (!!p.zoomInputActive || !!p.panGestureActive || !!p.presentation?.preview || p.presentation?.document !== p.sourceDocument)
    if (overviewHistory && p.overviewTiles && !holdOverviewWarm)
      overviewHistory.warm(p.overview, p.overviewTiles, (id,consume)=>p.client.copyNavigationTile(id,consume), () => repaint.current())
    if (ownership) {
      let release: Set<number> | undefined
      for (const [serial, tile] of published.current) {
        if (ownership.serials.has(serial)) continue
        if (!ownership.handles.has(tile.gpuTile) && !p.parentOwnsResidentTile?.(tile.gpuTile)) {
          release ??= new Set<number>()
          release.add(tile.gpuTile)
        }
        published.current.delete(serial)
        p.onGone(tile.key, serial)
      }
      if (release) p.client.releasePresented([...release])
    }
    if (canvas.current && moving)
      updateFrameAttributes(canvas.current, {
        interactionReady: String(moving.ready),
        interactionActive: String(!!(translation && moving === translation
          ? translation.items(p.view, liveDocument)
          : moving.items(p.view))),
        interactionWarming: String(moving.warming),
        interactionError: moving.error,
        interactionMoves: String(moving.moves),
        interactionEnd: moving.lastEnd,
        interactionMode: moving.mode,
        interactionSamples: String(moving.samples),
        interactionSampleMs: moving.lastSampleMs.toFixed(2),
        interactionCompileMs: moving.lastSampleCompileMs.toFixed(2),
        interactionGraphMs: moving.lastSampleGraphMs.toFixed(2),
        interactionGeometryReused: String(moving.lastSampleReused),
        interactionGroupHits: String(moving.lastSampleGroupHits),
        ...((moving instanceof InteractionRenderer ? moving.tracing : import.meta.env.DEV) ? { interactionTrace: JSON.stringify(moving.sampleTrace), interactionInputPreparation: JSON.stringify(moving instanceof InteractionRenderer ? moving.inputPreparationTrace : []) } : {}),
      })
  }
  useLayoutEffect(() => {
    const p = latest.current,
      el = document.createElement('canvas')
    el.className = 'kernel-compositor'
    el.dataset.compositor = 'webgpu-resident'
    el.dataset.frameVisible = 'true'
    const size = rasterCanvasCssSize(p.width, p.height, p.dpr)
    Object.assign(el.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: `${size.width}px`,
      height: `${size.height}px`,
      pointerEvents: 'none',
    })
    host.current!.append(el)
    canvas.current = el
    const bitmapContext = directWorkerCanvas(el) ? null : atomicPresentationContext(el)
    atomicCanvas.current=!!bitmapContext
    cameraProjection.current=new CameraReprojection(el,host.current!,()=>{
      // A discarded narrow image may have been the worker's last submission.
      // Re-request the latest cohort once the burst ends, even if its tiles
      // and camera were already staged while the wide basis was held.
      lastFrameSignature.current='';lastSentFrame.current=null;repaint.current()
    })
    const stopPanProjection = p.livePanCamera?.subscribeCamera(() => {
      // The editor publishes the pointer camera before its coalesced React
      // commit. Move only the already acknowledged bitmap on this task.
      if (latest.current.panGestureActive && canvas.current === el && !document.hidden) projectCamera()
    })
    let wasHidden = typeof document !== 'undefined' && document.hidden
    let reclaimedWhileHidden = false
    let resumeFrame: number | undefined
    const stopReclaim = subscribeMemoryReclaim(() => {
      if (typeof document !== 'undefined' && document.hidden) reclaimedWhileHidden = true
    })
    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return
      if (document.hidden) {
        wasHidden = true
        if (resumeFrame !== undefined) {
          cancelAnimationFrame(resumeFrame)
          resumeFrame = undefined
        }
        return
      }
      if (!wasHidden) return
      wasHidden = false
      const needsRecomposite = reclaimedWhileHidden
      reclaimedWhileHidden = false
      if (!needsRecomposite || !attached.current || canvas.current !== el) return
      // reclaimIdle cleared presenter backbuffer/navigationBacking/zoomBasis
      // while hidden, keeping resident GPU tile textures live. Re-composite on
      // the first visible animation frame so the OS swapchain is active and
      // presenter backing is warm before the first pan/zoom gesture.
      resumeFrame = requestAnimationFrame(() => {
        resumeFrame = undefined
        if (typeof document !== 'undefined' && document.hidden) return
        if (!attached.current || canvas.current !== el) return
        lastFrameSignature.current = ''
        lastSentFrame.current = null
        repaint.current()
      })
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
    let presentedColorSpace: 'srgb' | 'display-p3' = 'srgb'
    const unregisterContent=registerContentPlane(el,{
      get colorSpace() { return presentedColorSpace },
      pixel:(u,v)=>actualPresentation.current?p.client.readContentPixel(u,v,actualPresentation.current):Promise.reject(Error('当前画面尚未同步')),
      capture:async()=>{const resolveSnapshot=presentation.current.snapshotResolver()
        const result=await p.client.captureContentBitmap(),frame=resolveSnapshot(result.frame)
        if(!frame){result.bitmap.close();throw Error('Content snapshot owner changed')}
        return{bitmap:result.bitmap,frame}},
    })
    try {
      p.client.attachPresentation(bitmapContext?new OffscreenCanvas(1,1):el.transferControlToOffscreen(),!!bitmapContext,el)
      attached.current = true
      p.client.onPresentation = (stats) => {
        const bitmap=stats.bitmap as ImageBitmap|undefined
        let bitmapApplied=false, bitmapAcknowledged=false
        try {
        const deferredInput = stats.input as ResidentFrame['input']
        if (stats.interactionCoverageMissing && deferredInput?.owner === inputOwner.current && usePageTranslation.current)
          pageTranslation.current?.repairMissingCoverage(deferredInput.sequence)
        if (Array.isArray(stats.missingGpuTiles)) {
          const missing = new Set(stats.missingGpuTiles)
          if(missing.size)acceptedChrome.current=undefined
          for (const item of latest.current.items) if (missing.has(item.tile.gpuTile))
            latest.current.onError?.(item.tile.key, item.tile.serial, '显示纹理已失效，正在补画')
        }
        if (stats.error) {
          cameraProjection.current?.history.bind(undefined)
          if (latest.current.overviewPresentation) latest.current.overviewPresentation.current = undefined
          acceptedChrome.current=undefined
          latest.current.onFailure(String(stats.error))
          return
        }
        if (stats.residentSample) {
          const sample = stats.residentSample as Parameters<
            InteractionRenderer['acceptResidentSample']
          >[0]
          // Sampling can satisfy a previously acknowledged frame. Publish its
          // chrome in the same browser task; a rejected old sample cannot
          // replace the dedup fence or resurrect an obsolete guide sequence.
          flushSync(() => interaction.current?.acceptResidentSample(sample, () => {
            if (sample.signature) {
              lastSentFrame.current = null
              lastFrameSignature.current = latest.current.reuseSequence
                ? `${sample.signature}/reuse:${latest.current.reuseSequence}` : sample.signature
            }
          }))
        }
        for (const [key, value] of Object.entries(stats))
          if (key !== 'bitmap' && key !== 'presented' && key !== 'input' && key !== 'residentSample' && key !== 'missingGpuTiles')
            writeFrameAttribute(el, key, String(value))
        if (stats.displaySurfaceSpace !== undefined) {
          presentedColorSpace =
            Number(stats.displaySurfaceSpace) === displaySurfaceSpaceCode['display-p3'] &&
            Number(stats.displaySurfaceFallback) !== 1
              ? 'display-p3'
              : 'srgb'
          writeFrameAttribute(el, 'colorSpace', presentedColorSpace)
        }
        // A coverage rejection carries pose identity only for recovery. It
        // has not displayed that input and must not advance feedback or ACKs.
        const input = stats.coverageDeferred ? undefined : stats.input as { sequence: number; at: number;owner?:string } | undefined
        if (input?.sequence && input.owner===inputOwner.current && input.sequence > (inputTrace.current.at(-1)?.sequence || 0)) {
          inputTrace.current.push({
            sequence: input.sequence,
            latency: performance.now() - input.at,
          })
          if (inputTrace.current.length > 180) inputTrace.current.shift()
          el.dataset.contentSequence = String(input.sequence)
          if (import.meta.env.DEV) el.dataset.inputTrace = JSON.stringify(inputTrace.current)
        }
        if(input?.sequence&&!usePageTranslation.current&&!stats.presented)
          interaction.current?.acceptPresentedInput(input.sequence,input.at,input.owner===inputOwner.current,false)
        if (stats.presented) {
          const actual = stats.presented as ResidentAcknowledgement
          cadence?.accept(currentHistoryScope.current, actual.presentationId, actual.view, performance.now())
          const rejected=presentation.current.rejectsAcknowledgement(actual)
          const claimed=presentation.current.claim(actual)
          const source=claimed?.frame
          // Rejected display ACKs must not replace the readback expectation or
          // downstream exact ACK. Other message payloads were handled above.
          if(rejected||bitmap&&!source)return
          // Keep the immutable complete image following the current camera.
          // Publishing a partial white-filled tile cohort punches visible
          // rectangles into pixels that are already available in this image.
          const nav = cameraProjection.current, previous = acceptedCamera.current?.actual, target = latest.current
          const projectionAllowed = canProject(target, acceptedCamera.current)
          const device = { client: p.client, deviceWorkerScope: stats.deviceWorkerScope as number,
            deviceIncarnation: stats.deviceIncarnation as number, deviceOwner: stats.deviceOwner as number }
          const deviceOwner=viewportPreviewDeviceKey(device)?device:undefined
          const retained = appliedBitmap.current, base = acceptedCamera.current
          if (bitmap && projectionAllowed && retained?.projected && retained.actual === previous &&
              base?.device && deviceOwner && base.device.client === deviceOwner.client &&
              viewportPreviewDeviceKey(base.device) === viewportPreviewDeviceKey(deviceOwner) &&
              !target.commandCamera && !target.progressiveBlurDragActive && !target.interaction?.active &&
              retained.sent.reuseSequence === target.reuseSequence && target.presentation && source &&
              !input?.sequence && motionChromeSupported(target.overlay?.commands) &&
              supersededMotionPreview(retained.actual,base.source,actual,source,target.presentation,
                !!nav?.hasNativePose(target.view) && !!(target.zoomInputActive || target.panGestureActive))) {
            // Deduplicate against the bitmap still on screen, not the
            // discarded request. A real replacement has its own stage ID.
            if (actual.presentationId && lastSentFrame.current?.frame.presentationId === actual.presentationId) {
              lastSentFrame.current = retained.sent
              lastFrameSignature.current = ''
            }
            return
          }
          if (bitmap && projectionAllowed && nav && previous && actual.preview && target.overview &&
              ((target.view.zoom < previous.view.zoom && !nav.history.canAdvance(previous,actual,target,target.overview)) ||
                ((!!(target.commandCamera && !target.panGestureActive) || nav.holdingCommandJump) &&
                  !nav.history.coversPage(actual,target,target.overview)))) return
          if (bitmap && projectionAllowed && source?.document === target.sourceDocument && !source?.preview)
            nav?.settleExact(actual,target)
          if (bitmap && keepCompleteCameraBacking(previous,actual,projectionAllowed,
              nav?.zooming || target.preserveZoomBasis && target.zoomInputActive,
              target,previous ? nav?.history.reversibleBasis(previous,actual,target.overview) : nav?.history.completeFrame,
              target.preserveZoomBasis)) return
          if(bitmap&&bitmapContext){
            consumePresentationBitmap(bitmapContext,el,bitmap)
            bitmapApplied=true
            if (import.meta.env.VITE_DESIGN_PAN_BITMAP_PIPELINE !== '0') {
              p.client.acceptPresentation?.(actual.presentationToken,true)
              bitmapAcknowledged=true
            }
          }
          // Commit presentation ownership only after the accepted frame is
          // actually applied (or carried without a pending bitmap). A frame
          // rejected above leaves older history and ACK state untouched.
          if(claimed&&(!bitmap||bitmapApplied))presentation.current.commit(claimed)
          const sent = lastSentFrame.current
          appliedBitmap.current = import.meta.env.VITE_DESIGN_SHARED_MOTION === '1' && bitmapApplied &&
            source && !source.preview && !actual.preview && sent && actual.presentationId &&
            sent.frame.presentationId === actual.presentationId ? { actual, sent, projected: false } : undefined
          actualPresentation.current=actual
          acceptedChrome.current=source?.gpuOverlay&&actual.gpuOverlay?{source,actual,client:p.client}:undefined
          // Use the exact displayed input and its owner, not the latest pointer
          // or resident-sampling completion. Worker and SVG meet at this pose.

          if (import.meta.env.DEV)
            el.dataset.presentedCamera = JSON.stringify((stats.presented as { view: CanvasCamera }).view)
          // This callback runs in a worker message task. Publish the same
          // camera to SVG chrome and picking before the next browser paint.
          if (acceptedCamera.current?.device && deviceOwner &&
              viewportPreviewDeviceKey(acceptedCamera.current.device)!==viewportPreviewDeviceKey(deviceOwner))
            cameraProjection.current?.history.bind(undefined)
          acceptedCamera.current=source?{source,actual,client:p.client,device:deviceOwner}:undefined
          const projected=projectCamera(true),current=latest.current
          const captureHistory = bitmapApplied && projected?.allowed && source ? cameraProjection.current?.history : undefined
          const captureScope = currentHistoryScope.current
          const deferNavigationCapture = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
            !current.panGestureActive && !actual.preview && !actual.interaction && !projected?.active
          if (!deferNavigationCapture && !(import.meta.env.VITE_DESIGN_PAN_COALESCE_ACK !== '0' && current.panGestureActive))
            captureHistory?.capture(el, actual, current.overview, current.zoomInputActive)
          const pageInputOwner = usePageTranslation.current || (!!pageTranslation.current?.handingOff && !interaction.current?.ready)
          const commitPresented = () => {
            publishCameraFrame(projected?.active?{...actual,view:projected.view,width:current.width,height:current.height,dpr:current.dpr,preview:true}:actual,
              projected?.active&&source?{...source,view:projected.view,width:current.width,height:current.height,pixelRatio:current.dpr,preview:true}:source,deviceOwner)
            if(input?.sequence&&!pageInputOwner)
              interaction.current?.acceptPresentedInput(input.sequence,input.at,input.owner===inputOwner.current,true,actual.ids)
            if(input?.sequence&&pageInputOwner)
              pageTranslation.current?.acceptPresentedInput(input.sequence,input.at,input.owner===inputOwner.current,actual.ids)
          }
          // A pure pan or active zoom preview ACK with an owned source only
          // updates the existing rAF mailbox. Calling flushSync here also
          // drains unrelated React work even though no React state is committed.
          if ((current.panGestureActive || current.zoomInputActive) && source && !actual.interaction && !input?.sequence &&
              !current.interaction?.active && !current.terminalQuality && !current.commandCamera &&
              (actual.preview || projected?.active) && import.meta.env.VITE_DESIGN_PAN_COALESCE_ACK !== '0') {
            commitPresented()
          } else {
            flushSync(commitPresented)
          }
          if (deferNavigationCapture && captureHistory && captureHistory === cameraProjection.current?.history &&
              captureScope === currentHistoryScope.current && actualPresentation.current === actual)
            captureHistory.capture(el, actual, latest.current.overview, latest.current.zoomInputActive)
          if (import.meta.env.VITE_DESIGN_OVERVIEW_WARM_AFTER_PRESENT === '1' && source &&
              source.computeBackend === 'webgpu' && !source.preview && !source.interactionDocument &&
              !actual.preview && !projected?.active) {
            interaction.current?.acknowledgeOverview({document:source.document,pageId:source.pageId,epoch:source.epoch,
              view:actual.view,width:actual.width,height:actual.height,dpr:actual.dpr})
          }
          const latestView = latest.current
          const holdAckOverviewWarm = import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
            (!!latestView.zoomInputActive || !!latestView.panGestureActive || !!latestView.presentation?.preview || latestView.presentation?.document !== latestView.sourceDocument)
          if(!holdAckOverviewWarm && captureHistory && captureHistory === cameraProjection.current?.history &&
              captureScope === currentHistoryScope.current && !latestView.interaction?.active &&
              latestView.overviewTiles?.length && typeof latestView.client.copyNavigationTile === 'function')
            captureHistory.warm(latestView.overview,latestView.overviewTiles,(id,consume)=>latestView.client.copyNavigationTile(id,consume),()=>repaint.current())
        }
        } catch(error){latest.current.onFailure(String(error))} finally {
          bitmap?.close()
          if(bitmap&&!bitmapAcknowledged)p.client.acceptPresentation?.((stats.presented as ResidentAcknowledgement|undefined)?.presentationToken,bitmapApplied)
        }
      }
      interaction.current = new InteractionRenderer(() => repaint.current(), p.client, renderExecutionPolicy.desktopDisplay, undefined, trace.current!)
      interaction.current.onUnreadyTranslation = (doc, patches, guides) => {
        if (pageTranslation.current?.handingOff && !interaction.current?.ready)
          pageTranslation.current.updateHandoffPose(doc, patches, guides, false)
      }
      pageTranslation.current = new PageTranslation(() => repaint.current(), (document, patches, displayed, guides) => {
        const p = latest.current, renderer = interaction.current
        if (!p.interaction || !renderer) return null
        usePageTranslation.current = false; interactionStarted.current = true
        const camera = { view: p.view, width: p.width, height: p.height, dpr: p.dpr }
        if (renderer.promotePreparedBoard(p.interaction, document, p.pageId, p.view, p.width, p.height, p.dpr))
          return renderer.control.apply(document, patches, undefined, guides)
        const clipped = pageTranslation.current?.ownsBoardHandoffSource(displayed, p.pageId, camera) &&
          p.rasterProfile === 'analytic' && p.backend === 'webgpu'
        // Keep the original capture and sample origin for the native pose.
        // The certified source already has the required canvas coverage.
        if (clipped) p.client.cancelTileFill()
        renderer.prepare({ ...p.interaction, document: displayed,
          ...(clipped ? { clippedBoardHandoff: true } : {}) }, p.pageId, p.view, p.dpr,
          p.rasterProfile, p.backend, clipped ? displayed : p.settledDocument, { width: p.width, height: p.height },
          p.overlay)
        return renderer.control.apply(document, patches, undefined, guides)
      }, p.client.presentationDiagnosticsEnabled?.() ? fields=>latest.current.client.recordViewportDiagnostic(fields) : undefined,
        (source,offset,sequence,failed,region)=>latest.current.onTranslatedCoverage?.(source,offset,sequence,failed,region)===true,
        (document, id, transform) => interaction.current?.releasePreparedBoard(document, id, transform),
        import.meta.env.VITE_DESIGN_RETAINED_BOARD_PREPARATION === '1')
    } catch (error) {
      p.onFailure(String(error))
    }
    return () => {
      cadence?.cancel()
      unregisterContent()
      if (p.overviewPresentation) p.overviewPresentation.current = undefined
      stopReclaim()
      if (resumeFrame !== undefined) cancelAnimationFrame(resumeFrame)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
      stopPanProjection?.()
      cancelPanDelivery()
      interactionStarted.current = false
      presentation.current = new ResidentPresentation()
      appliedBitmap.current=undefined
      actualPresentation.current=undefined
      acceptedChrome.current=undefined
      acceptedCamera.current=undefined
      atomicCanvas.current=false
      bitmapContext?.transferFromImageBitmap(null)
      cameraProjection.current?.dispose();cameraProjection.current=undefined
      lastFrameSignature.current = ''
      lastSentFrame.current = null
      attached.current = false
      importSession.current = {}
      importing.current.clear()
      interaction.current?.dispose()
      interaction.current = null
      p.client.onPresentation = undefined
      pageTranslation.current?.clear()
      pageTranslation.current = null
      // React effect replay must create a fresh transferable element, while
      // retaining page textures still owned by the parent surface/client.
      const pageIds = new Set(latest.current.items.map((item) => item.tile.gpuTile))
      p.client.releasePresented(
        [...new Set([...published.current.values()]
          .filter((t) => !pageIds.has(t.gpuTile) && !latest.current.parentOwnsResidentTile?.(t.gpuTile))
          .map((t) => t.gpuTile))],
      )
      published.current.clear()
      el.remove()
      if (canvas.current === el) canvas.current = null
    }
  }, [props.client, props.livePanCamera])
  useLayoutEffect(() => props.subscribeHistoryChanges?.((document) => {
    const hadTranslationHandoff = !!pageTranslation.current?.handingOff || !!pageTranslation.current?.control.isActive()
    if (hadTranslationHandoff) pageTranslation.current?.control.applyHistoryDocument?.(document ?? latest.current.sourceDocument)
    const hadInteraction = hadTranslationHandoff || !!acceptedCamera.current?.actual.interaction ||
      canvas.current?.dataset.interactionActive === 'true'
    if (atomicCanvas.current) {
      presentation.current.retirePendingBitmaps()
      if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC === '0' || hadInteraction)
        lastFrameSignature.current = ''
      lastSentFrame.current = null
    }
    if (hadInteraction) {
      acceptedChrome.current = undefined
      repaint.current()
    }
  }), [props.subscribeHistoryChanges])
  useLayoutEffect(() => {
    canvas.current?.setAttribute('aria-label', props.ariaLabel ?? 'GPU 合成画布')
  }, [props.ariaLabel, props.client, props.livePanCamera])
  useLayoutEffect(() => {
    const p = latest.current
    const prior = interactionOwner.current
    if (prior?.client === p.client && (prior.documentId !== p.sourceDocument.id || prior.epoch !== p.presentationEpoch))
      p.client.retireInteractionDocument?.()
    interactionOwner.current = { client: p.client, documentId: p.sourceDocument.id, epoch: p.presentationEpoch }
    if (canvas.current && (!atomicCanvas.current || !acceptedCamera.current)) {
      const size = rasterCanvasCssSize(p.width, p.height, p.dpr)
      const w = `${size.width}px`, h = `${size.height}px`
      if (canvas.current.style.width !== w) canvas.current.style.width = w
      if (canvas.current.style.height !== h) canvas.current.style.height = h
    }
    // Initial document pixels have priority over warming a saved selection.
    // Exact page readiness is not permission to steal an active affine edit.
    // Keep the live owner warm; its sample floor independently decides which
    // complete pixels may be shown over the newly ready page.
    const affineGesture = !!p.interaction?.active && !!p.interaction.gestureKind && p.interaction.gestureKind !== 'move'
    usePageTranslation.current = !affineGesture &&
      pageTranslation.current?.prepare(
        p.interaction,
        p.pageId,
        p.sourceDocument,
        p.translationItems,
        p.settledDocument,
        p.allowPageTranslation,
        renderExecutionPolicy.desktopDisplay&&p.rasterProfile==='figmaSubpixel'&&import.meta.env.VITE_DESIGN_RETAINED_TRANSLATION!=='0',
        renderExecutionPolicy.desktopDisplay && import.meta.env.VITE_DESIGN_RETAINED_TRANSLATION!=='0'
          ? { view: p.view, width: p.width, height: p.height, dpr: p.dpr } : undefined,
        p.clippedTranslationItems,
      ) === true
    if (usePageTranslation.current) {
      const canPrepareBoard = desktopClippedViewportReuse(renderExecutionPolicy, import.meta.env.VITE_DESIGN_CLIPPED_IDLE_CAPTURE) &&
        !!p.interaction && p.rasterProfile === 'analytic' && p.backend === 'webgpu'
      const camera = { view: p.view, width: p.width, height: p.height, dpr: p.dpr }
      const retainedBoard = canPrepareBoard &&
        pageTranslation.current?.ownsExactBoardPreparation(p.sourceDocument, p.pageId, camera)
      const clipped = canPrepareBoard && pageTranslation.current?.ownsBoardHandoffSource(p.sourceDocument, p.pageId, camera)
      const keepStandby = !!p.interaction && p.interaction.active &&
        interaction.current?.keepsRetainedBoardStandby(p.interaction, p.pageId, p.view, p.width, p.height, p.dpr)
      if ((retainedBoard || clipped) && p.settledDocument === p.sourceDocument && p.interaction &&
          p.sourceDocument === p.interaction.document && !p.interaction.navigating &&
          (!retainedBoard || !p.interaction.active)) {
        // The retained pixels still own the gesture. Prepare one exact
        // release lease at the settled camera, then keep it across the move.
        interaction.current?.prepare({ ...p.interaction, active: false, clippedBoardHandoff: true,
          ...(retainedBoard ? { retainedBoardStandby: true, control: standbyControl } : {}) },
          p.pageId, p.view, p.dpr, p.rasterProfile, p.backend, p.settledDocument,
          { width: p.width, height: p.height }, p.overlay)
      } else if (!keepStandby && (!retainedBoard || !interaction.current?.isRetainedBoardStandby)) {
        interaction.current?.prepare(undefined, p.pageId, p.view, p.dpr, p.rasterProfile, p.backend)
      }
      pageTranslation.current?.bind()
    } else if (interactionStarted.current || p.settledDocument || p.interaction?.active) {
      interactionStarted.current = true
      interaction.current?.prepare(
        p.interaction,
        p.pageId,
        p.view,
        p.dpr,
        p.rasterProfile,
        p.backend,
        p.settledDocument,
        { width: p.width, height: p.height },
        p.overlay,
      )
    }
    if (!p.panGestureActive) cancelPanDelivery()
    if (atomicCanvas.current && presentation.current.setPanActive(!!p.panGestureActive)) {
      lastFrameSignature.current = ''
      lastSentFrame.current = null
    }
    repaint.current()
  }, [
    props.items,
    props.view,
    props.width,
    props.height,
    props.dpr,
    props.reuseSequence,
    props.progressiveBlurDragActive,
    props.interaction,
    props.settledDocument,
    props.pageId,
    props.backend,
    props.rasterProfile,
    props.sourceDocument,
    props.presentationEpoch,
    props.translationItems,
    props.clippedTranslationItems,
    props.allowPageTranslation,
    props.overlay,
    props.presentation,
    props.allowPanPreview,
    props.panGestureActive,
    props.preserveZoomBasis,
    props.zoomInputActive,
    props.panBacking,
  ])
  return (
    <div
      ref={host}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: props.width,
        height: props.height,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    />
  )
}

// Repeating unchanged DOMStringMap writes emits attribute mutation records for
// every frame. Compare the actual element so a newly mounted canvas is complete.
function writeFrameAttribute(el: HTMLCanvasElement, key: string, value: string) {
  if (el.dataset[key] !== value) el.dataset[key] = value
}
function updateFrameAttributes(el: HTMLCanvasElement, fields: Record<string, unknown>) {
  for (const key in fields) {
    if (Object.hasOwn(fields, key)) writeFrameAttribute(el, key, String(fields[key]))
  }
}
