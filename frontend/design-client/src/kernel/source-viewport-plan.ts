import {fixedMaterialTiles,materialBandGrid,materialTiles,MOVING_DETAIL_CORE,type MaterialBandGrid} from './source-display-band'
import type {CanvasCamera} from '../canvas-camera'
import {canvasRasterPlan,canvasRasterPhaseMatches,nativeTileMotionScale} from './canvas-raster-plan'
import {allowsReducedSampling} from './render-quality'
import {tileLevel,tilesCoverBounds} from './tile-cache'
import {clipAlignedTile,planTilesWithPrefetchRim} from './tile-plan-aligned'
import {tileComputationDependsOnCamera,tileComputationKey,periodicComputationCamera} from './tile-computation-key'
import {panPrefetch,PanVelocityPredictor,type PanMomentum} from './pan-prefetch'
import type {RasterTile} from './tile-cache'
import type {Rect} from './gpu/types'
import {tileIntersectsView} from './tile-preview'
import {continuousZoomInScale} from './continuous-zoom-scale'
import {zoomUnderlayImproves} from './zoom-underlay'
import type {ResidentAcknowledgement} from './resident-presentation'

export const SOURCE_PREFETCH_BUDGET={tiles:8,bytes:8*514*514*4} as const

/** Only a physically acknowledged, gap-free backing can stand in for an
 * intermediate zoom rung while the exact settled view gets the raster slot.
 * This is containment for display continuity, never a native-ready receipt. */
export function backingCoversSettledSource(backing:ResidentAcknowledgement|undefined,
  target:{view:CanvasCamera;width:number;height:number},dpr:number){
  if(!backing || backing.preview || backing.previewGaps?.length || backing.dpr!==dpr ||
      backing.width!==target.width || backing.height!==target.height)return false
  if(!Number.isFinite(dpr) || !(dpr>0) || !Number.isFinite(target.width) || !Number.isFinite(target.height) ||
      !(target.width>0) || !(target.height>0) ||
      !Number.isFinite(backing.view.zoom) || !Number.isFinite(target.view.zoom) ||
      !(backing.view.zoom>0) || !(target.view.zoom>0) ||
      !Number.isFinite(backing.view.x) || !Number.isFinite(backing.view.y) ||
      !Number.isFinite(target.view.x) || !Number.isFinite(target.view.y))return false
  const ratio=backing.view.zoom/target.view.zoom
  const left=backing.view.x-target.view.x*ratio,top=backing.view.y-target.view.y*ratio
  return ratio>0 && ratio<=1 && left>=-1e-6 && top>=-1e-6 &&
    left+target.width*ratio<=backing.width+1e-6 && top+target.height*ratio<=backing.height+1e-6
}

/** Publish a sharper tile during a zoom without losing any old visible
 * texture. The presenter has already certified physical coverage. A zoom
 * underlay keeps the previous picture in the bitmap and paints only the
 * ready finer tiles, so those old tiles do not have to be listed again. */
