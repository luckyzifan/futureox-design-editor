import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {unzipSync,strFromU8} from 'fflate'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromZip,pluginBundleFromFiles} from './index'
import {buildSketchPluginBundle} from './sketch-plugin'
const archivePath=process.env.FUTUREOX_SKETCH_AUTOMATE_ARCHIVE
for(const route of ['zip','directory'] as const)test.skipIf(!archivePath)('original Automate remove empty groups '+route,async()=>{
 const raw=readFileSync(archivePath!)
 expect(createHash('sha256').update(raw).digest('hex')).toBe('66286945abc4cd556326eaccc99367367eac64476676a9b044d5a0b202afe271')
 const prefix='Automate-Sketch-4cc9ccf72052dc39f976ffdbc7aca3df2ada5738/automate-sketch.sketchplugin/'
 const entries=Object.entries(unzipSync(raw)).filter(([n])=>n.startsWith(prefix)&&!n.endsWith('/')).map(([n,b])=>[n.slice(prefix.length),b] as const)
 const b=route==='zip'?await pluginBundleFromZip(raw):await pluginBundleFromFiles(entries.map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer})))
 const d=blank('Automate empty groups'),a=node('rectangle',10,10,30,30),empty=node('group',60,10,30,30),parent=node('group',100,10,100,100),nested=node('group',10,10,20,20),kept=node('rectangle',40,20,30,30)
 parent.children=[nested.id,kept.id];for(const n of [a,empty,parent,nested,kept])d.nodes[n.id]=n;d.pages[0].children=[a.id,empty.id,parent.id]
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument);let run;let network=0
 try{
  run=await openPlugin(e,b,{command:'remove_empty_groups',fetch:async()=>{network++;throw Error('External network not allowed')},onPromptInput:async()=>({cancelled:true})})
  expect(network).toBe(0)
  expect(e.authoredDocument.nodes[empty.id]).toBeUndefined();expect(e.authoredDocument.nodes[nested.id]).toBeUndefined()
  expect(e.authoredDocument.pages[0].children).toEqual([a.id,parent.id]);expect(e.authoredDocument.nodes[parent.id].children).toEqual([kept.id]);expect(e.authoredDocument.nodes[a.id]).toEqual(d.nodes[a.id])
  const after=encodeDocumentBinary(e.authoredDocument);run.close();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{run?.close();e.dispose()}
},120000)

test('legacy containsLayers follows actual and detached child list',async()=>{
 const d=blank('empty group contract'),empty=node('group',0,0,50,50),parent=node('group',100,0,100,100),child=node('rectangle',5,5,10,10)
 parent.children=[child.id];for(const n of [empty,parent,child])d.nodes[n.id]=n;d.pages[0].children=[empty.id,parent.id]
 const bundle=buildSketchPluginBundle({name:'Local empty group contract',identifier:'qa.empty.group.contract',version:'1',commands:[{script:'run.js',name:'Run',identifier:'run'}]},new Map([['run.js',`var onRun=function(context){
  var page=context.document.currentPage(), empty=page.layers()[0], parent=page.layers()[1], child=parent.layers()[0];
  if(empty.containsLayers() || !parent.containsLayers() || child.containsLayers() || !page.containsLayers()) throw Error('initial containsLayers');
  child.removeFromParent();
  if(parent.containsLayers()) throw Error('detached child still counted');
  parent.addLayer(child);
  if(!parent.containsLayers()) throw Error('reinserted child not counted');
  empty.removeFromParent();
  if(page.layers().count()!==1) throw Error('empty not detached');
 }`]]))
 const e=new Editor(d);const before=encodeDocumentBinary(e.authoredDocument);let run
 try{run=await openPlugin(e,bundle,{command:'run'});expect(e.authoredDocument.nodes[empty.id]).toBeUndefined();expect(e.authoredDocument.nodes[parent.id].children).toEqual([child.id]);run.close();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}finally{run?.close();e.dispose()}
})
