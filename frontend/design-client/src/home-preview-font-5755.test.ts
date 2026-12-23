import {readFileSync} from 'node:fs'
import {beforeEach,expect,test,vi} from 'vitest'
import {blank,node,paint,defaultTextStyle} from './model'
import {VectorEngine} from './generated/design-kernel/design_kernel'
import {homeArtboardTarget,renderHomeArtboardPreview} from './home-artboard-preview'
import {installTestGlobals} from './test-dom'
import {rememberInjectedKernelFont} from './kernel/kernel-resources'
beforeEach(()=>rememberInjectedKernelFont(undefined))
const font=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url))
for(const text of [false,true])test('Home first artboard CPU thumbnail '+(text?'with text':'shape only'),async()=>{
 const doc=blank('Local Home'),frame=node('frame',0,0,240,120);frame.fills=[paint('#182138')]
 const child=text?node('text',8,8,200,55):node('rectangle',8,8,200,55)
 if(text){child.text='Dashboard 中文';child.fontSize=22;child.textStyle={...defaultTextStyle(),wrap:false}}
 child.fills=[paint('#ffffff')];frame.children=[child.id];doc.nodes={[frame.id]:frame,[child.id]:child};doc.pages[0].children=[frame.id]
 expect(homeArtboardTarget(doc)?.nodeId).toBe(frame.id)
 const e=new VectorEngine();try{
  e.load_font(font);e.load_document(JSON.stringify(doc));const rgba=e.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:240,height:120,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))
  expect(rgba.some((v,i)=>i%4===3&&v>0)).toBe(true)
 }finally{e.free()}
 const fetchFont=vi.fn(async(input:RequestInfo|URL)=>{if(!String(input).includes('/fonts/NotoSansSC.ttf'))throw Error('Unexpected '+String(input));return new Response(new Uint8Array(font),{status:200})});installTestGlobals({fetch:fetchFont});try{
 const png=await renderHomeArtboardPreview(doc)
 expect(png?.type).toBe('image/png');expect(png!.size).toBeGreaterThan(32)
 const bytes=new DataView(await png!.arrayBuffer());expect(bytes.getUint32(16)).toBeGreaterThan(10);expect(bytes.getUint32(20)).toBeGreaterThan(10);expect(fetchFont).toHaveBeenCalledTimes(text?1:0)
 }finally{vi.unstubAllGlobals()}
},60000)

test('Home font request cancellation stays silent and a later thumbnail retries',async()=>{
 const doc=blank(),f=node('frame',0,0,180,80),t=node('text',10,8,150,40)
 t.text='Local thumbnail';f.children=[t.id];doc.nodes={[f.id]:f,[t.id]:t};doc.pages[0].children=[f.id]
 const controller=new AbortController();let first=true
 let started!:()=>void
 const waiting=new Promise<void>(resolve=>{started=resolve})
 const fetchFont=vi.fn(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  if(first){first=false;started();return await new Promise<Response>((_,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}))}
  return new Response(new Uint8Array(font),{status:200})
 })
 installTestGlobals({fetch:fetchFont})
 try{
  const preview=renderHomeArtboardPreview(doc,controller.signal);await waiting;controller.abort()
  await expect(preview).resolves.toBeUndefined()
  expect((await renderHomeArtboardPreview(doc))?.type).toBe('image/png')
  expect(fetchFont).toHaveBeenCalledTimes(2)
 }finally{vi.unstubAllGlobals()}
},60000)
