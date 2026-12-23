import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {stampKeys,insertInstance} from '../../components'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'
test('authored variant set instance.setProperties State switches actual main',async()=>{
 const d=blank('Variant write'),set=node('frame',0,0,240,120),a=node('frame',0,0,60,40),b=node('frame',75,0,60,40),c=node('frame',150,0,60,40)
 set.componentSet=true;set.children=[a.id,b.id,c.id];a.component={variants:{Size:'Small',State:'Default'},properties:{}};b.component={variants:{Size:'Small',State:'Expanded'},properties:{}};c.component={variants:{Size:'Large',State:'Expanded'},properties:{}}
 d.nodes={[set.id]:set,[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[set.id];d.schemaVersion=10
 for(const n of [a,b,c])stampKeys(d,n.id)
 const ia=insertInstance(d,a.id,d.pages[0].id,{x:0,y:180}),e=new Editor(validateDocument(d)),before=encodeDocumentBinary(e.authoredDocument),messages:unknown[]=[]
 const manifest=parsePluginManifest({name:'Variant write probe',id:'qa.variant.write',api:'1.0.0',main:'code.js',editorType:['figma']})
 const main=`const n=figma.getNodeById(${JSON.stringify(ia)});let error=null;try{n.setProperties({State:'Expanded'})}catch(e){error=String(e)};figma.ui.postMessage({error,master:n.mainComponent.id});figma.closePlugin()`
 try{const h=await openPlugin(e,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)});try{
 const result=messages[0] as {error:string|null,master:string}
 const actual=e.authoredDocument.nodes[ia].instance?.componentId,unchanged=encodeDocumentBinary(e.authoredDocument).every((v,i)=>v===before[i])
 console.log('VARIANT_WRITE',JSON.stringify({result,actual,expected:b.id,unchanged,actualAxes:e.authoredDocument.nodes[actual!].component?.variants}))
 expect(result.error).toBeNull();expect(result.master).toBe(b.id);expect(actual).toBe(b.id);expect(e.authoredDocument.nodes[actual!].component?.variants).toEqual({Size:'Small',State:'Expanded'})
 }finally{h.close()}}finally{e.dispose()}
})

test('authored variant set resolves multiple axes atomically and retains ordinary overrides',async()=>{
 const d=blank('Atomic variant writes'),set=node('frame',0,0,240,120)
 const variants=[['Small','Default'],['Small','Expanded'],['Large','Expanded']].map(([Size,State],i)=>{
  const n=node('frame',i*75,0,60,40)
  n.component={variants:{Size,State},properties:{label:{name:'Label',kind:'text',targetKey:'',unbound:true,defaultValue:'Initial'},stateText:{name:'State',kind:'text',targetKey:'',unbound:true,defaultValue:'Ordinary'}}}
  return n
 })
 set.componentSet=true;set.children=variants.map(n=>n.id)
 d.nodes=Object.fromEntries([set,...variants].map(n=>[n.id,n]));d.pages[0].children=[set.id];d.schemaVersion=10
 for(const n of variants)stampKeys(d,n.id)
 const id=insertInstance(d,variants[0].id,d.pages[0].id,{x:0,y:180}),e=new Editor(validateDocument(d))
 const manifest=parsePluginManifest({name:'Variant write probe',id:'qa.variant.atomic',api:'1.0.0',main:'code.js',editorType:['figma']})
 const master=(editor:Editor)=>editor.authoredDocument.nodes[id].instance?.componentId
 async function write(editor:Editor,props:Record<string,unknown>){
  const messages:unknown[]=[]
  const main=`const n=figma.getNodeById(${JSON.stringify(id)});let error=null;try{n.setProperties(${JSON.stringify(props)})}catch(e){error=String(e)};figma.ui.postMessage({error,master:n.mainComponent.id,props:n.componentProperties});figma.closePlugin()`
  const h=await openPlugin(editor,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)})
  try{return messages[0] as {error:string|null,master:string,props:unknown}}finally{h.close()}
 }
 try{
  const before=encodeDocumentBinary(e.authoredDocument)
  for(const props of [{Size:'Large'},{State:'Missing'},{State:true},{State:'Expanded',Unknown:'x'}]){
   expect((await write(e,props)).error).not.toBeNull()
   expect(master(e)).toBe(variants[0].id);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }
  const result=await write(e,{Size:'Large',State:'Expanded','Label#label':'Edited','State#stateText':'Ordinary edited'})
  expect(result.error).toBeNull();expect(master(e)).toBe(variants[2].id)
  expect(result.props).toMatchObject({'Label#label':{type:'TEXT',value:'Edited'},'State#stateText':{type:'TEXT',value:'Ordinary edited'}})
  const after=encodeDocumentBinary(e.authoredDocument)
  const cold=new Editor(validateDocument(decodeDocumentBinary(after)))
  try{expect(master(cold)).toBe(variants[2].id);expect((await write(cold,{State:'Expanded'})).error).toBeNull();expect(encodeDocumentBinary(cold.authoredDocument)).toEqual(after)}finally{cold.dispose()}
  e.undo();expect(master(e)).toBe(variants[0].id);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  e.redo();expect(master(e)).toBe(variants[2].id);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
  e.undo()
  expect((await write(e,{State:'Expanded',Size:'Large'})).error).toBeNull()
  expect(master(e)).toBe(variants[2].id)
  expect((await write(e,{'Label#label':'Keep this'})).error).toBeNull()
  const carried=await write(e,{Size:'Small'})
  expect(carried.error).toBeNull();expect(master(e)).toBe(variants[1].id)
  expect(carried.props).toMatchObject({'Label#label':{type:'TEXT',value:'Keep this'}})
  const held=encodeDocumentBinary(e.authoredDocument)
  expect((await write(e,{Size:'Large','Label#label':false})).error).not.toBeNull()
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(held)
 }finally{e.dispose()}
})
