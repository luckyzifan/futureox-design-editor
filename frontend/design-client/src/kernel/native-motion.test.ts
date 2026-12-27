import { expect, test, vi } from 'vitest'
import { NativeMotion } from './native-motion'
import type { NativeRenderBridgeApi, NativeSharedTextureFrame } from '../desktop'
const camera = {width:8,height:6,pageId:'p',view:{x:0,y:0,zoom:1}}
const tick = async () => { for(let i=0;i<12;i++) await Promise.resolve() }
function harness(enabled=true, detail?:HTMLCanvasElement) {
  let receive!:(frame: NativeSharedTextureFrame)=>void
  const replies: ((id:number)=>void)[]=[]
  const unsubscribe=vi.fn(), report=vi.fn(), encode=vi.fn(()=> '{}')
  const frame=vi.fn((viewport: typeof camera)=>new Promise(resolve=>replies.push(frameId=>resolve({
    ...viewport,ok:true,transport:'shared-texture',frameId,
  }))))
  const stop=vi.fn(async()=>({ok:true}))
  const api={stop,motionAvailable:async()=>enabled,load:async()=>({ok:true}),frame,
    onSharedTextureFrame(callback:typeof receive) {receive=callback;return unsubscribe}}
  const canvas={hidden:true,width:8,height:6,style:{}} as HTMLCanvasElement
  const tileHost={setAttribute:vi.fn(),removeAttribute:vi.fn()}
  const owner=new NativeMotion(api as unknown as NativeRenderBridgeApi,encode,canvas,report,tileHost as unknown as HTMLElement,detail)
  function deliver(frameId:number, width=8, height=6) {
    const paintMotion=vi.fn(()=>true), release=vi.fn()
    receive({...camera,width,height,frameId,paintMotion,release} as unknown as NativeSharedTextureFrame)
    expect(release).toHaveBeenCalledTimes(1)
    return paintMotion
  }
  return {owner,canvas,deliver,frame,report,unsubscribe,encode,replies,stop,tileHost}
}
test('motion remains unavailable without trusted native transport and never serializes the document',async()=>{
 const h=harness(false)
 h.owner.update(camera);await tick()
 expect(h.encode).not.toHaveBeenCalled()
 expect(h.frame).not.toHaveBeenCalled()
 expect(h.canvas.hidden).toBe(true)
})
test('only the latest unclipped motion frame may publish, regardless of IPC ordering',async()=>{
 const h=harness()
 h.owner.update(camera);await tick()
 h.owner.update({...camera,view:{x:1,y:0,zoom:1}})
 h.owner.update({...camera,view:{x:2,y:0,zoom:1}})
 expect(h.deliver(1)).not.toHaveBeenCalled()
 h.replies[0](1);await tick()
 expect(h.frame).toHaveBeenCalledTimes(2)
 expect(h.frame).toHaveBeenLastCalledWith({...camera,view:{x:2,y:0,zoom:1}},0,'preview','shared-texture')
 h.replies[1](2);await tick()
 expect(h.canvas.hidden).toBe(true)
 expect(h.deliver(2)).toHaveBeenCalledOnce()
 await tick();expect(h.canvas.hidden).toBe(false)
 h.owner.update();expect(h.canvas.hidden).toBe(true)
 h.owner.dispose();h.owner.dispose()
 expect(h.unsubscribe).toHaveBeenCalledOnce()
 expect(h.stop).toHaveBeenCalledOnce()
})
test('a wrong texture reply is never displayed',async()=>{
 const h=harness()
 h.owner.update(camera);await tick()
 h.deliver(4);h.replies[0](5);await tick()
 expect(h.canvas.hidden).toBe(true)
 expect(h.report).toHaveBeenLastCalledWith('invalid')
 expect(h.unsubscribe).toHaveBeenCalledOnce()
 expect(h.stop).toHaveBeenCalledOnce()
})

test('another preview cannot replace the current surface or shut down its session',async()=>{
 const a=harness(), b=harness()
 a.owner.update(camera);await tick()
 b.owner.update(camera);await tick()
 expect(b.frame).not.toHaveBeenCalled()
 expect(b.stop).not.toHaveBeenCalled()
 a.owner.dispose()
 a.replies[0](1);await tick()
 expect(a.stop).toHaveBeenCalledOnce()
 expect(a.canvas.hidden).toBe(true)
})

