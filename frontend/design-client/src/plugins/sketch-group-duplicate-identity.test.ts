import { expect,it } from 'vitest'
import { Editor } from '../engine'
import { blank,type DesignDocument } from '../model'
import { encodeDocumentBinary,decodeDocumentBinary } from '../kernel/binfmt'
import { openPlugin } from './rich-host'
import { buildSketchPluginBundle } from './rich-host/sketch-plugin'
const b=(name:string,js:string)=>buildSketchPluginBundle({name,identifier:'qa.groupcopy.'+name,commands:[{identifier:'run',name:'Run',script:'run.js',handler:'onRun'}]},new Map([['run.js',`const s=require('sketch');function onRun(){${js}}`]]))
async function run(e:Editor,name:string,js:string){
 const r=await openPlugin(e,b(name,js));try{return r.logs.map(l=>JSON.parse(l))}finally{r.close()}
}
it.each([false,true])('duplicate preserves plugin group classification (cold=%s)',async cold=>{
 const editor=new Editor(blank('Group copies'));let probe=editor;
 try{
  await run(editor,'writer',`const page=s.getSelectedDocument().selectedPage;
    const g=new s.Group({name:'Original',parent:page});g.duplicate().name='Copy';
    new s.Artboard({name:'Artboard control',parent:page});`)
  const bytes=encodeDocumentBinary(editor.authoredDocument);
  if(cold)probe=new Editor(decodeDocumentBinary(bytes) as DesignDocument);
  const actual=await run(probe,'reader',`const p=s.getSelectedDocument().selectedPage;
   console.log(JSON.stringify(p.layers.map(n=>[n.name,n.type]).sort((a,b)=>a[0]<b[0]?-1:1)));`)
  console.log('QA_SKETCH_GROUP_DUPLICATE '+JSON.stringify({cold,actual}))
  expect(encodeDocumentBinary(probe.authoredDocument)).toEqual(bytes);
  expect(actual).toEqual([[['Artboard control','Artboard'],['Copy','Group'],['Original','Group']]]);
 }finally{if(probe!==editor)probe.dispose();editor.dispose()}
})
