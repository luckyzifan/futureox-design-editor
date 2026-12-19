import {test,expect} from 'vitest'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {importFig} from './import-fig'
import {VectorEngine, export_fig_report_json, forma_decode_json,forma_encode_json} from './generated/design-kernel/design_kernel'
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
const reference=[
 ['rect radius=0:12:0:0',[0,12,0,0]],
 ['shape radius=4:8:12:16',[8,12,16,4]],
] as const
function target(doc:ReturnType<typeof importFig>['document'],name:string){
 const first=doc.pages[0],n=first.children.map(id=>doc.nodes[id]).find(n=>n.name===name)
 if(!n)throw Error('Missing fixture '+name)
 return n
}
function pixel(doc:ReturnType<typeof importFig>['document'],name:string, zoom:number){
 const n=target(doc,name),width=192,height=160;
 const view={x:width/2-zoom*(n.transform[4]+n.width/2),y:height/2-zoom*(n.transform[5]+n.height/2),zoom};
 const e=new VectorEngine();try{
 e.load_document(JSON.stringify(doc))
 return e.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width,height,view,transparent:true,grid:false,rasterProfile:'analytic'}))
 }finally{e.free()}
}
test('real vendor fixture keeps editable radii and current exact pixels through FIG and FD',()=>{
 const src=readFileSync('../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/corners.fig')
 expect(sha(src)).toBe('2d1aa94b4fffa882bb229dfebd7c5e30ed6fc9ae3390071cb40c953ff2d942b6')
 const original=importFig(src).document
 const fd=JSON.parse(forma_decode_json(forma_encode_json(JSON.stringify(original))))
 for(const doc of [original,fd]){
 const [bytes,omitted,notes]=export_fig_report_json(JSON.stringify(doc))
 expect(omitted).toEqual([]);expect(notes).toEqual([])
 const reopened=importFig(bytes).document
 for(const [name,expected] of reference){
 expect(target(doc,name).vectorGeometry?.cornerSource?.radii).toEqual(expected)
 expect(target(reopened,name).vectorGeometry?.cornerSource?.radii).toEqual(expected)
 for(const zoom of [1,1.5]) {
  const a=pixel(original,name,zoom),b=pixel(reopened,name,zoom)
  expect(a.some((v,i)=>i%4===3&&v!==0)).toBe(true)
  expect(sha(b)).toBe(sha(a))
 }
 }
 }
})
