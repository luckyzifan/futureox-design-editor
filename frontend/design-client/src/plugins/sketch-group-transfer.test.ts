import { expect,it } from 'vitest'
import { Editor } from '../engine'
import { blank,type DesignDocument } from '../model'
import { encodeDocumentBinary,decodeDocumentBinary } from '../kernel/binfmt'
import { createEditorDesignAutomation } from '../automation'
import { readSketchNodeBinding,sketchOrdinaryGroupBinding } from '../sketch-node-bindings'
import { openPlugin } from './rich-host'
import { buildSketchPluginBundle } from './rich-host/sketch-plugin'
const b=(id:string,js:string)=>buildSketchPluginBundle({name:'Transfer QA',identifier:'qa.local.xfer.'+id,commands:[{identifier:'run',name:'Run',script:'run.js',handler:'onRun'}]},new Map([['run.js',`const s=require('sketch');function onRun(){${js}}`]]))
const run=async(e:Editor,id:string,js:string)=>{const p=await openPlugin(e,b(id,js));try{return p.logs.map(x=>JSON.parse(x))}finally{p.close()}}
const query=`const p=s.getSelectedDocument().selectedPage;console.log(JSON.stringify({layers:p.layers.map(x=>[x.name,x.type]).filter(x=>x[0]==='Ordinary'||x[0]==='Board').sort(),frames:p.canvasLevelFrames.map(x=>x.name).filter(n=>n==='Ordinary'||n==='Board').sort()}))`
function api(e:Editor){
 const t=createEditorDesignAutomation(e)
 return {call(method:string,params:Record<string,unknown>){const r=t.execute({method,params,documentId:e.state.doc.id,session:e.sessionGeneration,expectedRevision:e.state.version});if(!r.ok)throw Error(JSON.stringify(r.error));return r.result as Record<string,any>},close(){t.dispose()}}
}
it.each(['fd-append','clipboard'])('ordinary Group survives native transfer: %s',async mode=>{
 const src=new Editor(blank('Source')), dst=new Editor(blank('Target')), a=api(src),b=api(dst)
 try{
  await run(src,'writer',`const p=s.getSelectedDocument().selectedPage;
    new s.Group({name:'Ordinary',parent:p,frame:{x:3,y:7,width:80,height:60}});
    new s.Artboard({name:'Board',parent:p,frame:{x:100,y:7,width:80,height:60}})`)
  const expected=[{layers:[['Board','Artboard'],['Ordinary','Group']],frames:['Board']}]
  expect(await run(src,'initial-reader',query)).toEqual(expected)
  const old=src.authoredDocument.pages[0].children
  const initial=encodeDocumentBinary(src.authoredDocument)
  if(mode==='fd-append')dst.appendDocument(decodeDocumentBinary(initial) as DesignDocument)
  else {
   const packet=a.call('clipboard.export',{nodeIds:old,kind:'nodes'}).content
   b.call('clipboard.paste',{packet,pageId:dst.state.page,mode:'inPlace'})
  }
  const nodes=Object.values(dst.authoredDocument.nodes).filter(n=>n.name==='Ordinary'||n.name==='Board')
  expect(nodes).toHaveLength(2);expect(nodes.every(n=>!old.includes(n.id))).toBe(true)
  const bindings=Object.fromEntries(nodes.map(n=>[n.name,readSketchNodeBinding(dst.authoredDocument,n,sketchOrdinaryGroupBinding)??null]))
  if(mode==='fd-append')b.call('node.move',{ids:nodes.map(n=>n.id),parentId:dst.state.page,preserveWorld:true})
  const bits=encodeDocumentBinary(dst.authoredDocument),probe=new Editor(decodeDocumentBinary(bits) as DesignDocument)
  try{
   const actual=await run(probe,'recipient',query);
   console.log('QA_SKETCH_TRANSFER '+JSON.stringify({mode,bindings,actual,remapped:true}))
   expect(encodeDocumentBinary(src.authoredDocument)).toEqual(initial)
   expect(encodeDocumentBinary(probe.authoredDocument)).toEqual(bits)
   expect(actual).toEqual(expected);
   expect(bindings).toEqual({Ordinary:'true',Board:null});
  }finally{probe.dispose()}
 }finally{a.close();b.close();src.dispose();dst.dispose()}
})
