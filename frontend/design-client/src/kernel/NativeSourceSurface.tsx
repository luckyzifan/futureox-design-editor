import { subscribeDesktopMemoryPressure } from './memory-pressure'
import { SourceTileCache } from './source-tile-cache'
import { displayTextureBudget } from './gpu/display-budget'
import {KERNEL_ERROR_CODES} from './error-codes'
import {incompleteWideBandCohort} from './source-display-band'
import {materialRegions,completeMaterialRegions,orderMaterialTiles,focalMaterialTiles,retainsVisibleMaterials} from './source-material-refinement'
import {sourcePageClip} from '../source-opening-preview'
import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {SourceOverviewHandoff,type OverviewMaterial} from './source-overview-handoff'
import {sourceOverviewWindow} from './source-overview-window'
import {desktopBridge,type SourceCanvasSnapshot} from '../desktop'
import {navigationOverview,nearOverviewTiles,overviewWarmBatch,panStripOverview,retainPannedTile,viewportExtendsPastPage} from './navigation-overview'
import {NAVIGATION_BACKING_BYTES} from './navigation-backing'
import type {CanvasCamera} from '../canvas-camera'
import {KernelClient,backendPreference,renderExecutionPolicy,type TileResult} from './client'
import {isSessionGpuUnavailable,shouldUseExactCpuFallback} from './cpu-fallback'
import {currentTileSchedulePolicy} from './tile-schedule-source'
import {canvasSamplingProfile} from './render-policy'
import {SourceViewportPlanner,backingCoversSettledSource,coveredSourceDetail,retainedZoomOut,retainedSourceReturn,improvesSourceZoom,visibleSourceDensity} from './source-viewport-plan'
import {zoomInCanShowReadyTile,zoomInPartialTiles} from './zoom-underlay'
import {acceptTranslatedCoverage,coverageBeyondBacking,releaseInFlightForDemand,retainInFlightTile,selectCoverageStack,sharperCoverageFrame,zoomInFramePastPlan} from './coverage-stack'
import {prioritizeUncoveredTiles} from './coverage-priority'
import {tileBatchPrepareViewport} from './tile-prepare-viewport'
import {nativeSourceBadgeText} from './native-source-status'
import {optionalPrefetchBatchLimit,type PowerSnapshot} from './power-policy'
import {currentPowerSnapshot,subscribePowerState} from './power-source'
import {yieldToHost} from './host-yield'
import {densityCertifiesDemand,settledCoverageChoice} from './frame-handoff'
import {acceptFrameClarity,type ViewportCoverage} from './frame-acceptance'
import {scheduleZoomRefine,type RefineFacts} from './zoom-refine-schedule'
import {NativeRenderAdmission,nativeRenderQueueFull,nativeRenderRequestSuperseded,selectNativeAdmissionFrameBudgetMs} from './native-render-admission'
import {previewCameraScaleWithinLimit,tileIntersectsView,tilePlacementAtView} from './tile-preview'
import {cpuTileBlitOrigin,pasteboardCoverageColor} from './cpu-tile-frame'
import {SourceRenderWork} from './source-render-work'
import {sourceTileRetirement,rememberSourceTier,zoomOutRetentionCohort,sourceTileRetentionLimit,SOURCE_TILE_RETENTION_BYTES} from './source-tile-retirement'
import {SourceQualityLadder,sourceRasterLimit} from './source-quality-ladder'
import {isCompilerSpatialBudget} from './preview-tiles'
import { outwardInteractionScale } from './interaction-adaptive-density'
import {useDevicePixelRatio} from './presentation'
import type {ResidentAcknowledgement} from './resident-presentation'
import type {ResidentFrame} from './gpu/resident-presenter'
import {tilesCoverBounds, type RasterTile} from './tile-cache'
import {createRenderDiagnostics,PREFIX} from '../../../design-desktop/src/render-terminal-diagnostics.mjs'
import {CameraReprojection,atomicPresentationContext,consumePresentationBitmap,subscribeCoalescedPan,type PanFollowOwner} from './camera-reprojection'
import {base64ToBytes} from '../shared/encoding'
import {rgba8ImageData} from './rgba8-image-data'

export type NativeSourceStatus={phase:'loading'|'refining'|'ready'|'limited'|'error';done:number;total:number;error?:string;sharp?:boolean;view?:CanvasCamera}
type Props={navigationInputOwner?:object;hover?:import('../source-hover-detail').SourceHoverHub;overviewBoxes?:readonly OverviewMaterial[];contentFrames?:readonly {x:number;y:number;width:number;height:number}[];hidden?:boolean;parked?:boolean;panGestureActive?:boolean;underlay?:import('../source-opening-preview').SourceThumbnailCoverage;clipPath?:string;source?:SourceCanvasSnapshot;warm?:boolean;wheelView?:CanvasCamera;view:CanvasCamera;width:number;height:number;suppressStatusBadge?:boolean;
  onStatus?:(status:NativeSourceStatus)=>void;onPresented?:(frame:ResidentAcknowledgement,complete:boolean,regions?:readonly OverviewMaterial[])=>void}
type Placement=RasterTile & {gpuTile:number}
type Tile=TileResult&{serial:number;used:number;lastSubmission:number;placement?:Placement}
const SOURCE_PIPELINE_TILES=2
const SETTLED_SOURCE_PIPELINE_TILES=8
const SOURCE_QUIET_MS=32
const SOURCE_PASTEBOARD = {
  backgroundColor:'#e6e8ec',
  backgroundImage:'repeating-conic-gradient(#dde0e6 0% 25%, #e6e8ec 0% 50%)',
  backgroundSize:'8px 8px',
}
// Wheel events can arrive several display frames apart. Keep advancing the
// active zoom ladder between events instead of repeatedly settling a gesture.
const SOURCE_WHEEL_QUIET_MS=100
function sourceQuietWindowMs(hz?: number) {
  if (typeof hz !== 'number' || !Number.isFinite(hz) || hz <= 60 || hz > 1000) return SOURCE_QUIET_MS
  return Math.max(16, Math.min(SOURCE_QUIET_MS, Math.ceil(2000 / hz)))
}
function sourceWheelQuietWindowMs(hz?: number) {
  if (typeof hz !== 'number' || !Number.isFinite(hz) || hz <= 60 || hz > 1000) return SOURCE_WHEEL_QUIET_MS
  return Math.max(48, Math.min(SOURCE_WHEEL_QUIET_MS, Math.ceil(6000 / hz)))
}

/** Same native compiler/GPU/presenter, with source ownership in place of a
 * whole JS document. Tiles and camera submissions stay outside React state. */
