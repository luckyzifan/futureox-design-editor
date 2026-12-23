import { expect,test } from 'vitest'
import { Editor } from '../../engine'
import { blank,node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { parsePluginManifest,openPlugin } from './index'
const manifest=parsePluginManifest({name:'Codegen Select',id:'qa.codegen.select',api:'1.0.0',main:'code.js',editorType:['dev'],capabilities:['codegen'],codegenLanguages:[{label:'CSS',value:'css'},{label:'HTML',value:'html'}],codegenPreferences:[
 {itemType:'select',propertyName:'variant',label:'Variant',options:[{label:'Split',value:'split'},{label:'Off',value:'off',isDefault:true},{label:'Table',value:'table'}]},
 {itemType:'select',propertyName:'indent',label:'Indent',options:[{label:'2',value:'2'},{label:'4',value:'4'}]},
 {itemType:'select',propertyName:'excluded',label:'HTML only',includedLanguages:['html'],options:[{label:'Only',value:'only'}]},
 {itemType:'unit',scaledUnit:'rem',defaultScaleFactor:16}
]})
const main=`figma.codegen.on('generate',async ({codegenPreferences:p})=>{await Promise.resolve();const live=figma.codegen.preferences;return [{title:'Settings',language:'JSON',code:JSON.stringify({p,live,frozen:Object.isFrozen(p.customSettings)&&Object.isFrozen(live.customSettings)})}]})`
test('select defaults, filtering, validation, unit coexistence and read-only snapshot',async()=>{
 const doc=blank('Preferences'),shape=node('rectangle',0,0,30,20);doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id]
 const e=new Editor(doc);e.select([shape.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const run=await openPlugin(e,{manifest,main,ui:null},{mode:'codegen'})
 const verify=(settings:Record<string,string>,unit='PIXEL')=>{
  const p=unit==='SCALED'?{unit,scaleFactor:16,customSettings:settings}:{unit,customSettings:settings}
  expect(JSON.parse(run.codegen[0].sections[0].code)).toEqual({p,live:p,frozen:true})
 }
 try{
  expect(run.codegenSelectOptions.map(p=>p.propertyName)).toEqual(['variant','indent'])
  expect(await run.requestCodegen()).toBe(true);verify({variant:'off',indent:'2'})
  expect(await run.requestCodegen(undefined,{propertyName:'variant',value:'split'})).toBe(true);verify({variant:'split',indent:'2'})
  expect(await run.requestCodegen('SCALED',{propertyName:'indent',value:'4'})).toBe(true);verify({variant:'split',indent:'4'},'SCALED')
  const prefs=run.codegenCustomSettings
  for(const [propertyName,value] of [['variant','bad'],['excluded','only'],['__proto__','bad']]){
   await expect(run.requestCodegen(undefined,{propertyName,value})).rejects.toMatchObject({code:'invalid_value'})
   expect(run.codegenCustomSettings).toEqual(prefs)
  }
  e.select([]);expect(await run.requestCodegen(undefined,{propertyName:'variant',value:'table'})).toBe(false)
  e.select([shape.id]);expect(await run.requestCodegen()).toBe(true);verify({variant:'table',indent:'4'},'SCALED')
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{run.close()}
 const fresh=await openPlugin(e,{manifest,main,ui:null},{mode:'codegen'});try{expect(await fresh.requestCodegen()).toBe(true);expect(fresh.codegenCustomSettings).toEqual({variant:'off',indent:'2'})}finally{fresh.close();e.dispose()}
})
