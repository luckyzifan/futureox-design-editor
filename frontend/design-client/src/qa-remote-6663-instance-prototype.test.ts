import {expect,it} from 'vitest'
import {insertInstance,stampKeys} from './components'
import {Editor} from './engine'
import {blank,node,type DesignDocument} from './model'
import {decodeDocumentBinary,encodeDocumentBinary} from './kernel/binfmt'
import {effectivePrototypeInteractions,type Interaction} from './prototype'
import {export_fig_json,export_fig_relaxed_report_json} from './generated/design-kernel/design_kernel'
function fixture(scope:'root'|'child',rootTable:boolean){
 const doc=blank('Instance prototype refs')
 doc.schemaVersion=39
 const master=node('frame',0,0,90,58),child=node('rectangle',3,3,35,31),target=node('frame',420,0,110,80),kept=node('frame',580,0,100,80)
 master.component={variants:{},properties:{}}
 master.children=[child.id]
 for(const n of [master,child,target,kept])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id,kept.id]
 stampKeys(doc,master.id)
 const owner=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 const sibling=insertInstance(doc,master.id,doc.pages[0].id,{x:260,y:0})
 const key=scope==='root'?'$root':child.id
 if(rootTable)doc.prototype={interactions:{}}
 return {doc,master,child,target,kept,owner,sibling,key}
}
it.each((['root','child'] as const).flatMap(scope=>[false,true].map(rootTable=>({scope,rootTable}))))('#6663 $scope delete target root table=$rootTable',({scope,rootTable})=>{
 const {doc,owner,sibling,key,target,kept,child}=fixture(scope,rootTable)
 const events:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:target.id},{kind:'navigate',target:kept.id}]}]
 const siblingEvents:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:kept.id}]}]
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:events}
 doc.nodes[sibling].instance!.overrides[key]={prototypeInteractions:siblingEvents}
 const ed=new Editor(doc)
 try {
  const layer=scope==='root'?owner:Object.values(ed.authoredDocument.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.key===child.id)!.id
  expect(effectivePrototypeInteractions(ed.authoredDocument,layer)).toEqual(events)
  const before=encodeDocumentBinary(ed.authoredDocument)
  ed.select([target.id]);ed.remove()
  const after=ed.authoredDocument
  expect(after.nodes[target.id]).toBeUndefined()
  expect(after.nodes[owner].instance!.overrides[key].prototypeInteractions).toEqual(siblingEvents)
  expect(after.nodes[owner].instance!.overrides[key].opacity).toBe(.8)
  expect(after.nodes[sibling].instance!.overrides[key].prototypeInteractions).toEqual(siblingEvents)
  expect(()=>export_fig_json(JSON.stringify(after))).not.toThrow()
  expect(()=>export_fig_relaxed_report_json(JSON.stringify(after))).not.toThrow()
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

it.each(['root','child'] as const)('#6663 %s removes all actions but retains explicit override and sibling property',scope=>{
 const {doc,owner,sibling,key,target,kept}=fixture(scope,false)
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:[{trigger:'click',actions:[{kind:'navigate',target:target.id}]}]}
 const siblingEvents:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:kept.id}]}]
 doc.nodes[sibling].instance!.overrides[key]={prototypeInteractions:siblingEvents}
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument)
  const siblingBefore=ed.authoredDocument.nodes[sibling].instance!.overrides[key]
  ed.select([target.id]);ed.remove()
  expect(ed.authoredDocument.nodes[owner].instance!.overrides[key]).toEqual({opacity:.8,prototypeInteractions:[]})
  expect(ed.authoredDocument.nodes[sibling].instance!.overrides[key]).toEqual(siblingBefore)
  expect(()=>export_fig_json(JSON.stringify(ed.authoredDocument))).not.toThrow()
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})
it.each(['root','child'] as const)('#6663 %s prunes nested branches and end actions independently',scope=>{
 const {doc,owner,key,target,kept}=fixture(scope,false)
 const events:Interaction[]=[{trigger:'while-hovering',actions:[{
  kind:'if',expression:{kind:'literal',value:true},
  thenActions:[{kind:'navigate',target:target.id},{kind:'navigate',target:kept.id}],
  elseActions:[{kind:'overlay',target:target.id}]}],
  endActions:[{kind:'navigate',target:target.id},{kind:'back'}]}]
 doc.nodes[owner].instance!.overrides[key]={prototypeInteractions:events}
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument)
  expect(()=>export_fig_json(JSON.stringify(ed.authoredDocument))).toThrow(/cannot preserve this prototype end action/)
  expect(export_fig_relaxed_report_json(JSON.stringify(ed.authoredDocument))[3]).toContain('discarded-prototype-end-action')
  ed.select([target.id]);ed.remove()
  const actual=ed.authoredDocument.nodes[owner].instance!.overrides[key].prototypeInteractions
  expect(actual).toEqual([{trigger:'while-hovering',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[{kind:'navigate',target:kept.id}],elseActions:[]}],endActions:[{kind:'back'}]}])
  expect(()=>export_fig_json(JSON.stringify(ed.authoredDocument))).toThrow(/cannot preserve this prototype end action/)
  expect(export_fig_relaxed_report_json(JSON.stringify(ed.authoredDocument))[3]).toContain('discarded-prototype-end-action')
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument)
  try{expect(cold.authoredDocument.nodes[owner].instance!.overrides[key].prototypeInteractions).toEqual(actual)}finally{cold.dispose()}
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})
