import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {beforeEach,expect,test,vi} from 'vitest'
import {parseDocumentJson,serializeDocumentJson} from './document-compact-json'
import {import_sketch_json,VectorEngine} from './generated/design-kernel/design_kernel'
import {renderHomeArtboardPreview,homeArtboardTarget} from './home-artboard-preview'
import {decodePngRgba} from './animation-export'
import {targetBounds} from './export'
import type {DesignDocument} from './model'
import {installTestGlobals} from './test-dom'
import {rememberInjectedKernelFont} from './kernel/kernel-resources'
beforeEach(()=>rememberInjectedKernelFont(undefined))
const raw=readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch',import.meta.url)),font=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url))
const hash=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex')
test('Home real 117 artboard thumbnail matches independently font-loaded CPU export',async()=>{
 const doc=parseDocumentJson(import_sketch_json(raw)).document as DesignDocument
 expect(Object.keys(doc.nodes)).toHaveLength(752)
 const page=doc.pages.find(p=>p.name==='117')!;expect(page).toBeTruthy()
 // Test the first visible page preview without changing original file bytes.
 doc.pages=[page,...doc.pages.filter(p=>p.id!==page.id)]
 const target=homeArtboardTarget(doc)!;expect(target.pageId).toBe(page.id);expect(target.nodeId).toBeTruthy()
 const bounds=targetBounds(doc,target.pageId,{kind:'selection',nodeIds:[target.nodeId!]})
 const scale=Math.max(.05,Math.min(1,Math.round(480/Math.max(bounds.width,bounds.height)*100)/100))
 const e=new VectorEngine();let reference:Uint8Array;try{
  e.load_font(font);e.load_document(serializeDocumentJson(doc))
  reference=e.render_region_png(JSON.stringify({pageId:target.pageId,bounds,scale,rasterProfile:doc.rasterProfile??'analytic',nodeIds:[target.nodeId]}))
 }finally{e.free()}
 const ref=decodePngRgba(reference!),alpha=ref.rgba.filter((v,i)=>i%4===3&&v>0).length;expect(alpha).toBeGreaterThan(1000)
 const fetchFont=vi.fn(async(input:RequestInfo|URL)=>{if(!String(input).includes('/fonts/NotoSansSC.ttf'))throw Error('Unexpected '+String(input));return new Response(new Uint8Array(font),{status:200})});installTestGlobals({fetch:fetchFont})
 try{
  const t=performance.now(),blob=await renderHomeArtboardPreview(doc),png=new Uint8Array(await blob!.arrayBuffer()),out=decodePngRgba(png)
  console.log('HOME_REAL_117',JSON.stringify({sourceSHA:hash(raw),artboard:target.nodeId,page:target.pageId,width:out.width,height:out.height,alpha,reference:hash(ref.rgba),actual:hash(out.rgba),milliseconds:performance.now()-t,fontFetches:fetchFont.mock.calls.length,pngBytes:png.length}))
  expect(hash(out.rgba)).toBe(hash(ref.rgba));expect(out.width).toBe(ref.width);expect(out.height).toBe(ref.height);expect(fetchFont).toHaveBeenCalledTimes(1)
 }finally{vi.unstubAllGlobals()}
},120000)
