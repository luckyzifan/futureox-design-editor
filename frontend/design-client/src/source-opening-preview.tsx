import { catalogueIndex, publishCatalogue } from './source-viewport-index'
import {MATERIAL_MARGIN} from './kernel/source-overview-window'
import {sourceErrorKind} from './source-error-text'
import {thumbnailScale} from './source-material-scope'
import {PASTEBOARD_COVERAGE} from './kernel/cpu-tile-frame'
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type RefObject} from 'react'
import {useInterfacePreferences} from './interface-preference'
import type {CanvasCamera} from './canvas-camera'
import type {LargeDocumentBridge, LargeDocumentOwner, OpeningPage, SourceCanvasSnapshot, SourceCanvasBox, SourceCanvasItem} from './desktop'

export type OpeningView = {
  owner:LargeDocumentOwner; bounds:SourceCanvasBox; items:SourceCanvasItem[]; pages:OpeningPage[];
  materialDisplay?:SourceCanvasSnapshot; images:ReadonlyMap<number,string>; finished:boolean; pageFinished?:boolean; cacheHit:boolean; rendered:number
}
export const SOURCE_DETAIL_SAMPLE_MS=120
export function useSourceOpening(bridge:LargeDocumentBridge, generation:number|undefined, onWindowLimit?:(message:string)=>void) {
  const [value,setValue]=useState<{generation:number;view:OpeningView}>()
  const priority=useRef<{pageId?:string;material?:number;viewport?:SourceCanvasBox;viewportDensity?:number;viewportAnchor?:[number,number]}>({})
  const focusedAt=useRef(-Infinity)
  const wake=useRef<()=>void>(()=>{})
  const onWindowLimitRef=useRef(onWindowLimit)
  onWindowLimitRef.current=onWindowLimit
  useEffect(()=>{
    if(generation===undefined || !bridge.openingView)return
    const read=bridge.openingView.bind(bridge)
    let failures=0,reported='',live=true, inFlight=false, timer:ReturnType<typeof setTimeout>|undefined
    const reportWindow=(message:string)=>{
      if(!message||message===reported)return
      reported=message
      onWindowLimitRef.current?.(message)
    }
    let owner:LargeDocumentOwner|undefined, pages:OpeningPage[]=[], cursor=0, detailCursor=0, finished=false, pageFinished=false, lastDisplay:SourceCanvasSnapshot|undefined
    let catalogueItems:SourceCanvasItem[]=[]
    const items:SourceCanvasItem[]=[], images=new Map<number,string>(),baseImages=new Map<number,string>(),refined=new Map<number,number>()
    const poll=async()=>{
      if(!live||inFlight)return
      clearTimeout(timer);inFlight=true
      const priorityAtStart = priority.current
      let delay:number|undefined=65
      try {
        const reply=await read({owner,offset:items.length,cursor,detailCursor,...priority.current})
        if(!live)return
        if(reply.status==='error')throw Error(reply.message)
        failures=0
        if(reply.status==='ok' && reply.phase==='unavailable' || reply.status==='cancelled' && owner){setValue(undefined);live=false;return}
        if(reply.status==='ok' && reply.phase==='available'){
          if(owner&&(owner.documentId!==reply.owner.documentId||owner.sessionEpoch!==reply.owner.sessionEpoch))return
          if(typeof reply.windowLimit==='string')reportWindow(reply.windowLimit)
          owner=reply.owner; if(reply.pages)pages=reply.pages
          if(reply.offset!==items.length || reply.cursor!==cursor+reply.images.length)throw Error('Invalid material preview batch')
          items.push(...reply.items);cursor=reply.cursor
          if(reply.items.length)catalogueItems=items.length===reply.total ? publishCatalogue(items.slice()) : items.slice()
          for(const {index,png} of reply.images){
            const src='data:image/png;base64,'+png
            baseImages.set(index,src)
            if(!refined.has(index))images.set(index,src)
          }
          let evicted=false
          const base=reply.detailBase??0
          for(const [index,sequence] of refined)if(sequence<=base){
            refined.delete(index);const fallback=baseImages.get(index)
            if(fallback){images.set(index,fallback);evicted=true}
          }
          const next=reply.nextDetailCursor??(detailCursor+Number(!!reply.detail))
          if(next!==Math.max(detailCursor,base)+Number(!!reply.detail))throw Error('Invalid source detail cursor')
          detailCursor=next
          if(reply.detail){
            const {index,png}=reply.detail
            if(index<0||index>=items.length)throw Error('Invalid material detail receipt')
            const src='data:image/png;base64,'+png
            const decoded=new Image();decoded.src=src
            try{await decoded.decode();if(!live)return;refined.set(index,detailCursor);images.set(index,src)}catch{/* Keep the visible base pixels. */}
          }
          const selected=priority.current.material
          const display=selected===undefined ? undefined :
            reply.materialDisplay?.openingMaterial===selected ? reply.materialDisplay :
              lastDisplay?.openingMaterial===selected ? lastDisplay : undefined
          const displayChanged=display?.token!==lastDisplay?.token
          lastDisplay=display
          // The first decoded boards can paint before the rest of a 100MB+
          // catalogue has been copied. Indices still match the catalogue, so
          // an image only appears once its placement row has arrived.
          const prefixReady=items.length>0&&[...images.keys()].some(index=>index<items.length)
          const nextPageFinished=Boolean(reply.pageFinished)&&items.length===reply.total
          if((items.length===reply.total||prefixReady) && (displayChanged || reply.items.length || reply.images.length || reply.detail || evicted || reply.finished!==finished || nextPageFinished!==pageFinished || !reply.total))
            setValue({generation,view:{owner,bounds:reply.bounds,items:catalogueItems,pages,materialDisplay:display,images:new Map(images),finished:reply.finished&&items.length===reply.total,pageFinished:nextPageFinished,cacheHit:reply.cacheHit,rendered:reply.rendered}})
          finished=reply.finished
          pageFinished=nextPageFinished
          if((reply.finished||nextPageFinished&&!reply.moreImages)&&!reply.indexing&&!reply.moreDetails&&!reply.detailPending&&!reply.detail&&items.length===reply.total){
            delay=undefined
            return
          }
          if(items.length<reply.total||reply.moreImages||reply.moreDetails||reply.detail)delay=0
          else if(reply.detailPending)delay=65
          else if(!reply.images.length)delay=priority.current.material!==undefined&&!display&&performance.now()-focusedAt.current<800?32:200
        }
      }catch(error) {
        const message=error instanceof Error?error.message:String(error)
        // A fixed window reject is not a transport failure. Keep the catalogue
        // and say so once, instead of wiping the preview after three retries.
        if(sourceErrorKind(message)==='window'){reportWindow(message);delay=250}
        else {
          delay=250
          if(++failures>=3 && live){live=false;setValue(undefined)}
        }
      }
      finally {
        inFlight=false
        // A material click can arrive while the preceding request owns the
        // cursor. Send its new priority as soon as that cursor is available.
        if(priorityAtStart!==priority.current)delay=0
        if(live&&delay!==undefined)timer=setTimeout(()=>void poll(),delay)
      }
    }
    priority.current={};wake.current=()=>{if(live)void poll()};void poll()
    return()=>{live=false;clearTimeout(timer);wake.current=()=>{}}
  },[bridge,generation])
  const setViewport=useCallback((viewport:SourceCanvasBox,viewportDensity?:number,anchor?:{x:number;y:number})=>{
    const old=priority.current.viewport
    if(old?.x===viewport.x&&old.y===viewport.y&&old.width===viewport.width&&old.height===viewport.height&&priority.current.viewportDensity===viewportDensity&&priority.current.viewportAnchor?.[0]===anchor?.x&&priority.current.viewportAnchor?.[1]===anchor?.y)return
    priority.current={...priority.current,viewport,viewportDensity,viewportAnchor:anchor?[anchor.x,anchor.y]:undefined};wake.current()
  },[])
  const focus=useCallback((pageId?:string,material?:number,opening=false)=>{
    if(priority.current.material!==material)focusedAt.current=opening?performance.now():-Infinity
    const pageChanged=priority.current.pageId!==undefined&&pageId!==priority.current.pageId
    priority.current=pageChanged?{pageId,material}:{...priority.current,pageId,material}
    wake.current()
  },[])
  return {setViewport,view:value?.generation===generation?value?.view:undefined,focus}
}

