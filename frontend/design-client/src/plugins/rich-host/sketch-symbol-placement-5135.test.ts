import {strToU8,zipSync} from 'fflate'
import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint,uid,validateDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {encodePngDataUri} from '../../png-rgba'
import {openPlugin,pluginBundleFromFiles,pluginBundleFromZip} from './index'
import {createPluginSession} from './session'

for(const pack of ['zip','dir'])for(const state of ['empty','ordinary-components','arbitrary-layer','image-source','staged-edit'])it(`Sketch legacy symbol placement ${pack} ${state}`,async()=>{
 const d=blank('Symbol placement'),a=node('rectangle',10,12,20,20),b=node('ellipse',50,12,30,30)
 a.name='A';b.name='B';d.pages[0].children=[a.id,b.id]
 d.nodes[a.id]=a;d.nodes[b.id]=b
 const page={id:uid(),name:'Symbols',children:[] as string[],background:'#f5f5f5'};d.pages.push(page)
 const left=node('frame',-60,0,35,15),right=node('frame',100,0,75,35)
 left.name='Left';right.name='Right'
 for(const n of [left,right]){n.component={variants:{},properties:{}};n.fills=[]}
 // Existing source is rotated: placement deliberately uses the local x + width,
 // matching the historical proxy path, not a world bounds approximation.
 right.transform=[0,1,-1,0,100,0]
 if(state!=='empty'){d.nodes[left.id]=left;d.nodes[right.id]=right;page.children.push(left.id,right.id)}
 let initialRight=state==='empty'?0:215
 if(state==='arbitrary-layer'){
  const layer=node('rectangle',250,12,40,30);layer.name='Existing ordinary layer';d.nodes[layer.id]=layer;page.children.push(layer.id);initialRight=330
 }
 if(state==='image-source')right.fills=[{...paint('#ffffff','image'),image:encodePngDataUri(1,1,new Uint8Array([255,0,0,255]))}]
 const e=new Editor(d);e.select([a.id,b.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const manifest={name:'Bounded placement regression',identifier:'qa.local.symbol-placement',version:'1',commands:[{name:'Symbols',identifier:'symbols',script:'code.js',handler:'onRun'}]}
 const main=`function onRun(context){const selections=Array.from(context.selection);selections.forEach((selection,i)=>{if(i===1&&${state==='staged-edit'}){const existing=figma.getNodeById(${JSON.stringify(right.id)});existing.x=500;}MSSymbolCreator.createSymbolFromLayers_withName_onSymbolsPage([selection],selection.name(),true)})}`
 const files={'Test.sketchplugin/Contents/Sketch/manifest.json':strToU8(JSON.stringify(manifest)),'Test.sketchplugin/Contents/Sketch/code.js':strToU8(main)}
 try{
  const bundle=pack==='zip'?await pluginBundleFromZip(zipSync(files)):await pluginBundleFromFiles(Object.entries(files).map(([name,v])=>({name,webkitRelativePath:name,size:v.length,text:async()=>new TextDecoder().decode(v),arrayBuffer:async()=>v.slice().buffer as ArrayBuffer})))
  const run=await openPlugin(e,bundle,{command:'symbols'})
  try{
   const after=encodeDocumentBinary(e.authoredDocument),cold=validateDocument(decodeDocumentBinary(after))
   const source=cold.pages.find(p=>p.id===page.id)!,masters=source.children.slice(-2).map(id=>cold.nodes[id])
   expect(masters.map(n=>n.name)).toEqual(['A','B'])
   expect(masters.map(n=>n.transform[4])).toEqual([initialRight,state==='staged-edit'?615:initialRight+20+40])
   expect(cold.pages[0].children.map(id=>cold.nodes[id].instance?.componentId)).toEqual(masters.map(n=>n.id))
   expect(cold.pages[0].children.map(id=>cold.nodes[id].transform[4])).toEqual([10,50])
   if(state!=='empty'){expect(cold.nodes[left.id]).toMatchObject({name:'Left',transform:left.transform});expect(cold.nodes[right.id].transform[4]).toBe(state==='staged-edit'?500:100)}
   e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
  }finally{run.close()}
 }finally{e.dispose()}
})

it('does not expose the Sketch placement read to a Figma plugin session',()=>{
 const e=new Editor(blank('Figma isolation'))
 try{
  const sess=createPluginSession(e,{name:'Figma probe',pluginId:'local.figma.probe',uiHtml:null})
  try { expect(()=>sess.call('sketchSymbolPageRightEdge',{id:e.authoredDocument.pages[0].id})).toThrow(/only to the local Sketch plugin adapter/) } finally { sess.complete() }
 }finally{e.dispose()}
})


it('bounds the fast read and falls back without touching any document state',()=>{
 const d=blank('Bounded symbol placement'),a=node('frame',-30,0,15,20),b=node('frame',20,0,30,20)
 d.pages[0].name='Symbols';d.pages[0].children=[a.id,b.id]
 for(const n of [a,b]){n.component={variants:{},properties:{}};n.fills=[];d.nodes[n.id]=n}
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument)
 try{
  const limit=createPluginSession(e,{name:'Bounded Sketch probe',pluginId:'local.sketch.probe',uiHtml:null,sketchCompatibility:true,limits:{findNodes:1}})
  try{expect(limit.call('sketchSymbolPageRightEdge',{id:d.pages[0].id})).toBeNull()}finally{limit.complete()}
  const normal=createPluginSession(e,{name:'Sketch probe',pluginId:'local.sketch.probe',uiHtml:null,sketchCompatibility:true})
  try{expect(normal.call('sketchSymbolPageRightEdge',{id:d.pages[0].id})).toBe(90);expect(normal.call('sketchSymbolPageRightEdge',{id:'missing'})).toBeNull()}finally{normal.complete()}
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})

it('keeps existing budget path for selection with super-budget pairwise work',()=>{
 const d=blank('Large selection placement guard'),selected:string[]=[]
 for(let i=0;i<201;i++){const n=node('rectangle',i,0,1,1);d.nodes[n.id]=n;d.pages[0].children.push(n.id);selected.push(n.id)}
 const page={id:uid(),name:'Symbols',children:[] as string[],background:'#f5f5f5'};d.pages.push(page)
 const e=new Editor(d);e.select(selected)
 const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const sess=createPluginSession(e,{name:'Large selection',pluginId:'local.sketch.large',uiHtml:null,sketchCompatibility:true})
  try{expect(sess.call('sketchSymbolPageRightEdge',{id:page.id})).toBeNull()}finally{sess.complete()}
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose()}
})
