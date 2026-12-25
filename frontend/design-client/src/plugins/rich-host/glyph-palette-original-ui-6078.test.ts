import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {unzipSync,strFromU8} from 'fflate'
import {SourceTextModule} from 'node:vm'
import {expect,test,vi} from 'vitest'
import {Editor} from '../../engine'
import {blank} from '../../model'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {installDom,createTestDom,VirtualConsole,type TestDom} from '../../test-dom'
import {pluginBundleFromZip,pluginBundleFromFiles,openPlugin} from './index'
const archive=process.env.FUTUREOX_GLYPH_ARCHIVE
for(const route of ['zip','folder'])test.skipIf(!archive||typeof SourceTextModule!=='function')('original Glyph Palette offline UI drives actual Sketch host via '+route,async()=>{
 const globalDom=installDom(['DOMParser'])
 const editor=new Editor(blank('Glyph actual UI'))
 const original=readFileSync(archive!)
 expect(createHash('sha256').update(original).digest('hex')).toBe('6e81d0009841795c65b37eff3105e005ed3157ff3d55f78fb745742d63dd744d')
 const files=Object.entries(unzipSync(original)).filter(([n])=>!n.endsWith('/')).map(([name,bytes])=>({name,webkitRelativePath:name,size:bytes.length,text:async()=>strFromU8(bytes),arrayBuffer:async()=>bytes.slice().buffer}))
 const bundle=await (route==='zip'?pluginBundleFromZip(original):pluginBundleFromFiles(files))
 const pendingHost: any[]=[],pendingUI:any[]=[]
 const run=await openPlugin(editor,bundle,{command:'openPlugin',onPostMessage:m=>pendingUI.push(m)})
 let dom:TestDom|undefined
 try{
  const html=run.ui?.html??''
  expect(html.includes('data-futureox-glyph-offline="1"')).toBe(true)
  const panelId=JSON.parse(/var panelId=("sketch-panel-\d+")/.exec(html)![1])
  dom=createTestDom(html,{url:'https://plugin.local/',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:new VirtualConsole()})
  const w=dom.window as any
  const blocked:string[]=[]
  w.fetch=(url:any)=>{blocked.push(String(url));return Promise.reject(new Error('network disallowed'))}
  // Supply viewport geometry only: JSDOM has no layout engine. Original Svelte rendering,
  // Iconify offline fetch, SVG payloads and Sketch host operations remain unmodified.
  for(const key of ['clientWidth','offsetWidth'])Object.defineProperty(w.HTMLElement.prototype,key,{configurable:true,get(){return 480}})
  for(const key of ['clientHeight','offsetHeight'])Object.defineProperty(w.HTMLElement.prototype,key,{configurable:true,get(){return 320}})
  w.HTMLElement.prototype.getBoundingClientRect=function(){return {x:0,y:0,top:0,left:0,right:480,bottom:320,width:480,height:320,toJSON(){return this}}}
  w.ResizeObserver=class{constructor(private cb:any){} observe(target:any){queueMicrotask(()=>this.cb([{target,contentRect:target.getBoundingClientRect(),borderBoxSize:[{inlineSize:480,blockSize:320}],contentBoxSize:[{inlineSize:480,blockSize:320}]}]))} unobserve(){} disconnect(){}}
  w.IntersectionObserver=class{observe(){} unobserve(){} disconnect(){}}
  w.postMessage=(data:any)=>{const value=data?.pluginMessage;if(value?.__futureoxSketchPanel) pendingHost.push(value)}
  const scripts=[...w.document.querySelectorAll('script')]
  for(const script of scripts){if(script.src)throw new Error('unexpected external script '+script.src);if(script.type==='module'){const mod=new SourceTextModule(script.textContent,{context:dom.getInternalVMContext(),initializeImportMeta:meta=>{meta.url='https://plugin.local/index.html'}});await mod.link(()=>{throw new Error('unexpected external ES module import')});await mod.evaluate()}else w.eval(script.textContent)}
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'))
  const pump=async(ms:number)=>{
   const end=Date.now()+ms
   while(Date.now()<end){
    while(pendingHost.length){const m=pendingHost.shift();const p=m.__futureoxSketchPanel;await run.deliver(m)}
    while(pendingUI.length){const m=pendingUI.shift();const p=m.__futureoxSketchPanel;w.dispatchEvent(new w.MessageEvent('message',{data:{pluginMessage:m}}))}
    await new Promise(r=>setTimeout(r,20))
   }
  }
  await pump(1500)
  const no=[...w.document.querySelectorAll('button')].find((b:any)=>b.textContent.trim()==='No') as HTMLButtonElement|undefined
  if(no){no.click();await pump(250)}
  const search=w.document.querySelector('#search')
  if(search){search.value='favorite';search.dispatchEvent(new w.Event('input',{bubbles:true}));await pump(800)}
  expect(blocked).toEqual([])
  const icon=[...w.document.querySelectorAll('iconify-icon')].find((n:any)=>n.getAttribute('icon')==='material-symbols:favorite-rounded'&&n.querySelector('svg')) as HTMLElement|undefined
  expect(Boolean(icon),'real result grid rendered favorite-rounded').toBe(true)
  const before=encodeDocumentBinary(editor.authoredDocument)
  icon!.dispatchEvent(new w.MouseEvent('click',{bubbles:true,button:0}))
  await pump(1200)
  const nodes=Object.values(editor.authoredDocument.nodes)
  expect(nodes.some(n=>n.name==='material-symbols/favorite-rounded')).toBe(true)
  expect(nodes.some(n=>n.kind==='vector')).toBe(true)
  const after=encodeDocumentBinary(editor.authoredDocument)
  expect(after).not.toEqual(before)
  expect(blocked).toEqual([])
  editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
 }finally{run.close();editor.dispose();dom?.window.close();globalDom.window.close();vi.unstubAllGlobals()}
},30000)
