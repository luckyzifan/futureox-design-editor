import {readFileSync,appendFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {unzipSync,strFromU8} from 'fflate'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,defaultTextStyle,validateDocument} from '../../model'
import {setSketchFrameAdjustsContent,sketchFrameAdjustsContent} from '../../sketch-frame-resize'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromZip,pluginBundleFromFiles} from './index'
const archive=process.env.FUTUREOX_SKETCH_AUTOMATE_ARCHIVE
const raw=archive?readFileSync(archive):new Uint8Array()
if(archive)expect(createHash('sha256').update(raw).digest('hex')).toBe('66286945abc4cd556326eaccc99367367eac64476676a9b044d5a0b202afe271')
const prefix='Automate-Sketch-4cc9ccf72052dc39f976ffdbc7aca3df2ada5738/automate-sketch.sketchplugin/'
const entries=Object.entries(archive?unzipSync(raw):{}).filter(([n])=>n.startsWith(prefix)&&!n.endsWith('/')).map(([n,b])=>[n.slice(prefix.length),b] as const)
const cases=([true,false] as const).map(v=>({command:'toggle_adjust_content_on_resize',initial:v,expected:!v}))
for(const route of ['zip','directory'] as const)test.skipIf(!archive)('original Automate letter spacing and frame-resize toggle '+route,async()=>{
 const bundle=await (route==='zip'?pluginBundleFromZip(raw):pluginBundleFromFiles(entries.map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.slice().buffer}))))
 const rows=[]
 for(const item of cases){
  const d=blank('Automate style and resize'),a=node('text',0,0,250,40),b=node('rectangle',0,70,20,20),f=node('frame',200,100,200,200),child=node('rectangle',20,20,50,50)
  a.text='Hello 中文';a.textStyle={...defaultTextStyle(),letterSpacing:typeof item.initial==='number'?item.initial:0};f.children=[child.id]
  d.nodes=Object.fromEntries([a,b,f,child].map(n=>[n.id,n]));d.pages[0].children=[a.id,b.id,f.id]
  if(typeof item.initial==='boolean')setSketchFrameAdjustsContent(d,f,item.initial)
  const ed=new Editor(d),before=encodeDocumentBinary(ed.authoredDocument);ed.select(typeof item.initial==='boolean'?[f.id,b.id]:[a.id,b.id]);let run;let error='',ok=false
  try{
   run=await openPlugin(ed,bundle,{command:item.command,fetch:async()=>{throw Error('Network blocked')},onPromptInput:async()=>({cancelled:true})});run.close()
   const doc=ed.authoredDocument
   if(typeof item.initial==='number'){expect(doc.nodes[a.id].textStyle?.letterSpacing).toBeCloseTo(item.expected as number,7);expect(doc.nodes[a.id].text).toBe(a.text)}
   else{expect(sketchFrameAdjustsContent(doc,doc.nodes[f.id])).toBe(item.expected);expect(doc.nodes[child.id]).toEqual(child)}
   expect(doc.nodes[b.id]).toEqual(b)
   const fd=encodeDocumentBinary(doc);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
   ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before);ed.redo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(fd)
   ok=true
  }catch(e){error=String(e)}
  finally{rows.push({...item,ok,error,unchanged:Buffer.from(encodeDocumentBinary(ed.authoredDocument)).equals(Buffer.from(before))});run?.close();ed.dispose()}
 }
 if(process.env.QA_AUTOMATE_EXTRA_OUTPUT)appendFileSync(process.env.QA_AUTOMATE_EXTRA_OUTPUT,JSON.stringify({route,rows})+'\n')
 expect(rows.every(r=>r.ok)).toBe(true)
},120000)
