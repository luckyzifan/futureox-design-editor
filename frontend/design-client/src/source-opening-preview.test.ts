// @vitest-environment jsdom
import {act,createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,test,vi} from 'vitest'
import {SourceOpeningSurface,sourcePageClip,useSourceOpening,viewportMaterialsMeetScreenDensity,visibleMaterialDetail,type OpeningView,type SourceThumbnailCoverage} from './source-opening-preview'

const items=Array.from({length:36},(_,i)=>{
  const rect={x:(i%6)*120,y:Math.floor(i/6)*120,width:100,height:80}
  return {key:'preview-'+i,id:'r'+i,name:'Material '+i,kind:'artboard',pageId:i<18?'A':'B',pageName:'Page',source:rect,placed:rect,bytes:9000}
})
const source:OpeningView={owner:{documentId:'a',sessionEpoch:1},bounds:{x:0,y:0,width:700,height:680},pages:[['A','A',18],['B','B',18]],items,
  images:new Map(items.map((_,i)=>[i,'rendered'])),finished:true,cacheHit:false,rendered:36}
test('a zoomed-out opening preview keeps the pasteboard field above the native page fill',async()=>{
  const host=document.createElement('div'),root=createRoot(host)
  const one:OpeningView={...source,items:[items[0]],images:new Map([[0,'rendered']])}
  const draw=(x:number,nativeRegions:readonly import('./desktop').SourceCanvasBox[]=[])=>act(()=>root.render(createElement(SourceOpeningSurface,{source:one,view:{x,y:200,zoom:0.08},width:1000,height:700,nativeRegions})))
  try{
    await draw(400)
    const svg=host.querySelector<SVGElement>('.source-opening-surface')
    if(!svg) throw new Error('opening surface missing')
    expect(svg.innerHTML).toContain('#e6e8ec')
    expect(svg.innerHTML).toContain('#dde0e6')
    expect(svg.style.zIndex).toBe('3')
    await draw(400,[items[0].placed])
    expect(svg.querySelector('mask rect[fill="black"]')?.getAttribute('width')).toBe('100')
    expect(svg.querySelector('g[mask]')?.getAttribute('mask')).toContain('-native)')
    await draw(80)
    expect(host.querySelector('.source-opening-surface')?.getAttribute('data-source-coverage-extend')).toBe('pan')
  }finally{await act(()=>root.unmount())}
})

test('a zoomed-out artboard does not clip the native surface down to the thumbnail',()=>{
  const artboard={x:0,y:0,width:1900,height:1060}
  const view={x:460,y:300,zoom:0.07}
  expect(sourcePageClip([artboard],view,1000,700)).toBeUndefined()
  expect(sourcePageClip([artboard],view,1000,700,true)).toContain('inset(')
  expect(sourcePageClip([],view,1000,700,true)).toBe('inset(100%)')
  expect(sourcePageClip([{x:0,y:0,width:20,height:700},{x:980,y:0,width:20,height:700}],{x:0,y:0,zoom:1},1000,700,true)).toContain('path(')
  expect(sourcePageClip([{x:0,y:0,width:900,height:700}],{x:0,y:0,zoom:1},1000,800)).toContain('inset(')
})

function pngHeader(width:number,height:number){
  const header=Buffer.alloc(24)
  header.set(Buffer.from('89504e470d0a1a0a0000000d49484452','hex'))
  header.writeUInt32BE(width,16)
  header.writeUInt32BE(height,20)
  return 'data:image/png;base64,'+header.toString('base64')
}

