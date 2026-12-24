import {readFileSync,appendFileSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {unzipSync,strFromU8} from 'fflate'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint} from '../../model'
import {setSketchNodeBinding} from '../../sketch-node-bindings'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromZip,pluginBundleFromFiles} from './index'
const archive=process.env.FUTUREOX_SKETCH_AUTOMATE_ARCHIVE
const raw=archive?readFileSync(archive):new Uint8Array()
if(archive)expect(createHash('sha256').update(raw).digest('hex')).toBe('66286945abc4cd556326eaccc99367367eac64476676a9b044d5a0b202afe271')
const prefix='Automate-Sketch-4cc9ccf72052dc39f976ffdbc7aca3df2ada5738/automate-sketch.sketchplugin/'
const entries=Object.entries(archive?unzipSync(raw):{}).filter(([n])=>n.startsWith(prefix)&&!n.endsWith('/')).map(([n,b])=>[n.slice(prefix.length),b] as const)
const img=readFileSync(new URL('../../../../../testing/fixtures/design/io/display-p3-mid-icc.png',import.meta.url))
expect(createHash('sha256').update(img).digest('hex')).toBe('e4721be2db2983b37521e6d860e64e594b32deb24c7e667b3e1144522e6b4b9a')
const image='data:image/png;base64,'+img.toString('base64')
const commands=['select_layers_by_type_image','select_layers_by_type_slice','select_layers_by_type_exportable','select_layers_by_type_locked']
for(const route of ['zip','directory'] as const)test.skipIf(!archive)('actual original Automate select types '+route,async()=>{
 const bundle=await (route==='zip'?pluginBundleFromZip(raw):pluginBundleFromFiles(entries.map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.slice().buffer}))))
 const rows=[]
 for(const command of commands){
  const d=blank('Automate type selection'),g=node('group',0,0,320,240),bitmap=node('rectangle',0,0,40,40),shape=node('rectangle',60,0,40,40),s=node('slice',0,60,40,40),plain=node('rectangle',60,60,40,40),external=node('rectangle',400,0,40,40)
  d.schemaVersion=10
  bitmap.name='Bitmap';shape.name='Image-filled shape';s.name='Slice';plain.name='Exportable';external.name='Outside'
  bitmap.fills=[{...paint('#ffffff','image'),image,fit:'stretch'}];shape.fills=[{...paint('#ffffff','image'),image}]
  plain.exportSettings=[{id:randomUUID(),format:'png',scale:1,suffix:''}];external.exportSettings=[{id:randomUUID(),format:'svg',scale:1,suffix:''}]
  g.children=[bitmap.id,shape.id,s.id,plain.id];d.nodes=Object.fromEntries([g,bitmap,shape,s,plain,external].map(n=>[n.id,n]));d.pages[0].children=[g.id,external.id]
  setSketchNodeBinding(d,bitmap,'sketchSourceBitmap','true')
  const ed=new Editor(d),before=encodeDocumentBinary(ed.authoredDocument)
  ed.select([g.id]);let run;let error='',ok=false
  try{
   run=await openPlugin(ed,bundle,{command,fetch:async()=>{throw Error('Network blocked')},onPromptInput:async()=>({cancelled:true})})
   const want=command==='select_layers_by_type_image'?[bitmap.id]:command==='select_layers_by_type_slice'?[s.id]:command==='select_layers_by_type_exportable'?[plain.id]:[]
   ok=ed.state.selection.length===want.length&&want.every(id=>ed.state.selection.includes(id))
   expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before);expect(ed.canUndo).toBe(false)
  }catch(e){error=String(e);ok=false}
  finally{rows.push({command,ok,error,selection:ed.state.selection,unchanged:Buffer.from(encodeDocumentBinary(ed.authoredDocument)).equals(Buffer.from(before))});run?.close();ed.dispose()}
 }
 if(process.env.QA_AUTOMATE_EXTRA_OUTPUT)appendFileSync(process.env.QA_AUTOMATE_EXTRA_OUTPUT,JSON.stringify({route,rows})+'\n')
 expect(rows.every(r=>r.ok)).toBe(true)
},120000)
