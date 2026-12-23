import {readFileSync} from 'node:fs'
import {expect,test,vi} from 'vitest'
import {blank,node,paint,defaultTextStyle} from './model'
import {renderHomeArtboardPreview} from './home-artboard-preview'
import {decodePngRgba} from './animation-export'
import type {HomeArtboardPreviewReply,HomeArtboardPreviewRequest} from './home-artboard-preview-worker'
import {installTestGlobals} from './test-dom'
const font=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url))

test('Home worker request carries text font need and actual worker entry returns PNG',async()=>{
 const d=blank('Worker text preview'),f=node('frame',0,0,240,120),t=node('text',10,12,210,52)
 f.fills=[paint('#182138')];t.text='Dashboard 中文';t.fontSize=22;t.textStyle={...defaultTextStyle(),wrap:false};t.fills=[paint('#ffffff')];f.children=[t.id];d.nodes={[f.id]:f,[t.id]:t};d.pages[0].children=[f.id]
 const fetchFont=vi.fn(async(input:RequestInfo|URL)=>{if(!String(input).includes('/fonts/NotoSansSC.ttf'))throw Error('Unexpected '+String(input));return new Response(new Uint8Array(font),{status:200})})
 let receiver:((reply:HomeArtboardPreviewReply)=>void)|undefined
 const scope:{onmessage?: (event:{data:any})=>Promise<void>;postMessage:(reply:HomeArtboardPreviewReply)=>void}={postMessage:reply=>receiver?.(reply)}
 const requests:HomeArtboardPreviewRequest[]=[]
 class WorkerTransport {
   onmessage:((event:{data:HomeArtboardPreviewReply})=>void)|null=null
   onerror:null=null;onmessageerror:null=null
   postMessage(data:HomeArtboardPreviewRequest|{command:string}){
     if('protocol' in data)requests.push(data)
     receiver=reply=>this.onmessage?.({data:reply})
     void scope.onmessage?.({data})
   }
   terminate(){}
 }
 installTestGlobals({self:scope,Worker:WorkerTransport,fetch:fetchFont})
 try{
  // This uses the production worker entry and actual owned WASM renderer.
  // Only worker message transport is in-process, not an Electron window.
  await import('./home-artboard-preview-worker')
  const blob=await renderHomeArtboardPreview(d)
  expect(requests).toHaveLength(1);expect(requests[0].needsDefaultFont).toBe(true)
  expect(fetchFont).toHaveBeenCalledTimes(1);expect(blob?.type).toBe('image/png')
  const decoded=decodePngRgba(new Uint8Array(await blob!.arrayBuffer()))
  expect(decoded.width).toBe(240);expect(decoded.height).toBe(120)
  let white=0
  for(let i=0;i<decoded.rgba.length;i+=4)if(decoded.rgba[i]>220&&decoded.rgba[i+1]>220&&decoded.rgba[i+2]>220&&decoded.rgba[i+3]>0)white++
  expect(white).toBeGreaterThan(10)
 }finally{vi.unstubAllGlobals()}
},60000)
