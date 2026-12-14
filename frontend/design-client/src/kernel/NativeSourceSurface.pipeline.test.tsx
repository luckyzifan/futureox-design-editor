// Mounted production controller; GPU transport is mocked here. Device pixels
// and overlap timings are verified separately by the native check entry.
// @ts-expect-error jsdom is a test-only runtime dependency.
import {JSDOM} from 'jsdom'
import React,{act} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import type {KernelOptions,TileResult} from './client'
import type {SourceCanvasSnapshot} from '../desktop'
import type {ResidentFrame} from './gpu/resident-presenter'
import type {RasterTile} from './tile-cache'

type Job={options:KernelOptions;signal?:AbortSignal;receive:(tile:TileResult)=>void;finish:()=>void;fail:(error:Error)=>void;active:boolean}
const state=vi.hoisted(()=>({jobs:[] as Job[],frames:[] as ResidentFrame[],released:[] as number[],active:0,maxActive:0,disposed:0,phaseExact:true,positionedTiles:false,motionMultiplier:1,viewportTiles:4,prefetchEnabled:false,preview:false,bitmap:false,echoZoomUnderlay:false,deferAck:false,acks:[] as (()=>void)[],notify:undefined as undefined|((stats:Record<string,unknown>)=>void)}))
vi.mock('./client',()=>({backendPreference:()=> 'webgpu',renderExecutionPolicy:{desktopFullMath:true,desktopDisplay:true,cpuOnly:false,hdrCompositing:false},KernelClient:class{
 onPresentation?: (value:Record<string,unknown>)=>void
 renderSource(_source:unknown,options:KernelOptions,receive:(tile:TileResult)=>void,signal?:AbortSignal){
  if(!options.tileViewport?.length)return Promise.resolve({})
  state.active++;state.maxActive=Math.max(state.maxActive,state.active)
  return new Promise((resolve,reject)=>{
   const done=()=>{if(job.active){job.active=false;state.active--}}
   const job:Job={options,signal,receive,active:true,finish:()=>{done();resolve({})},fail:(error:Error)=>{done();reject(error)}}
   state.jobs.push(job)
   signal?.addEventListener('abort',()=>{done();reject(Error('PREVIEW_CANCELLED'))},{once:true})
  })
 }
 attachPresentation(){state.notify=stats=>this.onPresentation?.(stats)}
 present(frame:ResidentFrame){
  state.frames.push(frame)
  const underlay=!!(state.echoZoomUnderlay && frame.zoomUnderlay)
  const ack=()=>this.onPresentation?.({
   presented:{presentationId:frame.presentationId,view:frame.view,width:frame.width,height:frame.height,dpr:frame.dpr,preview:underlay?true:state.preview,...(underlay?{zoomUnderlay:true}:{}),ids:frame.items.map(item=>item.tile.gpuTile)},
   ...(state.bitmap?{bitmap:{width:frame.width*frame.dpr,height:frame.height*frame.dpr,close(){}}}:{}),
  })
  if(state.deferAck)state.acks.push(ack);else ack()
 }
 releasePresented(ids:number[]){state.released.push(...ids)}
 dispose(){state.disposed++}
}}))
vi.mock('./presentation',async importOriginal=>({...await importOriginal<typeof import('./presentation')>(),useDevicePixelRatio:()=>1}))
vi.mock('./canvas-raster-plan',()=>({canvasRasterPlan:(view:{zoom:number},_dpr:number,_w:number,_h:number,options:any)=>{const scale=options.samplingScale??view.zoom;return {scale,phase:{x:0,y:0},camera:{...view,zoom:scale}}},canvasRasterPhaseMatches:()=>state.phaseExact,nativeTileMotionScale:(view:{zoom:number})=>view.zoom*state.motionMultiplier}))
vi.mock('./tile-computation-key',()=>({periodicComputationCamera:(camera:unknown)=>camera,tileComputationDependsOnCamera:()=>false,tileComputationKey:(tile:RasterTile)=>tile.key}))
vi.mock('./tile-plan-aligned',async importOriginal=>({
 ...await importOriginal<typeof import('./tile-plan-aligned')>(),
 planTilesWithPrefetchRim: (bounds:{x:number;y:number}, zoom:number) => {
  const left = state.positionedTiles ? 512 * Math.floor(bounds.x * zoom / 512) : 0
  const top = state.positionedTiles ? 512 * Math.floor(bounds.y * zoom / 512) : 0
  return {
   viewport:Array.from({length:state.viewportTiles},(_,index)=>({
    key:state.positionedTiles?`${zoom}:${left}:${top}:${index}`:`${zoom}:${index}`,
    x:left+(index%2)*512,y:top+Math.floor(index/2)*512,width:514,height:514,zoom,gutter:1,phaseX:0,phaseY:0,
   })),
   rim:state.prefetchEnabled?[{key:`${zoom}:rim`,x:1024,y:0,width:514,height:514,zoom,gutter:1,phaseX:0,phaseY:0,prefetch:true}]:[],
   cacheLimitSkipped:0,
  }
 },
}))
import {NativeSourceSurface,type NativeSourceStatus} from './NativeSourceSurface'

let dom:JSDOM,root:Root,frames:Map<number,FrameRequestCallback>,sequence:number,statuses:NativeSourceStatus[]
const source:SourceCanvasSnapshot={owner:{documentId:'source',sessionEpoch:1},revision:0,token:'source-token',bytes:1000,nodes:20,roots:4,pageId:'page',stageId:'stage',bounds:{x:0,y:0,width:2000,height:2000},warnings:[],rasterProfile:'figma',colorManaged:true}
// Tests on either side of the 32 ms input boundary must not depend on
// host load. Advance timers and the clock used by the production scheduler.
const pause = async (ms = 5) => {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms)
  else await new Promise(resolve => setTimeout(resolve, ms))
}
const draw=(view={x:0,y:0,zoom:1},snapshot=source)=>act(async()=>{root.render(<NativeSourceSurface source={snapshot} view={view} width={800} height={700} onStatus={value=>statuses.push(value)}/>);await pause()})
const deliver=(job:Job,index:number,id:number)=>job.receive({...job.options.tileViewport![index],gpuTile:id} as TileResult)
const paint=()=>{const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn(performance.now()))}
beforeEach(()=>{
 vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
 dom=new JSDOM('<div id="root"></div>')
 for(const name of ['window','document','navigator'])vi.stubGlobal(name,name==='window'?dom.window:dom.window[name])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);frames=new Map;sequence=0;statuses=[]
 vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{frames.set(++sequence,fn);return sequence})
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id))
 Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'transferControlToOffscreen',{value:()=>({})})
 Object.assign(state,{jobs:[],frames:[],released:[],active:0,maxActive:0,disposed:0,phaseExact:true,positionedTiles:false,motionMultiplier:1,viewportTiles:4,prefetchEnabled:false,preview:false,bitmap:false,echoZoomUnderlay:false,deferAck:false,acks:[] as (()=>void)[],notify:undefined as undefined|((stats:Record<string,unknown>)=>void)})
 root=createRoot(document.getElementById('root')!)
})
afterEach(async () => {
  try { await act(async () => { root.unmount(); await pause() }) }
  finally { vi.useRealTimers(); dom.window.close(); vi.unstubAllGlobals() }
  expect(state.active).toBe(0)
})

