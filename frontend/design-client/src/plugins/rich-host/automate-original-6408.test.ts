import {readFileSync,appendFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {unzipSync,strFromU8} from 'fflate'
import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,pluginBundleFromZip,pluginBundleFromFiles} from './index'
const archive=process.env.FUTUREOX_SKETCH_AUTOMATE_ARCHIVE
const raw=archive?readFileSync(archive):new Uint8Array()
if(archive)expect(createHash('sha256').update(raw).digest('hex')).toBe('66286945abc4cd556326eaccc99367367eac64476676a9b044d5a0b202afe271')
const prefix='Automate-Sketch-4cc9ccf72052dc39f976ffdbc7aca3df2ada5738/automate-sketch.sketchplugin/'
const entries=Object.entries(archive?unzipSync(raw):{}).filter(([n])=>n.startsWith(prefix)&&!n.endsWith('/')).map(([n,b])=>[n.slice(prefix.length),b] as const)
const commands=['unlock_all_layers','select_all_hidden_layers','select_all_child_layers','select_parent_groups','select_layers_by_type_group','select_layers_by_type_text','select_layers_by_type_shape']
for(const route of ['zip','directory'] as const)test.skipIf(!archive)('actual original Automate Sketch subsequent seven local selection/locking commands '+route,async()=>{
 const bundle=await (route==='zip'?pluginBundleFromZip(raw):pluginBundleFromFiles(entries.map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.slice().buffer}))))
 const rows=[]
 for(const command of commands){
  const d=blank('Automate extra'),frame=node('frame',0,0,400,400),g=node('group',20,20,160,160),a=node('rectangle',0,0,30,30),z=node('rectangle',0,60,30,30),h=node('rectangle',200,200,30,30),outside=node('rectangle',500,50,30,30),t=node('text',20,110,90,20)
  frame.name='Board';g.name='Group';a.name='A';z.name='Below';h.name='Hidden';h.visible=false;outside.name='Outside';outside.locked=true;t.name='Text'
  for(const n of [frame,g,a,z,h,outside,t])d.nodes[n.id]=n
  g.children=[a.id,z.id,t.id];frame.children=[g.id,h.id];d.pages[0].children=[frame.id,outside.id]
  const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument)
  if(command==='unlock_all_layers'||command==='select_all_hidden_layers'||command==='select_layers_by_type_group')e.select([]);else if(command==='select_parent_groups')e.select([a.id,z.id]);else e.select([g.id])
  let run,err='',outcome=false,attempts=0,promptCount=0,changed=false
  const options={command,fetch:async()=>{attempts++;throw Error('External network/telemetry blocked')},onPromptInput:async()=>{promptCount++;return {cancelled:true as const}}}
  try{
   run=await openPlugin(e,bundle,options)
   const selection=e.state.selection
   const exact=(ids:string[])=>selection.length===ids.length&&ids.every(id=>selection.includes(id))
   outcome=command==='unlock_all_layers'?e.authoredDocument.nodes[outside.id].locked!==true:
    command==='select_all_hidden_layers'?exact([h.id]):
    command==='select_all_child_layers'?exact([a.id,z.id,t.id]):
    command==='select_parent_groups'?exact([g.id]):
    command==='select_layers_by_type_group'?exact([g.id]):
    command==='select_layers_by_type_text'?exact([t.id]):
    exact([a.id,z.id])
   changed=!Buffer.from(before).equals(Buffer.from(encodeDocumentBinary(e.authoredDocument)))
   if(command!=='unlock_all_layers')expect(changed).toBe(false)
   if(outcome&&changed){run.close();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}
  }catch(error){err=String(error);outcome=false}
  finally{rows.push({command,outcome,err,changed,selection:e.state.selection,attempts,promptCount,logs:run?.logs,closed:run?.closed});run?.close();e.dispose()}
 }
 if(process.env.QA_AUTOMATE_EXTRA_OUTPUT)appendFileSync(process.env.QA_AUTOMATE_EXTRA_OUTPUT,JSON.stringify({route,rows})+'\n')
 console.log('RESULTS',JSON.stringify(rows))
 expect(rows.every(r=>r.outcome)).toBe(true)
},120000)
