import {expect,it} from 'vitest'
import {insertInstance,stampKeys} from './components'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {emptySystem} from './design-system'
import {type Interaction} from './prototype'
import {export_sketch_json,import_sketch_json} from './generated/design-kernel/design_kernel'
import {parseDocumentJson} from './document-compact-json'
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
it.each(['root','child'] as const)('#6668 %s instance-only variable action roundtrip',scope=>{
 const {doc,owner,key}=fixture(scope,false)
 doc.designSystem=emptySystem()
 doc.designSystem.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'}
 doc.designSystem.activeModes.theme='Light'
 doc.designSystem.variables.count={name:'Count',kind:'number',collection:'theme',values:{Light:0,Dark:100}}
 doc.designSystem.variables.unused={name:'Unused',kind:'number',collection:'theme',values:{Light:7,Dark:8}}
 const events:Interaction[]=[{trigger:'click',actions:[{kind:'set-variable',target:'count',value:1},{kind:'set-variable',targetVariableSetId:'theme',targetVariableModeId:'Dark'}]}]
 doc.nodes[owner].instance!.overrides[key]={prototypeInteractions:events}
 const ed=new Editor(doc)
 try{
  expect(ed.authoredDocument.nodes[owner].instance!.overrides[key].prototypeInteractions).toEqual(events)
  const bytes=export_sketch_json(JSON.stringify(ed.authoredDocument))
  expect(bytes.byteLength).toBeGreaterThan(100)
  const reopened=parseDocumentJson(import_sketch_json(bytes)).document as NonNullable<ConstructorParameters<typeof Editor>[0]>
  validateDocument(reopened)
  const instance=Object.values(reopened.nodes).find(n=>n.instance&&Object.values(n.instance.overrides).some(o=>Array.isArray(o.prototypeInteractions)&&o.prototypeInteractions.length))!
  expect(instance).toBeDefined()
  expect(Object.values(instance.instance!.overrides).find(o=>Array.isArray(o.prototypeInteractions)&&o.prototypeInteractions.length)?.prototypeInteractions).toEqual(events)
  expect(reopened.designSystem?.variables.count).toEqual(doc.designSystem.variables.count)
  expect(reopened.designSystem?.collections.theme).toEqual(doc.designSystem.collections.theme)
  expect(reopened.designSystem?.variables.unused).toBeUndefined()
  const cold=new Editor(reopened);cold.dispose()
 }finally{ed.dispose()}
})

it.each([false,true])('#6668 nested actions, condition, aliases and mode-only collections with root table=%s',rootTable=>{
 const {doc,owner,key}=fixture('child',rootTable)
 doc.designSystem=emptySystem()
 const ds=doc.designSystem
 ds.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'}
 ds.collections.density={name:'Density',modes:['Normal','Compact'],defaultMode:'Normal'}
 ds.collections.unrelated={name:'Unrelated',modes:['Default'],defaultMode:'Default'}
 ds.activeModes={theme:'Light',density:'Normal',unrelated:'Default'}
 ds.variables.base={name:'Base',kind:'number',collection:'theme',values:{Light:1,Dark:2}}
 ds.variables.alias={name:'Alias',kind:'number',collection:'theme',values:{Light:{alias:'base'},Dark:{alias:'base'}}}
 ds.variables.result={name:'Result',kind:'number',collection:'theme',values:{Light:0,Dark:100}}
 ds.variables.unused={name:'Unused',kind:'number',collection:'unrelated',values:{Default:7}}
 const events:Interaction[]=[{trigger:'while-hovering',condition:{variable:'alias',equals:1},actions:[{kind:'if',expression:{kind:'binary',op:'eq',left:{kind:'variable',id:'alias'},right:{kind:'literal',value:1}},thenActions:[{kind:'set-variable',target:'result',expression:{kind:'variable',id:'base'}}],elseActions:[]}],endActions:[{kind:'set-variable',targetVariableSetId:'density',targetVariableModeId:'Compact'}]}]
 doc.nodes[owner].instance!.overrides[key]={prototypeInteractions:events}
 const ed=new Editor(doc)
 try{
  const reopened=parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(ed.authoredDocument)))).document as NonNullable<ConstructorParameters<typeof Editor>[0]>
  validateDocument(reopened)
  const inst=Object.values(reopened.nodes).find(n=>n.instance&&Object.values(n.instance.overrides).some(o=>Array.isArray(o.prototypeInteractions)&&o.prototypeInteractions.length))!
  expect(Object.values(inst.instance!.overrides).find(o=>Array.isArray(o.prototypeInteractions)&&o.prototypeInteractions.length)?.prototypeInteractions).toEqual(events)
  expect(reopened.designSystem?.variables).toMatchObject({base:ds.variables.base,alias:ds.variables.alias,result:ds.variables.result})
  expect(reopened.designSystem?.collections.density).toEqual(ds.collections.density)
  expect(reopened.designSystem?.collections.unrelated).toBeUndefined()
  expect(reopened.designSystem?.variables.unused).toBeUndefined()
  const cold=new Editor(reopened);cold.dispose()
 }finally{ed.dispose()}
})