test('the visible viewport presents in one frame as soon as its last tile arrives',async()=>{
 await draw();const first=state.jobs[0]
 expect(first.options.tileViewport).toHaveLength(2)
 expect(document.querySelector('.native-source-content')?.getAttribute('data-refine-trace')).toBe('exact-viewport')
 expect(document.querySelector('.native-source-content')?.getAttribute('data-refine-batch')).toBe('2')
 expect(document.querySelector('.native-source-content')?.getAttribute('data-refine-release')).toBe('0')
 await act(async()=>{deliver(first,0,11);paint()})
 expect(state.frames).toHaveLength(0)
 expect(statuses.some(value=>value.phase==='ready')).toBe(false)
 expect(state.jobs).toHaveLength(1)
 await act(async()=>{deliver(first,1,12);first.finish();await pause()})
 const second=state.jobs[1];expect(second.options.tileViewport).toHaveLength(2)
 expect(second.options.tileViewport?.map(tile=>tile.key)).toEqual(['1:2','1:3'])
 await act(async()=>{deliver(second,0,13);paint()})
 expect(state.frames).toHaveLength(0)
 await act(async()=>{deliver(second,1,14)})
 expect(state.frames).toHaveLength(1)
 // Let navigation settle after the exact frame has been acknowledged.
 await act(async()=>{second.finish();await pause(300);paint()})
 expect(state.frames).toHaveLength(1)
 expect(state.maxActive).toBe(1)
 expect(state.frames.at(-1)?.items.map(item=>item.tile.gpuTile).sort()).toEqual([11,12,13,14])
 expect(statuses.some(value=>value.phase==='ready'&&value.done===4&&value.total===4)).toBe(true)
})

test('a settled dense source streams visible tiles and cancels pending work on a new zoom',async()=>{
 vi.stubGlobal('OffscreenCanvas',class {})
 vi.stubGlobal('ImageBitmapRenderingContext',class {})
 Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
 state.viewportTiles=6
 const snapshot={...source,nodes:4000,bounds:{x:0,y:0,width:5000,height:5000}}
 await draw({x:0,y:0,zoom:.25},snapshot)
 const opening=state.jobs[0]
 expect(opening.options.tileViewport).toHaveLength(2)
 await act(async()=>{
  await pause(45)
  deliver(opening,0,11);deliver(opening,1,12);opening.finish();await pause()
 })
 const settled=state.jobs[1]
 expect(statuses.filter(value=>value.phase==='error')).toEqual([])
 expect(state.jobs).toHaveLength(2)
 expect(settled.options.tileViewport).toHaveLength(4)
 await act(async()=>{deliver(settled,0,13);paint()})
 expect(statuses.some(value=>value.phase==='ready')).toBe(false)

 await draw({x:0,y:0,zoom:2},snapshot)
 expect(settled.signal?.aborted).toBe(true)
 expect(state.jobs.at(-1)?.options.tileViewport).toHaveLength(2)
 expect(state.maxActive).toBe(1)
 await act(async()=>{deliver(settled,1,14);paint()})
 expect(state.released).toContain(14)
})

test('an exact camera return restores the displayed bitmap’s clear status without another GPU submission', async () => {
 const transfer = vi.fn()
 vi.stubGlobal('OffscreenCanvas', class {})
 vi.stubGlobal('ImageBitmapRenderingContext', class {})
 Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
  configurable: true,
  value: (kind: string) => kind === 'bitmaprenderer' ? { transferFromImageBitmap: transfer } : null,
 })
 state.bitmap = true
 state.positionedTiles = true
 const overview = { ...source, nodes: 4000, rasterProfile: 'analytic' as const, colorManaged: false,
  bounds: { x: 0, y: 0, width: 16_000, height: 5_000 } }
 const initial = { x: 0, y: 0, zoom: 0.25 }

 await draw(initial, overview)
 await act(async () => { await pause(45) })
 let tileId = 80
 for (let attempt = 0; attempt < 4 && !statuses.at(-1)?.sharp; attempt++) {
  const job = state.jobs.find(item => item.active)
  if (!job) break
  await act(async () => {
   job.options.tileViewport!.forEach((_, index) => deliver(job, index, ++tileId))
   job.finish()
   await pause()
   paint()
  })
 }
 expect(statuses.at(-1)).toMatchObject({ phase: 'ready', sharp: true, view: initial })
 const submissions = state.frames.length
 const transfers = transfer.mock.calls.length
 expect(transfers).toBeGreaterThan(0)

 await draw({ x: -1600, y: 0, zoom: initial.zoom }, overview)
 await act(async () => paint())
 expect(statuses.at(-1)?.sharp).toBe(false)
 await draw(initial, overview)
 await act(async () => paint())

 expect(state.frames).toHaveLength(submissions)
 expect(transfer).toHaveBeenCalledTimes(transfers)
 expect(statuses.at(-1)).toMatchObject({ phase: 'ready', done: 4, total: 4, sharp: true, view: initial })
})

test('a same-token revision change cannot keep the cached camera sharp',async()=>{
 const finish=async()=>{
  for(let guard=0;guard<8;guard++){
   const job=[...state.jobs].reverse().find(item=>item.active)
   if(!job)break
   const base=7100+guard*20
   await act(async()=>{
    job.options.tileViewport!.forEach((_,index)=>deliver(job,index,base+index))
    job.finish();await pause();paint()
   })
   if(statuses.at(-1)?.phase==='ready'&&statuses.at(-1)?.sharp)return
  }
 }
 await draw({x:0,y:0,zoom:1})
 await finish()
 expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{x:0,y:0,zoom:1}})
 const revised={...source,revision:4}
 const cut=statuses.length
 await draw({x:0,y:0,zoom:2},revised)
 await draw({x:0,y:0,zoom:1},revised)
 await act(async()=>{paint();await pause()})
 const later=statuses.slice(cut)
 // Pixels still belong to revision 0. The live source is revision 4.
 // A cached return to the old camera must not be certified sharp.
 expect(later.some(status=>status.sharp===true)).toBe(false)
 expect(later.at(-1)?.view?.zoom).toBe(1)
 expect(later.at(-1)?.sharp).toBe(false)
 expect(later.some(status=>status.phase==='ready'&&status.sharp===true&&status.view?.zoom===1)).toBe(false)
})

