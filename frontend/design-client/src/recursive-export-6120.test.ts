import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import { unzipSync } from 'fflate'
import { expect,test,vi } from 'vitest'
import { Editor } from './engine'
import { createTestDom, installTestGlobals, type TestDom } from './test-dom'
import { encodeDocumentBinary } from './kernel/binfmt'
import { import_sketch_json,VectorEngine,transcode_export_png } from './generated/design-kernel/design_kernel'
import { parseDocumentJson } from './document-compact-json'
import { validateDocument } from './model'
import { openPlugin } from './plugins/rich-host/runtime'
import { buildSketchPluginBundle } from './plugins/rich-host/sketch-plugin'
import type { KernelOptions } from './kernel/client'
import { decodePngRgba } from './animation-export'
type WorkerRequest = {id:number;document?:string;options:KernelOptions;png:boolean;backend:string;command?:string}
const workers: ProductCpuWorker[]=[]
const timings: Array<Record<string,unknown>>=[]
class ProductCpuWorker {
 onmessage?: (event:{data:Record<string,unknown>})=>void
 private engine=new VectorEngine()
 private terminated=false
 constructor(){this.engine.load_font(readFileSync('public/fonts/NotoSansSC.ttf'));workers.push(this)}
 postMessage(req:WorkerRequest){
  if(req.command==='wasm-module')return
  queueMicrotask(()=>{
   if(this.terminated)return
   const t=performance.now()
   try{
    if(!req.png||req.backend!=='cpu'||!req.options.exportRegion)throw Error('not actual CPU region')
    if(req.document)this.engine.load_document(req.document)
    let bytes=this.engine.render_region_png(JSON.stringify({pageId:req.options.pageId,...req.options.exportRegion,rasterProfile:req.options.rasterProfile,colorOutput:req.options.colorOutput}))
    if(req.options.exportFormat)bytes=transcode_export_png(bytes,req.options.exportFormat,req.options.exportRegion.scale)
    timings.push({ms:performance.now()-t,bytes:bytes.length,region:req.options.exportRegion})
    this.onmessage?.({data:{id:req.id,buffer:bytes.buffer,stats:JSON.parse(this.engine.stats()),backend:'cpu'}})
   }catch(e){timings.push({ms:performance.now()-t,error:String(e),region:req.options.exportRegion});this.onmessage?.({data:{id:req.id,error:String(e)}})}
  })
 }
 terminate(){if(!this.terminated){this.terminated=true;this.engine.free()}}
}
const fixture = new URL('../../../testing/fixtures/user-regression-20261109/117.sketch',import.meta.url)
const lfsPointer = readFileSync(fixture).subarray(0,8).toString()==='version '

