import { expect,it } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultLayoutGrid, node, validateDocument } from '../../model'
import { encodeDocumentBinary,decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'
import { gridStyleCreate, nodeGridStyleSet, pluginDataExtension } from './plugin-data'

const guest=(main:string)=>({manifest:parsePluginManifest({name:'Node grid contract',id:'qa.local.node-grid',api:'1.0.0',main:'code.js',editorType:['figma']}),main,ui:null})
const run=async(editor:Editor,code:string)=>{
 const p=await openPlugin(editor,guest(code));try{return JSON.parse(p.closeMessage!)}finally{p.close()}
}
const grids=`[{pattern:'GRID',sectionSize:8,color:{r:0.2,g:0.4,b:0.8,a:0.3},visible:false},{pattern:'ROWS',alignment:'MIN',gutterSize:4,offset:7,sectionSize:12,count:Infinity},{pattern:'COLUMNS',alignment:'MAX',gutterSize:3,offset:2,sectionSize:16,count:5}]`
const view=(id:string)=>`const f=figma.getNodeById(${JSON.stringify(id)});figma.closePlugin(JSON.stringify({grids:f.layoutGrids.map(g=>({...g,count:g.count===Infinity?'AUTO':g.count})),style:f.gridStyleId}))`
it.each(['createFrame','createComponent'] as const)('node grids roundtrip, replace and undo on %s',async create=>{
 const e=new Editor(blank('node grids'));let reopened:Editor|undefined
 try{
  const initial=await run(e,`const f=figma.${create}();f.layoutGrids=[];f.layoutGrids=${grids};figma.closePlugin(JSON.stringify({id:f.id,grids:f.layoutGrids.map(g=>({...g,count:g.count===Infinity?'AUTO':g.count}))}))`)
  expect(initial.grids).toMatchObject([{pattern:'GRID',sectionSize:8,visible:false,color:{a:0.3}},{pattern:'ROWS',count:'AUTO',gutterSize:4},{pattern:'COLUMNS',count:5}])
  expect(e.authoredDocument.nodes[initial.id].layoutGrids?.map(g=>g.count)).toEqual([0,0,5])
  reopened=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  expect((await run(reopened,view(initial.id))).grids).toEqual(initial.grids)
  await run(e,`const f=figma.getNodeById(${JSON.stringify(initial.id)});f.layoutGrids=[];figma.closePlugin(JSON.stringify(f.layoutGrids))`)
  expect((await run(e,view(initial.id))).grids).toEqual([])
  e.undo();expect((await run(e,view(initial.id))).grids).toEqual(initial.grids)
  e.redo();expect((await run(e,view(initial.id))).grids).toEqual([])
 }finally{reopened?.dispose();e.dispose()}
})
it('invalid node grid writes do not poison valid earlier writes',async()=>{
 const e=new Editor(blank('invalid'))
 try{
  const result=await run(e,`const f=figma.createFrame();f.layoutGrids=${grids};const r=figma.createRectangle();const bad=[null,[{pattern:'NOPE'}],[{pattern:'GRID',sectionSize:0}],[{pattern:'ROWS',count:-1}],[{pattern:'GRID',count:Infinity}],Array.from({length:129},()=>({pattern:'GRID',sectionSize:8}))];let rejected=0;for(const v of bad){try{f.layoutGrids=v}catch{rejected++}}try{r.layoutGrids=[]}catch{rejected++}figma.closePlugin(JSON.stringify({id:f.id,rejected,count:f.layoutGrids.length}))`)
  expect(result).toMatchObject({rejected:7,count:3})
  expect(e.authoredDocument.nodes[result.id].layoutGrids).toHaveLength(3)
 }finally{e.dispose()}
})
it('copies a bound style without unbinding; replaces mismatched grids without mutating shared style',async()=>{
 const e=new Editor(blank('style grid'));let reopened:Editor|undefined
 try{
  const r=await run(e,`const s=figma.createGridStyle();s.layoutGrids=${grids};const f=figma.createFrame(),c=figma.createComponent();f.gridStyleId=s.id;c.gridStyleId=s.id;c.layoutGrids=f.layoutGrids;figma.closePlugin(JSON.stringify({style:s.id,f:f.id,c:c.id,copyStyle:c.gridStyleId}))`)
  expect(r.copyStyle).toBe(r.style)
  expect(e.authoredDocument.nodes[r.c].styleRefs?.layoutGrids).toBe(r.style)
  const initial=(await run(e,view(r.f))).grids
  await run(e,`const c=figma.getNodeById(${JSON.stringify(r.c)});c.layoutGrids=[{pattern:'GRID',sectionSize:23}];figma.closePlugin(JSON.stringify({style:c.gridStyleId}))`)
  expect((await run(e,view(r.c))).style).toBe('')
  expect((await run(e,view(r.f))).grids).toEqual(initial)
  reopened=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  expect((await run(reopened,view(r.c)))).toMatchObject({style:'',grids:[{pattern:'GRID',sectionSize:23}]})
  e.undo();expect((await run(e,view(r.c)))).toMatchObject({style:r.style,grids:initial})
  e.redo();expect((await run(e,view(r.c)))).toMatchObject({style:'',grids:[{pattern:'GRID',sectionSize:23}]})
 }finally{reopened?.dispose();e.dispose()}
})
it('inspect mode cannot change the grids',async()=>{
 const e=new Editor(blank('inspect'))
 try{
  const r=await run(e,`const f=figma.createFrame();f.layoutGrids=${grids};figma.closePlugin(JSON.stringify({id:f.id}))`)
  const before=encodeDocumentBinary(e.authoredDocument)
  const p=await openPlugin(e,{manifest:parsePluginManifest({name:'Node grid inspect',id:'qa.local.node-grid.inspect',api:'1.0.0',main:'code.js',editorType:['dev'],capabilities:['inspect']}),ui:null,main:`let error='allowed';try{figma.getNodeById(${JSON.stringify(r.id)}).layoutGrids=[]}catch(e){error=String(e)}figma.closePlugin(error)`},{mode:'inspect'})
  try{expect(p.closeMessage).toContain('permission_denied')}finally{p.close()}
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose()}
})
it('replaces a legacy single grid and cannot write a locked frame',async()=>{
 const d=blank('single and locked');d.schemaVersion=12
 const f=node('frame',0,0,100,100),locked=node('frame',150,0,100,100)
 f.layoutGrid=defaultLayoutGrid();locked.layoutGrid=defaultLayoutGrid();locked.locked=true
 d.nodes[f.id]=f;d.nodes[locked.id]=locked;d.pages[0].children=[f.id,locked.id]
 const e=new Editor(d)
 try{
  const initial=encodeDocumentBinary(e.authoredDocument)
  const r=await run(e,`const f=figma.getNodeById(${JSON.stringify(f.id)}),locked=figma.getNodeById(${JSON.stringify(locked.id)});f.layoutGrids=${grids};let denied=false;try{locked.layoutGrids=${grids}}catch{denied=true}figma.closePlugin(JSON.stringify({denied}))`)
  expect(r.denied).toBe(true)
  expect(e.authoredDocument.nodes[f.id].layoutGrid).toBeUndefined()
  expect(e.authoredDocument.nodes[f.id].layoutGrids).toHaveLength(3)
  expect(e.authoredDocument.nodes[locked.id].layoutGrid).toEqual(locked.layoutGrid)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(initial)
 }finally{e.dispose()}
})
it('replaces a legacy style binding without changing its other consumer',async()=>{
 const source=new Editor(blank('legacy'));let e:Editor|undefined;let reopened:Editor|undefined
 try{
  const ids=await run(source,`let f=figma.createFrame(),other=figma.createFrame();figma.closePlugin(JSON.stringify({f:f.id,other:other.id}))`)
  const d=structuredClone(source.authoredDocument),store={}
  gridStyleCreate(store,'plugin-grid:legacy',{name:'Legacy',layoutGrids:[{pattern:'GRID',sectionSize:7}]})
  nodeGridStyleSet(store,ids.f,'plugin-grid:legacy');nodeGridStyleSet(store,ids.other,'plugin-grid:legacy')
  pluginDataExtension.execute(d,{json:JSON.stringify(store)},{pageId:d.pages[0].id,selection:[],createdIds:[]})
  e=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(d))))
  const initial=await run(e,view(ids.f))
  await run(e,`const f=figma.getNodeById(${JSON.stringify(ids.f)});f.layoutGrids=[{pattern:'GRID',sectionSize:19}];figma.closePlugin(JSON.stringify({}))`)
  expect(await run(e,view(ids.f))).toMatchObject({style:'',grids:[{pattern:'GRID',sectionSize:19}]})
  expect(await run(e,view(ids.other))).toEqual(initial)
  reopened=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  expect(await run(reopened,view(ids.f))).toMatchObject({style:'',grids:[{pattern:'GRID',sectionSize:19}]})
  e.undo();expect(await run(e,view(ids.f))).toEqual(initial)
 }finally{reopened?.dispose();e?.dispose();source.dispose()}
})