test('a placeholder ACK cannot certify a viewport or put a partial replacement on screen',async()=>{
 state.preview=true
 await draw();const first=state.jobs[0]
 await act(async()=>{deliver(first,0,211);deliver(first,1,212);first.finish();await pause()})
 const second=state.jobs[1]
 await act(async()=>{deliver(second,0,213);deliver(second,1,214);second.finish();await pause();paint()})
 expect(statuses.some(value=>value.phase==='ready')).toBe(false)
 const submissions=state.frames.length
 await draw({x:0,y:0,zoom:4});await act(async()=>paint())
 expect(state.frames).toHaveLength(submissions)
 expect(statuses.some(value=>value.phase==='ready')).toBe(false)
 state.preview=false
 await draw();await act(async()=>paint())
 expect(statuses.some(value=>value.phase==='ready')).toBe(true)
})

test('a batch resolving without its second tile fails instead of certifying a partial viewport',async()=>{
 await draw();const job=state.jobs[0]
 await act(async()=>{deliver(job,0,21);job.finish();await pause();paint()})
 expect(statuses.at(-1)).toMatchObject({phase:'error',error:'源画板瓦片未返回，已保留当前画面'})
 expect(statuses.some(value=>value.phase==='ready')).toBe(false)
 expect(state.jobs).toHaveLength(1)
})

test('a large zoom-in keeps the in-flight tile that still paints the empty viewport',async()=>{
 await draw();const old=state.jobs[0]
 await draw({x:0,y:0,zoom:8})
 // The first coarse tile is the only paint for this tighter view. Cancelling
 // it to start the sharp lattice immediately is what left the canvas blank.
 // The one-ahead neighbour no longer intersects that view, so it is stale.
 expect(old.signal?.aborted).toBe(false)
 expect(state.jobs.at(-1)?.options.view.zoom).toBe(1)
 await act(async()=>{deliver(old,0,31);deliver(old,1,32);old.finish();await pause();paint()})
 expect(state.released).not.toContain(31)
 expect(state.released).toContain(32)
 expect(statuses.some(value=>value.phase==='ready')).toBe(false)
 expect(state.jobs.at(-1)?.options.view.zoom).toBe(8)
 expect(state.maxActive).toBe(1)
 expect(statuses.some(value=>value.phase==='error')).toBe(false)
})

test('return to an exactly covered viewport cancels compatible-density obsolete work',async()=>{
 await draw();const a=state.jobs[0]
 await act(async()=>{deliver(a,0,71);deliver(a,1,72);a.finish();await pause()})
 const b=state.jobs[1]
 await act(async()=>{deliver(b,0,73);deliver(b,1,74);b.finish();await pause();paint()})
 const afterInitial=statuses.length
 await draw({x:0,y:0,zoom:2});const obsolete=state.jobs.at(-1)!
 expect(obsolete.active).toBe(true)
 await draw({x:0,y:0,zoom:1})
 await act(async()=>{paint();await pause()})
 expect(obsolete.signal?.aborted).toBe(true)
 expect(state.active).toBe(0)
 expect(statuses.slice(afterInitial).some(value=>value.phase==='ready'&&value.done===4)).toBe(true)
 await act(async()=>{deliver(obsolete,0,81);paint()})
 expect(state.released).toContain(81)
 expect(state.frames.at(-1)?.items.some(item=>item.tile.gpuTile===81)).toBe(false)
})

test('a completed offscreen tile does not cancel the useful tile still in the batch',async()=>{
 await draw();const job=state.jobs[0]
 await act(async()=>deliver(job,0,41))
 await draw({x:-600,y:0,zoom:1})
 expect(job.signal?.aborted).toBe(false)
 expect(state.jobs).toHaveLength(1)
})

test('hidden source canvases cancel optional work and resume only the latest demand',async()=>{
 await draw();const old=state.jobs[0]
 Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
 await act(async()=>{document.dispatchEvent(new dom.window.Event('visibilitychange'));await pause()})
 expect(old.signal?.aborted).toBe(true);const before=state.jobs.length
 await draw({x:0,y:0,zoom:8});expect(state.jobs.length).toBe(before)
 Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'})
 await act(async()=>{document.dispatchEvent(new dom.window.Event('visibilitychange'));await pause()})
 expect(state.jobs.at(-1)?.options.view.zoom).toBe(8)
 expect(state.maxActive).toBe(1)
})

test('cached coverage without an exact current phase cannot cancel compatible work',async()=>{
 await draw();const a=state.jobs[0]
 await act(async()=>{deliver(a,0,91);deliver(a,1,92);a.finish();await pause()})
 const b=state.jobs[1]
 await act(async()=>{deliver(b,0,93);deliver(b,1,94);b.finish();await pause();paint()})
 await draw({x:0,y:0,zoom:2});const useful=state.jobs.at(-1)!
 state.phaseExact=false
 await draw({x:0,y:0,zoom:1})
 expect(useful.signal?.aborted).toBe(false)
 expect(useful.active).toBe(true)
})

test('a duplicate delivery cannot release the accepted texture or count as the missing second tile',async()=>{
 await draw();const job=state.jobs[0]
 await act(async()=>{deliver(job,0,51);deliver(job,0,51);deliver(job,0,52);paint()})
 expect(state.released).toEqual([52])
 expect(state.frames).toHaveLength(0)
 await act(async()=>{job.finish();await pause()})
 expect(statuses.at(-1)?.phase).toBe('error')
})

test('replacing the source cancels its batch and isolates late results from the new owner',async()=>{
 await draw();const old=state.jobs[0]
 await draw({x:0,y:0,zoom:1},{...source,token:'new-source-token',revision:1})
 expect(old.signal?.aborted).toBe(true);expect(state.disposed).toBe(1)
 await act(async()=>{deliver(old,1,61);paint()})
 expect(state.released).toContain(61)
 expect(state.frames.flatMap(frame=>frame.items).some(item=>item.tile.gpuTile===61)).toBe(false)
 expect(state.maxActive).toBe(1)
})