test('only chrome with a synchronized SVG owner may be projected', async()=>{
 const {motionChromeSupported}=await import('./NativeMotionPreview')
 expect(motionChromeSupported({pixelGrid:false,labels:[],transforms:{}})).toBe(true)
 expect(motionChromeSupported({pixelGrid:false,transforms:{a:[1,0,0,1,0,0]}})).toBe(false)
 expect(motionChromeSupported({pixelGrid:true})).toBe(true)
 expect(motionChromeSupported({pixelGrid:false,measurements:[{from:{x:0,y:0},to:{x:1,y:1}}]})).toBe(false)
 expect(motionChromeSupported({pixelGrid:false,selection:{corners:[],handles:false}})).toBe(false)
})

test('a native overscan reply follows the newest covered pan without publishing an obsolete camera',async()=>{
 const h=harness(), view={...camera,width:120,height:60}
 h.owner.update(view,2);await tick()
 h.owner.update({...view,view:{x:4,y:-2,zoom:1}},2)
 h.canvas.width=140;h.canvas.height=80
 expect(h.deliver(1,140,80)).toHaveBeenCalledOnce()
 h.replies[0](1);await tick()
 expect(h.canvas.hidden).toBe(false)
 expect(h.canvas.style.transform).toBe('translate(-3px,-6px) scale(1)')
 h.owner.update({...view,view:{x:5,y:1,zoom:1.05}},2)
 expect(h.frame).toHaveBeenCalledOnce()
 h.owner.update({...view,view:{x:50,y:1,zoom:1}},2)
 expect(h.canvas.hidden).toBe(true)
 expect(h.frame).toHaveBeenCalledTimes(2)
 h.owner.update()
 h.owner.update(view,2)
 expect(h.deliver(2,140,80)).not.toHaveBeenCalled()
 h.replies[1](2);await tick()
 expect(h.canvas.hidden).toBe(true)
 h.owner.dispose()
})

test('idle native preparation serves 120 moving cameras with one dispatch and restores the exact owner', async()=>{
 const h=harness()
 const root={setAttribute:vi.fn(),removeAttribute:vi.fn()}
 Object.assign(h.canvas,{closest:()=>root})
 const app={...camera,width:1200,height:720}
 h.owner.prepare(app,2)
 await tick()
 expect(h.frame).toHaveBeenCalledOnce()
 const source=h.frame.mock.calls[0][0]
 h.canvas.width=source.width;h.canvas.height=source.height
 h.deliver(1,source.width,source.height)
 h.replies[0](1);await tick()
 expect(h.canvas.hidden).toBe(true)
 expect(h.report).toHaveBeenLastCalledWith('cached')
 const sample = {x:0,y:0,zoom:.55}
 expect(h.owner.canSupply(sample,600,360,2)).toBe(true)
 expect(h.owner.canSupply(sample,601,360,2)).toBe(false)
 expect(h.owner.canSupply(sample,600,360,1)).toBe(false)
 expect(h.owner.canSupply({...sample,x:400},600,360,2)).toBe(false)
 expect(h.owner.canSupply({...sample,zoom:.7},600,360,2)).toBe(false)
 expect(h.canvas.hidden).toBe(true)
 for(let i=0;i<120;i++) expect(h.owner.project({x:i/4,y:0,zoom:.5})).toBe(true)
 expect(h.frame).toHaveBeenCalledOnce()
 expect(h.encode).toHaveBeenCalledOnce()
 const reveal=vi.fn(()=>expect(h.tileHost.removeAttribute).not.toHaveBeenCalled())
 h.owner.project({x:119/4,y:0,zoom:.5},reveal)
 expect(h.owner.covers({x:119/4,y:0,zoom:.5})).toBe(true)
 expect(h.owner.covers({x:0,y:0,zoom:.5})).toBe(false)
 expect(root.setAttribute).toHaveBeenCalledTimes(1)
 expect(h.tileHost.setAttribute).toHaveBeenCalledExactlyOnceWith('data-native-motion-covered','1')
 expect(h.owner.project({x:5000,y:0,zoom:.5})).toBe(false)
 expect(h.canvas.hidden).toBe(true)
 expect(h.owner.covers({x:119/4,y:0,zoom:.5})).toBe(false)
 expect(root.removeAttribute).toHaveBeenCalledOnce()
 expect(reveal).toHaveBeenCalledOnce()
 expect(h.tileHost.removeAttribute).toHaveBeenCalledExactlyOnceWith('data-native-motion-covered')
 h.owner.prepare(app,2)
 expect(h.frame).toHaveBeenCalledOnce()
 expect(h.owner.project({x:0,y:0,zoom:.55})).toBe(true)
 expect(h.owner.project()).toBe(false)
 h.owner.dispose()
 expect(h.owner.project({x:0,y:0,zoom:.5})).toBe(false)
})