export function NativeSourceSurface(props:Props){
  const [cpuFallback,setCpuFallback]=useState(false)
  const useCpu=renderExecutionPolicy.cpuOnly||cpuFallback||isSessionGpuUnavailable()
  const dpr=useDevicePixelRatio()
  const profile=useMemo(()=>props.source&&canvasSamplingProfile(renderExecutionPolicy,props.source.rasterProfile,backendPreference(),props.source.colorManaged),[props.source?.rasterProfile,props.source?.colorManaged])
  const priorityWindow=useRef<ReturnType<typeof sourceOverviewWindow>>(undefined)
  const crop=profile==='figmaSubpixel'&&props.source?.colorManaged?sourceOverviewWindow(props.overviewBoxes,props.view,props.width,props.height,dpr,priorityWindow.current):undefined
  priorityWindow.current=crop
  const outer=useRef<HTMLDivElement>(null)
  const handoff=useMemo(()=>new SourceOverviewHandoff(),[])
  const host=useRef<HTMLDivElement>(null),latest=useRef(props),wake=useRef<()=>void>(()=>{}),syncBadge=useRef<()=>void>(()=>{})
  const mounted=useRef(false),parked=useRef<{client:KernelClient;owner:string}|undefined>(undefined)
  const warming=useRef<KernelClient|undefined>(undefined)
  const outsideScope=!!props.source?.materialKeys&&props.overviewBoxes?.some(b=>b.materialKey)&&!materialRegions(props.overviewBoxes,props,dpr).length
  const park=!!props.parked||!!outsideScope
  const density=useRef(dpr);density.current=dpr;latest.current=park?{...props,parked:true}:props
  useLayoutEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false;handoff.clear();warming.current?.dispose();warming.current=undefined;parked.current?.client.dispose();parked.current=undefined}
  },[])
  useLayoutEffect(()=>{
    if(!latest.current.source){
      if(latest.current.warm&&!warming.current&&!parked.current&&!useCpu&&!renderExecutionPolicy.hdrCompositing&&backendPreference()!=='webgl2'){
        const client=new KernelClient();warming.current=client
        void client.prepareSourceDisplay().catch(()=>{if(warming.current===client){warming.current=undefined;client.dispose()}})
      }
      return
    }
    if(latest.current.width<=0||latest.current.height<=0)return
    const source=latest.current.source,owner=JSON.stringify([source.owner,source.revision,source.rasterProfile,source.colorManaged])
    if(parked.current&&parked.current.owner!==owner){parked.current.client.dispose();parked.current=undefined}
    const client=parked.current?.client??warming.current??new KernelClient(),element=document.createElement('canvas'),badge=document.createElement('span')
    parked.current=undefined;warming.current=undefined
    // Host-reported AC/battery state caps optional prefetch only. AC, unknown
    // and a disabled host switch keep the existing batch exactly.
    let power:PowerSnapshot=currentPowerSnapshot()
    const stopPower=subscribePowerState(next=>{power=next})
    const stopNavigationInput=latest.current.navigationInputOwner?client.bindNavigationInput(latest.current.navigationInputOwner):undefined
    const diagnostics=createRenderDiagnostics({enabled:window.coreDesktop?.renderDiagnostics===true,session:Math.floor(Math.random()*1e12),sink:record=>console.log(PREFIX+JSON.stringify(record))})
    const preference=useCpu?'cpu':backendPreference()
    const profile=canvasSamplingProfile(renderExecutionPolicy,source.rasterProfile,preference,source.colorManaged)
    const overviewMode=!!latest.current.overviewBoxes
    const planner=new SourceViewportPlanner(profile,source.colorManaged,!!source.materialKeys,overviewMode,
      preference==='webgpu' && !renderExecutionPolicy.hdrCompositing && !!navigator.gpu &&
      !source.colorManaged && !source.materialKeys && !source.viewportSubset && source.nodes>=3000)
    const quality=new SourceQualityLadder()
    // Measured per-tile cost paces the batch below the kernel's gesture ceiling
    // only while the pressure signal holds; zero load keeps the kernel batch.
    const admission=new NativeRenderAdmission()
    let overview: ReturnType<typeof navigationOverview>
    let stripOverview: ReturnType<typeof panStripOverview>
    element.className='kernel-compositor native-source-content'
    element.setAttribute('aria-label','画布')
    Object.assign(element.style,{position:'absolute',inset:'0',pointerEvents:'none'})
    host.current!.append(element)
    const bitmapContext=useCpu ? null : atomicPresentationContext(element)
    const projection=new CameraReprojection(element,host.current!,()=>schedulePaint())
    projection.history.bind(source)
    let backing:ResidentAcknowledgement|undefined,completeBacking:ResidentAcknowledgement|undefined
    let certifiedBacking: ResidentAcknowledgement | undefined
    let retainedWorldScale=0
    let shownMaterials:readonly OverviewMaterial[]|undefined
    let partialMaterials:readonly OverviewMaterial[]|undefined
    let startupPreview: {scale:number} | undefined
    const surface=outer.current!
    let underlayCovers=false
    const project=(overrideView?:CanvasCamera)=>{
      const p=latest.current
      const view=overrideView??p.view
      if (startupPreview && !backing) {
        // The host PNG occupies the ordinary display canvas until its first
        // worker bitmap. Only real GPU acknowledgements can mark it ready.
        // A large zoom still shows that picture until the worker frame exists;
        // it is not certified past the preview ratio.
        element.style.visibility=''
        element.style.imageRendering='auto'
        element.dataset.previewUpscaleRejected=String(!previewCameraScaleWithinLimit(startupPreview.scale,view.zoom))
        const zoom=view.zoom/startupPreview.scale
        element.style.width=element.width*zoom+'px'
        element.style.height=element.height*zoom+'px'
        element.style.transformOrigin='0 0'
        element.style.transform='translate('+(view.x+source.bounds.x*view.zoom)+'px,'+(view.y+source.bounds.y*view.zoom)+'px)'
        return {active:true,changed:true}
      }
      const safeCssScale = !backing || view.zoom <= backing.view.zoom * 16
      const wantWillChange = (moving || Boolean(p.panGestureActive)) && !!backing && !!bitmapContext && safeCssScale ? 'transform' : ''
      if (element.style.willChange !== wantWillChange) element.style.willChange = wantWillChange
      const covers=!!backing && !!p.underlay?.current?.(view,p.width,p.height)
      if(covers!==underlayCovers){
        // The opening layer can sit below this surface. Its decoded pixels
        // must be visible when the native canvas gives way to that layer.
        underlayCovers=covers
        surface.style.backgroundColor=covers?'transparent':SOURCE_PASTEBOARD.backgroundColor
        surface.style.backgroundImage=covers?'none':SOURCE_PASTEBOARD.backgroundImage
      }
      // A complete full-source bitmap can cover the entire inward viewport.
      // This includes an accepted mosaic from the turnaround. Compare the
      // weakest actual raster density to the decoded source thumbnails.
      const finerNativeBacking=covers && backing && retainedWorldScale>0 &&
        !source.materialKeys && !source.viewportSubset && view.zoom>backing.view.zoom &&
        backingCoversSettledSource(backing,{view,width:p.width,height:p.height},density.current) &&
        p.underlay?.current?.(view,p.width,p.height,'all',retainedWorldScale)
      return projection.update(backing,view,p.width,p.height,!!bitmapContext,source.bounds,covers&&!finerNativeBacking)
    }
    // Imperative coalesced camera reprojection: follow 120/144/240 Hz trackpad
    // and pointer gestures directly on the GPU compositor layer before React
    // reconciliation commits, matching ResidentCompositeSurface.
    const stopCoalescedPan=subscribeCoalescedPan(latest.current.navigationInputOwner as PanFollowOwner | undefined, live=>{
      if(!alive||failed||suspended||latest.current.parked||(!backing&&!startupPreview))return
      project(live)
    })
    badge.className='kernel-status';badge.setAttribute('role','status');badge.setAttribute('aria-label','画布显示状态')
    Object.assign(badge.style,{position:'absolute',right:'14px',top:'var(--kernel-status-top, 12px)',fontSize:'11px',color:'#7b8190',zIndex:'5',...(latest.current.suppressStatusBadge?{opacity:'0'}:{})})
    outer.current!.append(badge)
    const history = import.meta.env.VITE_DESIGN_SOURCE_TILE_BYTES !== '0'
      ? new SourceTileCache<Tile>(Math.min(SOURCE_TILE_RETENTION_BYTES, Math.floor(displayTextureBudget(renderExecutionPolicy.gpuWorkingBudgetMiB) / 2)))
      : undefined
    const prefix=crypto.randomUUID(),cache=history ?? new Map<string,Tile>(),retired=new Map<number,number>()
    // A displayed bitmap can outlive evicted GPU tiles. Its geometry remains
    // needed to prove the next zoom frame preserves all visible detail.
    const submittedPlacements=new Map<number,{tiles:Placement[];wheel:boolean;outward:boolean;progressive:boolean;mixed:boolean;zoomUnderlay:boolean;regions?:OverviewMaterial[];view:CanvasCamera;width:number;height:number;dpr:number}>()
    const recentNative=new Map<number,Set<string>>()
    let zoomReturn: {scale:number;keys:ReadonlySet<string>}|undefined
    const returnReuse=import.meta.env.VITE_DESIGN_SOURCE_RETURN_REUSE!=='0'
    let deferredOutward='',wheelInterval=SOURCE_WHEEL_QUIET_MS
    let backingTiles:Placement[]=[]
    // Device pixels per world unit of the picture currently being stretched.
    // An accepted underlay frame records the closer camera, not that picture.
    let zoomBasisDensity=0
    let alive=true,initialized=false,running=false,failed=false,frameHandle=0,idleTimer:ReturnType<typeof setTimeout>|undefined
    let rejectedCamera:CanvasCamera|undefined
    let prefetchReady=''
    let seededOverview=false, nativeTileMs=0, queueFull=false, consecutiveQueueFull=0, lastInputAt=performance.now(), optionalNotBefore=0
    let optionalTimer:ReturnType<typeof setTimeout>|undefined
    let previewRequested=false, previewGeneration=0, previewTimer: ReturnType<typeof setTimeout> | undefined
    const skippedPrefetch=new Set<string>()
    const poseKey=()=>{const p=latest.current;return [p.view.x,p.view.y,p.view.zoom,p.width,p.height,density.current].join('/')}
    let qualityPose=poseKey()
    const demandKey=(inMotion=moving)=>[poseKey(),inMotion,quality.scale].join('/')
    let suspended=document.visibilityState==='hidden'
    let moving=false,serial=0,submission=0,acknowledged=0,tick=0,lastStatus='',lastStatusAt=-Infinity
    let lastZoom=latest.current.view.zoom,zoomingIn=false,lastZoomAt=-Infinity,continuousZoom=false,panned=false
    let coldBudget=1
    let priorView=latest.current.view,panHeld=!!latest.current.panGestureActive,translationFollow=false
    let cpuView:CanvasCamera|undefined
    // Density and phase are measured on this surface. Revision, camera and
    // coverage go through the shared receipt, so a stubbed version cannot
    // certify the frame. Older presentation sequences are dropped before this
    // helper, which is why the generation pair stays equal.
    const frameClarity=(sample:CanvasCamera|undefined,nativeDensity:boolean,nativePhase:boolean,coverage:ViewportCoverage)=>
      acceptFrameClarity({
        sampleRevision:source.revision,
        demandRevision:latest.current.source?.revision,
        sampleCamera:sample,
        demandCamera:latest.current.view,
        nativeDensity,nativePhase,coverage,
        generation:0,acceptedGeneration:0,
      })
    const pipelineFullSource=!!bitmapContext&&!source.materialKeys&&source.nodes>=3000
    // A coarse strip can contain the entire source and monopolize the raster
    // owner even at thumbnail density. Once large sources have visible
    // backing, the kernel schedule keeps the strip off the raster owner.
    const workQueue=new SourceRenderWork<RasterTile>(overviewMode||pipelineFullSource?SETTLED_SOURCE_PIPELINE_TILES:SOURCE_PIPELINE_TILES)
    let wanted:{id:string;sequence:number;view:CanvasCamera;width:number;height:number;dpr:number;scale:number;complete:boolean;mixed:boolean;demand:string;ready?:boolean;ids:Set<number>}|undefined
    const hover=latest.current.hover
    const pick:NonNullable<import('../source-hover-detail').SourceHoverHub['pick']>=(item,point,zoom,deep)=>{
      const p=latest.current
      const allowed=alive&&initialized&&p.source?.token===source.token&&!p.parked&&!p.hidden&&!p.panGestureActive&&!moving&&
        (!!backing||useCpu)&&zoom===p.view.zoom&&
        (!source.materialKeys||source.materialKeys.includes(item.key))&&(!shownMaterials||shownMaterials.some(m=>m.materialKey===item.key))
      if(!allowed)return
      return client.pickSource(source.token,{documentId:source.owner.documentId,stageId:source.stageId,rootId:item.id,point,zoom,deep})
    }
    if(hover){hover.pick=pick;hover.refresh?.()}
    let lastPhase:NativeSourceStatus['phase']='loading'
    const updateBadgeVisibility=()=>{
      const p=latest.current
      const quietOverview=!!p.overviewBoxes&&(!!backing||!!p.underlay?.current?.(p.view,p.width,p.height,'any'))
      badge.style.opacity=(p.suppressStatusBadge||quietOverview)&&lastPhase!=='error'&&lastPhase!=='limited'?'0':''
    }
    syncBadge.current=updateBadgeVisibility
    const emit=(status:NativeSourceStatus)=>{
      if(!alive)return
      lastPhase=status.phase
      const requested=latest.current.view.zoom*(backing?.dpr||density.current||1)
      const farTiles=backingTiles.some(tile=>!previewCameraScaleWithinLimit(tile.zoom,requested))
      const holed=!!backing?.preview||(backing?.previewGaps?.length??0)>0
      const live=latest.current.view,shown=useCpu?cpuView:backing?.view
      const nativeDensity=useCpu||backingTiles.length>0&&backingTiles.every(tile=>tile.zoom>=live.zoom*density.current*.999999)
      const nativePhase=!farTiles&&element.dataset.previewUpscaleRejected!=='true'
      const coverage:ViewportCoverage=partialMaterials?'partial':status.phase==='ready'&&!holed?'full':'uncovered'
      const sharp=frameClarity(shown,nativeDensity,nativePhase,coverage).screenReady
      const signature=`${status.phase}/${status.done}/${status.total}/${status.error??''}/${Number(farTiles)}/${Number(holed)}/${Number(sharp)}/${live.x}/${live.y}/${live.zoom}`,now=performance.now()
      // A single visible decoded board is enough to keep routine status quiet.
      // Reprojection and final receipts separately require full coverage.
      updateBadgeVisibility()
      if(signature===lastStatus)return
      // Same-camera refine chatter can wait. A zoom or pan must not keep the
      // previous camera's refining 3/4 on the badge after the view has moved.
      const sameCamera=lastStatus.endsWith(`/${live.x}/${live.y}/${live.zoom}`)
      if(status.phase==='refining'&&lastStatus.startsWith('refining/')&&sameCamera&&now-lastStatusAt<120)return
      lastStatus=signature;lastStatusAt=now
      const cpu=useCpu
      badge.textContent=nativeSourceBadgeText(status,{
        cpu, openingMaterial:source.openingMaterial!==undefined,
        previewRejected:element.dataset.previewUpscaleRejected==='true'||farTiles,
        holdingFrame:element.dataset.cameraReprojected==='true'||!!backing,
        holed:!!backing?.preview||(backing?.previewGaps?.length??0)>0,
      })
      badge.title=status.error??'当前视口完成全部瓦片与采样密度校验后显示清晰'
      diagnostics.record('viewport-state',{state:status.phase==='loading'?0:status.phase==='refining'?1:status.phase==='ready'?2:3,
        previewTiles:status.done,count:status.total,zoom:latest.current.view.zoom,dpr:density.current,
        width:latest.current.width,height:latest.current.height,sceneReady:initialized?1:0,finalComplete:status.phase==='ready'?1:0})
      if(status.phase==='ready'||status.phase==='error')diagnostics.flush()
      latest.current.onStatus?.({...status,sharp,view:{...live}})
      if(status.phase==='ready')hover?.refresh?.()
    }
    const fail=(error:unknown)=>{
      failed=true
      previewGeneration++;previewRequested=false;clearTimeout(previewTimer)
      const message=error instanceof Error?error.message:String(error)
      // Downgrade once to the exact CPU tile path on GPU/WebGPU unavailability,
      // device loss, or crash-loop errors instead of permanently bricking the canvas.
      if(!useCpu&&shouldUseExactCpuFallback(preference,error)){
        setCpuFallback(true)
        return
      }
      rejectedCamera=sourceRasterLimit(error)||/Invalid tile request|Invalid GPU (tile )?viewport|Invalid canvas raster density|Invalid Figma raster options|Figma sampling exceeds/.test(message)
        ?{...latest.current.view}:undefined
      emit({phase:'error',done:0,total:0,error:message})
    }
    const plan=(motion=moving)=>{
      const p=latest.current
      const planned=planner.plan(p.view,density.current,p.width,p.height,motion,quality.scale,continuousZoom,priorityWindow.current)
      if(source.viewportSubset&&p.overviewBoxes?.length&&planned.exact&&quality.scale===undefined&&
        source.colorManaged&&profile==='figmaSubpixel'&&planned.raster.scale<=1){
        const focus=focalMaterialTiles(p.overviewBoxes,p,density.current,planned.raster.phase)
        if(focus)return {...planned,p,tiles:focus,keys:new Set(focus.map(t=>t.key)),prefetch:[],prefetchKeys:new Set<string>(),focal:true}
      }
      return {...planned,p,focal:false}
    }
    const outwardCover=()=>source.materialKeys&&source.colorManaged&&profile==='figmaSubpixel'&&moving&&continuousZoom&&!zoomingIn&&backing&&bitmapContext&&
      deferredOutward!==demandKey()
      ?retainedZoomOut(cache.values(),latest.current.view,latest.current,density.current,backing.view.zoom*density.current>=8):undefined
    const requestOverview = async () => {
      const bridge = desktopBridge()?.largeDocument
      if (source.materialKeys || !alive || failed || previewRequested || !bitmapContext || !bridge?.canvasPreview || source.nodes<20000) return
      const generation=previewGeneration
      previewRequested = true
      try {
        const result = await bridge.canvasPreview({owner:source.owner,expectedRevision:source.revision,token:source.token})
        if (!alive || failed || generation!==previewGeneration) return
        if (result.status !== 'ok') return
        if (result.phase === 'pending') {
          previewTimer = setTimeout(()=>{ previewRequested=false; if(alive) void requestOverview() },250)
        } else if (result.phase === 'ready') {
          const bytes = base64ToBytes(result.png)
          const bitmap = await createImageBitmap(new Blob([bytes],{type:'image/png'}))
          try {
            if (!alive || failed || generation!==previewGeneration || bitmap.width!==result.width || bitmap.height!==result.height) return
            if (!backing) {
              consumePresentationBitmap(bitmapContext,element,bitmap)
              startupPreview={scale:result.scale}
              project()
              element.dataset.sourcePreview='overview'
              badge.textContent='源文件预览 · 正在精修'
              updateBadgeVisibility()
            } else if (projection.history.seed(source,source.bounds,bitmap,result.scale)) {
              seededOverview=true
              project(); schedulePaint()
            } else previewRequested=false
          } finally { bitmap.close() }
        }
      } catch { /* A failed optional thumbnail leaves native tile rendering available. */ }
    }
    void requestOverview()
    const release=()=>{
      const ids:number[]=[]
      for(const[id,after]of retired)if(after<=acknowledged){ids.push(id);retired.delete(id)}
      client.releasePresented(ids)

    }
    const retire=(tile:Tile)=>{
      if (tile.bitmap && !history?.owns(tile.bitmap)) tile.bitmap.close()
      if (tile.gpuTile == null || (history ? history.owns(tile.gpuTile)
        : [...cache.values()].some(other=>other!==tile&&other.gpuTile===tile.gpuTile))) return
      if(tile.gpuTile)retired.set(tile.gpuTile,Math.max(retired.get(tile.gpuTile)??0,tile.lastSubmission))
    }
    const cpuRepairs = new Set<string>()
    let repairDemand = '', repairTimer: ReturnType<typeof setTimeout> | undefined
    let cpuScratch: HTMLCanvasElement | undefined
    let cpuPasteboardPattern: CanvasPattern | null | undefined
    let cpuContext:CanvasRenderingContext2D|null=null
    if(useCpu){
      try{cpuContext=element.getContext('2d',{alpha:false})||element.getContext('2d')}catch{cpuContext=null}
    }
    const paintCpu=()=>{
      const {p,tiles,exact}=plan()
      if (!cpuContext) throw Error('CPU 显示画布不可用')
      const dpr=density.current
      const pixelWidth=Math.max(1,Math.ceil(p.width*dpr)),pixelHeight=Math.max(1,Math.ceil(p.height*dpr))
      if(cpuContext&&(element.width!==pixelWidth||element.height!==pixelHeight)){element.width=pixelWidth;element.height=pixelHeight}
      let drewStrip=false
      const pasteboard=viewportExtendsPastPage(source.bounds,p.view,p)
      if(cpuContext){
        cpuContext.setTransform(1,0,0,1,0,0)
        cpuContext.fillStyle=SOURCE_PASTEBOARD.backgroundColor
        cpuContext.fillRect(0,0,element.width,element.height)
        const visible=[...cache.values()].filter(tile=>tile.cpuDivisor!==0 && tileIntersectsView(tile,p.view,p))
          .sort((a,b)=>a.zoom/(a.cpuDivisor||1)-b.zoom/(b.cpuDivisor||1)||a.used-b.used)
        drewStrip=visible.some(tile=>stripOverview?.tiles.some(base=>base.key===tile.key))||pasteboard
        for(const tile of visible){
          tile.used=++tick
          const place=tilePlacementAtView(tile,p.view), divisor=tile.cpuDivisor || 1
          const dx=place.left*dpr,dy=place.top*dpr,dw=place.width*dpr,dh=place.height*dpr
          const sw=tile.width/divisor,sh=tile.height/divisor
          if(tile.bitmap)cpuContext.drawImage(tile.bitmap,0,0,sw,sh,dx,dy,dw,dh)
          else if(tile.bytes?.length===Math.ceil(sw)*Math.ceil(sh)*4){
            const iw=Math.ceil(sw), ih=Math.ceil(sh)
            const pixels=rgba8ImageData(tile.bytes,iw,ih)
            if (divisor===1 && Math.abs(dw-iw)<0.5 && Math.abs(dh-ih)<0.5) {
              const origin=cpuTileBlitOrigin(dx,dy)
              cpuContext.putImageData(pixels,origin.x,origin.y)
              continue
            }
            cpuScratch ??= document.createElement('canvas')
            cpuScratch.width=iw;cpuScratch.height=ih
            const ctx=cpuScratch.getContext('2d')
            if (!ctx) throw Error('CPU 瓦片不可用')
            ctx.putImageData(pixels,0,0)
            cpuContext.drawImage(cpuScratch,0,0,sw,sh,dx,dy,dw,dh)
          }
        }
        // putImageData ignores clipping and writes the page background (#f5f5f5)
        // across any viewport tile. Repaint outside the artboard afterwards so
        // that gray cannot stay in the pan strip. The opening SVG carries the
        // same field underneath, in case this canvas is not the top layer.
        const frames=latest.current.contentFrames?.filter(box=>box.width>0&&box.height>0)
        const boxes=frames?.length?frames:[source.bounds]
        if(pasteboard&&boxes.length){
          const z=p.view.zoom
          let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity
          for(const box of boxes){
            x0=Math.min(x0,(box.x*z+p.view.x)*dpr)
            y0=Math.min(y0,(box.y*z+p.view.y)*dpr)
            x1=Math.max(x1,((box.x+box.width)*z+p.view.x)*dpr)
            y1=Math.max(y1,((box.y+box.height)*z+p.view.y)*dpr)
          }
          const left=Math.max(0,Math.floor(x0)),top=Math.max(0,Math.floor(y0))
          const right=Math.min(pixelWidth,Math.ceil(x1)),bottom=Math.min(pixelHeight,Math.ceil(y1))
          const cell=8
          if (cpuPasteboardPattern === undefined && typeof document !== 'undefined') {
            const tile = document.createElement('canvas')
            tile.width = cell * 2; tile.height = cell * 2
            const tctx = tile.getContext('2d')
            if (tctx && typeof cpuContext.createPattern === 'function') {
              tctx.fillStyle = pasteboardCoverageColor(0, 0, cell); tctx.fillRect(0, 0, cell, cell); tctx.fillRect(cell, cell, cell, cell)
              tctx.fillStyle = pasteboardCoverageColor(cell, 0, cell); tctx.fillRect(cell, 0, cell, cell); tctx.fillRect(0, cell, cell, cell)
              cpuPasteboardPattern = cpuContext.createPattern(tile, 'repeat')
            } else {
              cpuPasteboardPattern = null
            }
          }
          const stamp=(x:number,y:number,w:number,h:number)=>{
            if(w<=0||h<=0)return
            if(cpuPasteboardPattern){
              cpuContext.fillStyle=cpuPasteboardPattern
              cpuContext.fillRect(x,y,w,h)
              return
            }
            for(let yy=y;yy<y+h;yy+=cell)for(let xx=x;xx<x+w;xx+=cell){
              cpuContext.fillStyle=pasteboardCoverageColor(xx,yy,cell)
              cpuContext.fillRect(xx,yy,Math.min(cell,x+w-xx),Math.min(cell,y+h-yy))
            }
          }
          stamp(0,0,pixelWidth,top)
          stamp(0,bottom,pixelWidth,pixelHeight-bottom)
          stamp(0,top,left,bottom-top)
          stamp(right,top,pixelWidth-right,bottom-top)
        }
      }
      const keys=new Set(tiles.map(tile=>tile.key))
      const keep=sourceTileRetentionLimit(tiles.length).count
      const cohort=returnReuse?zoomOutRetentionCohort(recentNative,p.view.zoom*dpr):undefined
      for(const tile of cache.size>keep || history?.underPressure ? sourceTileRetirement(cache.values(),recentNative.values(),false,cohort) : []){
        if(cache.size<=keep && !history?.underPressure)break
        if(cache.size<=keep && tileIntersectsView(tile,p.view,p))continue
        if(keys.has(tile.key) || overview?.tiles.some(base=>base.key===tile.key) || stripOverview?.tiles.some(base=>base.key===tile.key))continue
        cache.delete(tile.key);retire(tile)
      }
      const done=tiles.filter(tile=>cache.has(tile.key) && (cache.get(tile.key)?.cpuDivisor ?? 1)===1).length
      const complete=exact && done===tiles.length && tiles.length>0
      const panned=!!cpuView&&cpuView.zoom===p.view.zoom&&(cpuView.x!==p.view.x||cpuView.y!==p.view.y)
      if(panned&&(drewStrip||pasteboard)){
        element.dataset.sourceCoverageExtend='pan'
        const surface=element.parentElement?.parentElement
        if(surface)surface.dataset.sourceCoverageExtend='pan'
      }
      if(complete&&returnReuse)rememberSourceTier(recentNative,p.view.zoom*dpr,new Set(tiles.map(tile=>tile.key)))
      if(drewStrip||complete)cpuView={...p.view}
      const cpuFar=backingTiles.some(tile=>!previewCameraScaleWithinLimit(tile.zoom,p.view.zoom*(backing?.dpr||density.current||1)))
      const cpuReady=complete&&frameClarity(cpuView,true,!cpuFar&&element.dataset.previewUpscaleRejected!=='true',partialMaterials?'partial':'full').screenReady
      if(drewStrip||complete){
        // CPU never receives a GPU acknowledgement, so the opening thumbnail
        // stayed on top and the pasteboard remained the workspace gray.
        // The bitmap can exist before camera, revision, density and phase all
        // match; that receipt stays incomplete.
        latest.current.onPresented?.({view:{...p.view},width:p.width,height:p.height,dpr,interaction:false,ids:[],preview:!complete},cpuReady,cpuReady?p.overviewBoxes:undefined)
      }
      emit(cpuReady?{phase:'ready',done,total:tiles.length}:{phase:'refining',done,total:tiles.length})
      if (!moving && !complete && done<tiles.length && tiles.every(tile=>cache.has(tile.key)) && repairDemand!==demandKey()) {
        clearTimeout(repairTimer)
        repairDemand=demandKey()
        repairTimer=setTimeout(()=>{
          if (!alive || suspended || moving || repairDemand!==demandKey()) return
          for(const tile of tiles) if ((cache.get(tile.key)?.cpuDivisor ?? 1)!==1) cpuRepairs.add(tile.key)
          void run()
        },180)
      }
    }
    const paint=()=>{
      frameHandle=0
      if(!alive||!initialized||failed||suspended||latest.current.parked)return
      if(useCpu){try{paintCpu()}catch(error){fail(error)};return}
      try{
        const {p,ratio,tiles,keys,exact,raster,focal}=plan()
        const residentPlan: Tile[]=[]
        for(const tile of tiles){const hit=cache.get(tile.key);if(hit)residentPlan.push(hit)}
        const done=residentPlan.length
        const complete=done===tiles.length&&exact&&!focal
        if(window.coreDesktop?.renderDiagnostics){
          element.dataset.sourceDemandScale=String(raster.scale)
          element.dataset.sourceDemandZoom=String(p.view.zoom)
          element.dataset.sourceMoving=String(moving)
        }
        project()
        // This is an evictable history allowance, never a source-size refusal.
        const keep=sourceTileRetentionLimit(tiles.length).count
        const preferLast=import.meta.env.VITE_DESIGN_SOURCE_RETURN_PRIORITY!=='0' && moving &&
          !!p.overviewBoxes && !!source.materialKeys && raster.scale<=1
        const wider=returnReuse?zoomOutRetentionCohort(recentNative,p.view.zoom*density.current):undefined
        for(const tile of cache.size>keep || history?.underPressure ? sourceTileRetirement(cache.values(),recentNative.values(),preferLast,wider,zoomReturn?.keys):[]){
          if(cache.size<=keep && !history?.underPressure)break
          if(cache.size<=keep && (tile.lastSubmission>acknowledged || tileIntersectsView(tile,p.view,p)))continue
          if(keys.has(tile.key) || overview?.tiles.some(base=>base.key===tile.key) || stripOverview?.tiles.some(base=>base.key===tile.key))continue
          cache.delete(tile.key);retire(tile)
        }
        release()
        const wheel=!!(source.materialKeys && backing && !partialMaterials && bitmapContext && quality.scale===undefined &&
          (moving&&continuousZoom&&zoomingIn || overviewMode&&exact&&p.view.zoom>=backing.view.zoom))
        const refining=done<tiles.length
        // A zoom-out can already be covered by the native return
        // cohort plus newly arrived edge tiles. Present that complete mosaic
        // while the current phase refines; its receipt stays preview-only.
        const returned=returnReuse&&refining&&source.materialKeys&&backing&&bitmapContext&&!partialMaterials&&
          !zoomingIn&&backing.view.zoom>p.view.zoom&&quality.scale===undefined
          ?retainedSourceReturn(cache.values(),p.view,p,ratio,p.view.zoom*ratio>=8):undefined
        // A zoom-out must not wait for the whole target lattice. Publish the
        // coarse overview together with any sharper residents as soon as that
        // union covers the viewport; until then the previous image stays.
        const residentTiles = (requirePlacement: boolean) => {
          const out: Tile[] = []
          for (const tile of cache.values()) {
            if (requirePlacement ? (tile.gpuTile && tile.placement) : tile.gpuTile != null) out.push(tile)
          }
          return out
        }
        const continuityCover=()=>{
          if(!bitmapContext)return
          const resident=residentTiles(true)
          const shown=backing
          // No bitmap yet. A page tile that already covers the viewport,
          // including pasteboard, is the picture. Waiting for the artboard
          // lattice is what leaves the rest of the screen #f5f5f5.
          if(!shown)return selectCoverageStack(resident,p.view,p,48)
          // Pan and zoom-out both expose world outside the cropped bitmap.
          // Coarser residents already in cache have to be drawn there; CSS
          // only shifts the crop and fills the rest with the canvas gray.
          const translated=p.view.zoom===shown.view.zoom&&(p.view.x!==shown.view.x||p.view.y!==shown.view.y)
          if(!moving&&!translated&&!(shown.view.zoom>p.view.zoom))return
          return coverageBeyondBacking(resident,p.view,p,{view:shown.view,width:shown.width,height:shown.height},48,shown.view.zoom>p.view.zoom)
        }
        const translatedNow=!!backing&&backing.view.zoom===p.view.zoom&&(backing.view.x!==p.view.x||backing.view.y!==p.view.y)
        // A same-zoom pan has to publish the coarse page tile even when the
        // planner still calls the artboard lattice complete. Otherwise the
        // cropped bitmap only shifts and the new strip stays #f5f5f5.
        const stored=(refining||translatedNow)?outwardCover()??returned??continuityCover():undefined
        // A ready finer tile has to land on this frame. Waiting for the whole
        // lattice is what leaves the low-density bitmap stretched across it.
        // This reads the cache only. It does not start a page raster.
        const planIsNative=!refining&&densityCertifiesDemand(residentPlan,p.view.zoom*ratio)
        // While the lattice is in flight, any twice-finer cached region can
        // replace the stretched backing. Once that lattice is cached it is
        // still not the current camera: keep a finer resident in the same
        // frame instead of publishing only the coarse plan. A lattice that
        // already certifies native density is left alone.
        // A full-source viewport can take seconds to finish its exact tiles.
        // After input stops, keep replacing the coarse backing region by
        // region wherever the still-resident tiles cover the whole viewport.
        const atomicViewportRefine=import.meta.env.VITE_DESIGN_ATOMIC_VIEWPORT_REFINE!=='0'
        const settledDetail=!atomicViewportRefine&&!moving&&exact&&refining&&!source.materialKeys&&!source.viewportSubset &&
          !(backing && !previewCameraScaleWithinLimit(backing.view.zoom, p.view.zoom)) &&
          (zoomingIn||pipelineFullSource&&translationFollow)
        const wantSharper=(moving&&continuousZoom&&zoomingIn||settledDetail)&&backing&&bitmapContext&&!focal&&!planIsNative
        const promoted=wantSharper?(refining?sharperCoverageFrame(cache.values(),backingTiles,p.view,p):zoomInFramePastPlan(cache.values(),backingTiles,p.view,p,raster.scale)):undefined
        // The retained bitmap can outlive the tiles that produced it. A finer
        // tile then has nothing cached to union with, and the old picture
        // stays stretched across the whole view. Publish that tile as soon as
        // the camera is closer. Waiting for the preview-ratio stretch left a
        // finished high-density region off screen. The presenter resamples
        // the original picture once underneath it. This does not start a
        // smaller raster, and a partial stack is still not screen-ready.
        const inwardHold=!!backing && moving && continuousZoom && zoomingIn && zoomInCanShowReadyTile(backing.view.zoom,p.view.zoom)
        const partialZoom=!promoted && inwardHold ? zoomInPartialTiles(residentTiles(false),backingTiles,p.view,{width:p.width,height:p.height,dpr:ratio},zoomBasisDensity) : undefined
        let visible:Tile[],partialTiles:Tile[]|undefined,regions:OverviewMaterial[]|undefined
        if(!promoted&&!stored&&(refining||focal)&&done&&exact&&p.overviewBoxes?.length&&bitmapContext&&(!backing||partialMaterials||focal)){
          const ready=residentPlan
          const certified=completeMaterialRegions(materialRegions(p.overviewBoxes,p,ratio),ready,raster.scale)
          if(certified.length&&retainsVisibleMaterials(partialMaterials,certified,p,ratio)){
            regions=certified.map(r=>r.material);partialTiles=ready
          }
        }
        // A focal material cohort is not screen-ready until its own regions
        // certify. A tile that is already finer than the stretched picture can
        // still paint its rectangle; the rest of the picture stays the hold.
        if(focal&&!partialTiles&&!promoted&&!partialZoom?.length){emit({phase:'refining',done,total:tiles.length});return}
        // Planner completeness is not the sample on screen. A return pan can
        // still be holding 3200% residents while the cached lattice is the
        // current density. Publishing those residents as ready leaves sharp
        // false. An in-range pasteboard strip is unchanged.
        let certify=complete,continuity=!!stored
        if(partialTiles){visible=partialTiles}
        else if(stored){
          const choice=settledCoverageChoice({stored,exact:residentPlan,exactComplete:complete,targetScale:p.view.zoom*ratio})
          visible=choice.tiles as Tile[]
          certify=choice.certify
          continuity=choice.continuity
        }
        else if(promoted){visible=promoted;if(!refining)certify=false}
        else if(refining && wheel){
          // An immutable lower rung can cover the rest of the new viewport.
          // Submit only a complete mosaic with genuinely sharper source pixels.
          // One ready tile that does not cover still replaces the part of the
          // stretched picture it owns.
          const mosaic=coveredSourceDetail(cache.values(),p,backingTiles,p.view.zoom*ratio>=8)
          if(mosaic)visible=mosaic
          else if(partialZoom?.length)visible=partialZoom
          else{emit({phase:'refining',done,total:tiles.length});return}
        }else if(partialZoom?.length){visible=partialZoom
        }else{
          if(!tiles.length || refining){emit({phase:'refining',done,total:tiles.length});return}
          visible=tiles.map(tile=>cache.get(tile.key)!)
        }
        const demand=demandKey(), ids=new Set(visible.map(tile=>tile.gpuTile!))
        const previous=wanted
        if(regions&&previous?.demand===demand){
          const last=submittedPlacements.get(previous.sequence)?.regions??partialMaterials
          if(last&&last.length===regions.length&&last.every(old=>regions!.some(r=>r.materialKey===old.materialKey)))return
        }
        const mixed=refining||(continuity&&!certify&&certify!==complete)
        // A completed native frame can arrive before the navigation idle timer.
        // Only the scheduling mode changes when that exact view settles.
        const settledMotionFrame = !moving && previous?.ready && previous.id === backing?.presentationId &&
          previous.demand === demandKey(true) && !p.hidden && p.source?.token === source.token &&
          p.source.revision === source.revision && element.dataset.cameraReprojected !== 'true'
        if(previous && (previous.demand===demand || settledMotionFrame) && previous.complete===certify && previous.mixed===mixed && previous.scale===raster.scale &&
            previous.ids.size===ids.size && [...ids].every(tile=>previous.ids.has(tile))){
          // A round trip without an intervening bitmap can make the last
          // certified frame current again after navigation reset its status.
          // Restore the status of that displayed frame without submitting it.
          if (certify && !mixed && (settledMotionFrame || (certifiedBacking && backing === certifiedBacking &&
              certifiedBacking.presentationId === previous.id)) && !p.hidden &&
              p.source?.token === source.token && p.source.revision === source.revision &&
              element.dataset.cameraReprojected !== 'true') {
            emit({phase:'ready',done,total:tiles.length})
          }
          return
        }
        const sequence=++submission,id=`${prefix}:${sequence}`
        for(const tile of visible){tile.lastSubmission=sequence;tile.used=++tick}
        const pictureDensity=zoomBasisDensity>0?zoomBasisDensity:(backing?backing.view.zoom*ratio:0)
        const zoomUnderlay=!!backing && inwardHold && visible.some(tile=>tile.zoom>pictureDensity*(1+1e-9))
        submittedPlacements.set(sequence,{tiles:visible.map(t=>t.placement!),wheel:wheel||!!promoted,outward:continuity,
          progressive:!!promoted&&settledDetail,zoomUnderlay,mixed,regions,view:{...p.view},width:p.width,height:p.height,dpr:ratio})
        if(submittedPlacements.size>32)submittedPlacements.delete(submittedPlacements.keys().next().value!)
        const items:ResidentFrame['items']=visible.map(tile=>({active:true,layer:promoted?1:(exact&&keys.has(tile.key)?4:1),
          tile:{key:tile.key,serial:tile.serial,gpuTile:tile.gpuTile!,x:tile.x,y:tile.y,width:tile.width,height:tile.height,zoom:tile.zoom,phaseX:tile.phaseX,phaseY:tile.phaseY}}))
        wanted={id,sequence,view:{...p.view},width:p.width,height:p.height,dpr:ratio,scale:raster.scale,complete:certify,mixed,demand,ids}
        if(backing&&backing.view.zoom===p.view.zoom&&(backing.view.x!==p.view.x||backing.view.y!==p.view.y))
          element.dataset.sourceCoverageExtend='pan'
        const sourcePanGesture = (Boolean(p.panGestureActive) && !!backing && backing.view.zoom === p.view.zoom &&
          (backing.view.x !== p.view.x || backing.view.y !== p.view.y)) || undefined
        // The presenter independently checks actual textures and physical coverage.
        emit({phase:'refining',done,total:tiles.length})
        client.present({presentationId:id,view:p.view,width:p.width,height:p.height,dpr:ratio,items,allowBackground:!refining,...(sourcePanGesture?{panGesture:true}:{}),...(zoomUnderlay?{zoomUnderlay:true}:{}),...(regions?{cameraPreview:{anchor:visible[0].gpuTile!}}:{})})
      }catch(error){fail(error)}
    }
    const schedulePaint=()=>{if(alive&&!frameHandle)frameHandle=requestAnimationFrame(paint)}
    const stopHistoryPressure = history && subscribeDesktopMemoryPressure(desktopBridge()?.memory, () => {
      if (alive && history.pressure()) schedulePaint()
    })
    const receive=(tile:TileResult)=>{
      if(!alive){tile.bitmap?.close();if(tile.gpuTile)client.releasePresented([tile.gpuTile]);return}
      if(tile.gpuTile==null&&!(useCpu&&(tile.bitmap||tile.bytes?.length||tile.cpuDivisor===0))){tile.bitmap?.close();throw Error('完整源画布尚未取得 GPU 显示纹理')}
      const {key,x,y,width,height,zoom,phaseX,phaseY,gutter,gpuTile}=tile
      const placement=gpuTile==null?undefined:{key,x,y,width,height,zoom,phaseX,phaseY,gutter,gpuTile}
      const old=cache.get(tile.key)
      const sameGpu=old!=null&&old.gpuTile!=null&&old.gpuTile===tile.gpuTile
      if(!history&&old&&!sameGpu)retire(old)
      const lastSubmission = sameGpu && old ? old.lastSubmission :
        history && tile.gpuTile != null ? (retired.get(tile.gpuTile) ?? 0) : 0
      if(tile.gpuTile!=null)retired.delete(tile.gpuTile)
      cache.set(tile.key,{...tile,placement,serial:sameGpu&&old?old.serial:++serial,used:++tick,lastSubmission})
      if(history&&old)retire(old)
      if(!tile.prefetch && plan().tiles.every(t=>cache.has(t.key))){
        cancelAnimationFrame(frameHandle)
        paint()
      }else if(!tile.prefetch || tileIntersectsView(tile,latest.current.view,latest.current))schedulePaint()
    }
    const releaseIncompleteWideBand=()=>{
      // Settled only. A moving zoom still wants the wide bands. Once some of
      // those bands are cached and a wide one is not, the same raster continues
      // as the ordinary lattice. Forcing sharp, or painting a coarser frame
      // over the hole, is not this handoff.
      if(moving||!source.materialKeys||source.viewportSubset)return false
      const settled=plan(false)
      if(!settled.exact)return false
      const cohort=settled.tiles.map(tile=>({width:tile.width,height:tile.height,cached:cache.has(tile.key)}))
      if(!incompleteWideBandCohort(cohort))return false
      return planner.retryNativeCoverage(settled.p.view,settled.ratio,settled.p.width,settled.p.height)
    }
    const tileStillNeeded=(tile:RasterTile,next:ReturnType<typeof plan>,settling:boolean,keepPlanned:boolean)=>{
      const missing=next.tiles.some(item=>!cache.has(item.key))
      if(stripOverview?.tiles.some(base=>base.key===tile.key))return true
      if(overview?.tiles.some(base=>base.key===tile.key))return !moving
      if(tile.prefetch)return next.keys.has(tile.key)||!missing&&next.prefetchKeys.has(tile.key)
      if(releaseInFlightForDemand(tile,{scale:next.raster.scale,keys:next.keys,tiles:next.tiles,missing}))return false
      // Settling keeps the exact key even when its rect test is stale. A live
      // batch still drops an off-screen neighbour so the visible tile can finish.
      if(keepPlanned&&next.keys.has(tile.key))return true
      // During an outward pan, a previous tile may still intersect the camera
      // at a nearby density while its entire visible span is already painted.
      // Give the latest missing lattice the slot. A tile that fills a real
      // hole still survives, and accepted textures keep their ownership.
      const fillingPan=missing&&moving&&translationFollow&&panned&&!zoomingIn
      return retainInFlightTile(tile,next.p.view,next.p,cache.values(),next.keys,next.prefetchKeys,
        zoomingIn&&continuousZoom,next.raster.scale,settling||fillingPan)
    }
    const updateWorkDemand=()=>{
      if(!moving)releaseIncompleteWideBand()
      if(workQueue.current?.pending.size){
        const next=plan()
        // Returning to an exact, fully resident viewport leaves no missing
        // pixel for this batch to repair. Its old density may still be within
        // the ordinary 2x reuse window, but finishing it only delays later
        // input. Cancel preview work without retiring any accepted texture.
        const covered=next.exact&&next.tiles.every(tile=>cache.has(tile.key) && (cache.get(tile.key)?.cpuDivisor ?? 1)===1)
        // Completed tiles no longer hold the batch's camera lease. Cancel if
        // either remaining tile would delay the current viewport with old work.
        const optional=[...workQueue.current.pending.values()].every(tile=>tile.prefetch===true)
        workQueue.demand(covered&&!optional,tile=>tileStillNeeded(tile,next,false,false))
      }
    }
    const decideRefine=(planned:ReturnType<typeof plan>,mode:'run'|'wake')=>{
      const {p,ratio,raster,tiles,prefetch,exact}=planned
      const missing:RasterTile[]=[]
      let shownCount=0
      for(const tile of tiles){
        const cached=cache.has(tile.key)
        if(!cached||cpuRepairs.has(tile.key))missing.push(tile)
        if(cached&&tileIntersectsView(tile,p.view,p))shownCount++
      }
      const panWorld={x:-p.view.x/p.view.zoom,y:-p.view.y/p.view.zoom,width:p.width/p.view.zoom,height:p.height/p.view.zoom}
      let residentsCover=false
      if(translationFollow){
        // The kernel only reads the residents-cover flag in its translation
        // follow branch; skip the cache sweep when an ordinary move cannot use it.
        const panResidents:Tile[]=[]
        for(const tile of cache.values())
          if((tile.gpuTile!=null||!!tile.bytes?.byteLength)&&tileIntersectsView(tile,p.view,p))panResidents.push(tile)
        residentsCover=panResidents.length>0&&tilesCoverBounds(panResidents,panWorld)
      }
      const translated=!!backing&&backing.view.zoom===p.view.zoom&&(backing.view.x!==p.view.x||backing.view.y!==p.view.y)
      // A hidden overview already has a decoded thumbnail. Its navigation strip
      // would block the exact material tiles needed to reveal this surface.
      const hiddenOverview=overviewMode&&p.hidden&&bitmapContext&&!p.panGestureActive
      const firstNative=!useCpu&&(!source.materialKeys||!!hiddenOverview)&&source.openingMaterial===undefined&&
        source.revision===0&&!backing&&!moving&&!continuousZoom&&!!p.underlay?.current?.(p.view,p.width,p.height,'any')
      const costlyOverview=!!(seededOverview&&projection.history.completeFrame&&nativeTileMs>SOURCE_QUIET_MS)
      const nextOptional=Math.max(optionalNotBefore,source.materialKeys?lastInputAt+200:0,costlyOverview?lastInputAt+Math.min(nativeTileMs,1000):0)
      const wake=mode==='wake'
      stripOverview=undefined
      const staged={overview:[] as Array<RasterTile&{prefetch:true}>,prefetch:[] as RasterTile[]}
      const facts:RefineFacts={
        moving,continuousZoom,zoomingIn,panned,translated,translationFollow,firstNative,
        cpuOnly:useCpu,residentsCover,hasBacking:!!backing,
        outwardCover:false,outwardKnown:wake,materialKeys:!!source.materialKeys,
        prefetchNotReady:prefetchReady!==demandKey(),overviewMode,pipelineFullSource,exactLattice:exact,
        canBuildStrip:!!(bitmapContext||useCpu),
        hasStrip:false,stripCached:false,pasteboard:false,stripMeasured:false,
        overviewSupplied:wake,prefetchSupplied:wake,overviewReady:!!overview,costlyOverview,overviewIsCold:false,
        exactMissing:missing.length,overviewCandidates:0,prefetchMissing:0,
        optionalDelayMs:missing.length===0?nextOptional-performance.now():0,
        rasterScale:raster.scale,shownCount,tileCount:tiles.length,coldBudget,
        sourceNodes:source.nodes,sourceWidth:source.bounds.width,sourceHeight:source.bounds.height,
      }
      const decision=scheduleZoomRefine(facts,{
        measureStrip(){
          const strip=bitmapContext||useCpu?panStripOverview(source.bounds,p.view,p):undefined
          const tile=strip?.tiles[0]
          if(!tile||skippedPrefetch.has(tile.key)){stripOverview=undefined;return {hasStrip:false,stripCached:false,pasteboard:false}}
          stripOverview=strip
          return {hasStrip:true,stripCached:cache.has(tile.key),pasteboard:viewportExtendsPastPage(source.bounds,p.view,p)}
        },
        outwardCover:()=>!!outwardCover(),
        overviewCandidates(kind){
          if(wake)return 0
          if(!overview)overview=navigationOverview(source.bounds,1,source.nodes)
          if(!overview)return 0
          const warm=overviewWarmBatch(overview.tiles,p.view,p.width,p.height,tile=>!cache.has(tile.key)&&!skippedPrefetch.has(tile.key))
          staged.overview=(kind==='cold'?warm.slice(0,1):warm).map(tile=>({...tile,prefetch:true as const}))
          return staged.overview.length
        },
        prefetchCount(){
          if(wake || history?.underPressure)return 0
          staged.prefetch=prefetch.filter(tile=>!cache.has(tile.key)&&!skippedPrefetch.has(tile.key))
          return staged.prefetch.length
        },
      })
      return {decision,missing,panWorld,translated,p,ratio,raster,tiles,exact,staged}
    }
    let prepareViewportCache:{tiles:readonly RasterTile[];x:number;y:number;zoom:number;guard:ReturnType<typeof tileBatchPrepareViewport>}|undefined
    const batchPrepareViewport=(decision:ReturnType<typeof scheduleZoomRefine>,tiles:readonly RasterTile[],batch:readonly RasterTile[],camera:CanvasCamera)=>{
      if(decision.suppressPrepare)return tileBatchPrepareViewport([], [], batch, camera)
      if(decision.cohort!=='exact'||!tiles.length)return tileBatchPrepareViewport(tiles, [], batch, camera)
      // Every exact cohort batch is a subset of the full plan tiles, so the
      // union guard only depends on that stable plan and camera. Reuse it
      // across batches instead of rescanning every planned tile each time.
      const cached=prepareViewportCache
      if(cached&&cached.tiles===tiles&&cached.x===camera.x&&cached.y===camera.y&&cached.zoom===camera.zoom)return cached.guard
      const guard=tileBatchPrepareViewport(tiles, [], batch, camera)
      prepareViewportCache={tiles,x:camera.x,y:camera.y,zoom:camera.zoom,guard}
      return guard
    }
    const run=async()=>{
      if(!alive||!initialized||running||failed||suspended||latest.current.parked)return
      running=true
      try{
        while(alive&&!failed&&!suspended&&!latest.current.parked){
          // One kernel schedule. Exact holes do not plan a page overview.
          // Continuous zoom-out does not take the strip: that page held the
          // only raster owner. The quiet strip still waits for exact tiles.
          const {decision,missing,panWorld,translated,p,ratio,raster,tiles,staged}=decideRefine(plan(),'run')
          const optional=missing.length===0
          // Battery hosts lower only the optional prefetch burst. Exact work
          // and every AC/unknown host keep the kernel's schedule unchanged.
          const policyLimit=optional&&power.state==='battery'&&power.adaptive
            ?optionalPrefetchBatchLimit(decision.batchLimit,power):decision.batchLimit
          element.dataset.refineTrace=decision.trace
          element.dataset.refineCohort=decision.cohort
          element.dataset.refineRelease='0'
          if(decision.gate==='paint'){schedulePaint();break}
          if(decision.gate==='defer'){
            clearTimeout(optionalTimer)
            optionalTimer=setTimeout(()=>{ if(alive && !suspended) void run() },Math.ceil(decision.delayMs))
            break
          }
          if(decision.gate!=='schedule')break
          // Measured per-tile cost and the queued plan depth pace the admission
          // below the kernel's semantic ceiling. This only sizes the batch; the
          // same plan keeps every tile across the following loops.
          const schedulePolicy=currentTileSchedulePolicy()
          const frameBudgetMs=selectNativeAdmissionFrameBudgetMs(
            schedulePolicy.displayFrequencyHz,
            schedulePolicy.tileFrameBudgetMs,
          )
          const batchLimit=admission.limit(policyLimit,{tileMs:nativeTileMs,queueDepth:missing.length,queueFull},frameBudgetMs)
          element.dataset.refineBatch=String(batchLimit)
          if(decision.consumesCold)coldBudget--
          const stripTile=stripOverview?.tiles[0]
          const candidates=decision.cohort==='strip'&&stripTile?[stripTile]
            :decision.cohort==='exact'?missing
            :decision.cohort==='overview'?staged.overview
            :decision.cohort==='prefetch'?staged.prefetch:[]
          if(!candidates.length)break
          // The full visible cohort shares the bounded preparation pipeline,
          // including inward zoom. There is still a single raster owner.
          const ordered=!decision.wantStrip&&p.overviewBoxes?.length&&decision.cohort==='exact'&&raster.scale===p.view.zoom*ratio?
            orderMaterialTiles(candidates,materialRegions(p.overviewBoxes,p,ratio),planner.focus(p.view,p.width,p.height)):candidates
          // Newly exposed world comes first. The centre can keep its sharper
          // residents; waiting for it before the margin is what leaves a blank band.
          const holeFirst=decision.reorderHoles
            ?prioritizeUncoveredTiles(ordered,[...cache.values()],panWorld)
            :ordered
          const batch=holeFirst.slice(0,batchLimit)
          diagnostics.record('cache',{count:batch.length,prefetch:optional?1:0,reasonCode:optional?7:5,
            refineCohort:decision.cohortCode,refineTrace:decision.traceCode,refineBatch:batchLimit,
            refinePriority:decision.priority,refineRelease:0})
          const work=workQueue.begin(batch,batchLimit)
          if(decision.wantStrip&&translated)element.dataset.sourceCoverageExtend='pan'
          const camera = decision.cohort==='strip'&&stripOverview ? stripOverview.view : decision.cohort==='overview'&&overview ? overview.view : raster.camera
          const batchStarted=performance.now()
          let batchDelivered=0
          let batchUncachedDelivered=0
          const recordMeasuredBatch=()=>{
            const measuredCount=batchUncachedDelivered || (optional ? 0 : batchDelivered)
            if (measuredCount>0) {
              const elapsed=(performance.now()-batchStarted)/measuredCount
              nativeTileMs=nativeTileMs ? .5*(nativeTileMs+elapsed) : elapsed
            }
          }
          try{
            await client.renderSource(source,{pageId:source.pageId,width:Math.ceil(p.width*ratio),height:Math.ceil(p.height*ratio),
              view:camera,transparent:false,grid:false,rasterProfile:profile,
              sourceMaterialOverview:overviewMode||undefined,tileViewport:batch,tilePrepareViewport:batchPrepareViewport(decision,tiles,batch,camera),renderIntent:'preview',
              tileOwner:{documentId:source.owner.documentId,sessionEpoch:source.owner.sessionEpoch}},tile=>{
                // Stage each accepted tile while the rest of its viewport is being drawn.
                if(!alive||!workQueue.accepts(work,tile.key)){
                  tile.bitmap?.close()
                  if(tile.gpuTile && !(history?.owns(tile.gpuTile) ?? [...cache.values()].some(value=>value.gpuTile===tile.gpuTile)))client.releasePresented([tile.gpuTile])
                  return
                }
                batchDelivered++
                if(!tile.cached)batchUncachedDelivered++
                consecutiveQueueFull=0
                receive(tile);cpuRepairs.delete(tile.key);workQueue.delivered(work,tile.key);updateWorkDemand()
              },work.controller.signal,useCpu?'cpu':undefined)
            // A completed batch clears the queue-full latch and feeds the
            // measured per-tile cost, interactive gestures included: the
            // admission loop must see the work it is pacing.
            queueFull=false
            consecutiveQueueFull=0
            if (!work.pending.size) recordMeasuredBatch()
          }catch(error){
            if (batchDelivered>0) recordMeasuredBatch()
            if(work.controller.signal.aborted||String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED))continue
            if(nativeRenderRequestSuperseded(error)){
              // A newer interactive request replaced this queued preview. The
              // pixels are stale on purpose; the plan keeps every tile.
              queueFull=true
              schedulePaint();continue
            }
            if(!optional&&(sourceRasterLimit(error)||isCompilerSpatialBudget(error))&&batch.some(t=>t.width>514||t.height>514)&&qualityPose===poseKey()&&
                planner.retryNativeCoverage(p.view,ratio,p.width,p.height)){
              work.controller.abort();schedulePaint();continue
            }
            if(!optional && decision.cohort!=='strip' && qualityPose===poseKey() && quality.rejected(raster.scale,error)){
              work.controller.abort();schedulePaint();continue
            }
            if((optional||decision.cohort==='strip')&&(nativeRenderQueueFull(error)||/budget|memory|内存|表面.*超限/i.test(String(error))||isCompilerSpatialBudget(error))){
              if(nativeRenderQueueFull(error))queueFull=true
              for(const tile of batch)skippedPrefetch.add(tile.key)
              continue
            }
            if(!optional&&nativeRenderQueueFull(error)&&++consecutiveQueueFull<=64){
              // Transient bridge backpressure is an admission signal, not a
              // fatal render failure: collapse the next batch to 1 tile, yield
              // one host turn for in-flight replies, and re-plan without
              // dropping required exact tiles.
              queueFull=true
              schedulePaint()
              await yieldToHost()
              continue
            }
            throw error
          }finally{workQueue.release(work)}
            if(work.pending.size){
            if(decision.cohort==='exact')throw Error('源画板瓦片未返回，已保留当前画面')
            for(const key of work.pending.keys())skippedPrefetch.add(key)
          }
          // Rejections stay bounded to this revision's current warm set.
          if(skippedPrefetch.size>32)for(const key of skippedPrefetch)if(!plan().prefetchKeys.has(key) && !overview?.tiles.some(tile=>tile.key===key))skippedPrefetch.delete(key)
          // Yield host bookkeeping; native preparation and GPU work already
          // use their existing independent threads and bounded task queues.
          // MessageChannel/scheduler.yield avoids Chromium's nested-timer 4 ms
          // floor; the loop still re-checks liveness after resuming.
          if(optional) await yieldToHost()
        }
      }catch(error){if(alive)fail(error)}finally{running=false}
    }
    client.onPresentation=stats=>{
      const bitmap=stats.bitmap as ImageBitmap|undefined
      let bitmapApplied=false, bitmapAcknowledged=false
      try {
      if(!alive||failed)return
      const submitted=stats.presented as ResidentAcknowledgement|undefined
      if(submitted?.presentationId&&!submitted.presentationId.startsWith(prefix+':'))return
      if(!initialized)return
      if(stats.error){projection.history.bind(undefined);seededOverview=false;fail(stats.error);return}
      if(Array.isArray(stats.missingGpuTiles)){
        const missing=new Set(stats.missingGpuTiles)
        for(const[key,tile]of cache)if(missing.has(tile.gpuTile)){cache.delete(key);retire(tile)}
        if(wanted && [...wanted.ids].some(id=>missing.has(id)))wanted=undefined
        release();void run()
      }
      if(wanted && stats.coverageDeferredPresentationId===wanted.id && submittedPlacements.get(wanted.sequence)?.outward){
        deferredOutward=wanted.demand;wanted=undefined;schedulePaint();void run()
      }
      if(wanted && !wanted.mixed && stats.coverageDeferredPresentationId===wanted.id && wanted.demand===demandKey() && !stats.missingTextureCount){
        const p=latest.current
        if(planner.retryNativeCoverage(p.view,density.current,p.width,p.height)){
          wanted=undefined
          schedulePaint();void run()
        }else{
          const total=plan().tiles.length
          emit({phase:'limited',done:total,total,error:'当前视口未获得完整像素覆盖'})
        }
      }
      const actual=stats.presented as ResidentAcknowledgement|undefined
      if(!actual?.presentationId?.startsWith(prefix+':'))return
      const sequence=Number(actual.presentationId.slice(prefix.length+1))
      if(!Number.isSafeInteger(sequence)||sequence<=0||sequence>submission||sequence<acknowledged)return
      project()
      const ids=new Set(actual.ids),sent=submittedPlacements.get(sequence)
      const shownTiles=(sent?.tiles??[]).filter(t=>ids.has(t.gpuTile))
      const expected=wanted,p=latest.current
      const current=expected&&actual.presentationId===expected.id&&
        actual.view.x===expected.view.x&&actual.view.y===expected.view.y&&actual.view.zoom===expected.view.zoom&&
        actual.width===expected.width&&actual.height===expected.height&&actual.dpr===expected.dpr&&
        actual.view.x===p.view.x&&actual.view.y===p.view.y&&actual.view.zoom===p.view.zoom&&
        actual.width===p.width&&actual.height===p.height&&actual.dpr===density.current&&expected.demand===demandKey()
      const submittedMatch=!!sent?.tiles.length&&sent.tiles.every(tile=>ids.has(tile.gpuTile))&&shownTiles.length===sent.tiles.length
      const idsMatch=!!expected&&[...expected.ids].every(id=>ids.has(id))
      const allIds=current&&idsMatch
      const terminal=allIds&&expected.complete&&!actual.preview
      if(current&&expected.complete&&!terminal&&planner.retryNativeCoverage(p.view,actual.dpr,p.width,p.height)){
        // Coverage is checked by the presenter. Keep the displayed bitmap
        // and retry even when this incomplete handoff itself is declined.
        if(window.coreDesktop?.renderDiagnostics)element.dataset.sourceCoverageRepair=String(sequence)
        wanted=undefined; schedulePaint();void run()
      }
      // An ACK can retire resources even when its obsolete or incomplete bitmap
      // cannot replace the image on screen. Leave the displayed camera intact.
      acknowledged=sequence
      for(const id of submittedPlacements.keys())if(id<=sequence)submittedPlacements.delete(id)
      release()
      if(p.parked)return
      const backingScale=backing?backing.view.zoom*backing.dpr:undefined
      const finerThanBacking=backingScale!==undefined&&shownTiles.some(tile=>tile.zoom>backingScale+1e-6)
      const underlayAdvance=!!sent?.zoomUnderlay && !!actual.zoomUnderlay && !actual.previewGaps?.length
      const wheelAdvance=(!!sent?.wheel || underlayAdvance) && (!actual.preview || underlayAdvance) &&
        bitmap && bitmapContext && sent.tiles.length===shownTiles.length &&
        actual.view.x===sent.view.x && actual.view.y===sent.view.y && actual.view.zoom===sent.view.zoom &&
        actual.width===sent.width && actual.height===sent.height && actual.dpr===sent.dpr &&
        improvesSourceZoom(backing,actual,p,shownTiles,backingTiles,zoomBasisDensity) &&
        (underlayAdvance || moving&&continuousZoom&&zoomingIn || overviewMode&&current || finerThanBacking)
      const outwardAdvance=sent?.outward && current && allIds && bitmap && bitmapContext && sent.tiles.length===shownTiles.length
      const progressiveAdvance=sent?.progressive && allIds && submittedMatch && bitmap && bitmapContext
      // The pointer can pan again before this GPU frame is acknowledged.
      // Keeping the frame still fills the strip it was built for; project()
      // then follows the newer camera. A zoom change is not this frame.
      const translationAdvance=acceptTranslatedCoverage({
        outward:!!sent?.outward,preview:!!actual.preview,idsMatch:submittedMatch,tileCount:sent?.tiles.length??0,
        shownCount:shownTiles.length,sentZoom:sent?.view.zoom??NaN,liveZoom:p.view.zoom,
        samePixels:actual.dpr===density.current&&actual.width===p.width&&actual.height===p.height&&
          actual.dpr===sent?.dpr&&actual.width===sent?.width&&actual.height===sent?.height,
        matchesSubmission:!!sent&&actual.view.x===sent.view.x&&actual.view.y===sent.view.y&&
          actual.view.zoom===sent.view.zoom&&actual.dpr===sent.dpr&&actual.width===sent.width&&actual.height===sent.height,
      })
      const planned=sent?.regions
      const accepted=planned&&current&&bitmap&&bitmapContext&&(!actual.preview||actual.previewGaps)&&
        completeMaterialRegions(materialRegions(planned,p,actual.dpr),shownTiles,actual.view.zoom*actual.dpr,actual.previewGaps)
      const regional=!!(accepted&&accepted.length===planned?.length&&retainsVisibleMaterials(partialMaterials,accepted,p,actual.dpr))
      if((actual.preview&&!regional&&!underlayAdvance) || ((sent?.mixed || !current || !allIds) && !wheelAdvance && !outwardAdvance && !progressiveAdvance && !translationAdvance && !regional)){
        if(wanted?.id===actual.presentationId)wanted=undefined
        return
      }
      if(translationAdvance)element.dataset.sourceCoverageExtend='pan'
      if (bitmap && bitmapContext && startupPreview) {
        seededOverview=projection.history.seed(source,source.bounds,element,startupPreview.scale,actual)
        if (!seededOverview) previewRequested=false
        startupPreview=undefined
        delete element.dataset.sourcePreview
      }
      if(bitmap&&bitmapContext){
        if(terminal&&!source.viewportSubset)handoff.clear()
        completeBacking=terminal&&!source.viewportSubset?actual:undefined
        partialMaterials=regional?planned:undefined
        element.style.clipPath=partialMaterials?sourcePageClip(partialMaterials,actual.view,actual.width,actual.height,true)??'':''
        consumePresentationBitmap(bitmapContext,element,bitmap);bitmapApplied=true
        if (import.meta.env.VITE_DESIGN_PAN_BITMAP_PIPELINE !== '0') {
          client.acceptPresentation?.(actual.presentationToken, true)
          bitmapAcknowledged = true
        }
        shownMaterials=partialMaterials??latest.current.overviewBoxes
        if(!regional)projection.history.capture(element,actual,source.bounds)
        if(window.coreDesktop?.renderDiagnostics){
          if(partialMaterials){
            element.dataset.sourceRegionalMaterials=JSON.stringify(partialMaterials.map(r=>r.materialKey))
            element.dataset.sourceRegionalBounds=JSON.stringify(partialMaterials.map(({x,y,width,height})=>({x,y,width,height})))
          }else{
            delete element.dataset.sourceRegionalMaterials
            delete element.dataset.sourceRegionalBounds
          }
        }
      }
      if(bitmapApplied){
        if(actual.zoomUnderlay)element.dataset.sourceZoomUnderlay='true'
        else delete element.dataset.sourceZoomUnderlay
        const p=latest.current
        let scale=0
        for(const tile of shownTiles)
          if(!backingTiles.some(old=>old.gpuTile===tile.gpuTile&&old.key===tile.key)&&
            tileIntersectsView(tile,actual.view,actual)&&tileIntersectsView(tile,p.view,p))
            scale=Math.max(scale,tile.zoom)
        if(window.coreDesktop?.renderDiagnostics){
          element.dataset.sourceShownSequence=String(sequence)
          element.dataset.sourceShownNewScale=String(scale)
          const first=shownTiles[0]
          const mixed=shownTiles.some(t=>t.zoom!==first.zoom||(t.phaseX??0)!==(first.phaseX??0)||(t.phaseY??0)!==(first.phaseY??0))
          element.dataset.sourceShownCoverage=source.viewportSubset?'focal-preview':regional?'material-regions':mixed?'complete-mosaic':'complete-lattice'
          element.dataset.sourceBitmapScale=String(actual.view.zoom*actual.dpr)
          element.dataset.sourceMinimumTexelScale=String(Math.min(...shownTiles.map(t=>t.zoom)))
        }
        // A real tile can already be visible through camera reprojection
        // before this older submission qualifies for exact-camera readiness.
        if(moving&&zoomingIn&&continuousZoom&&actual.view.zoom<=p.view.zoom&&quality.scale===undefined&&
            scale>0&&planner.presentedDetail(Math.min(scale,p.view.zoom*density.current))){schedulePaint();void run()}
      }
      if(underlayAdvance){
        if(!(zoomBasisDensity>0)&&backing)zoomBasisDensity=backing.view.zoom*backing.dpr
      }else zoomBasisDensity=0
      backing=actual;backingTiles=shownTiles
      retainedWorldScale=bitmapApplied&&shownTiles.length
        ?shownTiles.reduce((scale,tile)=>Math.min(scale,tile.zoom),actual.view.zoom*actual.dpr):0
      project()
      if(p.overviewBoxes&&!lastStatus.startsWith('error/')&&!lastStatus.startsWith('limited/'))badge.style.opacity='0'
      if (bitmapApplied && !seededOverview && actual.navigationBackingBytes===NAVIGATION_BACKING_BYTES) void requestOverview()
      if(bitmapApplied && client.copyNavigationTile) {
        const cohort = nearOverviewTiles(overview?.tiles ?? [],latest.current.view,latest.current.width,latest.current.height)
          .flatMap(tile => cache.get(tile.key) ?? [])
        projection.history.warm(source.bounds,[...cohort,...cache.values()],(id,consume)=>client.copyNavigationTile(id,consume),schedulePaint)
      }
      // An in-flight wheel ACK may cover the newer camera after reprojection.
      // It has no authority to acknowledge that newer camera's terminal state.
      if(regional&&current){
        hover?.refresh?.();latest.current.onPresented?.(actual,false,partialMaterials)
        return
      }
      if(!current||!allIds)return
      const complete=!!terminal&&!source.viewportSubset
      if(terminal&&source.viewportSubset){
        // This snapshot covers the focal materials only. Its native pixels
        // can be shown while the host prepares the rest of the same viewport.
        planner.presented(actual.view,actual.dpr,actual.width,actual.height)
        if(window.coreDesktop?.renderDiagnostics&&shownMaterials){
          element.dataset.sourceRegionalMaterials=JSON.stringify(shownMaterials.map(r=>r.materialKey))
          element.dataset.sourceRegionalBounds=JSON.stringify(shownMaterials.map(({x,y,width,height})=>({x,y,width,height})))
          element.dataset.sourceShownCoverage='focal-preview'
        }
      }
      element.dataset.sourcePresentation=String(sequence)
      element.dataset.sourceTargetScale=String(expected.scale)
      let renderScale=0
      let hasRequestedDensity=false
      for(const tile of cache.values())
        if(ids.has(tile.gpuTile!)&&tileIntersectsView(tile,actual.view,actual)){
          renderScale=Math.max(renderScale,tile.zoom)
          if(tile.zoom===expected.scale)hasRequestedDensity=true
        }
      element.dataset.sourceRenderScale=String(renderScale)
      element.dataset.sourceVisibleDemandScale=hasRequestedDensity?String(expected.scale):''
        const scaleMatches=previewCameraScaleWithinLimit(actual.view.zoom,p.view.zoom)
        const densityMatches=densityCertifiesDemand(shownTiles,p.view.zoom*actual.dpr)
        const clarityReady=frameClarity(actual.view,densityMatches,scaleMatches&&element.dataset.previewUpscaleRejected!=='true',partialMaterials?'partial':'full').screenReady
        if(complete && !scaleMatches){
          const planned=plan()
          const arrived=planned.tiles.filter(tile=>cache.has(tile.key)).length
          emit({phase:'refining',done:arrived,total:planned.tiles.length})
        }else if(complete && !densityMatches){
          // Tile count and a matching camera are not the current sample.
          // sourceRenderScale / sourceReadyCamera from an older frame stay stale.
          delete element.dataset.sourceReadyCamera
          const planned=plan()
          const arrived=planned.tiles.filter(tile=>cache.has(tile.key)).length
          wanted=undefined
          emit({phase:'refining',done:arrived,total:planned.tiles.length})
          schedulePaint();void run()
        }else if(complete && clarityReady){
          expected.ready = true
          if (bitmapApplied) certifiedBacking = actual
          const scale=actual.view.zoom*actual.dpr
          const tierKeys=new Set(shownTiles.map(t=>t.key))
          // Overview canvases have no material keys. They still need the wide
          // cohort when the camera comes back from 3200%; two slots, same as
          // a material edit.
          if(returnReuse)rememberSourceTier(recentNative,scale,tierKeys)
          else if(source.materialKeys){
            recentNative.delete(scale)
            if(recentNative.size>=2)recentNative.delete(recentNative.keys().next().value!)
            recentNative.set(scale,tierKeys)
          }
          if(zoomReturn && !zoomingIn && scale<=zoomReturn.scale)zoomReturn=undefined
        quality.reset()
        element.dataset.sourceReadyCamera=JSON.stringify(actual.view)
        planner.presented(actual.view,actual.dpr,actual.width,actual.height)
        const count=plan().tiles.length;emit({phase:'ready',done:count,total:count})
        }else if(complete){
          const planned=plan()
          const arrived=planned.tiles.filter(tile=>cache.has(tile.key)).length
          emit({phase:'refining',done:arrived,total:planned.tiles.length})
        }
      if(!complete&&moving&&zoomingIn&&quality.scale===undefined&&expected.scale<actual.view.zoom*actual.dpr &&
          hasRequestedDensity&&
          planner.presentedDetail(expected.scale)){schedulePaint();void run()}
      if(terminal&&!complete)hover?.refresh?.()
      latest.current.onPresented?.(actual,complete&&clarityReady,shownMaterials)
      if(expected.demand===demandKey()&&quality.scale!==undefined){
        if(quality.presented(plan().raster.scale)){schedulePaint();void run()}
        else if(quality.limited){const total=plan().tiles.length;emit({phase:'limited',done:total,total,error:quality.reason})}
      }
      if(!expected.mixed&&expected.demand===demandKey()&&prefetchReady!==expected.demand){
        prefetchReady=expected.demand;void run()
      }
      }catch(error){fail(error)} finally {
        bitmap?.close()
        if(bitmap&&!bitmapAcknowledged)client.acceptPresentation?.((stats.presented as ResidentAcknowledgement|undefined)?.presentationToken,bitmapApplied)
      }
    }
    wake.current=()=>{
      if(!alive)return
      if(failed){
        const view=latest.current.view
        // An invalid former camera must not poison later valid navigation.
        // Banner/viewport resize alone cannot restart a permanent failure.
        if(!initialized||!rejectedCamera||view.x===rejectedCamera.x&&view.y===rejectedCamera.y&&view.zoom===rejectedCamera.zoom)return
        failed=false;rejectedCamera=undefined;projection.history.bind(source)
      }
      if(suspended||latest.current.parked){
        if(latest.current.parked){
          wanted=undefined
          delete element.dataset.sourceReadyCamera
          emit({phase:'refining',done:0,total:0})
        }
        if(!suspended)project()
        clearTimeout(optionalTimer);clearTimeout(idleTimer);workQueue.demand(true,()=>false);return
      }
      const currentView=latest.current.view,releasedPan=panHeld&&!latest.current.panGestureActive
      panHeld=!!latest.current.panGestureActive
      if(qualityPose!==poseKey()){
        const zoomChanged=currentView.zoom!==lastZoom
        qualityPose=poseKey()
        // A pan is not a new density. Resetting here dropped the zoom-out seed,
        // so the newly exposed strip was scheduled at full density and the
        // coarse residents never got composited into it.
        if(zoomChanged)quality.reset()
      }
      let zoomChanged=false
      if(currentView.zoom!==lastZoom){
        zoomChanged=true
        translationFollow=false
        const now=performance.now(),inward=latest.current.view.zoom>lastZoom
        // The fit-to-page view can be wider than the one the user left.
        // Preserve the latter through a detail excursion using the same
        // slots, even after another density is acknowledged at high zoom.
        if(returnReuse&&source.materialKeys&&inward&&!moving&&completeBacking?.dpr===density.current&&
            completeBacking.view.x===priorView.x&&completeBacking.view.y===priorView.y&&completeBacking.view.zoom===priorView.zoom){
          const scale=priorView.zoom*density.current,keys=recentNative.get(scale)
          if(keys)zoomReturn={scale,keys}
        }
        wheelInterval=now-lastZoomAt
        const wheel=latest.current.wheelView, view=latest.current.view
        continuousZoom=!!wheel && wheel.x===view.x && wheel.y===view.y && wheel.zoom===view.zoom ||
          inward===zoomingIn && now-lastZoomAt<180
        zoomingIn=inward;lastZoom=latest.current.view.zoom;lastZoomAt=now
      }else if(panHeld || currentView.x!==priorView.x || currentView.y!==priorView.y){
        if(cache.size)translationFollow=true
        // A pan during the zoom gesture has to keep the outward ladder. Clearing
        // it made the margin a full-density miss and a gray gap.
        if(performance.now()-lastZoomAt>=180){continuousZoom=false;zoomingIn=false}
      }
      panned=currentView.x!==priorView.x||currentView.y!==priorView.y
      priorView=currentView
      // Estimate the physical viewport once, in world units. Zoom must not
      // multiply an already screen-sized viewport a second time.
      if(continuousZoom&&!zoomingIn){
        const outward=latest.current,full=outward.view.zoom*density.current
        const stepped=outwardInteractionScale(full,outward.width,outward.height,outward.view.zoom)
        if(stepped<full&&(quality.scale===undefined||quality.scale>stepped))quality.seed(stepped,full)
      }
      lastInputAt=performance.now();optionalNotBefore=0;consecutiveQueueFull=0;clearTimeout(optionalTimer)
      moving=!releasedPan;clearTimeout(idleTimer)
      cpuRepairs.clear();clearTimeout(repairTimer)
      project()
      if(zoomChanged&&initialized){
        const native=plan(true)
        const cached: Tile[] = []
        for (const tile of native.tiles) {
          const entry = cache.get(tile.key)
          if (entry) cached.push(entry)
        }
        const arrived = cached.length
        const rejected=element.dataset.previewUpscaleRejected==='true'
        // A cached motion rung is not the current sample. Ready still requires
        // the exact phase and a density that certifies this camera.
        const covered=native.tiles.length>0&&arrived===native.tiles.length
        const certified=frameClarity(latest.current.view,
          densityCertifiesDemand(cached,latest.current.view.zoom*density.current),
          !rejected&&native.exact,
          partialMaterials?'partial':covered?'full':'uncovered').screenReady
        emit(certified?{phase:'ready',done:arrived,total:arrived}:{phase:'refining',done:arrived,total:native.tiles.length})
      }
      try{
      // Motion headroom is optional work. An already complete exact native
      // demand may present immediately, without waiting for a quiet timer or
      // replacing its pixels with a more expensive density rung.
      if(initialized&&cache.size){
        const p=latest.current
        if(backing&&zoomingIn&&continuousZoom){
          const density=visibleSourceDensity(backingTiles,p.view,p,source.bounds)
          planner.presentedDetail(density)
        }
        const native=plan(false)
        if(native.exact&&native.tiles.every(tile=>cache.has(tile.key))){
          moving=false
          // This camera has every native pixel. Cancelling obsolete work
          // must not immediately start a replacement speculative batch.
          optionalNotBefore=lastInputAt+SOURCE_QUIET_MS
        }
      }
      // The same schedule that run() uses. This pass only refreshes strip
      // eligibility and, for a pan that has left its residents, retargets the
      // in-flight owner. It does not build a page overview.
      const wakeRefine=initialized?decideRefine(plan(),'wake'):undefined
      updateWorkDemand()
      if(wakeRefine?.decision.trace==='strip-pan-follow'){
        const p=latest.current
        const stripKey=stripOverview?.tiles[0]?.key
        // A tile that still paints most of the pan stays. A viewport-sized
        // capture that only clips the new view, and a small cell left over
        // from the zoom-in, both yield or the strip never follows the pointer.
        if(stripKey&&!cache.has(stripKey))
          workQueue.demand(false,tile=>tile.key===stripKey||retainPannedTile(tile,p.view,p))
      }
      // Wheel pans have no explicit release. Keep their existing motion
      // lattice between events on a large source so a brief gap cannot start
      // an exact batch for an intermediate camera. Scale with host refresh rate
      // above 60 Hz while keeping 60 Hz / unknown hosts identical.
      const displayHz=currentTileSchedulePolicy().displayFrequencyHz
      const baseQuietMs=sourceQuietWindowMs(displayHz)
      const wheelQuietCapMs=sourceWheelQuietWindowMs(displayHz)
      const quietMs=continuousZoom&&lastInputAt-lastZoomAt<180
        ? Math.min(wheelQuietCapMs,Math.max(Math.min(56,wheelQuietCapMs),wheelInterval*2+8))
        : pipelineFullSource&&backing&&panned&&!zoomChanged ? wheelQuietCapMs : baseQuietMs
      idleTimer=moving&&!panHeld?setTimeout(()=>{
        if(!alive||failed||suspended)return
        moving=false
        quality.settle()
        try{
          releaseIncompleteWideBand()
          const native=plan(false)
          // Preserve accepted history, but stop pending work that cannot
          // satisfy the current density/phase/owner keys. The request slot
          // still belongs to its real completion, including late GPU work.
          const missing=native.tiles.some(tile=>!cache.has(tile.key))
          // A rung four times coarser in each direction cannot satisfy this
          // settled demand. Keep the displayed frame and let obsolete work
          // leave through its normal cancellation/completion boundary.
          const coveredDetail=import.meta.env.VITE_DESIGN_SETTLED_SOURCE_PRIORITY!=='0' &&
            missing && source.materialKeys && zoomingIn && continuousZoom && native.raster.scale>1 &&
            backingCoversSettledSource(backing,native.p,density.current)
          workQueue.demand(false,tile=>!(coveredDetail && tile.prefetch!==true && tile.zoom*4<=native.raster.scale) &&
            tileStillNeeded(tile,native,true,true))
          schedulePaint();void run()
        }catch(error){fail(error)}
      },quietMs):undefined
      schedulePaint();void run()
      }catch(error){fail(error)}
    }
    const visibility=()=>{
      suspended=document.visibilityState==='hidden'
      clearTimeout(idleTimer)
      if(suspended){workQueue.demand(true,()=>false);cancelAnimationFrame(frameHandle);frameHandle=0;return}
      moving=false;schedulePaint();void run()
    }
    document.addEventListener('visibilitychange',visibility)
    emit({phase:'loading',done:0,total:0})
    void (async()=>{
      try{
        const p=latest.current
        await client.renderSource(source,{pageId:source.pageId,width:Math.ceil(p.width*density.current),height:Math.ceil(p.height*density.current),
          view:{x:0,y:0,zoom:p.view.zoom*density.current},transparent:false,grid:false,rasterProfile:profile,tileViewport:[],renderIntent:'canvas'},undefined,undefined,useCpu?'cpu':undefined)
        if(!alive)return
        if(!useCpu)client.attachPresentation(bitmapContext?new OffscreenCanvas(1,1):element.transferControlToOffscreen(),!!bitmapContext,element)
        initialized=true;void run()
      }catch(error){if(alive)fail(error)}
    })()
    return()=>{
      alive=false;wake.current=()=>{};syncBadge.current=()=>{};stopPower();stopNavigationInput?.();stopCoalescedPan();stopHistoryPressure?.()
      if(underlayCovers)Object.assign(surface.style,SOURCE_PASTEBOARD)
      if(hover&&hover.pick===pick){delete hover.pick;hover.refresh?.()}
      const settled=mounted.current&&!!bitmapContext&&!!source.materialKeys&&initialized&&!failed&&
        !workQueue.current?.pending.size&&acknowledged===submission&&lastStatus.startsWith('ready/')
      workQueue.close();document.removeEventListener('visibilitychange',visibility)
      clearTimeout(repairTimer);clearTimeout(previewTimer);clearTimeout(optionalTimer);clearTimeout(idleTimer);cancelAnimationFrame(frameHandle)
      client.onPresentation=undefined
      if(settled){
        // All old submissions have been acknowledged. Revoke their textures
        // before loading the next material. Only the worker, GPU device and
        // pipelines survive this handoff. The next token gets a new canvas.
        const ids=new Set(retired.keys())
        for(const tile of cache.values())if(tile.gpuTile)ids.add(tile.gpuTile)
        client.releasePresented([...ids]);parked.current={client,owner}
      }else client.dispose()
      if (history) {
        const bitmaps = new Set<ImageBitmap>()
        for (const tile of history.values()) if (tile.bitmap) bitmaps.add(tile.bitmap)
        history.clear()
        for (const bitmap of bitmaps) bitmap.close()
      }
      diagnostics.flush();diagnostics.close();projection.dispose()
      // Park only actual visible pixels, with the precise old material clip.
      const held=mounted.current&&bitmapContext&&backing&&(!backing.preview||!!partialMaterials)&&shownMaterials&&latest.current.overviewBoxes&&outer.current&&
        handoff.hold(element,outer.current,backing.view,backing.width,backing.height,source,shownMaterials,backing.dpr,completeBacking===backing)
      if(!held){bitmapContext?.transferFromImageBitmap(null);element.remove()}
      badge.remove()
    }
  },[props.source?.token??props.warm,props.width>0&&props.height>0,!!props.overviewBoxes,!!props.source?.viewportSubset,useCpu])
  useLayoutEffect(()=>{props.hover?.refresh?.()},[props.hover,props.hidden,park,props.source?.token,props.panGestureActive])
  useLayoutEffect(()=>{syncBadge.current()},[props.suppressStatusBadge])
  useLayoutEffect(()=>wake.current(),[props.view.x,props.view.y,props.view.zoom,props.width,props.height,props.panGestureActive,park,crop?.x,crop?.y,crop?.width,crop?.height,dpr])
  useLayoutEffect(()=>{handoff.project(props.source,props.overviewBoxes,props.view,props.width,props.height,dpr)},[props.source,props.overviewBoxes,props.view,props.width,props.height,dpr,handoff])
  return <div ref={outer} className="native-source-surface" style={{position:'absolute',inset:0,zIndex:1,pointerEvents:'none',overflow:'hidden',visibility:props.hidden||outsideScope?'hidden':undefined,clipPath:props.clipPath,...SOURCE_PASTEBOARD}}>
    <div ref={host} style={{position:'absolute',inset:0,overflow:'hidden'}}/>
  </div>
}
