import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
for(const kind of ['TEXT','BOOLEAN'])test('ordinary component variable alias '+kind,async()=>{
 const e=new Editor(blank('Component variable alias')),messages:unknown[]=[]
 const manifest=parsePluginManifest({name:'Component variable alias',id:'qa.component.alias',api:'1.0.0',main:'code.js',editorType:['figma']})
 const initial=kind==='TEXT'?'Buy':true,changed=kind==='TEXT'?'购买':false
 const main=`
 ;(async()=>{const c=figma.createComponent(),prop=c.addComponentProperty('Choice',${JSON.stringify(kind)},${JSON.stringify(initial)}),inst=c.createInstance(),collection=figma.variables.createVariableCollection('Modes'),b=collection.addMode('B'),v=figma.variables.createVariable('Value',collection,${JSON.stringify(kind==='TEXT'?'STRING':'BOOLEAN')});
 v.setValueForMode(collection.defaultModeId,${JSON.stringify(initial)});v.setValueForMode(b,${JSON.stringify(changed)});
 let error=null;try{inst.setProperties({[prop]:figma.variables.createVariableAlias(v)})}catch(e){error=String(e)}
 const first=inst.componentProperties[prop];await inst.setExplicitVariableModeForCollection(collection,b);const second=inst.componentProperties[prop];
 figma.ui.postMessage({error,first,second,prop,instanceId:inst.id,variableId:v.id});figma.closePlugin()})()`
 try{const h=await openPlugin(e,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)});try{
 const r=messages[0] as {error:string|null,first:unknown,second:unknown,instanceId:string,variableId:string,prop:string}
 console.log('COMPONENT_VARIABLE_ALIAS',JSON.stringify({kind,result:r,actual:e.authoredDocument.nodes[r.instanceId]?.instance,bytes:encodeDocumentBinary(e.authoredDocument).length}))
 expect(r.error).toBeNull();expect(r.first).toMatchObject({type:kind,value:initial,boundVariables:{value:{type:'VARIABLE_ALIAS',id:r.variableId}}});expect(r.second).toMatchObject({type:kind,value:changed,boundVariables:{value:{type:'VARIABLE_ALIAS',id:r.variableId}}})
 }finally{h.close()}}finally{e.dispose()}
})