test('frame and section titles have live SVG owners, other labels remain exclusive to the compositor',async()=>{
 const {motionChromeSupported}=await import('./NativeMotionPreview')
 const label={text:'Frame',size:12,color:'#778899',anchor:{x:0,y:0},offset:{x:0,y:-12}}
 expect(motionChromeSupported({pixelGrid:true,labels:[{...label,kind:'frame-title'},{...label,kind:'section-title'}]})).toBe(true)
 expect(motionChromeSupported({pixelGrid:false,labels:[label]})).toBe(false)
 expect(motionChromeSupported({pixelGrid:false,labels:[{...label,kind:'selection-name'}]})).toBe(false)
})

test('only the current tile owner may defer work at its actual projected camera',async()=>{
 const { bindNativeProjection, nativeProjectionCovers, followNativeProjection, nativeZoomSupplies } = await import('./native-motion-projection')
 const element = {} as HTMLElement
 const canvas = {closest:()=>element} as unknown as HTMLCanvasElement
 const first = vi.fn(()=>false), second = vi.fn((pose:unknown)=>!!pose)
 const original = bindNativeProjection(element, first, () => false)
 const supplies = () => nativeZoomSupplies(canvas,camera.view,100,80,2)
 expect(supplies()).toBe(false)
 let live = true
 const remove = bindNativeProjection(element, second, pose=>live && pose.x===0 && pose.zoom===1, () => live)
 expect(supplies()).toBe(true)
 live = false
 expect(nativeProjectionCovers(element,camera.view)).toBe(false)
 expect(supplies()).toBe(false)
 live = true
 original()
 expect(followNativeProjection(canvas,camera.view)).toBe(true)
 expect(nativeProjectionCovers(element,camera.view)).toBe(true)
 expect(nativeProjectionCovers(element,{...camera.view,x:1})).toBe(false)
 expect(nativeProjectionCovers(null,camera.view)).toBe(false)
 remove()
 expect(supplies()).toBe(false)
 expect(nativeProjectionCovers(element,camera.view)).toBe(false)
 expect(followNativeProjection(canvas,camera.view)).toBe(false)
})

test('a returning zoom keeps resident detail through release without churning the Metal layer', async()=>{
 const h=harness()
 Object.assign(h.canvas,{closest:()=>({setAttribute:vi.fn(),removeAttribute:vi.fn()})})
 h.owner.prepare({...camera,width:1200,height:720},2)
 await tick()
 const {width,height}=h.frame.mock.calls[0][0]
 h.canvas.width=width;h.canvas.height=height
 h.deliver(1,width,height);h.replies[0](1);await tick()
 const pose=(zoom:number)=>({x:0,y:0,zoom:zoom*h.frame.mock.calls[0][0].view.zoom})
 expect(h.owner.project(pose(.625))).toBe(true)
 expect(h.owner.project(pose(.626))).toBe(false)
 expect(h.owner.project(pose(1.2))).toBe(false)
 expect(h.owner.project()).toBe(false) // projection gap, gesture still held
 for (const z of [.7,.6,.59,.59,.52]) {
   expect(h.owner.project(pose(z))).toBe(false)
   expect(h.owner.covers(pose(z))).toBe(false)
 }
 expect(h.tileHost.setAttribute).toHaveBeenCalledTimes(1)
 expect(h.canvas.hidden).toBe(true)
 expect(h.owner.project(pose(.53))).toBe(true) // direction changed
 expect(h.owner.project(pose(.8))).toBe(false)
 expect(h.owner.project(pose(.5))).toBe(true) // original scale of the sharper backing
 expect(h.owner.project(pose(.8))).toBe(false)
 h.owner.endProjection()
 expect(h.owner.project(pose(.5))).toBe(true) // new hand pan
 expect(h.frame).toHaveBeenCalledOnce()
 h.owner.dispose()
})


