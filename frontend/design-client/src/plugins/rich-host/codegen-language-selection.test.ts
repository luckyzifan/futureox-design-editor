import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {parsePluginManifest} from './manifest'
import {openPlugin} from './runtime'

const languages=[{label:'All',value:'all'},{label:'CSS',value:'css'},{label:'JSON',value:'json'}]
const manifest=parsePluginManifest({name:'Codegen languages',id:'test.codegen.languages',api:'1.0.0',main:'code.js',editorType:['dev'],capabilities:['codegen'],codegenLanguages:languages,
 codegenPreferences:[{itemType:'unit',scaledUnit:'su',defaultScaleFactor:0.7,default:false,includedLanguages:['all','css']}]})
const main=`figma.codegen.on('generate',async ({language,codegenPreferences,node})=>{
  await Promise.resolve()
  return [{language:'JSON',code:JSON.stringify({language,prefs:codegenPreferences,live:figma.codegen.preferences,node:node.name})}]
})`
it('selects declared languages in serialized turns, retains unit choice only where applicable and rejects undeclared values',async()=>{
 const d=blank('Codegen Language'),a=node('rectangle',0,0,40,50),b=node('ellipse',60,0,10,20);a.name='A';b.name='B';d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id,b.id]
 const e=new Editor(d);e.select([a.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const r=await openPlugin(e,{manifest,main,ui:null},{mode:'codegen'})
 try{
  const value=()=>JSON.parse(r.codegen[0].sections[0].code)
  const pixels={unit:'PIXEL',customSettings:{}},scaled={unit:'SCALED',scaleFactor:0.7,customSettings:{}}
  expect(r.codegenLanguages).toEqual(languages);expect(r.codegenLanguage).toBe('all')
  expect(await r.requestCodegen()).toBe(true);expect(value()).toEqual({language:'all',prefs:pixels,live:pixels,node:'A'})
  await r.requestCodegen('SCALED');expect(value().prefs).toEqual(scaled)
  await r.requestCodegen(undefined,'css');expect(value()).toEqual({language:'css',prefs:scaled,live:scaled,node:'A'})
  await r.requestCodegen(undefined,'json');expect(r.codegenUnitOption).toBeUndefined();expect(value()).toEqual({language:'json',prefs:pixels,live:pixels,node:'A'})
  e.select([]);expect(await r.requestCodegen(undefined,'css')).toBe(false);expect(r.codegenLanguage).toBe('css')
  e.select([b.id]);await r.requestCodegen();expect(value()).toEqual({language:'css',prefs:scaled,live:scaled,node:'B'})
  await r.requestCodegen(undefined,'all');expect(value()).toEqual({language:'all',prefs:scaled,live:scaled,node:'B'})
  await expect(r.requestCodegen(undefined,'unlisted')).rejects.toMatchObject({code:'invalid_value'})
  expect(await r.requestCodegen()).toBe(false);expect(r.codegenLanguage).toBe('all')
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{r.close();e.dispose()}
})
it('starts each plugin run at its own declared first language',async()=>{
 const e=new Editor(blank('No selection'));const a=await openPlugin(e,{manifest,main,ui:null},{mode:'codegen'})
 try{await a.requestCodegen(undefined,'css');expect(a.codegenLanguage).toBe('css');a.close()
 const b=await openPlugin(e,{manifest,main,ui:null},{mode:'codegen'})
 try{expect(b.codegenLanguage).toBe('all')}finally{b.close()}
 }finally{a.close();e.dispose()}
})

it('rejects a scaled unit outside the declared included languages without generating',async()=>{
 const e=new Editor(blank('No selection'));const r=await openPlugin(e,{manifest,main,ui:null},{mode:'codegen'})
 try{
  expect(await r.requestCodegen(undefined,'json')).toBe(false);expect(r.codegenUnitOption).toBeUndefined()
  await expect(r.requestCodegen('SCALED')).rejects.toMatchObject({code:'invalid_value'})
  expect(await r.requestCodegen()).toBe(false);expect(r.codegenLanguage).toBe('json');expect(r.codegen).toHaveLength(0)
 }finally{r.close();e.dispose()}
})