test.skipIf(lfsPointer)('#6120 installed RecursiveExport preserves the real 117 frame and same-name rectangle in a UI-built ZIP',async()=>{
 const raw=readFileSync(fixture)
 expect(createHash('sha256').update(raw).digest('hex')).toBe('d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
 const doc=validateDocument(parseDocumentJson(import_sketch_json(raw)).document)
 const frame=Object.values(doc.nodes).find(n=>n.name==='117'&&n.kind==='frame')!
 const editor=new Editor(doc);editor.select([frame.id]);const before=encodeDocumentBinary(editor.authoredDocument)
 installTestGlobals({Worker: ProductCpuWorker})
 const mod=await import(new URL('../../design-desktop/src/sketch-catalog-adaptations.mjs',import.meta.url).href)
 const bundle=buildSketchPluginBundle({name:'RecursiveExport',identifier:mod.SKETCH_RECURSIVE_EXPORT_MANIFEST_ID,version:'1.0',
 commands:[{script:'script.js',name:'RecursiveExport',handlers:{run:'onRun'},identifier:'run'}]},new Map([['script.js',mod.ADAPTED_SKETCH_RECURSIVE_EXPORT_SCRIPT]]))
 const msgs:Array<Record<string,unknown>>=[]
 const run=await openPlugin(editor,bundle,{command:'run',onPostMessage:v=>{if(v&&typeof v==='object')msgs.push(v as Record<string,unknown>)}})
 let ui: TestDom | undefined
 try{
  await run.deliver({type:'ready'});const plan=msgs.filter(m=>m.type==='plan').at(-1)!
  console.log('PLAN',JSON.stringify(plan))
  await run.deliver({type:'export',options:{scope:'selection',structure:'flat',includeFallback:false}})
  await vi.waitFor(()=>expect(msgs.find(m=>m.type==='export-complete')).toBeTruthy(),{timeout:60_000})
  const completed=msgs.filter(m=>m.type==='export-complete').at(-1)
  const script=/<script>([\s\S]*?)<\/script>/.exec(run.ui?.html??'')![1]
  ui=createTestDom(run.ui?.html??'',{runScripts:'outside-only'})
  const sandbox=ui.window as unknown as Record<string,unknown>
  Object.assign(sandbox,{Uint8Array,Uint32Array,DataView,TextEncoder,atob:(s:string)=>Buffer.from(s,'base64').toString('binary'),postMessage(){}})
  vm.runInContext(script,ui.getInternalVMContext())
  const scope=ui.window.document.getElementById('scope-select')!
  scope.click();expect(scope.getAttribute('aria-expanded')).toBe('true')
  scope.click();expect(scope.getAttribute('aria-expanded')).toBe('false')
  let archive: Uint8Array | undefined
  sandbox.triggerZipDownload=(files: Array<{path:string;bytes:Uint8Array}>)=>{
    archive=(sandbox.buildZip as (input:typeof files)=>Uint8Array)(files)
  }
  const onmessage=(sandbox as {onmessage:(event:unknown)=>void}).onmessage
  for(const msg of msgs.filter(m=>m.type==='export-start'||m.type==='export-item-part'||m.type==='export-item'||m.type==='export-complete'))onmessage({data:{pluginMessage:msg}})
  expect(archive).toBeDefined()
  const zip=unzipSync(archive!)
  expect(Object.keys(zip).sort()).toEqual(['117-117.png','117.png'])
  expect(completed).toMatchObject({count:2,skipped:0})
  const parts=msgs.filter(m=>m.type==='export-item-part'&&m.path==='117.png')
  expect(parts.length).toBeGreaterThan(1)
  expect(parts.every(p=>String(p.base64).length<=1048576)).toBe(true)
  expect(zip['117.png'].length).toBeGreaterThan(1048576)
  const root=decodePngRgba(zip['117.png'])
  expect([root.width,root.height]).toEqual([1922,1080])
  expect(root.rgba.some((v,i)=>i%4===3&&v>0)).toBe(true)
  const child=decodePngRgba(zip['117-117.png'])
  expect([child.width,child.height]).toEqual([1922,1080])
  expect(child.rgba.every((v,i)=>i%4!==3||v===0)).toBe(true)
  console.log('RECURSIVE_EXPORT_FIXED',JSON.stringify({complete:completed,parts:parts.length,rootBytes:zip['117.png'].length,childBytes:zip['117-117.png'].length,timings}))
  // An incomplete transfer must not enter the ZIP; a subsequent export
  // starts with a fresh part table, not stale bytes from a failed delivery.
  archive=undefined
  const send=(pluginMessage:unknown)=>onmessage({data:{pluginMessage}})
  send({type:'export-start',total:1})
  send({type:'export-item-part',path:'incomplete.png',index:0,base64:'AA=='})
  send({type:'export-item',path:'incomplete.png',partCount:2,total:1})
  send({type:'export-complete',count:0,skipped:1,archiveName:'missing.zip'})
  expect(archive).toBeUndefined()
  send({type:'export-start',total:1})
  send({type:'export-item',path:'next.png',chunks:['AQI='],total:1})
  send({type:'export-complete',count:1,skipped:0,archiveName:'next.zip'})
  expect(Array.from(unzipSync(archive!)['next.png'])).toEqual([1,2])
  expect(Object.keys(unzipSync(archive!))).toEqual(['next.png'])
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  expect((completed?.skipped as number)).toBe(0)
 }finally{ui?.window.close();run.close();editor.dispose();workers.forEach(w=>w.terminate());vi.unstubAllGlobals()}
},120_000)