test.each([[1598,1564,11/8],[2000,1900,9/8],[2800,2400,1]])(
 'idle capture at %i by %i keeps pan margins, measured zoom headroom and the pixel cap',
 async (width,height,density)=>{
  const h=harness()
  Object.assign(h.canvas,{closest:()=>({setAttribute:vi.fn(),removeAttribute:vi.fn()})})
  const anchor={...camera,width,height,view:{x:-30,y:12,zoom:2}}
  h.owner.prepare(anchor,2)
  await tick()
  const req=h.frame.mock.calls[0][0]
  expect(req.width*req.height).toBeLessThanOrEqual(8_388_608)
  expect(req.view.zoom).toBe(2*density)
  h.canvas.width=req.width;h.canvas.height=req.height
  h.deliver(1,req.width,req.height);h.replies[0](1);await tick()
  const move=(zoom:number)=>h.owner.project({x:-15*zoom,y:6*zoom,zoom})
  expect(move(.874)).toBe(false)
  expect(move(1)).toBe(true)
  expect(move(1.25*density)).toBe(true)
  expect(move(1.251*density)).toBe(false)
  h.owner.endProjection()
  h.owner.prepare(anchor,2)
  expect(h.frame).toHaveBeenCalledOnce()
  h.owner.dispose()
 })

test('outward motion warms the resident stack near the anchor without an extra native request', async () => {
 const h = harness()
 Object.assign(h.canvas,{closest:()=>({setAttribute:vi.fn(),removeAttribute:vi.fn()})})
 h.owner.prepare({...camera,width:1200,height:720},2)
 await tick()
 const {width,height} = h.frame.mock.calls[0][0]
 h.canvas.width=width; h.canvas.height=height
 h.deliver(1,width,height); h.replies[0](1); await tick()
 const wide = {x:0,y:0,zoom:.6}, near = {x:0,y:0,zoom:.55}
 expect(h.owner.project(wide)).toBe(true)
 expect(h.owner.canHoldTiles(wide,true)).toBe(true)
 expect(h.owner.canHoldTiles(near,false)).toBe(false)
 expect(h.owner.project(near)).toBe(true)
 expect(h.owner.canHoldTiles(near,true)).toBe(false)
 expect(h.owner.canHoldTiles(near,false)).toBe(true)
 expect(h.owner.covers(near)).toBe(true)
 expect(h.frame).toHaveBeenCalledOnce()
 h.owner.endProjection()
 expect(h.owner.canHoldTiles(near,false)).toBe(false)
 h.owner.dispose()
})

function paired() {
 const detail={style:{},width:0,height:0,hidden:true,dataset:{}} as unknown as HTMLCanvasElement
 const h=harness(true,detail)
 Object.assign(h.canvas,{closest:()=>({setAttribute:vi.fn(),removeAttribute:vi.fn()})})
 h.owner.prepare({...camera,width:1598,height:1564,view:{x:40,y:20,zoom:2}},2)
 async function receive(index:number,replyId=index+1) {
   await tick()
   const {width,height}=h.frame.mock.calls[index][0]
   const stage=index===0?h.canvas:detail
   stage.width=width;stage.height=height
   const paint=h.deliver(index+1,width,height)
   h.replies[index](replyId)
   await tick()
   return paint
 }
 return {...h,detail,receive}
}
const centered=(zoom:number)=>({x:399.5+(20-399.5)*zoom,y:391+(10-391)*zoom,zoom})
test('idle center detail bridges both directions without a zoom-time IPC, uncovered edge or owner gap',async()=>{
 const h=paired()
 try {
  await h.receive(0)
  expect(h.owner.project(centered(1.2))).toBe(true)
  const paint=await h.receive(1)
  expect(paint).toHaveBeenCalledWith('detail')
  const bytes=h.frame.mock.calls.reduce((sum,[opt])=>sum+Math.ceil(opt.width/64)*256*opt.height,0)
  expect(bytes).toBeLessThanOrEqual(56*1024*1024)
  const reveal=vi.fn()
  for(const zoom of [1.2,1.375,1.38,1.59,1.61,1.8,2.4,2.96,2.5,1.7,1.38,1.37,1.1]) {
   const view=centered(zoom)
   expect(h.owner.project(view,reveal)).toBe(true)
   expect(h.owner.canSupply(view,799,782,2)).toBe(zoom<=1.375 || (zoom>=1.6 && zoom<=2.4))
   expect(h.detail.hidden).toBe(zoom<1.6)
   expect(h.canvas.hidden).toBe(!h.detail.hidden)
  }
  expect(h.frame).toHaveBeenCalledTimes(2)
  expect(h.encode).toHaveBeenCalledOnce()
  expect(h.tileHost.setAttribute).toHaveBeenCalledOnce()
  expect(reveal).not.toHaveBeenCalled()
  expect(h.owner.project({...centered(2),x:5000})).toBe(false)
  expect(reveal).toHaveBeenCalledOnce()
  expect(h.canvas.hidden && h.detail.hidden).toBe(true)
  expect(h.owner.project(centered(3.01))).toBe(false)
 }finally{h.owner.dispose()}
})
test('a mismatched detail lease never replaces or invalidates a verified wide image',async()=>{
 const h=paired()
 try {
  await h.receive(0)
  await h.receive(1,3)
  expect(h.detail.dataset.motionState).toBe('invalid')
  expect(h.owner.project(centered(1.1))).toBe(true)
  expect(h.owner.project(centered(2))).toBe(false)
  expect(h.detail.hidden).toBe(true)
 }finally{h.owner.dispose()}
})
test('a retired projection cannot paint a late idle detail frame',async()=>{
 const h=paired()
 try {
  await h.receive(0)
  h.owner.update()
  const paint=await h.receive(1)
  expect(paint).not.toHaveBeenCalled()
  expect(h.owner.project(centered(2))).toBe(false)
  expect(h.detail.hidden).toBe(true)
 }finally{h.owner.dispose()}
})

