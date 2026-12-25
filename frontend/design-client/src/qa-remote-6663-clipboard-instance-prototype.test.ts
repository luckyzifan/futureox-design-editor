import {expect,it} from 'vitest'
import {insertInstance,stampKeys} from './components'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {emptySystem} from './design-system'
import {createClip} from './animation'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
import {serializeNodePacket,parsePortablePacket,planNodePaste} from './clipboard-core'
import {type Interaction} from './prototype'
import {export_fig_json,export_fig_relaxed_report_json} from './generated/design-kernel/design_kernel'
function fixture(scope:'root'|'child'){
 const doc=blank('Instance clipboard');doc.schemaVersion=39
 const master=node('frame',0,0,90,58),child=node('rectangle',3,3,35,31),target=node('frame',420,0,110,80)
 master.component={variants:{},properties:{}};master.children=[child.id]
 for(const n of [master,child,target])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id]
 stampKeys(doc,master.id)
 const owner=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 const key=scope==='root'?'$root':child.id
 const stored:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:target.id},{kind:'back'}]}]
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:stored}
 return {doc,owner,target,key,stored}
}
it.each((['root','child'] as const).flatMap(scope=>[false,true].map(includeTarget=>({scope,includeTarget}))))('#6663 $scope external clipboard target=$includeTarget',({scope,includeTarget})=>{
 const {doc,owner,target,key,stored}=fixture(scope)
 const source=new Editor(doc),dest=new Editor(blank('Destination'))
 try{
  source.select(includeTarget?[owner,target.id]:[owner])
  const packet=source.exportClipboard()!
  expect(packet).toBeTruthy()
  if(!includeTarget)expect(packet).not.toContain(target.id)
  dest.importClipboard(packet);dest.paste(true)
  const after=dest.authoredDocument
  const copied=dest.state.selection.map(id=>after.nodes[id]).find(n=>n.instance)!
  expect(copied).toBeDefined()
  const fields=Object.values(copied.instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!
  expect(fields.opacity).toBe(.8)
  const expected=includeTarget?[{trigger:'click',actions:[{kind:'navigate',target:dest.state.selection.find(id=>!after.nodes[id].instance)},{kind:'back'}]}]:[{trigger:'click',actions:[{kind:'back'}]}]
  expect(fields.prototypeInteractions).toEqual(expected)
  expect(()=>export_fig_json(JSON.stringify(after))).not.toThrow()
  expect(()=>export_fig_relaxed_report_json(JSON.stringify(after))).not.toThrow()
  expect(source.authoredDocument.nodes[owner].instance!.overrides[key].prototypeInteractions).toEqual(stored)
 }finally{source.dispose();dest.dispose()}
})
it.each(['root','child'] as const)('#6663 %s cut outgoing/incoming override refuses incomplete selection',scope=>{
 const {doc,owner,target}=fixture(scope)
 const ed=new Editor(doc)
 try{
  const before=ed.authoredDocument
  ed.select([owner]);expect(()=>ed.exportClipboard(true)).toThrow(/选区外目标/)
  expect(ed.authoredDocument).toBe(before)
  ed.select([target.id]);expect(()=>ed.exportClipboard(true)).toThrow(/选区外的原型交互/)
  expect(ed.authoredDocument).toBe(before)
 }finally{ed.dispose()}
})

it.each(['root','child'] as const)('#6663 %s internal copy retains non-selected live target and refuses deleted target',scope=>{
 const {doc,owner,target,key,stored}=fixture(scope)
 const ed=new Editor(doc)
 try {
  ed.select([owner]);ed.copy()
  ed.paste(true)
  const copy=ed.state.selection[0]
  expect(copy).not.toBe(owner)
  expect(ed.authoredDocument.nodes[copy].instance!.overrides[key].prototypeInteractions).toEqual(stored)
  ed.undo()
  ed.select([owner]);ed.copy()
  // Simulate removal after capture while keeping the source clipboard session.
  ed.select([target.id]);ed.remove()
  const before=ed.authoredDocument
  ed.paste(true)
  expect(ed.authoredDocument).toBe(before)
  expect(ed.state.message).toContain('目标已不存在')
 }finally{ed.dispose()}
})
it.each(['root','child'] as const)('#6663 %s portable variable and clip dependencies survive actual paste',scope=>{
 const {doc,owner,target,key}=fixture(scope)
 const system=doc.designSystem=emptySystem()
 system.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'}
 system.activeModes.theme='Light'
 system.variables.count={name:'Count',kind:'number',collection:'theme',values:{Light:1,Dark:2}}
 system.variables.unused={name:'Unused',kind:'number',collection:'theme',values:{Light:7,Dark:8}}
 const clip=createClip(doc,doc.pages[0].id,[target.id]);doc.animations=[clip]
 const stored:Interaction[]=[{trigger:'while-hovering',condition:{variable:'count',equals:1},actions:[{kind:'navigate',target:target.id},{kind:'set-variable',target:'count',expression:{kind:'variable',id:'count'}},{kind:'set-variable',targetVariableSetId:'theme',targetVariableModeId:'Dark'},{kind:'play-animation',clipId:clip.id}],endActions:[{kind:'stop-animation',clipId:clip.id}]}]
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:stored}
 const source=new Editor(doc)
 const dst=blank('Destination');dst.schemaVersion=39;dst.animations=[]
 dst.designSystem=emptySystem()
 dst.designSystem.collections.theme={name:'Existing',modes:['Light','Dark'],defaultMode:'Light'}
 dst.designSystem.activeModes.theme='Light'
 dst.designSystem.variables.count={name:'Existing count',kind:'number',collection:'theme',values:{Light:10,Dark:20}}
 const dest=new Editor(dst)
 try{
  const before=encodeDocumentBinary(dest.authoredDocument)
  source.select([owner,target.id])
  const packet=source.exportClipboard()!
  const wire=JSON.parse(packet).document
  expect(wire.designSystem.variables.count.values.Dark).toBe(2)
  expect(wire.designSystem.variables.unused).toBeUndefined()
  const strict=serializeNodePacket(source.authoredDocument,[owner,target.id])
  const strictParsed=parsePortablePacket(strict)
  expect(strictParsed.document.designSystem!.variables.count.values.Dark).toBe(2)
  const planned=planNodePaste(dest.authoredDocument,strict,{pageId:dest.state.page,mode:'inPlace'})
  expect(planned.createdRoots).toHaveLength(2)
  expect(()=>validateDocument(planned.candidate)).not.toThrow()
  dest.importClipboard(packet);dest.paste(true)
  const after=dest.authoredDocument
  const copied=dest.state.selection.map(id=>after.nodes[id]).find(n=>n.instance)!
  const copiedTarget=dest.state.selection.find(id=>!after.nodes[id].instance)!
  const fields=Object.values(copied.instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!
  const events=fields.prototypeInteractions as Interaction[]
  const actions=events[0].actions,variableId=actions[1].target!,collectionId=actions[2].targetVariableSetId!,clipId=actions[3].clipId!
  expect(actions[0].target).toBe(copiedTarget)
  expect(variableId).not.toBe('count');expect(collectionId).not.toBe('theme');expect(clipId).not.toBe(clip.id)
  expect(events[0].condition?.variable).toBe(variableId)
  expect(actions[1].expression).toEqual({kind:'variable',id:variableId})
  expect(after.designSystem!.variables[variableId].values.Dark).toBe(2)
  expect(after.designSystem!.variables[variableId].collection).toBe(collectionId)
  expect(after.designSystem!.variables.count.values.Dark).toBe(20)
  expect(after.animations!.find(c=>c.id===clipId)?.tracks[0].nodeId).toBe(copiedTarget)
  expect(events[0].endActions?.[0].clipId).toBe(clipId)
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as ConstructorParameters<typeof Editor>[0])
  try{expect(Object.values(cold.authoredDocument.nodes[copied.id].instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!.prototypeInteractions).toEqual(events)}finally{cold.dispose()}
  dest.undo();expect(encodeDocumentBinary(dest.authoredDocument)).toEqual(before)
 }finally{source.dispose();dest.dispose()}
})
it.each(['root','child'] as const)('#6663 %s explicit empty override keeps sibling property on external copy',scope=>{
 const {doc,owner,key}=fixture(scope)
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:[]}
 const ed=new Editor(doc),dest=new Editor(blank())
 try {
  ed.select([owner]);dest.importClipboard(ed.exportClipboard()!);dest.paste(true)
  const copied=dest.authoredDocument.nodes[dest.state.selection[0]]
  const fields=Object.values(copied.instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!
  expect(fields).toEqual({opacity:.8,prototypeInteractions:[]})
 }finally{ed.dispose();dest.dispose()}
})

it.each(['root','child'] as const)('#6663 %s pruned external link does not export its transition variable',scope=>{
 const {doc,owner,target,key}=fixture(scope)
 const sys=doc.designSystem=emptySystem()
 sys.collections.motion={name:'Motion',modes:['Default'],defaultMode:'Default'}
 sys.activeModes.motion='Default'
 sys.variables.timing={name:'Timing',kind:'timing',collection:'motion',values:{Default:150}}
 doc.nodes[owner].instance!.overrides[key]={opacity:.8,prototypeInteractions:[{trigger:'click',actions:[{kind:'navigate',target:target.id,transitionDurationVar:'timing'}]}]}
 const ed=new Editor(doc),dest=new Editor(blank())
 try{
  ed.select([owner])
  const packet=ed.exportClipboard()!
  expect(packet).not.toContain(target.id)
  expect(JSON.parse(packet).document.designSystem?.variables?.timing).toBeUndefined()
  const checked=parsePortablePacket(packet)
  expect(checked.document.designSystem?.variables?.timing).toBeUndefined()
  dest.importClipboard(packet);dest.paste(true)
  const fields=Object.values(dest.authoredDocument.nodes[dest.state.selection[0]].instance!.overrides).find(f=>Array.isArray(f.prototypeInteractions))!
  expect(fields).toEqual({opacity:.8,prototypeInteractions:[]})
 }finally{ed.dispose();dest.dispose()}
})