test('returning to an exact cached viewport cancels an unfinished zoom-out tier',async()=>{
 await draw();const a=state.jobs[0]
 await act(async()=>{deliver(a,0,201);deliver(a,1,202);a.finish();await pause()})
 const b=state.jobs[1]
 await act(async()=>{deliver(b,0,203);deliver(b,1,204);b.finish();await pause();paint()})
 const before=statuses.length;state.motionMultiplier=1.125
 await draw({x:0,y:0,zoom:.75});const obsolete=state.jobs.at(-1)!
 expect(obsolete.options.view.zoom).toBe(.84375)
 await draw({x:0,y:0,zoom:1})
 await act(async()=>{paint();await pause()})
 expect(obsolete.signal?.aborted).toBe(true)
 expect(state.active).toBe(0)
 expect(statuses.slice(before).some(s=>s.phase==='ready')).toBe(true)
 expect(state.frames.at(-1)?.allowEmpty).not.toBe(true)
})

test('quiet input keeps a zoom-out tier that still paints uncovered pixels, then asks for the native phase',async()=>{
 await draw();const a=state.jobs[0]
 await act(async()=>{deliver(a,0,211);deliver(a,1,212);a.finish();await pause()})
 const b=state.jobs[1]
 await act(async()=>{deliver(b,0,213);deliver(b,1,214);b.finish();await pause();paint()})
 state.motionMultiplier=1.125
 await draw({x:0,y:0,zoom:.75});const coverage=state.jobs.at(-1)!
 expect(coverage.options.view.zoom).toBe(.84375)
 // Controlled transport only; real pixel latency is measured by the replay.
 await act(async()=>{await pause(60);paint()})
 expect(coverage.signal?.aborted).toBe(false)
 await act(async()=>{deliver(coverage,0,221);deliver(coverage,1,222);coverage.finish();await pause();paint()})
 expect(state.jobs.at(-1)?.options.view.zoom).toBe(.75)
 expect(state.maxActive).toBe(1)
 expect(statuses.some(s=>s.phase==='error')).toBe(false)
})

test('optional rim begins only after visible presentation and is cancelled for required new density',async()=>{
 state.prefetchEnabled=true;state.deferAck=true
 await draw();const a=state.jobs[0]
 await act(async()=>{deliver(a,0,301);deliver(a,1,302);a.finish();await pause()})
 const b=state.jobs[1]
 await act(async()=>{deliver(b,0,303);deliver(b,1,304);b.finish();await pause()})
 expect(state.jobs).toHaveLength(2)
 expect(state.acks).toHaveLength(1)
 await act(async()=>{state.acks.shift()!();paint();await pause()})
 const rim=state.jobs[2];expect(rim.options.tileViewport?.every(t=>t.prefetch)).toBe(true)
 expect(statuses.some(s=>s.phase==='ready'&&s.total===4)).toBe(true)
 expect(rim.options.tilePrepareViewport?.w).toBe(514)
 await draw({x:0,y:0,zoom:2})
 expect(rim.signal?.aborted).toBe(true)
 expect(state.jobs.at(-1)?.options.tileViewport?.some(t=>t.prefetch)).toBe(false)
 expect(state.maxActive).toBe(1)
})


test('only a coverage refusal for the current visible group can retry its handoff',async()=>{
 state.deferAck=true
 await draw();const a=state.jobs[0]
 await act(async()=>{deliver(a,0,401);deliver(a,1,402);a.finish();await pause()})
 const b=state.jobs[1]
 await act(async()=>{deliver(b,0,403);deliver(b,1,404);b.finish();await pause();paint()})
 expect(state.frames).toHaveLength(1)
 const first=state.frames[0].presentationId
 await act(async()=>{state.notify!({coverageDeferredPresentationId:'other-owner:1'});paint()})
 expect(state.frames).toHaveLength(1)
 await act(async()=>{state.notify!({coverageDeferredPresentationId:first,missingTextureCount:0});paint()})
 expect(state.frames).toHaveLength(2)
 expect(state.frames[1].presentationId).not.toBe(first)
 await act(async()=>state.acks.shift()!())
 expect(statuses.some(status=>status.phase==='ready')).toBe(false)
 await act(async()=>state.acks.shift()!())
 expect(statuses.at(-1)).toMatchObject({phase:'ready',done:4,total:4})
})

test('a focus scope cannot acknowledge the rest of the viewport as ready',async()=>{
 await draw({x:0,y:0,zoom:1},{...source,viewportSubset:true,materialKeys:['a','b']})
 const first=state.jobs[0]
 await act(async()=>{deliver(first,0,311);deliver(first,1,312);first.finish();await pause()})
 const next=state.jobs[1]
 await act(async()=>{deliver(next,0,313);deliver(next,1,314);next.finish();await pause();paint()})
 expect(state.frames.length).toBeGreaterThan(0)
 expect(statuses.some(status=>status.phase==='ready')).toBe(false)
 expect(document.querySelector('.native-source-content')?.getAttribute('data-source-ready-camera')).toBeNull()
})

test('a seeded zoom-out still presents an already resident sharper viewport before refinement',async()=>{
 const {SourceQualityLadder}=await import('./source-quality-ladder'),seed=vi.spyOn(SourceQualityLadder.prototype,'seed'),{retainedZoomOut}=await import('./source-viewport-plan')
 vi.stubGlobal('OffscreenCanvas',class {});vi.stubGlobal('ImageBitmapRenderingContext',class {})
 Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
 const material={...source,materialKeys:['a']}
 const drawWheel=(view:{x:number;y:number;zoom:number},wheel=false,flush=pause)=>act(async()=>{
  root.render(<NativeSourceSurface source={material} view={view} wheelView={wheel?view:undefined} width={4000} height={3000} onStatus={value=>statuses.push(value)}/>);await flush()
 })
 const deliverLarge=(job:Job,id:number)=>{
  const tile=job.options.tileViewport![id],index=Number(tile.key.split(':').at(-1))
  job.receive({...tile,x:(index%2)*3998-1,y:Math.floor(index/2)*3998-1,width:4000,height:4000,gpuTile:500+index} as TileResult)
 }
 await drawWheel({x:0,y:0,zoom:32})
 const first=state.jobs[0]
 await act(async()=>{for(let i=0;i<first.options.tileViewport!.length;i++)deliverLarge(first,i);first.finish();await pause()})
 const second=state.jobs[1]
 await act(async()=>{for(let i=0;i<second.options.tileViewport!.length;i++)deliverLarge(second,i);second.finish();await pause();paint()})
 const resident=state.frames.at(-1)!.items.map((item,index)=>({...item.tile,used:index}))
 const retained=retainedZoomOut(resident,{x:0,y:0,zoom:28},{width:4000,height:3000},1,true)
 expect(retained).toHaveLength(2)
 const ids=retained?.map(tile=>tile.gpuTile)
 const jobs=state.jobs.length
 // Freeze setTimeout so SOURCE_QUIET_MS (32ms) cannot fire under slow CI
 // scheduling while inspecting the immediate seeded zoom-out job.
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
 try {
  await drawWheel({x:0,y:0,zoom:28},true,async()=>{await vi.advanceTimersByTimeAsync(5)})
  await act(async()=>{paint();await vi.advanceTimersByTimeAsync(5)})
  expect(seed).toHaveBeenCalledWith(14,28)
  if(state.jobs.length>jobs)expect(state.jobs.at(-1)?.options.view.zoom).toBe(14)
  expect(state.frames.at(-1)?.view.zoom).toBe(28)
  expect(state.frames.at(-1)?.items.map(item=>item.tile.gpuTile)).toEqual(ids)
  expect(statuses.at(-1)?.phase).toBe('refining')
 } finally {
  vi.useRealTimers()
  seed.mockRestore()
 }
})

