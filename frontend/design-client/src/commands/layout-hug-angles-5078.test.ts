import {expect,it} from 'vitest'
import {Editor} from '../engine'
import {blank,defaultLayout,defaultSizing,node,validateDocument} from '../model'
import {emptySystem} from '../design-system'
import {encodeDocumentBinary,decodeDocumentBinary} from '../kernel/binfmt'
import {createEditorDesignAutomation} from '../automation/index'
const sq=Math.SQRT1_2
const rotations:[string,[number,number,number,number]][]=[
 ['0',[1,0,0,1]],
 ['45',[sq,sq,-sq,sq]],
 ['90',[0,1,-1,0]],
 ['near90',[1e-10,1,-1,1e-10]],
 ['135',[-sq,sq,-sq,-sq]],
 ['270',[0,-1,1,0]],
]
for(const mode of ['horizontal','vertical','grid'] as const)for(const [angle,linear] of rotations)for(const variant of mode==='grid'?['stretch','center']:['stretch','center','sketch-local','sketch-metadata','fill-main','aspect-lock'])it([mode,angle,variant].join(' '),()=>{
 const d=blank('Rotated Hug removal'),f=node('frame',20,30,300,180),t=node('text',0,0,30,30)
 t.text='Short';t.sizing={...defaultSizing(),width:variant==='fill-main'&&mode==='horizontal'?'fill':'hug',height:variant==='fill-main'&&mode==='vertical'?'fill':'hug'}
 t.transform=[...linear,0,0]
 f.layout={...defaultLayout(),mode,columns:1,fillRows:mode==='grid',align:variant==='center'||variant==='fill-main'?'center':'stretch'}
 if(variant==='sketch-local'){d.schemaVersion=38;f.bindings={sketchStack:'true'}}
 if(variant==='sketch-metadata'){d.schemaVersion=38;d.designSystem={...emptySystem(),sketchContainers:{nodeMetadata:{[f.id]:{bindings:{sketchStack:'true'}}}}}}
 if(variant==='aspect-lock'){d.schemaVersion=38;t.constrainProportions=true;t.targetAspectRatio=[2,1]}
 f.children=[t.id];d.nodes[f.id]=f;d.nodes[t.id]=t;d.pages[0].children=[f.id]
 const ui=new Editor(d),mcp=new Editor(d),api=createEditorDesignAutomation(mcp)
 try{
  ui.select([f.id]);mcp.select([f.id]);const before=encodeDocumentBinary(ui.authoredDocument),original=structuredClone(ui.authoredDocument.nodes[t.id])
  ui.autoLayout('none')
  const r=api.execute({method:'layout.remove',params:{ids:[f.id]},documentId:d.id,session:mcp.sessionGeneration,expectedRevision:mcp.state.version})
  expect(r.ok,JSON.stringify(r)).toBe(true)
  const actual=ui.authoredDocument.nodes[t.id],after=encodeDocumentBinary(ui.authoredDocument)
  expect(encodeDocumentBinary(mcp.authoredDocument)).toEqual(after)
  expect([actual.transform,actual.width,actual.height]).toEqual([original.transform,original.width,original.height])
  const localStack=variant==='sketch-local'||variant==='sketch-metadata'
  const swapped=!localStack&&Math.abs(linear[2])>Math.abs(linear[0])+1e-9
  const fillMain=variant==='fill-main',centered=variant==='center'||fillMain
  const assignedWidth=variant==='aspect-lock'?true:fillMain?(mode==='horizontal'||swapped):!centered&&(mode==='grid'||mode==='vertical'&&!swapped||mode==='horizontal'&&swapped)
  const assignedHeight=variant==='aspect-lock'?true:fillMain?(mode==='vertical'||swapped):!centered&&(mode==='grid'||mode==='horizontal'&&!swapped||mode==='vertical'&&swapped)
  expect(actual.sizing).toMatchObject({width:assignedWidth?'fixed':'hug',height:assignedHeight?'fixed':'hug'})
  const cold=new Editor(validateDocument(decodeDocumentBinary(after)))
  try{
   expect([cold.authoredDocument.nodes[t.id].transform,cold.authoredDocument.nodes[t.id].width,cold.authoredDocument.nodes[t.id].height]).toEqual([actual.transform,actual.width,actual.height])
   expect(cold.authoredDocument.nodes[t.id].sizing).toMatchObject(actual.sizing!)
  }finally{cold.dispose()}
  ui.undo();mcp.undo();expect(encodeDocumentBinary(ui.authoredDocument)).toEqual(before);expect(encodeDocumentBinary(mcp.authoredDocument)).toEqual(before)
  ui.redo();mcp.redo();expect(encodeDocumentBinary(ui.authoredDocument)).toEqual(after);expect(encodeDocumentBinary(mcp.authoredDocument)).toEqual(after)
 }finally{api.dispose();ui.dispose();mcp.dispose()}
})