const MAX_BASE_THUMB_SIDE = 384
const MAX_MATERIAL_DETAIL_ROOTS = 32
// Scheduling must cover every board the hybrid sharpness check will reject.
// Prefer larger deficits first, while still scheduling a one-pixel deficit.
const MIN_SCREEN_DENSITY = 0.999
const MIN_DETAIL_DEVICE_SIDE = 24
const FALLBACK_OVERSIZED_PAGE_ROOTS = 16

/** Mirrors the backend opening catalogue budget (`opening::catalogue_side`) so
 * refinement decisions stay stable while thumbnails decode and never regress
 * when a sharper intermediate detail thumbnail arrives. */
export function catalogueBaseSide(items: readonly SourceCanvasItem[]) {
  if (!items.length) return MAX_BASE_THUMB_SIDE
  const indexed = catalogueIndex(items)
  if (indexed?.baseSide !== undefined) return indexed.baseSide
  let low = 1, high = MAX_BASE_THUMB_SIDE
  while (low < high) {
    const side = Math.ceil((low + high) / 2)
    let pixels = 0
    for (const item of items) {
      const w = Math.max(1, item.source.width), h = Math.max(1, item.source.height)
      const scale = Math.min(1, side / Math.max(w, h))
      pixels += Math.ceil(w * scale) * Math.ceil(h * scale)
    }
    if (pixels <= 2_097_152) low = side
    else high = side - 1
  }
  if (indexed) indexed.baseSide = low
  return low
}

