import {expect,it} from 'vitest'
import {blank,node} from './model'
import {emptySystem} from './design-system'
import {Editor} from './engine'
import {insertInstance,stampKeys} from './components'
import {syncSketchSwatchTables} from './sketch-swatch'
import {renameVariableMode} from './variable-editing'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
function fixture(preexisting:boolean){
 const doc=blank('Derived swatch rename');doc.schemaVersion=6
 const master=node('frame',0,0,100,80),child=node('rectangle',4,4,40,30)
 master.component={variants:{},properties:{}};master.children=[child.id];child.variableModes={theme:'Dark'}
 doc.nodes[master.id]=master;doc.nodes[child.id]=child;doc.pages[0].children=[master.id]
 doc.designSystem=emptySystem();const ds=doc.designSystem
 ds.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'}
 ds.activeModes.theme='Light'
 ds.variables.size={name:'Size',kind:'number',collection:'theme',values:{Light:20,Dark:80}}
 ds.variables.color={name:'Color',kind:'color',collection:'theme',values:{Light:'#113355',Dark:'#445566'}}
 ds.variables['550E8400-E29B-41D4-A716-446655440000']={name:'Second color',kind:'color',collection:'theme',values:{Light:'#123456',Dark:'#654321'}}
 child.bindings={width:'size'}
 stampKeys(doc,master.id)
 const owner=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 if(preexisting)syncSketchSwatchTables(doc)
 return {doc,owner,child}
}
it.each([false,true])('#6686 pure rename with preexisting derived swatches=%s remains inherited',preexisting=>{
 const {doc,owner,child}=fixture(preexisting),ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument),oldMap=ed.authoredDocument.designSystem!.sketchContainers?.sketchSwatchVariables as Record<string,string>|undefined
  ed.change('Rename mode',d=>renameVariableMode(d,'theme','Dark','Night'))
  const after=ed.authoredDocument
  expect(after.designSystem!.collections.theme.modes,ed.state.message).toEqual(['Light','Night'])
  expect(after.nodes[owner].instance!.overrides).toEqual({})
  const current=after.designSystem!.sketchContainers!.sketchSwatchVariables as Record<string,string>
  expect(current.color).toMatch(/^[A-F0-9-]{36}$/)
  expect(current['550E8400-E29B-41D4-A716-446655440000']).toBe('550E8400-E29B-41D4-A716-446655440000')
  if(oldMap)expect(current).toEqual(oldMap)
  const swatches=after.designSystem!.sketchContainers!.sharedSwatches as {objects:{name:string;value:unknown}[]}
  expect(swatches.objects.find(s=>s.name==='Color')!.value).toMatchObject({_class:'color',red:17/255,green:51/255,blue:85/255})
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as ConstructorParameters<typeof Editor>[0])
  try{expect(cold.authoredDocument.nodes[owner].instance!.overrides).toEqual({});expect(cold.authoredDocument.designSystem!.sketchContainers!.sketchSwatchVariables).toEqual(current)}finally{cold.dispose()}
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
  ed.redo();ed.change('Change source',d=>{d.nodes[child.id].variableModes={theme:'Light'}})
  const rendered=Object.values(ed.authoredDocument.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.source===child.id)!
  expect(rendered.width).toBe(20)
 }finally{ed.dispose()}
})
it.each(['native-color','wire','unrelated-metadata'] as const)('#6686 compound rename and %s still rejects atomically',kind=>{
 const {doc,owner}=fixture(true),ed=new Editor(doc)
 try{
  const before=ed.authoredDocument
  ed.change('Ambiguous edit',d=>{
   renameVariableMode(d,'theme','Dark','Night')
   const fields=d.designSystem!.sketchContainers!
   if(kind==='native-color')((fields.sharedSwatches as {objects:{name:string}[]}).objects[0]).name='Altered'
   else if(kind==='wire')(fields.sketchSwatchVariables as Record<string,string>).color='DEADBEEF-DEAD-4BEE-8FED-DEADBEEF0001'
   else fields.nodeMetadata={ [owner]:{bindings:{sketchOrdinaryGroup:'true'}} }
  })
  expect(ed.authoredDocument).toBe(before);expect(ed.canUndo).toBe(false);expect(ed.state.message).toContain('请分开操作')
 }finally{ed.dispose()}
})
