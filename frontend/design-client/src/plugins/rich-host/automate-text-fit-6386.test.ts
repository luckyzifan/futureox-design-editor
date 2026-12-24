import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {unzipSync,strFromU8} from 'fflate'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,defaultTextStyle} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {activateDocumentFonts,kernelTextLayout} from '../../kernel/picking'
import {openPlugin,pluginBundleFromZip,pluginBundleFromFiles} from './index'
import {buildSketchPluginBundle} from './sketch-plugin'
const archivePath=process.env.FUTUREOX_SKETCH_AUTOMATE_ARCHIVE
function fixture(fixed:boolean){
 const d=blank('fit text'),t=node('text',10,20,60,10)
 t.text='中文ABC中文';t.fontSize=16;t.textStyle={...defaultTextStyle(),wrap:fixed};d.nodes[t.id]=t;d.pages[0].children=[t.id]
 const e=new Editor(d);e.select([t.id]);return {e,t,before:encodeDocumentBinary(e.authoredDocument)}
}
function checkFit(e:Editor,id:string,fixed:boolean,beforeWidth:number){
 const t=e.authoredDocument.nodes[id];activateDocumentFonts(e.authoredDocument)
 const plan=kernelTextLayout(t,true)
 expect(t.height).toBeCloseTo(Math.max(0.01,plan.height),5)
 expect(t.width).toBeCloseTo(fixed?beforeWidth:Math.max(0.01,plan.width),5)
}
for(const route of ['zip','directory'] as const)for(const fixed of [true,false])test.skipIf(!archivePath)('original Automate CJK spacing and fit '+route+' '+fixed,async()=>{
 const raw=readFileSync(archivePath!)
 expect(createHash('sha256').update(raw).digest('hex')).toBe('66286945abc4cd556326eaccc99367367eac64476676a9b044d5a0b202afe271')
 const prefix='Automate-Sketch-4cc9ccf72052dc39f976ffdbc7aca3df2ada5738/automate-sketch.sketchplugin/'
 const entries=Object.entries(unzipSync(raw)).filter(([n])=>n.startsWith(prefix)&&!n.endsWith('/')).map(([n,b])=>[n.slice(prefix.length),b] as const)
 const b=route==='zip'?await pluginBundleFromZip(raw):await pluginBundleFromFiles(entries.map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer})))
 const {e,t,before}=fixture(fixed);const original=e.authoredDocument.nodes[t.id];let run;try{
  run=await openPlugin(e,b,{command:'add_space_between_cjk_and_western_character',fetch:async()=>{throw Error('No external network')},onPromptInput:async()=>({cancelled:true})})
  expect(e.authoredDocument.nodes[t.id].text).toBe('中文 ABC 中文');checkFit(e,t.id,fixed,original.width)
  expect(e.authoredDocument.nodes[t.id].transform).toEqual(original.transform)
  expect(e.authoredDocument.nodes[t.id].textStyle).toEqual(original.textStyle)
  expect(e.authoredDocument.nodes[t.id].sizing).toEqual(original.sizing)
  const after=encodeDocumentBinary(e.authoredDocument);run.close();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{run?.close();e.dispose()}
},120000)
for(const mode of ['legacy','modern'] as const)test('local '+mode+' text fit uses CPU layout without changing authored style',async()=>{
 const {e,t,before}=fixture(true);let run
 const body=mode==='legacy'?"var onRun=function(context){context.selection[0].adjustFrameToFit()}":"var onRun=function(){require('sketch').getSelectedDocument().selectedLayers.layers[0].adjustToFit()}"
 const b=buildSketchPluginBundle({name:'Local text fit',identifier:'qa.text.fit.'+mode,version:'1',commands:[{script:'run.js',name:'Run',identifier:'run'}]},new Map([['run.js',body]]))
 try{run=await openPlugin(e,b,{command:'run'});checkFit(e,t.id,true,t.width);expect(e.authoredDocument.nodes[t.id].text).toBe(t.text);run.close();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}finally{run?.close();e.dispose()}
})

test('locked existing text cannot be fit through the legacy adapter',async()=>{
 const d=blank(),t=node('text',10,20,60,10);t.text='locked';t.locked=true;d.nodes[t.id]=t;d.pages[0].children=[t.id]
 const e=new Editor(d);e.select([t.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const b=buildSketchPluginBundle({name:'Locked text fit',identifier:'qa.locked.text.fit',version:'1',commands:[{script:'run.js',name:'Run',identifier:'run'}]},new Map([['run.js',"var onRun=function(context){context.document.currentPage().layers()[0].adjustFrameToFit()}"]]))
 try{await expect(openPlugin(e,b,{command:'run'})).rejects.toThrow(/locked/i);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
test('legacy text fit does not expose a general geometry method on nontext',async()=>{
 const d=blank(),r=node('rectangle',0,0,20,20);d.nodes[r.id]=r;d.pages[0].children=[r.id]
 const e=new Editor(d);e.select([r.id]);const before=encodeDocumentBinary(e.authoredDocument)
 const b=buildSketchPluginBundle({name:'Shape fit',identifier:'qa.shape.text.fit',version:'1',commands:[{script:'run.js',name:'Run',identifier:'run'}]},new Map([['run.js',"var onRun=function(context){if(typeof context.selection[0].adjustFrameToFit==='function')throw Error('nontext API exposed')}"]]))
 let run;try{run=await openPlugin(e,b,{command:'run'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}finally{run?.close();e.dispose()}
})
