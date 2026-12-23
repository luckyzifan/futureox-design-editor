import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {stampKeys,insertInstance} from '../../components'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
test('authored component variant properties and instance VARIANT values',async()=>{
 const d=blank('Variant axes'),set=node('frame',0,0,200,100),a=node('frame',0,0,60,40),b=node('frame',75,0,60,40)
 set.name='Card';set.componentSet=true;set.children=[a.id,b.id];a.name='State=Default';a.component={variants:{State:'Default'},properties:{}};b.name='State=Expanded';b.component={variants:{State:'Expanded'},properties:{}}
 d.nodes={[set.id]:set,[a.id]:a,[b.id]:b};d.pages[0].children=[set.id];d.schemaVersion=10;stampKeys(d,a.id);stampKeys(d,b.id);const ia=insertInstance(d,a.id,d.pages[0].id,{x:0,y:160});const ib=insertInstance(d,b.id,d.pages[0].id,{x:100,y:160});
 const e=new Editor(validateDocument(d)),before=encodeDocumentBinary(e.authoredDocument),messages:any[]=[]
 const main=`const ids=${JSON.stringify([a.id,b.id,ia,ib])};figma.ui.postMessage(ids.map(id=>{const n=figma.getNodeById(id);return {type:n.type,variantProperties:n.variantProperties??null,variantMembership:'variantProperties' in n,componentProperties:n.componentProperties??null}}));figma.closePlugin()`
 const manifest=parsePluginManifest({name:'Variant probe',id:'qa.variant.read',api:'1.0.0',main:'code.js',editorType:['figma']})
 try{const h=await openPlugin(e,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)});try{const rows=messages[0];console.log('VARIANT_PROPERTY_PROBE',JSON.stringify({authored:[e.authoredDocument.nodes[a.id].component?.variants,e.authoredDocument.nodes[b.id].component?.variants],rows}));expect(e.authoredDocument.nodes[a.id].component?.variants).toEqual({State:'Default'});expect(e.authoredDocument.nodes[b.id].component?.variants).toEqual({State:'Expanded'});expect(rows.map((r:any)=>r.variantProperties)).toEqual([{State:'Default'},{State:'Expanded'},{State:'Default'},{State:'Expanded'}]);expect(rows.every((r:any)=>r.variantMembership)).toBe(true);expect(rows.slice(2).map((r:any)=>r.componentProperties)).toEqual([{State:{type:'VARIANT',value:'Default'}},{State:{type:'VARIANT',value:'Expanded'}}]);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}finally{h.close()}}finally{e.dispose()}
})

test('authored component variant read remains scoped through swap, undo, and cold reopen',async()=>{
 const d=blank('Variant isolation'),set=node('frame',0,0,200,100),a=node('frame',0,0,60,40),b=node('frame',75,0,60,40),free=node('frame',0,140,60,40),frame=node('frame',0,200,60,40),rect=node('rectangle',0,260,20,20)
 set.componentSet=true;set.children=[a.id,b.id]
 a.component={variants:{State:'Default'},properties:{label:{name:'Label',kind:'text',targetKey:'',unbound:true,defaultValue:'Initial'},enabled:{name:'Enabled',kind:'boolean',targetKey:'',unbound:true,defaultValue:true},icon:{name:'Icon',kind:'instance-swap',targetKey:'',unbound:true,defaultValue:free.id}}}
 b.component={variants:{State:'Expanded'},properties:{}}
 free.component={variants:{},properties:{}}
 d.nodes=Object.fromEntries([set,a,b,free,frame,rect].map(n=>[n.id,n]));d.pages[0].children=[set.id,free.id,frame.id,rect.id];d.schemaVersion=10
 for(const n of [a,b,free])stampKeys(d,n.id)
 const ia=insertInstance(d,a.id,d.pages[0].id,{x:0,y:360}),iff=insertInstance(d,free.id,d.pages[0].id,{x:100,y:360})
 const manifest=parsePluginManifest({name:'Variant probe',id:'qa.variant.isolation',api:'1.0.0',main:'code.js',editorType:['figma']})
 const e=new Editor(validateDocument(d))
 async function run(editor:Editor,script:string){
  const rows:unknown[]=[];const h=await openPlugin(editor,{manifest,main:script,ui:null},{onPostMessage:m=>rows.push(m)})
  try{return rows[0]}finally{h.close()}
 }
 const query=`figma.ui.postMessage(${JSON.stringify([a.id,b.id,ia,free.id,iff,set.id,frame.id,rect.id])}.map(id=>{const n=figma.getNodeById(id);return {type:n.type,variantProperties:n.variantProperties??null,member:'variantProperties' in n,props:n.componentProperties??null}}));figma.closePlugin()`
 try{
  const before=encodeDocumentBinary(e.authoredDocument)
  const rows=await run(e,query) as Array<{variantProperties:unknown,member:boolean,props:unknown}>
  expect(rows.map(r=>r.variantProperties)).toEqual([{State:'Default'},{State:'Expanded'},{State:'Default'},null,null,null,null,null])
  expect(rows.map(r=>r.member)).toEqual([true,true,true,true,true,false,false,false])
  expect(rows[2].props).toMatchObject({State:{type:'VARIANT',value:'Default'},'Label#label':{type:'TEXT',value:'Initial'},'Enabled#enabled':{type:'BOOLEAN',value:true},'Icon#icon':{type:'INSTANCE_SWAP',value:free.id}})
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  await run(e,`figma.getNodeById(${JSON.stringify(ia)}).swapComponent(figma.getNodeById(${JSON.stringify(b.id)}));figma.closePlugin()`)
  const swapped=await run(e,query) as typeof rows
  expect(swapped[2].variantProperties).toEqual({State:'Expanded'})
  expect(swapped[2].props).toMatchObject({State:{type:'VARIANT',value:'Expanded'}})
  const cold=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  try{expect(await run(cold,query)).toEqual(swapped)}finally{cold.dispose()}
  e.undo();expect(await run(e,query)).toEqual(rows)
  e.redo();expect(await run(e,query)).toEqual(swapped)
 }finally{e.dispose()}
})
