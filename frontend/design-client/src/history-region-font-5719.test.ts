import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {beforeEach,expect,test,vi} from 'vitest'
import {parseDocumentJson} from './document-compact-json'
import {import_sketch_json,VectorEngine} from './generated/design-kernel/design_kernel'
import {scene} from './geometry'
import {renderDocumentRegionPng} from './home-artboard-preview'
import {renderHistoryPixelDiff} from './history-pixel-diff'
import {decodePngRgba} from './animation-export'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
import {blank,node,paint,type DesignDocument} from './model'
import {installTestGlobals} from './test-dom'
import {rememberInjectedKernelFont} from './kernel/kernel-resources'
beforeEach(()=>rememberInjectedKernelFont(undefined))
const raw=readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch',import.meta.url))
const font=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url))
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
test('117 real import synthetic history snapshots production pixel comparison',async()=>{
 const imported=parseDocumentJson(import_sketch_json(raw)).document as DesignDocument
 const before=decodeDocumentBinary(encodeDocumentBinary(imported)) as DesignDocument,page=before.pages.find(p=>p.name==='117')!
 expect(Object.keys(before.nodes)).toHaveLength(752);expect(page).toBeTruthy()
 const boxes=scene(before,page.id).map(e=>e.bounds)
 const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y)),width=Math.max(1,Math.max(...boxes.map(b=>b.x+b.width))-x),height=Math.max(1,Math.max(...boxes.map(b=>b.y+b.height))-y)
 const scale=Math.min(1,560/width,260/height),request={pageId:page.id,bounds:{x,y,width,height},scale}
 const after=structuredClone(before);after.prototype={...after.prototype,interactions:{}}
 const authored=hash(encodeDocumentBinary(before))
 const e=new VectorEngine();try{
  e.load_font(font);e.load_document(JSON.stringify(before))
  const control=e.render_rgba(JSON.stringify({pageId:page.id,width:Math.ceil(width*scale),height:Math.ceil(height*scale),view:{x:-x*scale,y:-y*scale,zoom:scale},transparent:true,grid:false,rasterProfile:'analytic'}))
  console.log('HISTORY_117_CONTROL',JSON.stringify({sourceSHA:hash(raw),page:page.id,request,width:Math.ceil(width*scale),height:Math.ceil(height*scale),alpha:control.filter((v,i)=>i%4===3&&v>0).length,sha:hash(control)}))
  expect(control.some((v,i)=>i%4===3&&v>0)).toBe(true)
 }finally{e.free()}
 const fetchFont=vi.fn(async(input:RequestInfo|URL)=>{if(!String(input).includes('/fonts/NotoSansSC.ttf'))throw Error('Unexpected asset '+String(input));return new Response(new Uint8Array(font),{status:200,headers:{'content-type':'font/ttf'}})})
 installTestGlobals({fetch:fetchFont});try {
 const t0=performance.now();const region=await renderDocumentRegionPng(before,page.id,request.bounds,scale)
 expect(region).toBeTruthy();const decoded=decodePngRgba(region!);console.log('HISTORY_117_REGION',JSON.stringify({elapsed:performance.now()-t0,width:decoded.width,height:decoded.height,pngBytes:region!.length,alpha:decoded.rgba.filter((v,i)=>i%4===3&&v>0).length,sha:hash(decoded.rgba)}))
 expect(decoded.rgba.some((v,i)=>i%4===3&&v>0)).toBe(true)
 const t=performance.now();const diff=await renderHistoryPixelDiff({before,after,pageId:page.id,bounds:request.bounds,scale});console.log('HISTORY_117_DIFF',JSON.stringify({elapsed:performance.now()-t,width:diff.width,height:diff.height,changed:diff.changedPixels,total:diff.totalPixels,maxDelta:diff.maxDelta}))
 expect(diff.changedPixels).toBe(0);expect(diff.maxDelta).toBe(0);expect(diff.totalPixels).toBeGreaterThan(0);expect(hash(encodeDocumentBinary(before))).toBe(authored);expect(fetchFont).toHaveBeenCalledTimes(2)
 const changed=structuredClone(before);const rect=Object.values(changed.nodes).find(n=>n.name==='矩形 5'&&n.fills[0]?.kind==='solid')!;expect(rect).toBeTruthy();rect.fills[0].color='#ff0000';const red=await renderHistoryPixelDiff({before,after:changed,pageId:page.id,bounds:request.bounds,scale});console.log('HISTORY_117_CHANGED',JSON.stringify({changed:red.changedPixels,total:red.totalPixels,maxDelta:red.maxDelta}));expect(red.changedPixels).toBeGreaterThan(0);expect(fetchFont).toHaveBeenCalledTimes(3)
 }finally{vi.unstubAllGlobals()}
},240000)

test('shape-only history does not request font, while aborted and invalid regions stay inert',async()=>{
 const d=blank('No text');const layer=node('rectangle',0,0,40,40);layer.fills=[paint('#ff0000')];d.nodes[layer.id]=layer;d.pages[0].children=[layer.id]
 const fetchFont=vi.fn(async()=>{throw Error('unexpected font fetch')});installTestGlobals({fetch:fetchFont})
 try{
  const bounds={x:0,y:0,width:40,height:40},pageId=d.pages[0].id
  expect(await renderDocumentRegionPng(d,pageId,bounds,1)).toBeTruthy()
  const controller=new AbortController();controller.abort()
  expect(await renderDocumentRegionPng(d,pageId,bounds,1,controller.signal)).toBeUndefined()
  expect(await renderDocumentRegionPng(d,pageId,{...bounds,width:0},1)).toBeUndefined()
  const result=await renderHistoryPixelDiff({before:d,after:d,pageId,bounds,scale:1})
  expect(result.changedPixels).toBe(0);expect(fetchFont).not.toHaveBeenCalled()
 }finally{vi.unstubAllGlobals()}
})
test('font failure is retried and concurrent history sides share the bounded fetch',async()=>{
 const d=blank('Text');const layer=node('text',0,0,180,60);layer.text='History 中文';d.nodes[layer.id]=layer;d.pages[0].children=[layer.id]
 const bounds={x:0,y:0,width:180,height:60},pageId=d.pages[0].id
 let fail=true
 const fetchFont=vi.fn(async()=>fail?new Response('missing',{status:503}):new Response(new Uint8Array(font),{status:200}))
 installTestGlobals({fetch:fetchFont})
 try{
  await expect(renderHistoryPixelDiff({before:d,after:d,pageId,bounds,scale:1})).rejects.toThrow(/503/)
  expect(fetchFont).toHaveBeenCalledTimes(1)
  fail=false
  const result=await renderHistoryPixelDiff({before:d,after:d,pageId,bounds,scale:1})
  expect(result.changedPixels).toBe(0);expect(fetchFont).toHaveBeenCalledTimes(2)
 }finally{vi.unstubAllGlobals()}
})