/** Each image was rendered from this source root. Both this layer and the
 * precise native surface use the same packed world bounds and editor camera. */
export function visibleMaterialDetail(source: OpeningView, view: CanvasCamera, width:number, height:number, dpr:number,
  pageId?:string, focused?:number) {
  const visible:{index:number;area:number;screenSide:number}[]=[]
  const ranks = view.zoom > 0 ? catalogueIndex(source.items)?.candidates(view,width,height,pageId) : undefined
  for (let pos=0; pos<(ranks?.length ?? source.items.length); pos++) {
    const i = ranks ? ranks[pos] : pos
    const item=source.items[i];if(pageId&&item.pageId!==pageId)continue
    const b=item.placed,x=b.x*view.zoom+view.x,y=b.y*view.zoom+view.y,w=b.width*view.zoom,h=b.height*view.zoom
    const dx=Math.min(width,x+w)-Math.max(0,x),dy=Math.min(height,y+h)-Math.max(0,y)
    if(dx<=0||dy<=0)continue
    if(i===focused) return [i]
    visible.push({index:i,area:dx*dy,screenSide:Math.max(w,h)*dpr})
  }
  // Small viewports can refine all visible boards without ranking thumbnails.
  if(visible.length<=MAX_MATERIAL_DETAIL_ROOTS)return visible.map(v=>v.index)

  const baseSide = catalogueBaseSide(source.items)
  const screenScale = view.zoom * dpr
  const ranked=visible.map(({index,area,screenSide})=>{
    const b=source.items[index].placed
    const src=source.images.get(index)
    const missing=(source.finished||!!source.pageFinished)&&!src
    const actualThumb=thumbnailScale(src,b)
    const expectedBase=Math.min(1,baseSide/Math.max(1,b.width,b.height))
    // Non-PNG stubs return undefined; real PNG thumbnails are capped by their
    // base catalogue density so an intermediate 768px detail image never drops
    // native WebGPU refinement back to a thumbnail.
    const baseScale=actualThumb!==undefined&&actualThumb>0?Math.min(actualThumb,expectedBase):expectedBase
    const blurRatio=screenScale/Math.max(1e-6,baseScale)
    const undersampled = (actualThumb !== undefined && actualThumb > 0 && actualThumb < screenScale * MIN_SCREEN_DENSITY)
      || (blurRatio > 1.05 && screenSide >= MIN_DETAIL_DEVICE_SIDE)
    const priority=(missing?1e12:0)+(undersampled?area*blurRatio:area)
    return {index,missing,undersampled,priority}
  })
  // On dense pages (>32 visible boards), refine missing and under-sampled
  // boards first (ranked by blur ratio * screen area), capping at 32 so
  // conversion stays bounded and responsive.
  const needed=ranked.filter(v=>v.missing||v.undersampled)
  const pool=needed.length?needed:ranked
  const limit=needed.length?MAX_MATERIAL_DETAIL_ROOTS:FALLBACK_OVERSIZED_PAGE_ROOTS
  return pool.sort((a,b)=>b.priority-a.priority||a.index-b.index).slice(0,limit).map(v=>v.index).sort((a,b)=>a-b)
}