test.each([20, 4000])('a large pan after zoom-out replaces stale work for a source with %i nodes',async nodes=>{
  vi.stubGlobal('OffscreenCanvas',class {})
  vi.stubGlobal('ImageBitmapRenderingContext',class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
  const snapshot={...source,nodes}
  await draw(undefined,snapshot)
  const first=state.jobs[0]
  await act(async()=>{deliver(first,0,11);deliver(first,1,12);first.finish();await pause()})
  const second=state.jobs[1]
  await act(async()=>{deliver(second,0,13);deliver(second,1,14);second.finish();await pause();paint()})
  expect(statuses.some(value=>value.phase==='ready')).toBe(true)
  await draw({x:0,y:0,zoom:.5},snapshot)
  const refine=state.jobs.at(-1)!
  expect(refine.options.tileViewport?.[0].key.startsWith('navigation-overview:')).toBe(false)
  await draw({x:-1200,y:0,zoom:.5},snapshot)
  await act(async()=>{paint();await pause()})
  expect(refine.signal?.aborted).toBe(true)
  const next=state.jobs.find(job=>job.active)
  expect(next?.options.tileViewport).toHaveLength(1)
  expect(next?.options.tileViewport?.[0].key.startsWith('navigation-overview:')).toBe(nodes===20)
  if(nodes>20)expect(next?.options.view).toEqual({x:-1200,y:0,zoom:.5})
  expect(state.maxActive).toBe(1)
  expect(statuses.some(value=>value.phase==='error')).toBe(false)
})

test('an overlapping zoom-out tile cannot block a pan when its visible part is already resident', async () => {
 state.positionedTiles = true
 await draw()
 for (let batch = 0; batch < 2; batch++) {
  const job = state.jobs[batch]
  await act(async () => {
   deliver(job, 0, 450 + batch * 2)
   deliver(job, 1, 451 + batch * 2)
   job.finish()
   await pause()
   paint()
  })
 }
 expect(statuses.at(-1)?.sharp).toBe(true)
 await draw({ x: 0, y: 0, zoom: .8 })
 const zoom = state.jobs.find(job => job.active)!
 expect(zoom.options.tileViewport?.[0].key).toBe('0.8:0:0:0')
 await draw({ x: -512, y: 0, zoom: .8 })
 expect(zoom.signal?.aborted).toBe(true)
 const pan = state.jobs.find(job => job.active)
 expect(pan?.options.tileViewport?.[0].key).toBe('0.8:512:0:0')
 expect(state.maxActive).toBe(1)
 expect(statuses.some(status => status.phase === 'error')).toBe(false)
})

test('pasteboard at 8% queues one coarse page tile and a pan publishes it',async()=>{
 vi.stubGlobal('OffscreenCanvas',class {})
 vi.stubGlobal('ImageBitmapRenderingContext',class {})
 Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
 const page={...source,bounds:{x:0,y:0,width:400,height:220}}
 const render=(view:{x:number;y:number;zoom:number})=>act(async()=>{
  root.render(<NativeSourceSurface source={page} view={view} width={1000} height={700} onStatus={value=>statuses.push(value)}/>)
  await pause()
 })
 await render({x:460,y:300,zoom:0.08})
 await act(async()=>{
  for(let guard=0;guard<6 && !state.jobs.at(-1)?.options.tileViewport?.[0].key.startsWith('navigation-overview:');guard++){
   const job=state.jobs.at(-1)
   if(!job?.active)break
   job.options.tileViewport!.forEach((_,index)=>deliver(job,index,700+guard*10+index))
   job.finish()
   await pause(40)
  }
 })
 const strip=state.jobs.find(job=>job.options.tileViewport?.[0].key.startsWith('navigation-overview:'))
 expect(strip?.options.tileViewport).toHaveLength(1)
 expect(strip?.options.view.zoom).toBeLessThan(0.08)
 await act(async()=>{deliver(strip!,0,901);strip!.finish();await pause();paint()})
  await render({x:210,y:300,zoom:0.08})
  await act(async()=>{paint();await pause()})
  expect(document.querySelector('.native-source-content')?.getAttribute('data-source-coverage-extend')).toBe('pan')
 expect(state.frames.at(-1)?.items.some(item=>item.tile.gpuTile===901)).toBe(true)
})

test('continuous zoom-in from a settled view requests at least half the native density',async()=>{
  const drawWheel=(zoom:number,wheel=false)=>act(async()=>{
    root.render(<NativeSourceSurface source={source} view={{x:0,y:0,zoom}} wheelView={wheel?{x:0,y:0,zoom}:undefined} width={800} height={700} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  const finish=async()=>{
    for(let guard=0;guard<8;guard++){
      const job=[...state.jobs].reverse().find(item=>item.active)
      if(!job)break
      const base=6000+guard*20
      await act(async()=>{
        job.options.tileViewport!.forEach((_,index)=>deliver(job,index,base+index))
        job.finish();await pause();paint()
      })
      if(statuses.at(-1)?.phase==='ready')return
    }
  }
  // Settle at 100% first. Without that receipt the inward rung has no visible
  // density and the next wheel would ask for the full native lattice.
  await drawWheel(1);await finish()
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{zoom:1}})
  await drawWheel(16,true)
  const motion=state.jobs.at(-1)
  // Native demand is 16. The old floor was native/4 (4). Half native is 8.
  expect(motion?.options.view.zoom).toBeGreaterThanOrEqual(8)
  expect(motion?.options.view.zoom).toBeLessThan(16)
  expect(statuses.at(-1)?.sharp).not.toBe(true)
})

test.each([
  { name:'coarser opening pixels', thumbnailScale:0.25, x:-800, keepsNative:true },
  { name:'finer opening pixels', thumbnailScale:2, x:-800, keepsNative:false },
  { name:'a crop outside the native backing', thumbnailScale:0.25, x:300, keepsNative:false },
  { name:'a complete intermediate bitmap', thumbnailScale:0.25, x:-1200, keepsNative:true, intermediate:true },
  { name:'an intermediate bitmap with coarser residents', thumbnailScale:1.45, x:-1200, keepsNative:false, intermediate:true },
])('full source chooses its continuity pixels with $name',async({ thumbnailScale, x, keepsNative, intermediate })=>{
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    configurable:true, value:()=>({ transferFromImageBitmap() {} }),
  })
  state.bitmap=true
  const underlay = {
    current: (_view:unknown, _width:number, _height:number, _requirement?:string, maximumScale?:number) =>
      maximumScale === undefined || thumbnailScale <= maximumScale,
  }
  const render=(view:{x:number;y:number;zoom:number}, wheel=false)=>act(async()=>{
    root.render(<NativeSourceSurface source={source} view={view} wheelView={wheel?view:undefined}
      width={800} height={700} underlay={underlay} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  let tileId=9000
  const fillUntil=async(done:()=>boolean)=>{
    for(let attempt=0;attempt<8&&!done();attempt++){
      const job=state.jobs.find(item=>item.active)
      expect(job).toBeDefined()
      await act(async()=>{
        job!.options.tileViewport!.forEach((_,i)=>deliver(job!,i,++tileId))
        job!.finish();await pause();paint()
      })
    }
  }
  await render({x:0,y:0,zoom:1})
  await fillUntil(()=>statuses.at(-1)?.phase==='ready')
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{zoom:1}})
  if(intermediate){
    await render({x:-200,y:-175,zoom:1.5},true)
    await fillUntil(()=>state.frames.at(-1)?.view.zoom===1.5)
    const mid=state.frames.at(-1)!
    expect(mid.view.zoom).toBe(1.5)
    expect(Math.min(...mid.items.map(row=>row.tile.zoom))).toBeLessThan(1.45)
    expect(statuses.at(-1)?.sharp).toBe(false)
  }
  const zoom=intermediate?4:3
  await render({x,y:-350*(zoom-1),zoom},true)
  const canvas=document.querySelector<HTMLCanvasElement>('.native-source-content')!
  expect(canvas.dataset.previewUpscaleRejected).toBe('true')
  expect(canvas.style.visibility).toBe(keepsNative?'':'hidden')
  expect(canvas.dataset.cameraReprojected).toBe(String(keepsNative))
  expect(statuses.at(-1)).toMatchObject({phase:'refining',sharp:false,view:{zoom}})
})

test('one ready tile below the preview ratio is submitted over the retained picture', async () => {
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ({ transferFromImageBitmap() {} }) })
  const drawWheel = (zoom: number, wheel = false) => act(async () => {
    root.render(<NativeSourceSurface source={source} view={{ x: 0, y: 0, zoom }} wheelView={wheel ? { x: 0, y: 0, zoom } : undefined} width={800} height={700} onStatus={value => statuses.push(value)} />)
    await pause()
  })
  const finish = async () => {
    for (let guard = 0; guard < 8; guard++) {
      const job = [...state.jobs].reverse().find(item => item.active)
      if (!job) break
      const base = 7000 + guard * 20
      await act(async () => {
        job.options.tileViewport!.forEach((_, index) => deliver(job, index, base + index))
        job.finish(); await pause(); paint()
      })
      if (statuses.at(-1)?.phase === 'ready') return
    }
  }
  await drawWheel(1); await finish()
  expect(statuses.at(-1)).toMatchObject({ phase: 'ready', sharp: true, view: { zoom: 1 } })
  await drawWheel(1.5, true)
  const motion = [...state.jobs].reverse().find(job => job.active)
  expect(motion?.options.tileViewport?.length).toBeGreaterThan(0)
  expect(motion!.options.tileViewport![0].zoom).toBeGreaterThan(1)
  expect(motion!.options.tileViewport![0].zoom).toBeLessThan(2)
  const before = state.frames.length
  await act(async () => { deliver(motion!, 0, 5151); paint(); await pause() })
  const frame = state.frames.slice(before).find(item => item.items.some(row => row.tile.gpuTile === 5151))
  expect(frame?.zoomUnderlay).toBe(true)
  expect(frame?.items.some(row => row.tile.gpuTile === 5151)).toBe(true)
  expect(statuses.at(-1)?.sharp).not.toBe(true)
})

