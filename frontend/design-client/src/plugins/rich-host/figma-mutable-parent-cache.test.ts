import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'

const manifest=parsePluginManifest({name:'Temporary group topology check',id:'qa.temporary.group.topology',api:'1.0.0',main:'code.js',editorType:['figma']})
for(const nested of [false,true])for(const angle of [0,15,-30,90,180])it('resolves parent after group and removal '+nested+'/'+angle,async()=>{
 const d=blank('Temporary group topology'),a=node('rectangle',20,30,15,18),b=node('rectangle',120,30,15,18),f=node('frame',50,70,300,300)
 const rad=angle*Math.PI/180;a.transform=[Math.cos(rad),Math.sin(rad),-Math.sin(rad),Math.cos(rad),20,30]
 a.name='A';b.name='B';f.name='Outer'
 d.nodes[a.id]=a;d.nodes[b.id]=b
 if(nested){d.nodes[f.id]=f;f.children=[a.id,b.id];d.pages[0].children=[f.id]}else d.pages[0].children=[a.id,b.id]
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument);const observed:any[]=[]
 try{
  const h=await openPlugin(e,{manifest,ui:null,main:`
   const a=figma.getNodeById('${a.id}'),b=figma.getNodeById('${b.id}')
   const parent=a.parent,originalBounds=a.absoluteBoundingBox
   const group=figma.group([a],parent,0)
   const groupedParent=a.parent.id,groupBounds=group.absoluteBoundingBox
   const childBounds=a.absoluteBoundingBox
   parent.insertChild(0,a)
   const restoredParent=a.parent.id
   const exists=figma.getNodeById(group.id)!==null
   const restoredBounds=a.absoluteBoundingBox
   figma.ui.postMessage({parent:parent.id,group:group.id,groupedParent,restoredParent,exists,originalBounds,groupBounds,childBounds,restoredBounds,siblingParent:b.parent.id})
   figma.closePlugin()
  `},{onPostMessage:m=>observed.push(m)})
  try{
   expect(observed).toHaveLength(1)
   const r=observed[0]
   expect(r.groupedParent).toBe(r.group)
   expect(r.restoredParent).toBe(r.parent)
   expect(r.siblingParent).toBe(r.parent)
   expect(r.exists).toBe(false)
   for(const box of [r.childBounds,r.groupBounds,r.restoredBounds])for(const k of ['x','y','width','height'])expect(box[k]).toBeCloseTo(r.originalBounds[k],8)
   const after=encodeDocumentBinary(e.authoredDocument),cold=validateDocument(decodeDocumentBinary(after))
   expect(Object.keys(cold.nodes).sort()).toEqual(Object.keys(d.nodes).sort())
   for(const id of [a.id,b.id]) for(let i=0;i<6;i++)expect(cold.nodes[id].transform[i]).toBeCloseTo(d.nodes[id].transform[i],8)
   expect(nested?cold.nodes[f.id].children:cold.pages[0].children).toEqual([a.id,b.id])
   if(e.canUndo){e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)}
  }finally{h.close()}
 }finally{e.dispose()}
})