test('a fit overview refines visible boards by default and scopes to the active page',()=>{
  // All 18 roots on page A fit within the 32-board cap, so they refine automatically.
  expect(visibleMaterialDetail(source,{x:20,y:10,zoom:0.8},800,600,2,'A')).toEqual(Array.from({length:18},(_,i)=>i))
  expect(visibleMaterialDetail(source,{x:0,y:0,zoom:4},800,600,2,'A',0)).toEqual([0])
  const selected=visibleMaterialDetail(source,{x:0,y:0,zoom:4},800,600,2,'A')
  expect(selected).toContain(0);expect(selected.length).toBeLessThan(18)
  expect(visibleMaterialDetail(source,{x:0,y:0,zoom:4},800,600,2,'B')).toEqual([])
})
test('large artboards fitting the viewport refine automatically instead of staying on catalogue thumbnails',()=>{
  const boards=[
    {key:'preview-0',id:'a1',name:'111-1',kind:'artboard',pageId:'p1',pageName:'111',source:{x:0,y:0,width:1920,height:1080},placed:{x:0,y:0,width:1920,height:1080},bytes:200_000},
    {key:'preview-1',id:'a2',name:'111-2',kind:'artboard',pageId:'p1',pageName:'111',source:{x:2020,y:0,width:1920,height:1080},placed:{x:2020,y:0,width:1920,height:1080},bytes:200_000},
  ]
  const largeFit:OpeningView={owner:source.owner,bounds:{x:0,y:0,width:3940,height:1080},pages:[['p1','111',2]],items:boards,
    images:new Map([[0,'thumb-0'],[1,'thumb-1']]),finished:true,cacheHit:false,rendered:2}
  expect(visibleMaterialDetail(largeFit,{x:40,y:308,zoom:0.218},940,852,2)).toEqual([0,1])
})
test('a tall artboard that fits on screen still refines when its base thumbnail is blurry',()=>{
  const tall={key:'preview-0',id:'tall',name:'S7 Dual Plus',kind:'artboard',pageId:'S7',pageName:'S7',
    source:{x:0,y:0,width:1920,height:12084},placed:{x:0,y:0,width:1920,height:12084},bytes:1_000_000}
  const view:OpeningView={...source,bounds:tall.placed,pages:[['S7','S7',1]],items:[tall],
    images:new Map([[0,pngHeader(28,176)]]),finished:true,rendered:1}
  expect(visibleMaterialDetail(view,{x:600,y:40,zoom:0.066},1440,900,2,'S7')).toEqual([0])
})
test('dense pages request a native tile even for a one-pixel density deficit alongside a larger one', () => {
  const items = Array.from({ length: 43 }, (_, i) => {
    const box = { x: (i % 8) * 120, y: Math.floor(i / 8) * 120, width: 200, height: 200 }
    return { ...source.items[0], key: 'detail-' + i, id: 'm' + i, source: box, placed: box }
  })
  const images = new Map(items.map((_, i) => [i, pngHeader(i === 0 ? 50 : i === 36 ? 99 : 100, i === 0 ? 50 : i === 36 ? 99 : 100)]))
  const opening = { ...source, items, images, finished: true }
  const view = { x: 0, y: 0, zoom: 0.5 }
  const keys = new Set([items[0].key])
  expect(viewportMaterialsMeetScreenDensity(opening, view, 1000, 800, 1, undefined, keys, items)).toBe(false)
  const needed = visibleMaterialDetail(opening, view, 1000, 800, 1)
  expect(needed).toContain(36)
  expect(needed.length).toBeLessThanOrEqual(32)
  for (const i of needed) keys.add(items[i].key)
  expect(viewportMaterialsMeetScreenDensity(opening, view, 1000, 800, 1, undefined, keys, items)).toBe(true)
})

test('dense pages (>32 visible boards) prioritize missing and under-sampled boards up to 32',()=>{
  const dense=Array.from({length:48},(_,i)=>{
    const big=i<5
    const rect={x:(i%8)*300,y:Math.floor(i/8)*300,width:big?2400:140,height:big?2400:140}
    return {key:'preview-'+i,id:'d'+i,name:'Board '+i,kind:'artboard',pageId:'P',pageName:'P',source:rect,placed:rect,bytes:2048}
  })
  const images=new Map(dense.map((item,i)=>[i,item.placed.width>500?pngHeader(120,120):pngHeader(120,120)]))
  images.delete(40)
  const denseSource:OpeningView={...source,bounds:{x:0,y:0,width:5000,height:4000},pages:[['P','P',48]],items:dense,images,finished:true,rendered:47}
  const detail=visibleMaterialDetail(denseSource,{x:0,y:0,zoom:0.15},1440,900,2,'P')
  expect(detail.length).toBeLessThanOrEqual(32)
  expect(detail).toContain(40)
  for(let i=0;i<5;i++)expect(detail).toContain(i)
  // Honest hybrid sharpness check: once the 5 blurry big boards + missing #40
  // are natively refined, all remaining 140x140 boards already have 120px thumbs
  // (> 0.15 * 2 * 140 = 42px on screen), so the whole viewport meets screen DPR.
  const refinedKeys=new Set(detail.map(i=>dense[i].key))
  expect(viewportMaterialsMeetScreenDensity(denseSource,{x:0,y:0,zoom:0.15},1440,900,2,'P',refinedKeys,dense)).toBe(true)
  expect(viewportMaterialsMeetScreenDensity(denseSource,{x:0,y:0,zoom:0.15},1440,900,2,'P',new Set(['preview-40']),dense)).toBe(false)
})
test('an unavailable thumbnail is prioritized ahead of covered boards on a dense page',()=>{
  const images=new Map(source.images);images.delete(3)
  expect(visibleMaterialDetail({...source,images},{x:20,y:10,zoom:0.8},800,600,2)).toContain(3)
})

