import { readFileSync, appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank,node,paint,type DesignDocument } from '../../model'
import { encodeDocumentBinary,decodeDocumentBinary } from '../../kernel/binfmt'
import { initializeKernelModule } from '../../kernel/module'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { openPlugin,parsePluginManifest } from './index'

const digest=(p:Uint8Array)=>createHash('sha256').update(p).digest('hex')
function render(d:DesignDocument){
 const e=new VectorEngine()
 try{
  e.load_document(JSON.stringify(d))
  const bytes=e.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:48,height:32,view:{x:0,y:0,zoom:1},rasterProfile:'analytic'}))
  return {digest:digest(bytes),target:[...bytes.slice((12*48+12)*4,(12*48+12)*4+4)],control:[...bytes.slice((12*48+36)*4,(12*48+36)*4+4)]}
 }finally{e.free()}
}
for(const opacity of [0,0.25,0.5,0.75,1])it('preserves Figma alias and opacity through JSON clone/edit cycles at '+opacity,async()=>{
 const bin=new Uint8Array(readFileSync(new URL('../../../public/kernel/design_kernel_bg.wasm',import.meta.url)))
 expect(digest(bin)).toBe(process.env.FX_ALPHA_WASM)
 await initializeKernelModule(bin)
 const doc=blank('Figma opacity clone regression')
 const n=node('rectangle',4,4,20,20),c=node('rectangle',28,4,17,20)
 n.fills=[{...paint('#ff0000'),opacity}];c.fills=[{...paint('#ff0000'),opacity}]
 doc.nodes[n.id]=n;doc.nodes[c.id]=c;doc.pages[0].children=[n.id,c.id]
 const ed=new Editor(doc)
 try{
  const getId=(d:DesignDocument)=>d.nodes[n.id].bindings?.['fills.0.color']??null
  async function guest(id:string,action:string){
   const posted:unknown[]=[]
   const bundle={manifest:parsePluginManifest({id:'qa.alpha.clone.'+id,name:'Local color alpha clone test',api:'1.0.0',main:'code.js'}),ui:'<title>Local paint clone</title>',main:`
    figma.showUI(__html__)
    const target=figma.getNodeById(${JSON.stringify(n.id)})
    ${action}
    const fill=target.fills[0]
    figma.ui.postMessage({opacity:fill.opacity,hasBinding:!!fill.boundVariables?.color})
    figma.closePlugin()`}
   const run=await openPlugin(ed,bundle,{onPostMessage:x=>posted.push(x)})
   run.close();expect(posted).toHaveLength(1);return posted[0]
  }
  const before=render(ed.authoredDocument)
  const bind=await guest('bind',`
   const b=figma.variables.createVariableCollection('Local paint modes')
   const v=figma.variables.createVariable('Test red',b,'COLOR')
   v.setValueForMode(b.defaultModeId,{r:1,g:0,b:0,a:${opacity}})
   target.fills=[figma.variables.setBoundVariableForPaint(target.fills[0],'color',v)]
  `)
  const binding=getId(ed.authoredDocument);expect(binding).not.toBeNull()
  const stages=[{step:'initial bind',view:bind,paint:render(ed.authoredDocument)}]
  for(let i=1;i<=2;i++){
   const view=await guest('clone'+i,`const json=JSON.stringify(target.fills)
     if(json.includes('__futureox')) throw new Error('private paint transport data leaked')
     target.fills=JSON.parse(json)`)
   expect(getId(ed.authoredDocument)).toBe(binding)
   stages.push({step:'JSON clone and write '+i,view,paint:render(ed.authoredDocument)})
  }
  if(opacity===0.5){
   const saved=render(ed.authoredDocument)
   const pair=await guest('explicit',`const copy=JSON.parse(JSON.stringify(target.fills));copy[0].opacity=0.4;target.fills=copy`)
   expect((pair as {opacity:number}).opacity).toBeCloseTo(0.2)
   expect(ed.authoredDocument.nodes[n.id].fills[0].opacity).toBeCloseTo(0.4)
   expect(getId(ed.authoredDocument)).toBe(binding)
   ed.undo();expect(render(ed.authoredDocument)).toEqual(saved)
   ed.redo();expect(ed.authoredDocument.nodes[n.id].fills[0].opacity).toBeCloseTo(0.4)
   ed.undo()
   await guest('duplicate',`const p=JSON.parse(JSON.stringify(target.fills[0]));target.fills=[p,p]`)
   const node=ed.authoredDocument.nodes[n.id]
   expect(node.fills).toHaveLength(2)
   expect(new Set(node.fills.map(p=>p.id)).size).toBe(2)
   expect(node.fills.map(p=>p.opacity)).toEqual([1,1])
   expect(node.bindings?.['fills.1.color']).toBe(binding)
   ed.undo();expect(render(ed.authoredDocument)).toEqual(saved)
   const variableChange=await guest('change',`
    const a=figma.variables.getVariableById(${JSON.stringify(binding)})
    const group=figma.variables.getVariableCollectionById(a.variableCollectionId)
    a.setValueForMode(group.defaultModeId,{r:1,g:0,b:0,a:0.25})
    target.fills=JSON.parse(JSON.stringify(target.fills))
   `)
   expect((variableChange as {opacity:number}).opacity).toBeCloseTo(0.25)
   expect(getId(ed.authoredDocument)).toBe(binding)
   ed.undo();expect(render(ed.authoredDocument)).toEqual(saved)
  }
  const readBack=decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument
  expect(getId(readBack)).toBe(binding)
  expect(render(readBack)).toEqual(stages.at(-1)!.paint)
  expect(stages.every(s=>JSON.stringify(s.paint.control)===JSON.stringify(before.control))).toBe(true)
  const unbound=await guest('unbind',`target.fills=[figma.variables.setBoundVariableForPaint(target.fills[0],'color',null)]`)
  expect(getId(ed.authoredDocument)).toBeNull()
  const last=render(ed.authoredDocument)
  if(process.env.FX_ALPHA_RESULT) appendFileSync(process.env.FX_ALPHA_RESULT,JSON.stringify({opacity,before,binding,stages,unbound,last})+'\n')
  for(const s of stages) expect(s.paint.digest).toBe(before.digest)
  expect(last.digest).toBe(before.digest)
 }finally{ed.dispose()}
})
