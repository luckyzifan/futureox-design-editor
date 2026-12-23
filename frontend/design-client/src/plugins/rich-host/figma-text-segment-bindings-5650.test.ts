import type { DesignDocument } from "../../model"
import { expect,test } from 'vitest'
import { Editor } from '../../engine'
import { blank,node,validateDocument } from '../../model'
import { emptySystem } from '../../design-system'
import { encodeDocumentBinary,decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin,parsePluginManifest } from './index'
test('styled segment boundVariables exposes inherited fontSize alias but not explicit run overrides',async()=>{
 const d=blank('Segment variable aliases'),text=node('text',0,0,140,28),plain=node('text',0,40,120,28)
 text.text='A😀中';plain.text='Plain'
 text.fontSize=18;text.bindings={fontSize:'size'};text.textRuns=[{start:1,end:3,fontSize:31}]
 d.nodes={[text.id]:text,[plain.id]:plain};d.pages[0].children=[text.id,plain.id]
 d.schemaVersion=10;d.designSystem=emptySystem();d.designSystem.collections.c={name:'Density',modes:['Small','Large'],defaultMode:'Small'};d.designSystem.variables.size={name:'Font/Size',kind:'number',collection:'c',values:{Small:18,Large:24}}
 const e=new Editor(validateDocument(d)),messages:any[]=[]
 const manifest=parsePluginManifest({name:'Text segment aliases',id:'qa.text.segment.alias',api:'1.0.0',main:'code.js',editorType:['figma'],networkAccess:{allowedDomains:['none']}})
 const main=`const t=figma.getNodeById('${text.id}'),p=figma.getNodeById('${plain.id}');const fields=['boundVariables','fontSize'];figma.ui.postMessage({data:t.getStyledTextSegments(fields),partial:t.getStyledTextSegments(fields,1,3),empty:p.getStyledTextSegments(['boundVariables'])}); figma.closePlugin()`
 const check=async(expectedSize:number)=>{
  const before=encodeDocumentBinary(e.authoredDocument)
  const h=await openPlugin(e,{manifest,main,ui:null},{onPostMessage:m=>messages.push(m)})
  try{const r=messages.at(-1),alias={fontSize:{type:'VARIABLE_ALIAS',id:'size'}}
   expect(r.data).toEqual([{start:0,end:1,characters:'A',boundVariables:alias,fontSize:expectedSize},{start:1,end:3,characters:'😀',boundVariables:{},fontSize:31},{start:3,end:4,characters:'中',boundVariables:alias,fontSize:expectedSize}])
   expect(r.partial).toEqual([r.data[1]])
   expect(r.empty).toEqual([{start:0,end:5,characters:'Plain',boundVariables:{}}])
   expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
   expect(encodeDocumentBinary((decodeDocumentBinary(before) as DesignDocument))).toEqual(before)
  }finally{h.close()}
 }
 try{await check(18);e.update([text.id],{variableModes:{c:'Large'}});await check(24);e.undo();await check(18);e.redo();await check(24)}finally{e.dispose()}
})