/** Honest clarity check for hybrid native + thumbnail views: returns true only
 * when every visible board on the active page is either natively refined or
 * backed by a decoded thumbnail whose pixel density already meets screen DPR. */
export function viewportMaterialsMeetScreenDensity(
  source: OpeningView,
  view: CanvasCamera,
  width: number,
  height: number,
  dpr: number,
  pageId: string | undefined,
  nativeKeys: ReadonlySet<string> | undefined,
  catalogue: readonly SourceCanvasItem[],
) {
  if (!(width > 0) || !(height > 0) || !(view.zoom > 0) || !(dpr > 0)) return false
  const screenScale = view.zoom * dpr
  let anyVisible = false
  const ranks = view.zoom > 0 ? catalogueIndex(source.items)?.candidates(view,width,height,pageId) : undefined
  for (let pos=0; pos<(ranks?.length ?? source.items.length); pos++) {
    const i = ranks ? ranks[pos] : pos
    const item = source.items[i]
    if (pageId && item.pageId !== pageId) continue
    const b = item.placed
    const x = b.x * view.zoom + view.x, y = b.y * view.zoom + view.y
    const w = b.width * view.zoom, h = b.height * view.zoom
    if (x >= width || y >= height || x + w <= 0 || y + h <= 0) continue
    anyVisible = true
    const key = catalogue[i]?.key ?? item.key
    if (nativeKeys?.has(key)) continue
    const thumb = thumbnailScale(source.images.get(i), b)
    if (thumb === undefined || thumb < screenScale * MIN_SCREEN_DENSITY) return false
  }
  return anyVisible
}
export type SourceThumbnailCoverage=RefObject<((view:CanvasCamera,width:number,height:number,requirement?:'all'|'any',maximumScale?:number)=>boolean)|undefined>
const Thumbnail=memo(function Thumbnail({item,index,src,loaded,onImageReady}:{item:SourceCanvasItem;index:number;src:string;loaded:Map<number,string>;onImageReady?:()=>void}){
  useLayoutEffect(()=>()=>{if(loaded.get(index)===src)loaded.delete(index)},[index,src,loaded])
  const b=item.placed
  return <image data-opening-material={index} data-opening-page={item.pageId} x={b.x} y={b.y} width={b.width} height={b.height}
    preserveAspectRatio="none" href={src} onLoad={e=>{if(e.currentTarget.getAttribute('href')===src){loaded.set(index,src);onImageReady?.()}}}/>
})
export function SourceOpeningSurface({source,view,width,height,pageId,focused,onDetail,onViewport,coverage,onImageReady,nativeRegions=[]}:{
  source:OpeningView;view:CanvasCamera;width:number;height:number;pageId?:string;focused?:number
  onDetail?:(roots:number[])=>void;onViewport?:(box:SourceCanvasBox,density:number)=>void;coverage?:SourceThumbnailCoverage;onImageReady?:()=>void;nativeRegions?:readonly SourceCanvasBox[]
}) {
  const index = catalogueIndex(source.items)
  const count = useMemo(() => index?.count(pageId) ?? (pageId ? source.items.filter(it=>it.pageId===pageId).length : source.items.length), [source.items,pageId,index])
  const loaded=useMemo(()=>new Map<number,string>(),[source.owner.documentId,source.owner.sessionEpoch])
  // Ordinary source pages keep their thumbnails mounted. On very large pages
  // move an overscanned window in whole viewport steps, outside pointer events.
  const scale=count>512||count>32&&view.zoom>=1?2**Math.floor(Math.log2(view.zoom)):0
  const sx=scale?width/scale:0,sy=scale?height/scale:0
  const cx=sx?Math.floor((width/2-view.x)/view.zoom/sx):0,cy=sy?Math.floor((height/2-view.y)/view.zoom/sy):0
  const windowRows=useMemo(()=>{
    if (index && sx && sy) return index.window((cx-1)*sx,(cy-1)*sy,(cx+2)*sx,(cy+2)*sy,pageId)
    return source.items.map((item,index)=>({item,index})).filter(({item})=>{
      if(pageId && item.pageId!==pageId) return false
      const b=item.placed
      return !(sx&&sy) || (b.x+b.width>(cx-1)*sx && b.y+b.height>(cy-1)*sy && b.x<(cx+2)*sx && b.y<(cy+2)*sy)
    })
  },[index,source.items,pageId,sx,sy,cx,cy])
  const images=useMemo(()=>windowRows.map(({item,index})=>{
    const src=source.images.get(index)
    return src?<Thumbnail key={index} item={item} index={index} src={src} loaded={loaded} onImageReady={onImageReady}/>:null
  }),[windowRows,source.images,loaded,onImageReady])
  useLayoutEffect(()=>{
    if(!coverage)return
    coverage.current=(camera,w,h,requirement='all',maximumScale)=>{
      if(requirement==='all'&&sx&&sy&&(-camera.x/camera.zoom<(cx-1)*sx || -camera.y/camera.zoom<(cy-1)*sy ||
        (w-camera.x)/camera.zoom>(cx+2)*sx || (h-camera.y)/camera.zoom>(cy+2)*sy))return false
      for(const {item,index} of windowRows){
        const b=item.placed,x=b.x*camera.zoom+camera.x,y=b.y*camera.zoom+camera.y
        if(x>=w||y>=h||x+b.width*camera.zoom<=0||y+b.height*camera.zoom<=0)continue
        const src=source.images.get(index)
        const decoded=loaded.has(index)&&loaded.get(index)===src
        if(requirement==='any'&&decoded)return true
        if(requirement==='all'){
          if(!decoded)return false
          if(maximumScale!==undefined){
            const scale=thumbnailScale(src,b)
            if(scale===undefined||scale>maximumScale)return false
          }
        }
      }
      return requirement==='all'&&count>0
    }
    return ()=>{coverage.current=undefined}
  },[coverage,count,windowRows,loaded,source.images,sx,sy,cx,cy])
  const priorityPose=useRef<{x:number;y:number;zoom:number;width:number;height:number}|undefined>(undefined)
  useEffect(()=>{
    if(!onViewport||!width||!height)return
    const last=priorityPose.current
    if(last&&last.width===width&&last.height===height&&Math.abs(Math.log(view.zoom/last.zoom))<.12&&
       Math.abs(view.x-last.x*view.zoom/last.zoom)<width/8&&Math.abs(view.y-last.y*view.zoom/last.zoom)<height/8)return
    priorityPose.current={...view,width,height}
    onViewport({x:-view.x/view.zoom,y:-view.y/view.zoom,width:width/view.zoom,height:height/view.zoom},view.zoom*(window.devicePixelRatio||1))
  },[onViewport,view.x,view.y,view.zoom,width,height])
  const pending=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const latest=useRef({source,view,width,height,pageId,focused,onDetail,onViewport})
  latest.current={source,view,width,height,pageId,focused,onDetail,onViewport}
  useEffect(()=>()=>{clearTimeout(pending.current);pending.current=undefined},[source.owner.documentId,source.owner.sessionEpoch])
  useEffect(()=>{
    if(!onDetail||!width||!height||pending.current!==undefined)return
    // Sample the latest viewport during a continuous gesture as well as on
    // its last event. Restarting this timer on every wheel tick starves refinement.
    pending.current=setTimeout(()=>{
      pending.current=undefined
      const {source,view,width,height,pageId,focused,onDetail,onViewport}=latest.current
      if(!onDetail||!width||!height)return
      onViewport?.({x:-view.x/view.zoom,y:-view.y/view.zoom,width:width/view.zoom,height:height/view.zoom},view.zoom*(window.devicePixelRatio||1))
      onDetail(visibleMaterialDetail(source,view,width,height,window.devicePixelRatio||1,pageId,focused))
    },SOURCE_DETAIL_SAMPLE_MS)
  },[source.owner.documentId,source.owner.sessionEpoch,source.items,view.x,view.y,view.zoom,width,height,pageId,focused,onDetail,onViewport,source.finished,source.pageFinished,source.images])
  const panRef=useRef(view)
  const panned=panRef.current.zoom===view.zoom&&(panRef.current.x!==view.x||panRef.current.y!==view.y)
  panRef.current=view
  let cover=0
  const candidates = view.zoom > 0 ? index?.candidates(view,width,height,pageId) : undefined
  for(let pos=0;pos<(candidates?.length ?? source.items.length);pos++){
    const item=source.items[candidates ? candidates[pos] : pos]
    if(pageId && item.pageId!==pageId)continue
    const b=item.placed,x=b.x*view.zoom+view.x,y=b.y*view.zoom+view.y,w=b.width*view.zoom,h=b.height*view.zoom
    const l=Math.max(0,x),t=Math.max(0,y),r=Math.min(width,x+w),bo=Math.min(height,y+h)
    if(r>l&&bo>t)cover+=(r-l)*(bo-t)
  }
  let nativeL=Infinity,nativeT=Infinity,nativeR=-Infinity,nativeB=-Infinity
  for(const b of nativeRegions){
    const l=Math.max(0,b.x*view.zoom+view.x),t=Math.max(0,b.y*view.zoom+view.y)
    const r=Math.min(width,(b.x+b.width)*view.zoom+view.x),bo=Math.min(height,(b.y+b.height)*view.zoom+view.y)
    if(r>l&&bo>t){nativeL=Math.min(nativeL,l);nativeT=Math.min(nativeT,t);nativeR=Math.max(nativeR,r);nativeB=Math.max(nativeB,bo)}
  }
  const nativeUnclipped=nativeRegions.length>0&&(!(nativeR>nativeL)||!(nativeB>nativeT)||(nativeR-nativeL)*(nativeB-nativeT)<width*height*0.8)
  // Above the native canvas while the artboard is a small island or while the
  // native surface is unclipped for a partial subset of visible boards.
  // Otherwise the native bitmap's page fill (#f5f5f5) is the top layer and the
  // pan strip never shows this field.
  const aboveNative=width>0&&height>0&&(cover<width*height*0.8||nativeUnclipped)
  const { locale } = useInterfacePreferences()
  const patternId=useMemo(()=>`pasteboard-${source.owner.documentId}-${source.owner.sessionEpoch}`,[source.owner.documentId,source.owner.sessionEpoch])
  const maskId=patternId+'-native'
  return <svg className="source-opening-surface" aria-label={locale === 'en' ? 'Source file asset preview' : '源文件素材预览'} data-material-count={source.items.length}
    data-rendered-materials={source.images.size} data-source-owner={source.owner.documentId}
    data-source-coverage-extend={panned?'pan':undefined}
    data-native-regions={nativeRegions.length}
    width={width} height={height} style={{position:'absolute',inset:0,overflow:'hidden',pointerEvents:'none',zIndex:aboveNative?3:0}}>
    <defs>
      <pattern id={patternId} width="8" height="8" patternUnits="userSpaceOnUse">
        <rect width="8" height="8" fill={PASTEBOARD_COVERAGE[0]}/>
        <rect width="4" height="4" fill={PASTEBOARD_COVERAGE[1]}/>
        <rect x="4" y="4" width="4" height="4" fill={PASTEBOARD_COVERAGE[1]}/>
      </pattern>
      {aboveNative&&nativeRegions.length>0&&<mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height} style={{maskType:'luminance'}}>
        <rect width={width} height={height} fill="white"/>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          {nativeRegions.map((box,i)=><rect key={i} x={box.x} y={box.y} width={box.width} height={box.height} fill="black"/>)}
        </g>
      </mask>}
    </defs>
    <g mask={aboveNative&&nativeRegions.length>0?`url(#${maskId})`:undefined}>
    <rect width={width} height={height} fill={`url(#${patternId})`}/>
    <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
      {images}
    </g>
    </g>
  </svg>
}