test('one ready tile during a stretched zoom-in is submitted over the retained picture', async () => {
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ({ transferFromImageBitmap() {} }) })
  const drawWheel = (zoom: number, wheel = false) => act(async () => {
    root.render(<NativeSourceSurface source={source} view={{ x: 0, y: 0, zoom }} wheelView={wheel ? { x: 0, y: 0, zoom } : undefined} width={800} height={700} onStatus={value => statuses.push(value)} />)
    await pause()
  })
  const finish = async () => {
    for (let guard = 0; guard < 8; guard++) {
      const job = [...state.jobs].reverse().find(item => item.active)
      if (!job) break
      const base = 8000 + guard * 20
      await act(async () => {
        job.options.tileViewport!.forEach((_, index) => deliver(job, index, base + index))
        job.finish(); await pause(); paint()
      })
      if (statuses.at(-1)?.phase === 'ready') return
    }
  }
  await drawWheel(1); await finish()
  expect(statuses.at(-1)).toMatchObject({ phase: 'ready', sharp: true, view: { zoom: 1 } })
  await drawWheel(16, true)
  const motion = [...state.jobs].reverse().find(job => job.active)
  expect(motion?.options.tileViewport?.length).toBeGreaterThan(0)
  const before = state.frames.length
  await act(async () => { deliver(motion!, 0, 4242); paint(); await pause() })
  const frame = state.frames.slice(before).find(item => item.items.some(row => row.tile.gpuTile === 4242))
  expect(frame?.zoomUnderlay).toBe(true)
  expect(frame?.items.some(row => row.tile.gpuTile === 4242)).toBe(true)
  expect(statuses.at(-1)?.sharp).not.toBe(true)
})

