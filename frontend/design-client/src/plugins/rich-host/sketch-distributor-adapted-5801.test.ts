import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { zipSync, strFromU8 } from 'fflate'
import { Editor } from '../../engine'
import { blank, node, uid, paint, type DesignDocument } from '../../model'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { pluginBundleFromZip, pluginBundleFromFiles, openPlugin } from './index'
const prefix='DistributorAdapted.sketchplugin/Contents/Sketch/'
const root=new URL('../../../../../tools/sketch-adapters/',import.meta.url)
const entries=Object.fromEntries(['manifest.json','distributor.js'].map(n=>[prefix+n,new Uint8Array(readFileSync(new URL(prefix+n,root)))]))
const packaging=async (route:string)=>route==='zip'?pluginBundleFromZip(zipSync(entries)):pluginBundleFromFiles(Object.entries(entries).map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer})))
function render(d:DesignDocument) {
 const engine=new VectorEngine();try{engine.load_document(JSON.stringify(d));return engine.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:640,height:420,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))}finally{engine.free()}
}
const box=(d:DesignDocument,id:string)=>{const n=d.nodes[id];return [n.transform[4],n.transform[5],n.width,n.height]}
const cases=[
  {name:'horizontal-positive',cmd:'distributor-h',input:['10','Edges'],want:[[10,20,40,20],[60,60,80,30],[150,125,40,50]]},
  {name:'horizontal-negative',cmd:'distributor-h',input:['-14','Edges'],want:[[10,20,40,20],[36,60,80,30],[102,125,40,50]]},
  {name:'vertical-center',cmd:'distributor-v',input:['35','Centers'],want:[[10,20,40,20],[90,50,80,30],[170,75,40,50]]},
  {name:'choose-vertical-edges',cmd:'distributor',input:['Vertical','0','Edges'],want:[[10,20,40,20],[90,40,80,30],[170,70,40,50]]},
  {name:'repeat-default',cmd:'repeat',input:[],want:[[10,20,40,20],[60,60,80,30],[150,125,40,50]]},
  {name:'cancel-first',cmd:'distributor',input:[null],want:null},
  {name:'cancel-second',cmd:'distributor-h',input:['10',null],want:null},
  {name:'cancel-third',cmd:'distributor',input:['Vertical','10',null],want:null},
  {name:'bad-spacing',cmd:'distributor-h',input:['1e309'],want:null},
  {name:'empty',cmd:'repeat',input:[],want:null},
  {name:'single',cmd:'repeat',input:[],want:null},
  {name:'locked',cmd:'repeat',input:[],want:null},
  {name:'rotated',cmd:'repeat',input:[],want:null},
  {name:'cross-parent',cmd:'repeat',input:[],want:null},
  {name:'nested',cmd:'distributor-h',input:['10','Edges'],want:[[10,20,40,20],[60,60,80,30],[150,125,40,50]]},
] as const
for(const route of ['zip','directory']) for(const c of cases)test(`Distributor adaptation ${route}/${c.name}`,async()=>{
  const d=blank('Distributor');d.schemaVersion=38
  const a=node('rectangle',10,20,40,20),b=node('rectangle',90,60,80,30),c1=node('ellipse',170,125,40,50),g=node('group',200,100,300,220)
  a.fills=[paint('#CC3155')];b.fills=[paint('#3377DD')];c1.fills=[paint('#22B16B')];
  if(c.name==='locked') b.locked=true
  if(c.name==='rotated') b.transform=[0,1,-1,0,90,60]
  for(const n of [a,b,c1,g])d.nodes[n.id]=n
  if(c.name==='nested'){g.children=[a.id,b.id,c1.id];d.pages[0].children=[g.id]}
  else if(c.name==='cross-parent'){g.children=[c1.id];d.pages[0].children=[a.id,b.id,g.id]}
  else d.pages[0].children=[a.id,b.id,c1.id,g.id]
  const e=new Editor(d);const other=new Editor(blank('Other'));const another=encodeDocumentBinary(other.authoredDocument)
  const ids=[a.id,b.id,c1.id];e.select(c.name==='empty'?[]:c.name==='single'?[a.id]:[c1.id,a.id,b.id]);const before=encodeDocumentBinary(e.authoredDocument)
  const calls:string[]=[];let run:Awaited<ReturnType<typeof openPlugin>>|undefined
  try{
    run=await openPlugin(e,await packaging(route),{command:c.cmd,onPromptInput:async(req)=>{calls.push(req.message);const value=c.input[calls.length-1];return value==null?{cancelled:true}:{cancelled:false,value}}})
    await new Promise(r=>setTimeout(r,20));run.close();expect(calls).toHaveLength(c.input.length);const after=e.authoredDocument, bytes=encodeDocumentBinary(after)
    if(c.want){expect(ids.map(id=>box(after,id))).toEqual(c.want);const cold=decodeDocumentBinary(bytes) as typeof after;expect(encodeDocumentBinary(cold)).toEqual(bytes);const afterPixels=render(after),beforePixels=render(d);expect(afterPixels.some((v,i)=>i%4===3&&v>0)).toBe(true);expect(render(cold)).toEqual(afterPixels);expect(afterPixels).not.toEqual(beforePixels);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(render(e.authoredDocument)).toEqual(beforePixels);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(bytes);expect(render(e.authoredDocument)).toEqual(afterPixels)}
    else expect(bytes).toEqual(before)
    expect(encodeDocumentBinary(other.authoredDocument)).toEqual(another)
  }finally{run?.close();e.dispose();other.dispose()}
})

for(const route of ['zip','directory'])test(`Distributor repeat uses successful page settings and isolates the other page (${route})`,async()=>{
 const d=blank('Repeat settings');d.schemaVersion=38
 const a=[node('rectangle',10,20,40,20),node('rectangle',90,60,80,30)],b=[node('rectangle',240,20,40,20),node('rectangle',400,60,80,30)],other=[node('rectangle',15,20,40,20),node('rectangle',90,60,80,30)]
 const ids=(n:typeof a)=>n.map(x=>x.id)
 for(const n of [...a,...b,...other])d.nodes[n.id]=n
 d.pages[0].children=ids([...a,...b]);d.pages.push({...d.pages[0],id:uid(),name:'Other page',children:ids(other)})
 const e=new Editor(d);const bundle=await packaging(route);let run:Awaited<ReturnType<typeof openPlugin>>|undefined
 try{
  e.select(ids(a));let i=0;run=await openPlugin(e,bundle,{command:'distributor-h',onPromptInput:async()=>({cancelled:false,value:['-14','Edges'][i++]!})});run.close();expect(i).toBe(2);expect(box(e.authoredDocument,a[1].id)[0]).toBe(36)
  // Cancelled newer input must not replace the last successful settings.
  run=await openPlugin(e,bundle,{command:'distributor-v',onPromptInput:async()=>({cancelled:true})});run.close()
  e.select(ids(b));run=await openPlugin(e,bundle,{command:'repeat',onPromptInput:async()=>{throw Error('Repeat must not prompt')}});run.close();expect(box(e.authoredDocument,b[1].id)[0]).toBe(266);expect(box(e.authoredDocument,b[1].id)[1]).toBe(60)
  e.switchPage(d.pages[1].id);e.select(ids(other));run=await openPlugin(e,bundle,{command:'repeat'});run.close();expect(box(e.authoredDocument,other[1].id)[0]).toBe(65);expect(box(e.authoredDocument,b[1].id)[0]).toBe(266)
 }finally{run?.close();e.dispose()}
})