export function improvesSourceZoom(previous:ResidentAcknowledgement|undefined, next:ResidentAcknowledgement,
  target:{view:CanvasCamera;width:number;height:number}, tiles:Iterable<RasterTile & {gpuTile?:number}>, previousTiles?:Iterable<RasterTile & {gpuTile?:number}>,
  pictureDensity?:number){
  if(!previous||(next.preview && !next.zoomUnderlay)||next.dpr!==previous.dpr||
      !Number.isFinite(next.dpr)||!(next.dpr>0)||
      !Number.isFinite(target.width)||!Number.isFinite(target.height)||!(target.width>0)||!(target.height>0)||
      previous.width!==target.width||previous.height!==target.height||
      next.width!==target.width||next.height!==target.height||
      !Number.isFinite(previous.view.zoom)||!Number.isFinite(next.view.zoom)||!Number.isFinite(target.view.zoom)||
      !(previous.view.zoom>0)||!(next.view.zoom>0)||!(target.view.zoom>0)||
      !Number.isFinite(previous.view.x)||!Number.isFinite(previous.view.y)||
      !Number.isFinite(next.view.x)||!Number.isFinite(next.view.y)||
      !Number.isFinite(target.view.x)||!Number.isFinite(target.view.y)||
      next.view.zoom<previous.view.zoom||next.view.zoom>target.view.zoom||
      (next.view.zoom===previous.view.zoom && (next.view.x!==previous.view.x||next.view.y!==previous.view.y)))return false
  // A newer wheel event may already have arrived. An immutable frame can
  // advance if its world rectangle still covers the entire current viewport.
  const ratio=next.view.zoom/target.view.zoom
  const left=next.view.x-target.view.x*ratio,top=next.view.y-target.view.y*ratio
  if(!(left>=-1e-6&&top>=-1e-6&&left+target.width*ratio<=next.width+1e-6&&top+target.height*ratio<=next.height+1e-6))return false
  const entries: readonly (RasterTile & {gpuTile?:number})[] = Array.isArray(tiles) ? tiles : [...tiles]
  const prior = new Set(previous.ids), shown = new Set(next.ids)
  const priorSource: readonly (RasterTile & {gpuTile?:number})[] = previousTiles ? (Array.isArray(previousTiles) ? previousTiles : [...previousTiles]) : entries
  const former: (RasterTile & {gpuTile?:number})[] = []
  for (let i = 0; i < priorSource.length; i++) {
    const t = priorSource[i]
    if (t.gpuTile !== undefined && prior.has(t.gpuTile)) former.push(t)
  }
  const current: (RasterTile & {gpuTile?:number})[] = []
  for (let i = 0; i < entries.length; i++) {
    const t = entries[i]
    if (t.gpuTile !== undefined && shown.has(t.gpuTile)) current.push(t)
  }
  if(next.zoomUnderlay)return zoomUnderlayImproves(previous,current,target.view,target,former,pictureDensity)
  if(previous.ids.some(id=>!former.some(t=>t.gpuTile===id)))return false
  const same=(a:RasterTile & {gpuTile?:number},b:RasterTile & {gpuTile?:number})=>a.gpuTile===b.gpuTile&&a.key===b.key
  if(former.some(t=>!current.some(c=>same(c,t))&&sourceTileBringsDetail(t,target.view,target,current)))return false
  // A projected frame's camera can already be finer than the texels it
  // displays. Compare against its actual retained tiles at this location.
  return current.some(t=>!former.some(f=>same(f,t)) &&
    (former.length>0 || t.zoom>previous.view.zoom*previous.dpr) &&
    sourceTileBringsDetail(t,target.view,target,former))
}

/** A moving view may mix native texture densities only when the entire current
 * viewport is covered and at least one visible region gains source detail. */
export function coveredSourceDetail<T extends RasterTile & {used: number}>(
  cached: Iterable<T>, target: {view: CanvasCamera; width: number; height: number}, previous: RasterTile[], wholeTier=false,
): T[] | undefined {
  const {view,width,height}=target
  if(!Number.isFinite(view.zoom)||!(view.zoom>0)||!Number.isFinite(view.x)||!Number.isFinite(view.y)||
      !Number.isFinite(width)||!Number.isFinite(height)||!(width>0&&height>0))return
  const visible: T[] = []
  for (const tile of cached) {
    const g = tile.gutter ?? 1
    const phaseX = tile.phaseX ?? 0, phaseY = tile.phaseY ?? 0
    if (!Number.isFinite(tile.zoom) || !(tile.zoom > 0) || !Number.isFinite(g) || g < 0 ||
        !Number.isFinite(phaseX) || !Number.isFinite(phaseY) ||
        !Number.isFinite(tile.x) || !Number.isFinite(tile.y) ||
        !Number.isFinite(tile.width) || !Number.isFinite(tile.height) ||
        !(tile.width - 2 * g > 0 && tile.height - 2 * g > 0)) continue
    if (tileIntersectsView(tile, view, target)) visible.push(tile)
  }
  if (!visible.length) return
  if (visible.length > 1) visible.sort((a,b)=>a.zoom-b.zoom||a.used-b.used)
  const world={x:-view.x/view.zoom,y:-view.y/view.zoom,width:width/view.zoom,height:height/view.zoom}
  if(wholeTier){
    const tier=completeSourceTier(visible,world)
    return tier?.some(t=>sourceTileBringsDetail(t,view,target,previous))?tier:undefined
  }
  if(!visible.some(tile=>sourceTileBringsDetail(tile,view,target,previous)))return
  // Prefer an already complete single-phase finest lattice (most recently used
  // phase first) so dual-phase complete tiers never leak coarse or mixed phases.
  const finest=visible[visible.length-1]
  const phaseGroups=new Map<string,{tiles:T[];maxUsed:number}>()
  for(const tile of visible){
    if(tile.zoom!==finest.zoom)continue
    const key=`${tile.phaseX??0}/${tile.phaseY??0}`
    let group=phaseGroups.get(key)
    if(!group){group={tiles:[],maxUsed:tile.used};phaseGroups.set(key,group)}
    group.tiles.push(tile)
    if(tile.used>group.maxUsed)group.maxUsed=tile.used
  }
  const orderedPhases=[...phaseGroups.values()].sort((a,b)=>b.maxUsed-a.maxUsed)
  for(const group of orderedPhases){
    if(tilesCoverBounds(group.tiles,world) && group.tiles.some(t=>sourceTileBringsDetail(t,view,target,previous)))
      return group.tiles
  }
  return tilesCoverBounds(visible,world)?visible:undefined
}