import {node,validateDocument} from '../../model'
import {emptySystem} from '../../design-system'
import {insertInstance,stampKeys} from '../../components'
import {decodeDocumentBinary} from '../../kernel/binfmt'
test('ordinary component variable alias actual children, cold reload, rebind and literal removal',async()=>{
 const d=blank('Component alias render'),master=node('frame',0,0,120,60),label=node('text',0,0,80,30),icon=node('rectangle',80,0,20,20),parent=node('frame',160,0,120,60)
 label.text='Original';label.componentKey='label';icon.componentKey='icon';master.children=[label.id,icon.id]
 master.component={variants:{},properties:{title:{name:'Title',kind:'text',targetKey:'label',defaultValue:'Original'},show:{name:'Show',kind:'boolean',targetKey:'icon',defaultValue:true}}}
 d.nodes=Object.fromEntries([master,label,icon,parent].map(n=>[n.id,n]));d.pages[0].children=[master.id,parent.id];d.schemaVersion=6;stampKeys(d,master.id)
 const id=insertInstance(d,master.id,d.pages[0].id,{x:160,y:0},parent.id),system=d.designSystem=emptySystem()
 system.collections.c={name:'Modes',modes:['A','B'],defaultMode:'A'};system.activeModes.c='A'
 system.variables.txt={name:'Text',collection:'c',kind:'string',values:{A:'Buy',B:'购买'}}
 system.variables.txt2={name:'Text2',collection:'c',kind:'string',values:{A:'Pay',B:'付款'}}
 system.variables.flag={name:'Flag',collection:'c',kind:'boolean',values:{A:true,B:false}}
 d.nodes[id].instance!.overrides.label={text:'Old local override'}
 const probe=parsePluginManifest({name:'Component alias render',id:'qa.component.render',api:'1.0.0',main:'code.js',editorType:['figma']})
 async function run(e:Editor,script:string){
  const messages:any[]=[];const h=await openPlugin(e,{manifest:probe,main:`;(async()=>{const inst=figma.getNodeById(${JSON.stringify(id)}),parent=figma.getNodeById(${JSON.stringify(parent.id)}),collection=figma.variables.getVariableCollectionById('c');${script};figma.ui.postMessage(inst.componentProperties);figma.closePlugin()})()`,ui:null},{onPostMessage:m=>messages.push(m)})
  try{return messages[0]}finally{h.close()}
 }
 function check(e:Editor,text:string,visible:boolean){
  const rendered=Object.values(e.state.doc.nodes).filter(n=>n.instanceOrigin?.owner===id)
  expect(rendered.find(n=>n.instanceOrigin?.source===label.id)?.text).toBe(text)
  expect(rendered.find(n=>n.instanceOrigin?.source===icon.id)?.visible).toBe(visible)
 }
 function bindings(e:Editor){const n=e.authoredDocument.nodes[id];return {...n.bindings,...n.instance?.overrides.$root?.bindings as Record<string,string>|undefined}}
 const e=new Editor(validateDocument(d))
 try{
  const first=await run(e,`inst.setProperties({'Title#title':{type:'VARIABLE_ALIAS',id:'txt'},'Show#show':{type:'VARIABLE_ALIAS',id:'flag'}})`)
  expect(first).toMatchObject({'Title#title':{value:'Buy',boundVariables:{value:{id:'txt'}}},'Show#show':{value:true,boundVariables:{value:{id:'flag'}}}})
  expect(bindings(e)).toMatchObject({'componentOverrides.title':'txt','componentOverrides.show':'flag'});check(e,'Buy',true)
  const changed=await run(e,`await parent.setExplicitVariableModeForCollection(collection,'B')`)
  expect(changed).toMatchObject({'Title#title':{value:'购买'},'Show#show':{value:false}});check(e,'购买',false)
  const cold=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  try{
   expect(bindings(cold)).toMatchObject({'componentOverrides.title':'txt','componentOverrides.show':'flag'});check(cold,'购买',false)
   const rebound=await run(cold,`inst.setProperties({'Title#title':{type:'VARIABLE_ALIAS',id:'txt2'}});await inst.setExplicitVariableModeForCollection(collection,'A')`)
   expect(rebound).toMatchObject({'Title#title':{value:'Pay',boundVariables:{value:{id:'txt2'}}},'Show#show':{value:true,boundVariables:{value:{id:'flag'}}}});check(cold,'Pay',true)
   const stable=encodeDocumentBinary(cold.authoredDocument)
   const invalid=await run(cold,`for(const values of [{'Title#title':{type:'VARIABLE_ALIAS',id:'flag'}},{'Show#show':{type:'VARIABLE_ALIAS',id:'missing'}},{'Title#title':'Wrong','Show#show':{type:'VARIABLE_ALIAS',id:'txt'}}]){let refused=false;try{inst.setProperties(values)}catch(e){refused=true}if(!refused)throw Error('invalid alias unexpectedly accepted')}`)
   expect(invalid).toEqual(rebound);expect(encodeDocumentBinary(cold.authoredDocument)).toEqual(stable)
   const literal=await run(cold,`inst.setProperties({'Title#title':'Literal'});await inst.setExplicitVariableModeForCollection(collection,'B')`)
   expect(literal['Title#title']).toEqual({type:'TEXT',value:'Literal'});expect(literal['Show#show']).toMatchObject({value:false,boundVariables:{value:{id:'flag'}}})
   expect(bindings(cold)['componentOverrides.title']).toBeUndefined();expect(bindings(cold)['componentOverrides.show']).toBe('flag');check(cold,'Literal',false)
   cold.undo();check(cold,'Pay',true);expect(bindings(cold)['componentOverrides.title']).toBe('txt2')
   cold.redo();check(cold,'Literal',false)
  }finally{cold.dispose()}
 }finally{e.dispose()}
})