test('a later ready zoom-in tile stays on screen with the earlier ready tile', async () => {
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => ({ transferFromImageBitmap() {} }) })
  state.bitmap = true
  state.echoZoomUnderlay = true
  state.positionedTiles = true
  state.viewportTiles = 2
  const drawWheel = (zoom: number, wheel = false) => act(async () => {
    root.render(<NativeSourceSurface source={source} view={{ x: 0, y: 0, zoom }} wheelView={wheel ? { x: 0, y: 0, zoom } : undefined} width={2000} height={700} onStatus={value => statuses.push(value)} />)
    await pause()
  })
  const finish = async () => {
    for (let guard = 0; guard < 8; guard++) {
      const job = [...state.jobs].reverse().find(item => item.active)
      if (!job) break
      const base = 9000 + guard * 20
      await act(async () => {
        job.options.tileViewport!.forEach((_, index) => deliver(job, index, base + index))
        job.finish(); await pause(); paint()
      })
      if (statuses.at(-1)?.phase === 'ready') return
    }
  }
  await drawWheel(1); await finish()
  expect(statuses.at(-1)).toMatchObject({ phase: 'ready', sharp: true, view: { zoom: 1 } })
  await drawWheel(4, true)
  const firstJob = [...state.jobs].reverse().find(job => job.active)
  expect(firstJob?.options.tileViewport?.length).toBeGreaterThan(1)
  const before = state.frames.length
  await act(async () => { deliver(firstJob!, 0, 4242); paint(); await pause() })
  const first = state.frames.slice(before).find(item => item.items.some(row => row.tile.gpuTile === 4242))
  expect(first?.zoomUnderlay).toBe(true)
  await drawWheel(8, true)
  const secondJob = [...state.jobs].reverse().find(job => job.active && job !== firstJob)
  expect(secondJob?.options.tileViewport?.length).toBeGreaterThan(0)
  const marked = state.frames.length
  await act(async () => { deliver(secondJob!, 0, 5151); paint(); await pause() })
  const second = state.frames.slice(marked).find(item => item.items.some(row => row.tile.gpuTile === 5151))
  expect(second?.zoomUnderlay).toBe(true)
  expect(second?.items.some(row => row.tile.gpuTile === 4242)).toBe(true)
  expect(second?.items.some(row => row.tile.gpuTile === 5151)).toBe(true)
  expect(statuses.at(-1)?.sharp).not.toBe(true)
})

test('a return pan after 3200% does not stay ready on the stale high-density tiles',async()=>{
 vi.stubGlobal('OffscreenCanvas',class {})
 vi.stubGlobal('ImageBitmapRenderingContext',class {})
 Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
 const {previewCameraScaleWithinLimit}=await import('./tile-preview')
 const home={x:0,y:0,zoom:0.25}
 const finish=async()=>{
  for(let guard=0;guard<8;guard++){
   const job=[...state.jobs].reverse().find(item=>item.active)
   if(!job)break
   const base=5000+guard*20
   await act(async()=>{
    job.options.tileViewport!.forEach((_,index)=>deliver(job,index,base+index))
    job.finish();await pause();paint()
   })
  }
 }
 await draw(home);await finish()
 expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:home})
 await draw({x:0,y:0,zoom:32});await finish()
 expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true})
 expect(state.frames.at(-1)?.items.some(item=>item.tile.zoom>=32)).toBe(true)
 await draw(home);await finish()
 await act(async()=>{paint();await pause()})
 expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:home})
 await draw({x:-220,y:0,zoom:0.25})
 await act(async()=>{paint();await pause()})
 await draw({x:220,y:0,zoom:0.25})
 await act(async()=>{paint();await pause()})
 await draw(home)
 await act(async()=>{paint();await pause();await pause(40);paint();await pause()})
 await finish()
 const target=home.zoom
 const frame=state.frames.at(-1)
 expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:home})
 expect(frame?.view).toMatchObject(home)
 expect(frame?.items.length).toBeGreaterThan(0)
 expect(frame?.items.every(item=>item.tile.zoom>=target*.999999&&previewCameraScaleWithinLimit(item.tile.zoom,target))).toBe(true)
})

test('a partial 3200% band cohort continues on the ordinary lattice instead of staying at 3/4',async()=>{
  vi.stubGlobal('OffscreenCanvas',class {})
  vi.stubGlobal('ImageBitmapRenderingContext',class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
  const material={...source,materialKeys:['board']}
  const render=(view:{x:number;y:number;zoom:number})=>act(async()=>{
    root.render(<NativeSourceSurface source={material} view={view} width={1700} height={1700} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  const finishOrdinary=()=>act(async()=>{
    for(let guard=0;guard<8;guard++){
      const job=[...state.jobs].reverse().find(item=>item.active)
      if(!job||job.options.tileViewport?.some(tile=>tile.width>514))break
      job.options.tileViewport!.forEach((_,index)=>deliver(job,index,800+guard*10+index))
      job.finish();await pause();paint()
    }
  })
  await render({x:0,y:0,zoom:0.25})
  await finishOrdinary()
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{zoom:0.25}})
  await render({x:0,y:0,zoom:32})
  await act(async()=>{await pause(40);paint()})
  const delivered=new Set<string>()
  let sawWide=false
  await act(async()=>{
    for(let guard=0;guard<12;guard++){
      const job=[...state.jobs].reverse().find(item=>item.active)
      if(!job)break
      const tiles=job.options.tileViewport??[]
      if(!tiles.some(tile=>tile.width>514))break
      sawWide=true
      const index=tiles.findIndex(tile=>!delivered.has(tile.key))
      if(index<0){job.finish();await pause();continue}
      deliver(job,index,900+delivered.size)
      delivered.add(tiles[index].key)
      if(tiles.every(tile=>delivered.has(tile.key)))job.finish()
      await pause();paint()
    }
  })
  expect(sawWide).toBe(true)
  expect(delivered.size).toBeGreaterThan(0)
  expect(delivered.size).toBeLessThan(4)
  const lattice=[...state.jobs].reverse().find(job=>job.active&&job.options.view.zoom===32&&job.options.tileViewport?.every(tile=>tile.width<=514))
  expect(lattice?.options.tileViewport?.length).toBeGreaterThan(0)
  expect(statuses.some(status=>status.phase==='ready'&&status.sharp===true&&status.view?.zoom===32)).toBe(false)
  await act(async()=>{
    for(let guard=0;guard<8;guard++){
      const job=[...state.jobs].reverse().find(item=>item.active)
      if(!job)break
      const tiles=job.options.tileViewport??[]
      if(tiles.some(tile=>tile.width>514))throw Error('wide band returned after the ordinary lattice handoff')
      tiles.forEach((_,index)=>deliver(job,index,1200+guard*10+index))
      job.finish();await pause();paint()
    }
  })
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{x:0,y:0,zoom:32}})
  const frame=state.frames.at(-1)
  expect(frame?.view.zoom).toBe(32)
  expect(frame?.items.length).toBeGreaterThan(0)
  expect(frame?.items.every(item=>item.tile.zoom===32)).toBe(true)
})