test('a delayed focus lease can land after IPC while the wide layer remains interactive',async()=>{
 vi.useFakeTimers()
 const h=paired()
 try {
  await h.receive(0)
  h.replies[1](2)
  await tick()
  await vi.advanceTimersByTimeAsync(400)
  expect(h.owner.project(centered(1.2))).toBe(true)
  expect(h.detail.hidden).toBe(true)
  const {width,height}=h.frame.mock.calls[1][0]
  h.detail.width=width; h.detail.height=height
  h.deliver(2,width,height)
  await tick()
  expect(h.owner.project(centered(2))).toBe(true)
  expect(h.detail.hidden).toBe(false)
  expect(h.frame).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
 } finally {h.owner.dispose();vi.useRealTimers()}
})

test('closing during an acknowledged focus transfer retires the timer and ignores later delivery',async()=>{
 vi.useFakeTimers()
 const h=paired()
 try {
  await h.receive(0)
  h.replies[1](2)
  await tick()
  h.owner.dispose()
  await tick()
  const {width,height}=h.frame.mock.calls[1][0]
  expect(h.deliver(2,width,height)).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  expect(h.detail.hidden).toBe(true)
 } finally {h.owner.dispose();vi.useRealTimers()}
})

test('an adjacent settled zoom reuses the two cameras without cumulative drift or losing coverage',async()=>{
 const h=paired()
 try {
  await h.receive(0); await h.receive(1)
  function rest(z:number) {
   const view=centered(z)
   h.owner.prepare({...camera,width:1598,height:1564,view:{x:view.x*2,y:view.y*2,zoom:z*2}},2)
  }
  for(const z of [1.04,1.09,1.12,1.02,1]) rest(z)
  await tick()
  expect(h.frame).toHaveBeenCalledTimes(2)
  expect(h.owner.canSupply(centered(1.12),799,782,2)).toBe(true)
  rest(1.14)
  expect(h.frame).toHaveBeenCalledTimes(3)
  expect(h.owner.prepared).toBe(false)
 }finally{h.owner.dispose()}
})

test('reversals keep the wide level inside the overlap after a crop exit and reset at release',async()=>{
 const h=paired()
 try {
  await h.receive(0); await h.receive(1)
  for(const zoom of [1.7,1.59,1.61,1.59,1.62,1.63,1.64,1.67]){
   expect(h.owner.project(centered(zoom))).toBe(true)
   expect(h.detail.hidden).toBe(zoom<1.66)
  }
  h.owner.endProjection()
  expect(h.owner.project(centered(1.61))).toBe(true)
  expect(h.detail.hidden).toBe(false)
  expect(h.frame).toHaveBeenCalledTimes(2)
  expect(h.detail.dataset.motionTiming).toBeUndefined()
 }finally{h.owner.dispose()}
})