function completeSourceTier<T extends RasterTile>(tiles:T[],world:{x:number;y:number;width:number;height:number}):T[]|undefined {
  const tiers=new Map<string,T[]>()
  const groups:T[][]=[]
  for(const tile of tiles){
    const key=`${tile.zoom}/${tile.phaseX??0}/${tile.phaseY??0}`
    let tier=tiers.get(key)
    if(!tier){tier=[];tiers.set(key,tier);groups.push(tier)}
    tier.push(tile)
  }
  if(groups.length>1){
    let sorted=true
    for(let i=1;i<groups.length;i++){
      const previous=groups[i-1][0].zoom,current=groups[i][0].zoom
      if(!Number.isFinite(previous)||!Number.isFinite(current)||previous<current){sorted=false;break}
    }
    if(!sorted)groups.sort((a,b)=>b[0].zoom-a[0].zoom)
  }
  for(let i=0;i<groups.length;i++)if(tilesCoverBounds(groups[i],world))return groups[i]
}

/** During an outward wheel gesture finer resident source pixels can already
 * cover the new view. Their physical presentation is still a preview until
 * the exact requested sampling phase has its own receipt. */
export function retainedZoomOut<T extends RasterTile & {used:number}>(cache:Iterable<T>,view:CanvasCamera,
  size:{width:number;height:number}, dpr:number,wholeTier=false):T[]|undefined {
  if(!Number.isFinite(dpr)||!(dpr>0)||!Number.isFinite(view.zoom)||!(view.zoom>0)||
      !Number.isFinite(view.x)||!Number.isFinite(view.y)||
      !Number.isFinite(size.width)||!Number.isFinite(size.height)||!(size.width>0)||!(size.height>0))return
  const scale=view.zoom*dpr
  if(!Number.isFinite(scale)||!(scale>0))return
  const visible: T[] = []
  for (const t of cache) {
    if (t.zoom >= scale && tileIntersectsView(t, view, size)) visible.push(t)
  }
  if(!visible.length)return
  const bounds={x:-view.x/view.zoom,y:-view.y/view.zoom,width:size.width/view.zoom,height:size.height/view.zoom}
  if(wholeTier)return completeSourceTier(visible,bounds)
  if(tilesCoverBounds(visible,bounds,scale))return visible.sort((a,b)=>a.zoom-b.zoom||a.used-b.used)
}

/** Reproject an already completed return view while exact work continues.
 * Wheel roundtrips can differ by a few float scroll-input bits. Limit the
 * density difference to less than 1/256 device pixel over the whole viewport.
 * This never satisfies native demand or skips the current exact raster. */
export function retainedSourceReturn<T extends RasterTile & {used:number}>(cache:Iterable<T>,view:CanvasCamera,
  size:{width:number;height:number},dpr:number,wholeTier=false):T[]|undefined {
  const pixels=Math.max(size.width,size.height)*dpr
  if(!Number.isFinite(pixels)||pixels<=0)return
  return retainedZoomOut(cache,view,size,dpr*(1-1/(256*Math.max(1,pixels))),wholeTier)
}

let detailScratch:RasterTile[]=[]
let detailScratchBusy=false
export function sourceTileBringsDetail(tile:RasterTile,view:CanvasCamera,size:{width:number;height:number},resident:Iterable<RasterTile>){
  const g=tile.gutter??1
  const phaseX=tile.phaseX??0,phaseY=tile.phaseY??0
  if(!Number.isFinite(tile.zoom)||!(tile.zoom>0)||!Number.isFinite(g)||g<0||
      !Number.isFinite(phaseX)||!Number.isFinite(phaseY)||
      !Number.isFinite(tile.x)||!Number.isFinite(tile.y)||
      !Number.isFinite(tile.width)||!Number.isFinite(tile.height)||
      !(tile.width-2*g>0&&tile.height-2*g>0)||
      !Number.isFinite(view.zoom)||!(view.zoom>0)||!Number.isFinite(view.x)||!Number.isFinite(view.y)||
      !Number.isFinite(size.width)||!Number.isFinite(size.height)||!(size.width>0&&size.height>0))return false
  const tileInv=1/tile.zoom
  const bx=(tile.x+g-phaseX)*tileInv,by=(tile.y+g-phaseY)*tileInv
  const viewInv=1/view.zoom
  const x=Math.max(bx,-view.x*viewInv),y=Math.max(by,-view.y*viewInv)
  const right=Math.min(bx+(tile.width-2*g)*tileInv,(size.width-view.x)*viewInv)
  const bottom=Math.min(by+(tile.height-2*g)*tileInv,(size.height-view.y)*viewInv)
  if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(right)||!Number.isFinite(bottom)||right<=x||bottom<=y)return false
  const bounds={x,y,width:right-x,height:bottom-y}
  if(Array.isArray(resident))return !tilesCoverBounds(resident,bounds,tile.zoom)
  // Preserve iterable order for the sweep while reusing one bounded buffer.
  // A reentrant iterable falls back to a private copy instead of clobbering it.
  if(!detailScratchBusy){
    detailScratchBusy=true
    try{
      detailScratch.length=0
      for(const item of resident)detailScratch.push(item)
      return !tilesCoverBounds(detailScratch,bounds,tile.zoom)
    }finally{
      detailScratch.length=0
      detailScratchBusy=false
    }
  }
  return !tilesCoverBounds([...resident],bounds,tile.zoom)
}