test('a zoom change within the refine quiet window publishes the new camera',async()=>{
  vi.stubGlobal('OffscreenCanvas',class {})
  vi.stubGlobal('ImageBitmapRenderingContext',class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
  const material={...source,materialKeys:['board']}
  const render=(view:{x:number;y:number;zoom:number})=>act(async()=>{
    root.render(<NativeSourceSurface source={material} view={view} width={1700} height={1700} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  await render({x:0,y:0,zoom:0.25})
  await act(async()=>{
    for(let guard=0;guard<8;guard++){
      const job=[...state.jobs].reverse().find(item=>item.active)
      if(!job||job.options.tileViewport?.some(tile=>tile.width>514))break
      job.options.tileViewport!.forEach((_,index)=>deliver(job,index,80+index))
      job.finish();await pause();paint()
    }
  })
  await render({x:0,y:0,zoom:32})
  const wide=state.jobs.find(item=>item.active&&item.options.tileViewport?.some(tile=>tile.width>514))
  expect(wide?.options.tileViewport?.length).toBeGreaterThan(1)
  await act(async()=>{deliver(wide!,0,42);paint()})
  expect(statuses.at(-1)).toMatchObject({phase:'refining',view:{zoom:32}})
  await render({x:10,y:0,zoom:1})
  expect(statuses.at(-1)?.view).toMatchObject({x:10,y:0,zoom:1})
})

test('an unfinished 3200% band releases the cached overview instead of keeping that refine',async()=>{
  vi.stubGlobal('OffscreenCanvas',class {})
  vi.stubGlobal('ImageBitmapRenderingContext',class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
  const material={...source,materialKeys:['board']}
  const render=(view:{x:number;y:number;zoom:number})=>act(async()=>{
    root.render(<NativeSourceSurface source={material} view={view} width={1700} height={1700} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  await render({x:0,y:0,zoom:0.25})
  await act(async()=>{
    for(let guard=0;guard<8;guard++){
      const job=[...state.jobs].reverse().find(item=>item.active)
      if(!job||job.options.tileViewport?.some(tile=>tile.width>514))break
      job.options.tileViewport!.forEach((_,index)=>deliver(job,index,70+guard*10+index))
      job.finish();await pause();paint()
    }
  })
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{zoom:0.25}})
  await render({x:0,y:0,zoom:32})
  await act(async()=>{await pause(40);paint()})
  const wide=state.jobs.find(item=>item.active&&item.options.tileViewport?.some(tile=>tile.width>514))
  expect(wide).toBeTruthy()
  await act(async()=>{deliver(wide!,0,91);paint()})
  expect(statuses.at(-1)?.phase).toBe('refining')
  await render({x:0,y:0,zoom:0.25})
  await act(async()=>{paint();await pause();paint()})
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true,view:{x:0,y:0,zoom:0.25}})
  expect(state.frames.at(-1)?.items.every(item=>item.tile.zoom===0.25)).toBe(true)
  expect(wide?.signal?.aborted).toBe(true)
})

test('suppressStatusBadge hides routine loading status while an opening overlay is active and restores on clear',async()=>{
  await act(async()=>{
    root.render(<NativeSourceSurface suppressStatusBadge={true} source={source} view={{x:0,y:0,zoom:1}} width={800} height={700} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  const badge=document.querySelector<HTMLElement>('.native-source-surface .kernel-status')!
  expect(badge.style.opacity).toBe('0')
  await act(async()=>{
    root.render(<NativeSourceSurface suppressStatusBadge={false} source={source} view={{x:0,y:0,zoom:1}} width={800} height={700} onStatus={value=>statuses.push(value)}/>)
    await pause()
  })
  expect(badge.style.opacity).toBe('')
})

test('required exact cohort recovers from transient QUEUE_FULL without error surface and partial drag batches feed nativeTileMs (#2217)',async()=>{
  // Large source so settled exact viewport ceiling starts at 8 tiles.
  state.viewportTiles=8
  state.positionedTiles=true
  const large={...source,nodes:5000,colorManaged:false,rasterProfile:'analytic' as const}
  vi.stubGlobal('OffscreenCanvas',class {})
  vi.stubGlobal('ImageBitmapRenderingContext',class {})
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype,'getContext',{configurable:true,value:()=>({transferFromImageBitmap(){}})})
  await draw({x:0,y:0,zoom:1},large)
  const first=state.jobs[0]
  expect(first.options.tileViewport).toHaveLength(2)
  // Simulate transient QUEUE_FULL on required exact batch: must NOT transition
  // to phase:'error', must collapse refineBatch to 1, and must keep every tile.
  await act(async()=>{
    first.fail(Object.assign(new Error('Native render queue full'),{code:'QUEUE_FULL'}))
    await pause()
  })
  expect(statuses.some(s=>s.phase==='error')).toBe(false)
  const retried=state.jobs.at(-1)!
  expect(retried).not.toBe(first)
  expect(retried.options.tileViewport).toHaveLength(1)
  expect(document.querySelector('.native-source-content')?.getAttribute('data-refine-batch')).toBe('1')
  // Finish remaining exact tiles and simulate a 200ms tile inside a partially
  // cancelled drag batch so nativeTileMs still closes the pacing loop.
  await act(async()=>{
    for(let guard=0;guard<12;guard++){
      const job=state.jobs.find(item=>item.active)
      if(!job)break
      job.options.tileViewport!.forEach((_,idx)=>deliver(job,idx,500+guard*10+idx))
      job.finish();await pause();paint()
    }
  })
  expect(statuses.at(-1)).toMatchObject({phase:'ready',sharp:true})
  // Zoom to 2x; once exact cohort starts (batch=2), deliver 1 tile after 200ms
  // and zoom to 4x so the batch aborts mid-flight with 1 delivered tile and
  // still feeds nativeTileMs to shrink the next batch to 1.
  await draw({x:0,y:0,zoom:2},large)
  await act(async()=>{await pause(40);paint();await pause()})
  const dragBatch=state.jobs.find(item=>item.active)!
  expect(dragBatch.options.tileViewport).toHaveLength(2)
  await act(async()=>{
    await pause(200)
    deliver(dragBatch,0,701)
  })
  await draw({x:0,y:0,zoom:4},large)
  await act(async()=>{await pause(40);paint();await pause()})
  const paced=state.jobs.find(item=>item.active)!
  expect(paced.options.tileViewport).toHaveLength(1)
  expect(document.querySelector('.native-source-content')?.getAttribute('data-refine-batch')).toBe('1')
})
