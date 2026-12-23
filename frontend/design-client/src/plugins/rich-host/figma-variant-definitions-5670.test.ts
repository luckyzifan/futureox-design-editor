import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {stampKeys} from '../../components'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
test('component set variant definitions include actual axes and available options',async()=>{
 const d=blank('Variant definitions'),set=node('frame',0,0,240,120)
 const variants=[['Small','Default'],['Small','Expanded'],['Large','Expanded']].map(([Size,State],i)=>{
  const n=node('frame',i*75,0,60,40)
  n.component={variants:{Size,State},properties:{}}
  return n
 })
 set.componentSet=true;set.children=variants.map(n=>n.id)
 d.nodes=Object.fromEntries([set,...variants].map(n=>[n.id,n]));d.pages[0].children=[set.id];d.schemaVersion=10
 for(const n of variants)stampKeys(d,n.id)
 const e=new Editor(validateDocument(d)),before=encodeDocumentBinary(e.authoredDocument),messages:unknown[]=[]
 const manifest=parsePluginManifest({name:'Variant definitions probe',id:'qa.variant.definitions',api:'1.0.0',main:'code.js',editorType:['figma']})
 const main=`const n=figma.getNodeById(${JSON.stringify(set.id)});figma.ui.postMessage({definitions:n.componentPropertyDefinitions,group:n.variantGroupProperties??null,defaultId:n.defaultVariant.id});figma.closePlugin()`
 try{const h=await openPlugin(e,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)});try{
 const result=messages[0] as {definitions:unknown,group:unknown,defaultId:string}
 console.log('VARIANT_DEFINITIONS',JSON.stringify({result,expected:variants[0].id}))
 expect(result.defaultId).toBe(variants[0].id)
 expect(result.definitions).toMatchObject({Size:{type:'VARIANT',defaultValue:'Small',variantOptions:['Small','Large']},State:{type:'VARIANT',defaultValue:'Default',variantOptions:['Default','Expanded']}})
 expect(result.group).toEqual({Size:{values:['Small','Large']},State:{values:['Default','Expanded']}})
 expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{h.close()}}finally{e.dispose()}
})

test('component set variant definitions respect geometric default, ordinary properties and node limits',async()=>{
 const d=blank('Default geometry'),set=node('frame',0,0,240,120),a=node('frame',100,0,40,20),b=node('frame',0,10,40,20),free=node('frame',0,160,40,20),frame=node('frame',100,160,40,20)
 // Rotated b extends above a even though b's translation is lower.
 b.transform=[0,-1,1,0,0,10]
 set.componentSet=true;set.children=[a.id,b.id];set.componentSetProperties={label:{name:'Label',kind:'text',targetKey:'',unbound:true,defaultValue:'Hello'}}
 a.component={variants:{State:'Default'},properties:{}};b.component={variants:{State:'Expanded'},properties:{}}
 free.component={variants:{},properties:{title:{name:'Title',kind:'text',targetKey:'',unbound:true,defaultValue:'Free'}}}
 d.nodes=Object.fromEntries([set,a,b,free,frame].map(n=>[n.id,n]));d.pages[0].children=[set.id,free.id,frame.id];d.schemaVersion=10
 for(const n of [a,b,free])stampKeys(d,n.id)
 const e=new Editor(validateDocument(d)),manifest=parsePluginManifest({name:'Variant definitions probe',id:'qa.variant.geometry',api:'1.0.0',main:'code.js',editorType:['figma']})
 async function run(editor:Editor,script:string,limit?:number){
  const messages:unknown[]=[];const h=await openPlugin(editor,{manifest,main:script,ui:null},{onPostMessage:m=>messages.push(m),...(limit?{limits:{findNodes:limit}}:{})})
  try{return messages[0]}finally{h.close()}
 }
 const query=`const n=figma.getNodeById(${JSON.stringify(set.id)}),f=figma.getNodeById(${JSON.stringify(free.id)}),r=figma.getNodeById(${JSON.stringify(frame.id)});figma.ui.postMessage({definitions:n.componentPropertyDefinitions,group:n.variantGroupProperties,defaultId:n.defaultVariant.id,member:'variantGroupProperties' in n,freeMembership:'variantGroupProperties' in f,freeGroup:f.variantGroupProperties??null,freeDefs:f.componentPropertyDefinitions,frameMembership:'variantGroupProperties' in r,frameGroup:r.variantGroupProperties??null});figma.closePlugin()`
 try{
  const before=encodeDocumentBinary(e.authoredDocument)
  const initial=await run(e,query)
  expect(initial).toMatchObject({defaultId:b.id,definitions:{State:{type:'VARIANT',defaultValue:'Expanded',variantOptions:['Default','Expanded']},'Label#label':{type:'TEXT',defaultValue:'Hello'}},group:{State:{values:['Default','Expanded']}},member:true,freeMembership:false,freeGroup:null,freeDefs:{'Title#title':{type:'TEXT',defaultValue:'Free'}},frameMembership:false,frameGroup:null})
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  const limited=await run(e,`const n=figma.getNodeById(${JSON.stringify(set.id)});let error=null;try{void n.componentPropertyDefinitions}catch(e){error=String(e)};figma.ui.postMessage(error);figma.closePlugin()`,1)
  expect(limited).toContain('plugin_limit')
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  await run(e,`figma.getNodeById(${JSON.stringify(a.id)}).y=-100;figma.closePlugin()`)
  const changed=await run(e,query)
  expect(changed).toMatchObject({defaultId:a.id,definitions:{State:{defaultValue:'Default'}}})
  const cold=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  try{expect(await run(cold,query)).toEqual(changed)}finally{cold.dispose()}
  e.undo();expect(await run(e,query)).toEqual(initial)
  e.redo();expect(await run(e,query)).toEqual(changed)
 }finally{e.dispose()}
})
