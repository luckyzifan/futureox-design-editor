import { Editor } from '../engine'
import { blank,type DesignDocument } from '../model'
import { decodeDocumentBinary,encodeDocumentBinary } from '../kernel/binfmt'
import { openPlugin } from './rich-host'
import { buildSketchPluginBundle } from './rich-host/sketch-plugin'
import { expect,it } from 'vitest'
function bundle(id:string, f:string){
 return buildSketchPluginBundle({name:'Sketch Group cross-session read',identifier:'qa.offline.groups.'+id,commands:[{identifier:'run',name:'Run',script:'probe.js',handler:'onRun'}]},new Map([['probe.js',`const sketch=require('sketch');function onRun(){${f}}`]]))
}
async function run(e:Editor,id:string,js:string){
 const p=await openPlugin(e,bundle(id,js));try{return p.logs.map(l=>JSON.parse(l))}finally{p.close()}
}
const read=`
 const doc=sketch.getSelectedDocument(), page=doc.selectedPage;
 console.log(JSON.stringify({layers:page.layers.map(n=>[n.name,n.type]),
  group:sketch.find('Group',page).map(n=>n.name),board:page.canvasLevelFrames.map(n=>n.name)}))
`
it.each([false,true])('legacy group type across plugins (FD cold=%s)',async cold=>{
 const e=new Editor(blank('Explicit legacy Sketch types'))
 let other=e
 try{
  const own=await run(e,'a',`
   const targetPage=sketch.getSelectedDocument().selectedPage
   new sketch.Group({name:'Ordinary',parent:targetPage})
   new sketch.Artboard({name:'True Artboard',parent:targetPage})
   ${read}
  `)
  const expected=[{layers:[['Ordinary','Group'],['True Artboard','Artboard']],group:['Ordinary'],board:['True Artboard']}]
  expect(own).toEqual(expected)
  const bytes=encodeDocumentBinary(e.authoredDocument)
  if(cold)other=new Editor(decodeDocumentBinary(bytes) as DesignDocument)
  const same=await run(other,'a',read), distinct=await run(other,'b',read)
  console.log('QA_SKETCH_LEGACY_GROUP '+JSON.stringify({cold,own,same,distinct,unchanged:Buffer.from(bytes).equals(Buffer.from(encodeDocumentBinary(other.authoredDocument)))}))
  expect(same).toEqual(expected)
  expect(encodeDocumentBinary(other.authoredDocument)).toEqual(bytes)
  expect(distinct).toEqual(expected)
 }finally{if(other!==e)other.dispose();e.dispose()}
})