/** A scheduling hint from already displayed source pixels. Sample the visible
 * material, so one tiny high-density tile cannot set the whole view's rung.
 * Zero-allocation 5-point probe matching the original (.2/.8/.5) lattice. */
export function visibleSourceDensity(tiles:Iterable<RasterTile>, view:CanvasCamera, size:{width:number;height:number},
  bounds:{x:number;y:number;width:number;height:number}){
  if(!Number.isFinite(view.zoom)||!(view.zoom>0)||!Number.isFinite(view.x)||!Number.isFinite(view.y)||
      !Number.isFinite(size.width)||!Number.isFinite(size.height)||!(size.width>0&&size.height>0))return 0
  const left=Math.max(bounds.x,-view.x/view.zoom),top=Math.max(bounds.y,-view.y/view.zoom)
  const right=Math.min(bounds.x+bounds.width,(size.width-view.x)/view.zoom)
  const bottom=Math.min(bounds.y+bounds.height,(size.height-view.y)/view.zoom)
  if(left>=right||top>=bottom)return 0
  const spanX=right-left,spanY=bottom-top
  const x0=left+spanX*.2,y0=top+spanY*.2
  const x1=left+spanX*.8,y1=y0
  const x2=left+spanX*.5,y2=top+spanY*.5
  const x3=x0,y3=top+spanY*.8
  const x4=x1,y4=y3
  let s0=0,s1=0,s2=0,s3=0,s4=0
  for(const tile of tiles){
    const g=tile.gutter??1,z=tile.zoom,px=tile.phaseX??0,py=tile.phaseY??0
    if(!Number.isFinite(z)||!(z>0)||!Number.isFinite(g)||g<0||!Number.isFinite(px)||!Number.isFinite(py))continue
    const minX=tile.x+g,maxX=tile.x+tile.width-g,minY=tile.y+g,maxY=tile.y+tile.height-g
    let tx=x0*z+px,ty=y0*z+py
    if(tx>=minX&&tx<maxX&&ty>=minY&&ty<maxY&&z>s0)s0=z
    tx=x1*z+px;ty=y1*z+py
    if(tx>=minX&&tx<maxX&&ty>=minY&&ty<maxY&&z>s1)s1=z
    tx=x2*z+px;ty=y2*z+py
    if(tx>=minX&&tx<maxX&&ty>=minY&&ty<maxY&&z>s2)s2=z
    tx=x3*z+px;ty=y3*z+py
    if(tx>=minX&&tx<maxX&&ty>=minY&&ty<maxY&&z>s3)s3=z
    tx=x4*z+px;ty=y4*z+py
    if(tx>=minX&&tx<maxX&&ty>=minY&&ty<maxY&&z>s4)s4=z
  }
  let m=s0
  if(s1<m)m=s1
  if(s2<m)m=s2
  if(s3<m)m=s3
  if(s4<m)m=s4
  return m
}

let idleScratchCapacity=0
let idleHoriz=new Uint8Array(0)
let idleDistSq=new Float64Array(0)
const idleOrder:number[]=[]
const byIdlePriority=(a:number,b:number)=>idleHoriz[b]-idleHoriz[a]||idleDistSq[a]-idleDistSq[b]||a-b

function reserveIdleScratch(required:number){
  const capacity=Math.max(required,idleScratchCapacity*2,64)
  idleHoriz=new Uint8Array(capacity)
  idleDistSq=new Float64Array(capacity)
  idleScratchCapacity=capacity
}

/** Source-revision-owned demand. Required coverage and optional warm pixels
 * have separate sets; neither residency nor a frame receipt lives here. */