// The full source lays out independent roots with spacing. Exclude adjacent
// pages from a page-specific view while retaining the gutter around each root.
export function sourcePageClip(boxes:readonly SourceCanvasBox[]|undefined,view:CanvasCamera,width:number,height:number,scopeOnly=false) {
  if(!boxes?.length||!(width>0)||!(height>0))return scopeOnly?'inset(100%)':undefined
  const rects:string[]=[]
  let unionL=Infinity,unionT=Infinity,unionR=-Infinity,unionB=-Infinity
  for(const b of boxes){
    const left=Math.max(0,(b.x-MATERIAL_MARGIN)*view.zoom+view.x),top=Math.max(0,(b.y-MATERIAL_MARGIN)*view.zoom+view.y)
    const right=Math.min(width,(b.x+b.width+MATERIAL_MARGIN)*view.zoom+view.x),bottom=Math.min(height,(b.y+b.height+MATERIAL_MARGIN)*view.zoom+view.y)
    if(!(right>left)||!(bottom>top))continue
    unionL=Math.min(unionL,left);unionT=Math.min(unionT,top);unionR=Math.max(unionR,right);unionB=Math.max(unionB,bottom)
    if(boxes.length!==1)rects.push(`M${left} ${top}H${right}V${bottom}H${left}Z`)
  }
  // A zoomed-out artboard is a small island. Clipping the native surface to
  // it leaves the pasteboard as the workspace gray, so a pan exposes a solid
  // #f5f5f5 strip no matter what the coarse tile painted.
  if(!(unionR>unionL)||!(unionB>unionT))return scopeOnly?'inset(100%)':undefined
  if(!scopeOnly&&(unionR-unionL)*(unionB-unionT)<width*height*0.8)return undefined
  if(unionL===0&&unionT===0&&unionR===width&&unionB===height&&boxes.length===1)return undefined
  if(boxes.length===1)return `inset(${unionT}px ${width-unionR}px ${height-unionB}px ${unionL}px)`
  return rects.length?`path("${rects.join(' ')}")`:undefined
}
