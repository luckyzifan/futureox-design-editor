import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {zipSync,unzipSync,strFromU8} from 'fflate'
import {expect,test,vi} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,paint} from '../../model'
import {allParents} from '../../geometry'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {createTestDom,installDom,type TestDom} from '../../test-dom'
import {openPlugin,pluginBundleFromZip,pluginBundleFromFiles} from './index'
const archivePath=process.env.FUTUREOX_FIGMA_AUTHOR_ARCHIVE
for(const route of ['zip','directory'] as const)test.skipIf(!archivePath)('actual official Icon Drag and Drop all eight icons in both parenting modes '+route,async()=>{
 const raw=readFileSync(archivePath!)
 expect(createHash('sha256').update(raw).digest('hex')).toBe('60e1cf4a6c4676c287c199704f48fbfa625d2b7e8262f06febaa765ecc7a694d')
 const source=unzipSync(raw),prefix='plugin-samples-03131bef561eb25ee2b704e3b39e40acc70330e0/icon-drag-and-drop/'
 const entries=Object.fromEntries(['manifest.json','code.ts','ui.html'].map(k=>[k,source[prefix+k]]))
 const hostDom=installDom(['DOMParser'])
 const {compilePluginTypeScript}=await import(new URL('../../../../design-desktop/src/plugin-source.mjs',import.meta.url).href)
 const b=route==='zip'?await pluginBundleFromZip(zipSync(entries),compilePluginTypeScript):await pluginBundleFromFiles(Object.entries(entries).map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer})),compilePluginTypeScript)
 const d=blank(),frame=node('frame',100,100,400,400);frame.fills=[paint('#ffffff')];d.nodes[frame.id]=frame;d.pages[0].children=[frame.id]
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument);let run;let ui:TestDom|undefined
 try{
  run=await openPlugin(e,b,{fetch:async()=>{throw Error('External CSS/network not requested')}})
  ui=createTestDom(run.ui!.html,{runScripts:'outside-only'});const messages:Array<any>=[]
  Object.defineProperty(ui.window,'parent',{value:{postMessage:(v:any)=>messages.push(v)},configurable:true})
  for(const script of ui.window.document.querySelectorAll('script'))if(!script.src)ui.window.eval(script.textContent??'')
  const icons=Array.from(ui.window.document.querySelectorAll('.icon')) as HTMLElement[];expect(icons).toHaveLength(8)
  for(const strategy of ['page','immediate'] as const){
   const radio=ui.window.document.querySelector<HTMLInputElement>(`input[value="${strategy}"]`)!;radio.checked=true
   for(const [i,icon] of icons.entries()){
    const evt=new ui.window.MouseEvent('dragend',{bubbles:true,clientX:150,clientY:150});Object.defineProperty(evt,'view',{value:{length:1}})
    icon.dispatchEvent(evt)
    const msg=messages.at(-1)?.pluginDrop;expect(msg?.dropMetadata.parentingStrategy).toBe(strategy);expect(msg.files[0].type).toBe('image/svg+xml')
    const svg=await new Promise<string>((resolve,reject)=>{const reader=new ui!.window.FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(reader.error);reader.readAsText(msg.files[0])})
    expect(svg).toContain('<svg')
    const x=strategy==='page'?600+i*32:150+i*32,y=strategy==='page'?600:150
    const ok=await run.dispatchUiDrop({files:[{name:'content.svg',type:'image/svg+xml',base64:Buffer.from(svg).toString('base64')}]},x,y,{parentingStrategy:strategy})
    expect(ok).toBe(true)
    const id=e.state.selection[0];expect(id).toBeTruthy()
    expect(allParents(e.authoredDocument).get(id)).toBe(strategy==='page'?e.state.page:frame.id)
    const n=e.authoredDocument.nodes[id];expect([n.transform[4],n.transform[5]]).toEqual(strategy==='page'?[x,y]:[x-100,y-100])
   }
  }
  expect(messages).toHaveLength(16)
  // Explicit Page mode still ignores the parentable frame at the drop point.
  const svg=icons[0].innerHTML;expect(await run.dispatchUiDrop({files:[{name:'content.svg',type:'image/svg+xml',base64:Buffer.from(svg).toString('base64')}]},180,220,{parentingStrategy:'page'})).toBe(true)
  const pageId=e.state.selection[0];expect(allParents(e.authoredDocument).get(pageId)).toBe(e.state.page);expect(e.authoredDocument.nodes[pageId].transform.slice(4)).toEqual([180,220])
  run.close();for(let i=0;i<17;i++)e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{ui?.window.close();run?.close();e.dispose();vi.unstubAllGlobals();hostDom.window.close()}
},120000)