test('coalesced high zoom uses a verified native crop without certifying magnified pixels as exact detail', async()=>{
 const h=paired()
 try {
  await h.receive(0)
  const fits=(z:number)=>h.owner.canPreviewDetail(centered(z),799,782,2)
  expect(fits(2.9)).toBe(false)
  await h.receive(1)
  for(const z of [2.38,2.4,2.45,2.91,2.945,2.91,2.4]) {
   expect(fits(z)).toBe(true)
   expect(h.owner.canSupply(centered(z),799,782,2)).toBe(z<=2.4)
   expect(h.owner.project(centered(z))).toBe(true)
  }
  expect(h.owner.canPreviewDetail(centered(2.91),800,782,2)).toBe(false)
  expect(h.owner.canPreviewDetail(centered(2.91),799,782,1)).toBe(false)
  expect(h.owner.canPreviewDetail({...centered(2.91),x:9999},799,782,2)).toBe(false)
  expect(fits(3.1)).toBe(false)
  expect(h.owner.project(centered(3.1))).toBe(false)
  expect(fits(2.91)).toBe(false)
  expect(h.owner.project(centered(2.91))).toBe(false)
  expect(h.frame).toHaveBeenCalledTimes(2)
 } finally {h.owner.dispose()}
 expect(h.owner.canPreviewDetail(centered(2.91),799,782,2)).toBe(false)
})

test('only a still-mounted exact GPU cohort may suppress a preview while returning inside its viewport', async()=>{
  const {insideResidentReturn}=await import('./native-motion-projection')
  const document={}, device={client:{},key:'active'}
  const tile={document,revision:5,gpuTile:12,zoom:2,residentDevice:device}
  const ready=new Set(['tile']), live=new Map([['tile',tile]])
  const frame={document,revision:5,view:{x:100,y:20,zoom:1},width:800,height:600,dpr:2,rasterScale:2,
    samplingMode:'native',ids:new Set(ready),residents:new Map(live)}
  const view={x:70,y:-8,zoom:1.1}
  type Input=Parameters<typeof insideResidentReturn>
  const proof=(camera=view,change:object={},geometry=[800,600,2])=>insideResidentReturn(
    {...frame,...change} as unknown as Input[0], camera,geometry[0],geometry[1],geometry[2],
    live as unknown as Input[5],ready,device)
  expect(proof()).toBe(true)
  for(const missed of [frame.view,{...view,x:111},{...view,y:-39},{...view,zoom:1.13},
      {...view,zoom:NaN},{...view,zoom:.8}]) expect(proof(missed)).toBe(false)
  for(const change of [{revision:6},{document:{}},{rasterScale:1.8},{preview:true},
      {adaptivePan:true},{ids:new Set()},{samplingMode:'density-cache'}]) expect(proof(view,change)).toBe(false)
  expect(proof(view,{},[801,600,2])).toBe(false)
  expect(proof(view,{},[800,600,1])).toBe(false)
  for(const change of [{gpuTile:0},{viewportPreview:true},{residentDevice:{client:{},key:'active'}},
      {residentDevice:{client:device.client,key:'lost'}}]){
    const replacement={...tile,...change}
    live.set('tile',replacement)
    expect(proof(view,{residents:new Map(live)})).toBe(false)
  }
  live.set('tile',{...tile})
  expect(proof()).toBe(false)
  live.set('tile',tile)
  ready.clear()
  expect(proof()).toBe(false)
})

test('release preserves both motion layers but disposal retires all backing dimensions',async()=>{
 const h=paired()
 await h.receive(0);await h.receive(1)
 const size=()=>[h.canvas.width,h.canvas.height,h.detail.width,h.detail.height]
 const before=size()
 expect(before.every(n=>n>0)).toBe(true)
 expect(h.owner.project(centered(2))).toBe(true)
 h.owner.endProjection()
 expect(size()).toEqual(before)
 expect(h.owner.project(centered(1.1))).toBe(true)
 h.owner.dispose()
 expect(h.canvas.hidden && h.detail.hidden).toBe(true)
 expect(size()).toEqual([0,0,0,0])
 expect(h.owner.project(centered(1))).toBe(false)
 h.owner.dispose()
 expect(h.stop).toHaveBeenCalledOnce()
})

test('an uncovered replacement retires the old pair before acquiring the new lease',async()=>{
 const h=paired()
 try {
  await h.receive(0);await h.receive(1)
  h.owner.prepare({...camera,width:1598,height:1564,view:{x:4000,y:40,zoom:2}},2)
  expect([h.canvas.width,h.canvas.height,h.detail.width,h.detail.height]).toEqual([0,0,0,0])
  expect(h.owner.project(centered(1.1))).toBe(false)
  await tick()
  expect(h.frame).toHaveBeenCalledTimes(3)
  const {width,height}=h.frame.mock.calls[2][0]
  h.canvas.width=width; h.canvas.height=height
  h.deliver(3,width,height);h.replies[2](3)
  await tick()
  expect(h.owner.project({x:2000,y:20,zoom:1})).toBe(true)
 }finally{h.owner.dispose()}
})