test('a large catalogue only vouches for loaded artwork within its mounted window',async()=>{
 const host=document.createElement('div'),root=createRoot(host)
 const coverage:SourceThumbnailCoverage={current:undefined}
 const many=Array.from({length:600},(_,i)=>({...items[0],id:String(i),placed:{x:i*200,y:0,width:80,height:80}}))
 const catalogue={...source,items:many,images:new Map(many.map((_,i)=>[i,'image-'+i]))}
 const view={x:0,y:0,zoom:1}
 const draw=(x:number)=>act(()=>root.render(createElement(SourceOpeningSurface,{source:catalogue,view:{...view,x},width:100,height:100,coverage})))
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 try{
   await draw(0)
   const first=host.querySelector('image')!
   expect(host.querySelectorAll('image')).toHaveLength(1)
   expect(coverage.current?.(view,100,100)).toBe(false)
   await act(()=>{first.dispatchEvent(new Event('load'))})
   expect(coverage.current?.(view,100,100)).toBe(true)
   // The first decoded board can suppress a progress label. The next board
   // is outside the mounted window and cannot authorize a full reprojection.
   expect(coverage.current?.(view,320,100,'any')).toBe(true)
   expect(coverage.current?.(view,320,100)).toBe(false)
   expect(coverage.current?.({...view,x:-1000},100,100,'any')).toBe(false)
   expect(coverage.current?.({...view,x:-1000},100,100)).toBe(false)
   await draw(-10)
   expect(host.querySelector('image')).toBe(first)
   await draw(-1000)
   expect(coverage.current?.({...view,x:-1000},100,100)).toBe(false)
 }finally{await act(()=>root.unmount());vi.unstubAllGlobals()}
})

test('decoded thumbnail coverage can be bounded by its world sampling scale',async()=>{
 const host=document.createElement('div'),root=createRoot(host)
 const coverage:SourceThumbnailCoverage={current:undefined}
 const item={...items[0],placed:{x:0,y:0,width:80,height:40}}
 const header=Buffer.alloc(24)
 header.set(Buffer.from('89504e470d0a1a0a0000000d49484452','hex'))
 header.writeUInt32BE(16,16)
 header.writeUInt32BE(20,20)
 const view={x:0,y:0,zoom:1}
 const catalogue={...source,items:[item],images:new Map([[0,'data:image/png;base64,'+header.toString('base64')]])}
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 try{
   await act(()=>root.render(createElement(SourceOpeningSurface,{source:catalogue,view,width:100,height:100,coverage})))
   expect(coverage.current?.(view,100,100,'all',1)).toBe(false)
   await act(()=>host.querySelector('image')!.dispatchEvent(new Event('load')))
   expect(coverage.current?.(view,100,100,'all',0.49)).toBe(false)
   expect(coverage.current?.(view,100,100,'all',0.5)).toBe(true)
 }finally{await act(()=>root.unmount());vi.unstubAllGlobals()}
})

