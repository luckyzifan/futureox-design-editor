import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { createEditorDesignAutomation } from '../../automation'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
function scene(){
 const d=blank('Component cloning')
 const r=node('rectangle',42,38,24,32);r.name='Rectangle 1'
 const c=node('frame',18,27,60,70);c.name='Panel';c.component={variants:{},properties:{}}
 const shape=node('ellipse',7,5,12,14);shape.fills=[paint('#29bbae')];c.children=[shape.id]
 Object.assign(d.nodes,{[r.id]:r,[c.id]:c,[shape.id]:shape});d.pages[0].children=[r.id,c.id]
 return {d,r,c,shape}
}
it('copies Figma page-root shape and main component at the authored position and with new identities',async()=>{
 const {d,r,c,shape}=scene()
 const e=new Editor(d)
 try{
  e.select([r.id]);const before=encodeDocumentBinary(e.authoredDocument)
  const p=await openPlugin(e,{manifest:parsePluginManifest({id:'qa.figma.clone.page.root',name:'Page root clone',main:'main.js',api:'1.0.0',
    editorType:['figma'],documentAccess:'dynamic-page',networkAccess:{allowedDomains:['none']}}),ui:null,main:`
   const [r,c]=figma.currentPage.children
   if (!('clone' in r)||!('clone' in c)) throw Error('clone was not exposed')
   const r2=r.clone(), c2=c.clone()
   figma.closePlugin(JSON.stringify({r:r2.id,c:c2.id,type:c2.type}))
  `})
  try{
   const ids=JSON.parse(p.closeMessage)
   expect(ids.type).toBe('COMPONENT');expect(ids.c).not.toBe(c.id);expect(ids.r).not.toBe(r.id)
   const o=e.authoredDocument
   for(const [id,n] of [[ids.r,r],[ids.c,c]] as const){
    expect(o.nodes[id].transform).toEqual(n.transform);expect(o.nodes[id].name).toBe(n.name)
   }
   expect(o.nodes[ids.c].instance).toBeUndefined()
   const copied=o.nodes[o.nodes[ids.c].children[0]]
   expect(copied.id).not.toBe(shape.id);expect(copied.fills).toEqual(shape.fills)
   expect(e.state.selection).toEqual([r.id]);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }finally{p.close()}
 }finally{e.dispose()}
})
it('does not change native automation Duplicate of a main component',()=>{
 const {d,c}=scene();const e=new Editor(d)
 try{
  const api=createEditorDesignAutomation(e)
  const answer=api.execute({method:'node.duplicate',params:{ids:[c.id]},documentId:e.authoredDocument.id,
   session:e.sessionGeneration,expectedRevision:e.state.version})
  expect(answer.ok).toBe(true)
  const copies=Object.values(e.authoredDocument.nodes).filter(n=>n.instance?.componentId===c.id)
  expect(copies).toHaveLength(1)
 }finally{e.dispose()}
})
