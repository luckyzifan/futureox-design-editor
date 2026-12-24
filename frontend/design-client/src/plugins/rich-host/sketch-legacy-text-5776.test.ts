import {strToU8,zipSync} from 'fflate'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint,defaultTextStyle} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {pluginBundleFromZip,openPlugin} from './index'
async function bundle(code:string){return pluginBundleFromZip(zipSync({
 'LocalText.sketchplugin/Contents/Sketch/manifest.json':strToU8(JSON.stringify({name:'Local text',identifier:'local.text',version:'1',commands:[{name:'Change',identifier:'change',script:'main.js',handler:'onRun'}],menu:{items:['change']}})),
 'LocalText.sketchplugin/Contents/Sketch/main.js':strToU8('function onRun(context){'+code+'}')
}))}
for(const scenario of ['plain','rich','empty','unchanged','nontext','locked','richLength','lockedParent','emoji','invalidUtf','nullToEmpty','undefinedToEmpty'] as const)test('legacy setStringValue '+scenario,async()=>{
 const d=blank('Case');d.schemaVersion=38
 const t=node('text',30,40,140,42);t.text='hello world';t.fontSize=20;t.fills=[paint('#234567')];t.textStyle=defaultTextStyle()
 if(scenario==='rich'||scenario==='richLength')t.textRuns=[{start:0,end:5,color:'#ff0000'},{start:6,end:11,italic:true,color:'#0000ff'}]
 if(scenario==='emoji'){t.text='a😀b';t.textRuns=[{start:1,end:3,color:'#ff0000'}]}
 if(scenario==='locked')t.locked=true
 const r=node('rectangle',0,110,40,20);d.nodes[t.id]=t;d.nodes[r.id]=r;d.pages[0].children=[t.id,r.id]
 if(scenario==='lockedParent'){const g=node('group',0,0,200,200);g.locked=true;g.children=[t.id];d.nodes[g.id]=g;d.pages[0].children=[g.id,r.id]}
 const e=new Editor(d);e.select([scenario==='nontext'?r.id:t.id]);const original=e.authoredDocument;const before=encodeDocumentBinary(original)
 const v=scenario==='unchanged'?'hello world':['empty','nullToEmpty','undefinedToEmpty'].includes(scenario)?'':scenario==='richLength'?'short':scenario==='emoji'?'A😃B':scenario==='invalidUtf'?'\ud800':'Hello World'
 const input=scenario==='nullToEmpty'?'null':scenario==='undefinedToEmpty'?'undefined':JSON.stringify(v)
 const p=await bundle('context.selection[0].setStringValue('+input+');')
 try{
  if(['nontext','locked','lockedParent','richLength','invalidUtf'].includes(scenario)){
   await expect(openPlugin(e,p,{command:'change'})).rejects.toThrow();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);return
  }
  const run=await openPlugin(e,p,{command:'change'});run.close();const out=e.authoredDocument.nodes[t.id]
  expect(out.text).toBe(v);expect(out.textStyle).toEqual(original.nodes[t.id].textStyle);expect(e.authoredDocument.nodes[r.id]).toEqual(original.nodes[r.id])
  if(scenario==='rich'||scenario==='emoji')expect(out.textRuns).toEqual(original.nodes[t.id].textRuns)
  const after=encodeDocumentBinary(e.authoredDocument);expect(encodeDocumentBinary(decodeDocumentBinary(after) as typeof original)).toEqual(after)
  if(scenario==='unchanged')expect(after).toEqual(before)
  else {e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)}
 }finally{e.dispose()}
})