test('the first decoded board paints before the rest of a large catalogue arrives',async()=>{
  const host=document.createElement('div'),root=createRoot(host)
  vi.useFakeTimers();vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const owner=source.owner
  const openingView=async({offset,cursor}:{offset:number;cursor:number})=>{
    if(offset===0)return {status:'ok',phase:'available',owner,revision:0,bounds:source.bounds,total:4,offset,items:items.slice(0,2),
      pages:[],nextOffset:2,cursor:1,images:cursor?[]:[{index:0,png:'first'}],moreImages:false,finished:false,rendered:1,cacheHit:false,indexing:true}
    return {status:'ok',phase:'available',owner,revision:0,bounds:source.bounds,total:4,offset,items:items.slice(2,4),
      pages:[],nextOffset:4,cursor:1,images:[],moreImages:false,finished:true,rendered:1,cacheHit:false,indexing:false}
  }
  const bridge={openingView} as unknown as import('./desktop').LargeDocumentBridge
  const seen:number[]=[]
  function Probe(){const q=useSourceOpening(bridge,1);if(q.view)seen.push(q.view.items.length);return createElement('div',null,q.view?.images.get(0)??'')}
  try{
    await act(()=>root.render(createElement(Probe)))
    await act(()=>vi.advanceTimersByTimeAsync(50))
    expect(seen[0]).toBe(2)
    expect(host.textContent).toBe('data:image/png;base64,first')
  }finally{await act(()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals()}
})

test('a finished base catalogue continues to receive sharper images for several visible boards',async()=>{
 const host=document.createElement('div'),root=createRoot(host)
 vi.useFakeTimers();vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 vi.stubGlobal('Image',class {src='';decode(){return Promise.resolve()}})
 const owner=source.owner,images=[{index:0,png:'base0'},{index:1,png:'base1'}]
 const calls:number[]=[]
 const openingView=async({offset,cursor,detailCursor=0}:{offset:number;cursor:number;detailCursor?:number})=>{
   calls.push(detailCursor)
   return {status:'ok',phase:'available',owner,revision:0,bounds:source.bounds,total:2,offset,items:offset?[]:items.slice(0,2),
     pages:[],nextOffset:2,cursor:2,images:cursor?[]:images,moreImages:false,finished:true,rendered:2,cacheHit:true,
     indexing:detailCursor<2,detail:cursor&&detailCursor<2?{index:detailCursor,png:'fine'+detailCursor}:undefined}
 }
 const bridge={openingView} as unknown as import('./desktop').LargeDocumentBridge
 function Probe(){const q=useSourceOpening(bridge,1);return createElement('div',null,[...(q.view?.images.values()??[])].join('|'))}
 try{
   await act(()=>root.render(createElement(Probe)))
   await act(()=>vi.advanceTimersByTimeAsync(500))
   expect(host.textContent).toBe('data:image/png;base64,fine0|data:image/png;base64,fine1')
   expect(calls.at(-1)).toBe(2)
 }finally{await act(()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals()}
})

test('completed catalogues wake again and accept a rolling detail cursor beyond sixteen',async()=>{
  const host=document.createElement('div'),root=createRoot(host)
  vi.useFakeTimers();vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('Image',class {src='';decode(){return Promise.resolve()}})
  let wake:ReturnType<typeof useSourceOpening>['setViewport']|undefined
  let shifted=false,calls=0
  const bridge={openingView:async({offset,cursor,detailCursor=0}:{offset:number;cursor:number;detailCursor?:number})=>{
    calls++
    const detail=shifted&&detailCursor<17?{index:1,png:'nearby'}:undefined
    return {status:'ok',phase:'available',owner:source.owner,revision:0,bounds:source.bounds,total:2,offset,items:offset?[]:items.slice(0,2),
      pages:[],nextOffset:2,cursor:2,images:cursor?[]:[{index:0,png:'a'},{index:1,png:'b'}],moreImages:false,finished:true,rendered:2,cacheHit:true,
      indexing:false,detail,detailBase:shifted?16:0,nextDetailCursor:detail?17:Math.max(detailCursor,shifted?16:0),detailPending:false}
  }} as unknown as import('./desktop').LargeDocumentBridge
  function Probe(){const q=useSourceOpening(bridge,1);wake=q.setViewport;return createElement('div',null,q.view?.images.get(1))}
  try{
    await act(()=>root.render(createElement(Probe)))
    const before=calls
    await act(()=>vi.advanceTimersByTimeAsync(1000))
    expect(calls).toBe(before)
    shifted=true
    await act(()=>{wake?.({x:40,y:10,width:100,height:100},1)})
    await act(()=>vi.advanceTimersByTimeAsync(200))
    expect(host.textContent).toBe('data:image/png;base64,nearby')
    const idle=calls
    await act(()=>vi.advanceTimersByTimeAsync(1000))
    expect(calls).toBe(idle)
  }finally{await act(()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals()}
})

test('a fixed conversion window is reported once and does not erase a catalogue that is still arriving',async()=>{
  const host=document.createElement('div'),root=createRoot(host)
  vi.useFakeTimers();vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const seen:string[]=[]
  let calls=0
  const owner=source.owner
  const available=()=>({status:'ok' as const,phase:'available' as const,owner,revision:0 as const,bounds:source.bounds,total:2,offset:0,
    items:items.slice(0,2),pages:[] as [string,string,number][],nextOffset:2,cursor:2,images:[{index:0,png:'kept'},{index:1,png:'kept'}],
    moreImages:false,finished:true,rendered:2,cacheHit:false})
  const bridge={openingView:async()=>{
    calls++
    if(calls<4) throw Error('大型文档：Source subtree exceeds the bounded conversion window; select a smaller subtree')
    return available()
  }} as unknown as import('./desktop').LargeDocumentBridge
  function Probe(){const q=useSourceOpening(bridge,1,message=>seen.push(message));return createElement('div',null,q.view?.images.get(0)??'empty')}
  try{
    await act(()=>root.render(createElement(Probe)))
    await act(()=>vi.advanceTimersByTimeAsync(800))
    expect(seen).toEqual(['大型文档：Source subtree exceeds the bounded conversion window; select a smaller subtree'])
    expect(host.textContent).toBe('data:image/png;base64,kept')
    expect(calls).toBeGreaterThanOrEqual(4)
  }finally{await act(()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals()}
})
