import {expect,it} from 'vitest'
import {insertInstance,stampKeys} from './components'
import {Editor} from './engine'
import {blank,node} from './model'
import {createClip} from './animation'
import {decodeDocumentBinary,encodeDocumentBinary} from './kernel/binfmt'
import {type Interaction} from './prototype'
import {export_fig_json,export_fig_relaxed_report_json} from './generated/design-kernel/design_kernel'
const cases=(['root','child'] as const).flatMap(scope=>[false,true].map(omit=>({scope,omit})))
it.each(cases)('#6663 $scope duplicate omit=$omit remaps owned instance reactions',({scope,omit})=>{
 const doc=blank('Instance override duplication');doc.schemaVersion=39
 const master=node('frame',0,0,90,58),child=node('rectangle',3,3,35,31),first=node('frame',120,0,240,180),target=node('frame',420,0,110,80),kept=node('frame',580,0,100,80)
 master.component={variants:{},properties:{}}; master.children=[child.id]
 for(const n of [master,child,first,target,kept])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,first.id,target.id,kept.id]
 stampKeys(doc,master.id)
 const owner=insertInstance(doc,master.id,doc.pages[0].id,{x:10,y:10},first.id)
 const key=scope==='root'?'$root':child.id
 const stored:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:target.id},{kind:'navigate',target:kept.id}]}]
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:stored}
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument)
  ed.select([first.id,target.id]);ed.duplicate(false,omit)
  const [firstCopy,targetCopy]=ed.state.selection
  expect(firstCopy).not.toBe(first.id);expect(targetCopy).not.toBe(target.id)
  const copy=ed.authoredDocument.nodes[firstCopy].children.map(id=>ed.authoredDocument.nodes[id]).find(n=>n.instance)!
  expect(copy).toBeDefined()
  expect(copy.instance!.overrides[key].opacity).toBe(.8)
  expect(copy.instance!.overrides[key].prototypeInteractions).toEqual(omit?[]:[{trigger:'click',actions:[{kind:'navigate',target:targetCopy},{kind:'navigate',target:kept.id}]}])
  expect(ed.authoredDocument.nodes[owner].instance!.overrides[key].prototypeInteractions).toEqual(stored)
  expect(()=>export_fig_json(JSON.stringify(ed.authoredDocument))).not.toThrow()
  expect(()=>export_fig_relaxed_report_json(JSON.stringify(ed.authoredDocument))).not.toThrow()
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

it.each(['figma','sketch'] as const)('#6663 %s page duplicate remaps nested navigation and animation clip',layout=>{
 const doc=blank('Page copy override');doc.schemaVersion=39
 const master=node('frame',0,0,90,58),child=node('rectangle',3,3,35,31),target=node('frame',420,0,110,80)
 master.component={variants:{},properties:{}};master.children=[child.id]
 for(const n of [master,child,target])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id]
 stampKeys(doc,master.id)
 const page=doc.pages[0].id,owner=insertInstance(doc,master.id,page,{x:140,y:0})
 const clip=createClip(doc,page,[target.id]);doc.animations=[clip]
 const stored:Interaction[]=[{trigger:'while-hovering',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[{kind:'navigate',target:target.id},{kind:'play-animation',clipId:clip.id}],elseActions:[]}],endActions:[{kind:'stop-animation',clipId:clip.id}]}]
 doc.nodes[owner].instance!.overrides[child.id]={prototypeInteractions:stored}
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument)
  expect(ed.duplicatePage(page,layout)).toBe(true)
  const after=ed.authoredDocument,copyPage=after.pages.find(p=>p.id!==page)!
  const copyClip=after.animations!.find(c=>c.pageId===copyPage.id)!
  expect(copyClip.id).not.toBe(clip.id)
  const copy=copyPage.children.map(id=>after.nodes[id]).find(n=>n.instance)!
  const targetCopy=copyPage.children.map(id=>after.nodes[id]).find(n=>!n.component&&!n.instance)!
  const copiedEvents=Object.values(copy.instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!.prototypeInteractions
  expect(copiedEvents).toEqual([{trigger:'while-hovering',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[{kind:'navigate',target:targetCopy.id},{kind:'play-animation',clipId:copyClip.id}],elseActions:[]}],endActions:[{kind:'stop-animation',clipId:copyClip.id}]}])
  expect(after.nodes[owner].instance!.overrides[child.id].prototypeInteractions).toEqual(stored)
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as ConstructorParameters<typeof Editor>[0])
  try{expect(Object.values(cold.authoredDocument.nodes[copy.id].instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!.prototypeInteractions).toEqual(copiedEvents)}finally{cold.dispose()}
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})