export class SourceViewportPlanner {
  private readonly demands:Array<{key:readonly number[];value:ReturnType<SourceViewportPlanner['compute']>}|undefined>=[undefined,undefined]
  private previous?:CanvasCamera
  private zoomingOut=false
  private zoomingIn=false
  private visibleDensity=0
  private zoomFocus?:{x:number;y:number}
  private inwardRung=0
  private coverageRetry?:{view:CanvasCamera;ratio:number;width:number;height:number}
  private direction?:{previous:CanvasCamera;view:CanvasCamera}
  private readonly panVelocity=new PanVelocityPredictor()
  private momentum?:PanMomentum
  private accepted?:{view:CanvasCamera;dpr:number;raster:ReturnType<typeof canvasRasterPlan>}
  private readonly bandGrids=new Map<string,MaterialBandGrid>()
  private minifiedWindow?:{scale:number;phase:{x:number;y:number};rect:Rect}
  constructor(private readonly rasterProfile:string,private readonly colorManaged:boolean, private readonly material=false,
    private readonly overview=false,private readonly minifiedFullSource=false){}
  focus(view:CanvasCamera,width:number,height:number){
    const focus=this.zoomFocus
    const validFocus=focus&&Number.isFinite(focus.x)&&Number.isFinite(focus.y)?focus:undefined
    if(!Number.isFinite(view.zoom)||!(view.zoom>0)||!Number.isFinite(view.x)||!Number.isFinite(view.y)||
        !Number.isFinite(width)||!Number.isFinite(height))return validFocus??{x:0,y:0}
    if(validFocus&&validFocus.x*view.zoom+view.x>=0&&validFocus.x*view.zoom+view.x<width&&validFocus.y*view.zoom+view.y>=0&&validFocus.y*view.zoom+view.y<height)return validFocus
    const x=(width/2-view.x)/view.zoom,y=(height/2-view.y)/view.zoom
    return Number.isFinite(x)&&Number.isFinite(y)?{x,y}:validFocus??{x:0,y:0}
  }
  /** A physical gap or rejected display band retries the same native density
   * on the established, uncropped tile lattice before any lower tier. */
  retryNativeCoverage(view:CanvasCamera,ratio:number,width:number,height:number){
    const old=this.coverageRetry
    if(old&&old.view.x===view.x&&old.view.y===view.y&&old.view.zoom===view.zoom&&old.ratio===ratio&&old.width===width&&old.height===height)return false
    this.coverageRetry={view:{...view},ratio,width,height}
    this.minifiedWindow=undefined
    this.demands[0]=this.demands[1]=undefined
    return true
  }
  /** Only a completed native presentation establishes the lattice to retain
   * through a pan. Speculative settled plans must not replace this receipt. */
  presented(view:CanvasCamera,dpr:number,width:number,height:number){
    this.inwardRung=0
    const density=view.zoom*dpr
    if(Number.isFinite(density)&&density>0)this.visibleDensity=density
    if(this.accepted?.dpr===dpr&&this.accepted.view.x===view.x&&this.accepted.view.y===view.y&&this.accepted.view.zoom===view.zoom)return
    this.accepted={view:{...view},dpr,raster:canvasRasterPlan(view,dpr,width,height,{rasterProfile:this.rasterProfile,exactPhase:true})}
    this.demands[1]=undefined
  }
  presentedDetail(scale:number){
    if(!Number.isFinite(scale)||!(scale>0))return false
    if(scale>this.visibleDensity){this.visibleDensity=scale;this.demands[1]=undefined;return true}
    return false
  }
  plan(view:CanvasCamera,dpr:number,width:number,height:number,moving:boolean,ceiling?:number,continuousZoom=false,window?:{x:number;y:number;width:number;height:number}){
    const retry=this.coverageRetry
    if(retry&&(retry.view.x!==view.x||retry.view.y!==view.y||retry.view.zoom!==view.zoom||retry.ratio!==dpr||retry.width!==width||retry.height!==height))this.coverageRetry=undefined
    if(this.previous && (this.previous.x!==view.x || this.previous.y!==view.y || this.previous.zoom!==view.zoom)) {
      this.zoomingOut=view.zoom<this.previous.zoom
      if(this.zoomingOut && this.inwardRung!==0){this.inwardRung=0;this.demands[1]=undefined}
      this.zoomingIn=view.zoom>this.previous.zoom
      if(this.zoomingIn){
        const delta=view.zoom-this.previous.zoom
        this.zoomFocus={x:(this.previous.x-view.x)/delta,y:(this.previous.y-view.y)/delta}
      }
      this.direction=this.previous.zoom===view.zoom?{previous:this.previous,view:{...view}}:undefined
      this.momentum=this.panVelocity.sample(view)
    } else if(!this.previous) {
      this.momentum=this.panVelocity.sample(view)
    }
    this.previous={...view}
    const slot=moving?1:0,previous=this.demands[slot]
    const dir=this.direction,focus=this.zoomFocus,mom=this.momentum
    const k0=view.x,k1=view.y,k2=view.zoom,k3=dpr,k4=width,k5=height,k6=Number(moving),k7=Number(this.zoomingOut),
      k8=ceiling??Number.NaN,k9=Number(continuousZoom),k10=window?1:0,k11=window?.x??0,k12=window?.y??0,
      k13=window?.width??width,k14=window?.height??height,k15=Number(this.zoomingIn),
      k16=dir?1:0,k17=dir?.previous.x??0,k18=dir?.previous.y??0,k19=dir?.previous.zoom??0,
      k20=dir?.view.x??0,k21=dir?.view.y??0,k22=dir?.view.zoom??0,
      k23=focus?1:0,k24=focus?.x??0,k25=focus?.y??0,
      k26=mom?1:0,k27=mom?.vx??0,k28=mom?.vy??0,k29=mom?.lookaheadScale??0,
      k30=Number(!!this.coverageRetry)
    if(previous){
      const pk=previous.key
      if(Object.is(pk[0],k0)&&Object.is(pk[1],k1)&&Object.is(pk[2],k2)&&Object.is(pk[3],k3)&&Object.is(pk[4],k4)&&
         Object.is(pk[5],k5)&&Object.is(pk[6],k6)&&Object.is(pk[7],k7)&&Object.is(pk[8],k8)&&Object.is(pk[9],k9)&&
         Object.is(pk[10],k10)&&Object.is(pk[11],k11)&&Object.is(pk[12],k12)&&Object.is(pk[13],k13)&&
         Object.is(pk[14],k14)&&Object.is(pk[15],k15)&&Object.is(pk[16],k16)&&Object.is(pk[17],k17)&&
         Object.is(pk[18],k18)&&Object.is(pk[19],k19)&&Object.is(pk[20],k20)&&Object.is(pk[21],k21)&&
         Object.is(pk[22],k22)&&Object.is(pk[23],k23)&&Object.is(pk[24],k24)&&Object.is(pk[25],k25)&&
         Object.is(pk[26],k26)&&Object.is(pk[27],k27)&&Object.is(pk[28],k28)&&Object.is(pk[29],k29)&&
         Object.is(pk[30],k30))return previous.value
    }
    const key=[k0,k1,k2,k3,k4,k5,k6,k7,k8,k9,k10,k11,k12,k13,k14,k15,k16,k17,k18,k19,k20,k21,k22,k23,k24,k25,k26,k27,k28,k29,k30]
    const value=this.compute(view,dpr,width,height,moving,ceiling,continuousZoom,window)
    this.demands[slot]={key,value};return value
  }
  private compute(view:CanvasCamera,ratio:number,width:number,height:number,moving:boolean,ceiling?:number,continuousZoom=false,window?:{x:number;y:number;width:number;height:number}){
    const reduced=moving && this.zoomingOut && allowsReducedSampling(view.zoom)
    const native=view.zoom*ratio
    const panBands=!!this.direction && this.material && this.colorManaged && this.rasterProfile==='figmaSubpixel'
    const nativeLattice=!moving || this.zoomingIn&&!continuousZoom || panBands
    let scale=reduced ? Math.min(native,tileLevel(native/2)) : !nativeLattice ? nativeTileMotionScale(view,ratio,width,height) : undefined
    if(moving&&continuousZoom&&this.zoomingIn&&this.visibleDensity>0&&native>this.visibleDensity){
      // One lattice stays in flight across wheel ticks. Retarget when it is
      // outside the preview ratio of this camera, and do not replace it with
      // anything coarser than half the native density. Waiting until an 8×
      // gap, then rastering native/4, left the fit bitmap stretched for the
      // whole gesture. Quiet still certifies the native lattice.
      const motion=scale&&scale>0?scale:nativeTileMotionScale(view,ratio,width,height)
      this.inwardRung=continuousZoomInScale(this.visibleDensity,native,motion,this.inwardRung)
      scale=this.inwardRung
    }
    let raster=canvasRasterPlan(view,ratio,width,height,{rasterProfile:this.rasterProfile,exactPhase:nativeLattice,
      samplingScale:ceiling===undefined?scale:Math.min(ceiling,scale??view.zoom*ratio)})
    const bounds={x:-view.x/view.zoom,y:-view.y/view.zoom,width:width/view.zoom,height:height/view.zoom}
    const options={rasterProfile:this.rasterProfile}
    const dependent=tileComputationDependsOnCamera(options,this.colorManaged)
    const accepted=this.accepted
    // Translation does not change sampling density. Keep the last presented
    // fractional lattice while panning instead of switching to phase zero and
    // a zoom rung, then repainting the same viewport again on pointer release.
    // Screen-anchored byte dithering still owns its original camera semantics.
    if(ceiling===undefined&&moving&&!dependent&&accepted?.dpr===ratio&&accepted.view.zoom===view.zoom&&
      [-view.x,width-view.x,-view.y,height-view.y].every(value=>Math.abs(value*ratio)<4_000_000))raster=accepted.raster
    // Keep the device-space filter halo and its 1/8-pixel samples representable
    // on distant source pages. World tile addresses and fractional AA phase
    // stay unchanged. Adjacent tiles share a stable integer translation.
    if(!dependent && this.colorManaged){
      const left=bounds.x*raster.scale,top=bounds.y*raster.scale
      const right=left+bounds.width*raster.scale,bottom=top+bounds.height*raster.scale
      if([left+raster.camera.x,right+raster.camera.x,top+raster.camera.y,bottom+raster.camera.y].some(v=>Math.abs(v)>983040)){
        const local=(center:number,phase:number)=>65536-Math.floor(center/32768)*32768+phase
        raster={...raster,camera:{x:local((left+right)/2,raster.phase.x),y:local((top+bottom)/2,raster.phase.y),zoom:raster.scale}}
      }
    }
    const computationCamera=periodicComputationCamera(raster.camera,options,this.colorManaged)
    const addressed=planTilesWithPrefetchRim(bounds,raster.scale,256,raster.phase,
      import.meta.env.VITE_DESIGN_SOURCE_PREFETCH==='0'?0:1)
    const rekey=(tile:RasterTile)=>({...tile,key:tileComputationKey(tile,computationCamera,dependent)})
    let viewport=addressed.viewport,bandGrid:MaterialBandGrid|undefined
    if(!this.coverageRetry&&this.material&&this.colorManaged&&this.rasterProfile==='figmaSubpixel'){
      if(nativeLattice&&raster.scale>=8){
        const slot=[raster.scale,ratio,width,height].join('/')
        bandGrid=this.bandGrids.get(slot)
        if(!bandGrid){
          bandGrid=materialBandGrid(bounds,raster.scale,raster.phase)
          if(this.bandGrids.size>=16)this.bandGrids.delete(this.bandGrids.keys().next().value!)
          this.bandGrids.set(slot,bandGrid)
        }
        viewport=fixedMaterialTiles(bounds,raster.scale,raster.phase,bandGrid)??viewport
      }
      else if(moving&&this.zoomingIn&&continuousZoom&&raster.scale>=2&&view.zoom*ratio<8)
        viewport=materialTiles(bounds,raster.scale,raster.phase,MOVING_DETAIL_CORE,this.zoomFocus)??viewport
    }
    if(!bandGrid&&!this.coverageRetry&&nativeLattice&&this.colorManaged&&raster.scale>=8&&this.rasterProfile==='figmaSubpixel'){
      // Edge tiles often cover less than half a GPU surface on a Retina
      // viewport. Keep a stable 64-device-pixel rim and the original AA
      // gutter. Crops have their own texture identity and world placement.
      const unit=64
      const l=Math.floor((bounds.x*raster.scale+raster.phase.x)/unit)*unit
      const t=Math.floor((bounds.y*raster.scale+raster.phase.y)/unit)*unit
      const r=Math.ceil(((bounds.x+bounds.width)*raster.scale+raster.phase.x)/unit)*unit
      const b=Math.ceil(((bounds.y+bounds.height)*raster.scale+raster.phase.y)/unit)*unit
      viewport=viewport.map(tile=>{
        const g=tile.gutter??1,x=Math.max(l,tile.x+g)-g,y=Math.max(t,tile.y+g)-g
        const w=Math.min(r,tile.x+tile.width-g)+g-x,h=Math.min(b,tile.y+tile.height-g)+g-y
        if(w<=2*g||h<=2*g||x===tile.x&&y===tile.y&&w===tile.width&&h===tile.height)return tile
        return {...tile,x,y,width:w,height:h,key:[tile.key,'crop',x,y,w,h].join('/')}
      })
    }
    if (import.meta.env.VITE_DESIGN_SOURCE_CROP_MINIFIED !== '0' && this.minifiedFullSource &&
        !this.coverageRetry && raster.scale === native && native <= .5 && this.rasterProfile === 'analytic') {
      // Keep the original device lattice and one-pixel gutter. Reuse the
      // edge textures while the new viewport still fits their aligned rim.
      const left = Math.floor(bounds.x * native + raster.phase.x)
      const top = Math.floor(bounds.y * native + raster.phase.y)
      const right = Math.ceil((bounds.x + bounds.width) * native + raster.phase.x)
      const bottom = Math.ceil((bounds.y + bounds.height) * native + raster.phase.y)
      const saved = this.minifiedWindow
      const retained = saved?.scale === native && saved.phase.x === raster.phase.x && saved.phase.y === raster.phase.y &&
        left >= saved.rect.x && top >= saved.rect.y &&
        right <= saved.rect.x + saved.rect.w && bottom <= saved.rect.y + saved.rect.h ? saved.rect : undefined
      // A moving viewport outside the retained window keeps the established
      // full grid until it settles at its new position.
      const unit = 64, rim = 32
      if (retained || !moving) {
        const x = Math.floor((left - rim) / unit) * unit
        const y = Math.floor((top - rim) / unit) * unit
        const rect = retained ?? {x,y,w:Math.ceil((right + rim) / unit) * unit - x,
          h:Math.ceil((bottom + rim) / unit) * unit - y}
        this.minifiedWindow = {scale:native,phase:raster.phase,rect}
        viewport = viewport.map(tile => clipAlignedTile(tile, rect))
      }
    }
    // Catalogue bounds only change order. Dropping tiles outside a material
    // window left screen-aligned holes: at 25% the art can cover less than
    // 80% of the viewport, the omitted lattice never gets scheduled, and the
    // presenter then paints those gaps as page background through the
    // isometric faces. A declined coverage retry still asks for the full set.
    if(window&&this.overview&&!this.coverageRetry&&raster.scale<8){
      const clipped={...view,x:view.x-window.x,y:view.y-window.y}
      const hits:typeof viewport=[],rest:typeof viewport=[]
      for(const tile of viewport)(tileIntersectsView(tile,clipped,window)?hits:rest).push(tile)
      if(hits.length&&rest.length)viewport=[...hits,...rest]
    }
    const tiles=viewport.map(rekey)
    let rim=addressed.rim.map(rekey)
    if(bandGrid){
      const pad=256/raster.scale,keys=new Set(viewport.map(t=>t.key))
      const neighbours=this.direction && import.meta.env.VITE_DESIGN_SOURCE_PREFETCH!=='0' &&
        fixedMaterialTiles({x:bounds.x-pad,y:bounds.y-pad,width:bounds.width+2*pad,height:bounds.height+2*pad},raster.scale,raster.phase,bandGrid)
      rim=neighbours?neighbours.filter(t=>!keys.has(t.key)).map(t=>({...rekey(t),prefetch:true})):[]
    }
    const directional=this.direction?.view.zoom===view.zoom
      ?panPrefetch(rim,this.direction.previous,this.direction.view,bounds,SOURCE_PREFETCH_BUDGET,this.momentum):[]
    // Directionless idle frames warm both horizontal neighbours first. No
    // enlargement of the viewport plan, raster batch or GPU working budget.
    let candidates:RasterTile[]
    if(this.material&&!this.direction){
      candidates=[]
    } else if(directional.length){
      candidates=directional
    } else {
      const count=rim.length
      if(count>idleScratchCapacity)reserveIdleScratch(count)
      const boundsBottom=bounds.y+bounds.height
      const centerX=(bounds.x+bounds.width/2)*raster.scale
      const centerY=(bounds.y+bounds.height/2)*raster.scale
      for(let i=0;i<count;i++){
        const tile=rim[i]
        const g=tile.gutter??1,py=tile.phaseY??0
        const ty=(tile.y+g-py)/tile.zoom
        const tb=(tile.y+tile.height-g-py)/tile.zoom
        idleHoriz[i]=ty<boundsBottom && tb>bounds.y ? 1 : 0
        const dx=tile.x+tile.width*0.5-centerX,dy=tile.y+tile.height*0.5-centerY
        idleDistSq[i]=dx*dx+dy*dy
        idleOrder[i]=i
      }
      idleOrder.length=count
      if(count>1)idleOrder.sort(byIdlePriority)
      candidates=[]
      for(let i=0;i<count;i++)candidates.push(rim[idleOrder[i]])
    }
    let bytes=0
    const prefetch:RasterTile[]=[]
    for(let i=0;i<candidates.length;i++){
      const tile=candidates[i]
      const cost=tile.width*tile.height*4
      if(bytes+cost>SOURCE_PREFETCH_BUDGET.bytes)continue
      bytes+=cost
      prefetch.push(tile)
      if(prefetch.length>=SOURCE_PREFETCH_BUDGET.tiles)break
    }
    const tileKeys=new Set<string>()
    for(let i=0;i<tiles.length;i++)tileKeys.add(tiles[i].key)
    const prefetchKeys=new Set<string>()
    for(let i=0;i<prefetch.length;i++)prefetchKeys.add(prefetch[i].key)
    return {ratio,raster,tiles,keys:tileKeys,prefetch,prefetchKeys,
      exact:canvasRasterPhaseMatches(view,ratio,raster.scale,raster.phase)}
  }
}
