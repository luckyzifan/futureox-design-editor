// @vitest-environment jsdom
import { act } from 'react'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { KnowledgeSection } from './SettingsSections'
import { interfacePreference } from '../interface-preference'
import { installTestGlobals } from '../test-dom'
const seed='Existing draft—保留'
for(const locale of ['zh-CN','en'] as const)for(const scenario of ['within180001','limit200000','cjk200000','over210010','byte-limit'] as const){
 test(`#6014 knowledge import ${locale} ${scenario}`,async()=>{
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
  interfacePreference.set({locale})
  const notify=vi.fn(),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
  const reader=vi.spyOn(FileReader.prototype,'readAsText')
  const text=scenario==='within180001'?'a'.repeat(180000)+'Z':scenario==='limit200000'?'b'.repeat(199999)+'Z':scenario==='cjk200000'?'规'.repeat(199999)+'终':scenario==='over210010'?'c'.repeat(210009)+'Z':'d'.repeat(800004)
  const rejected=scenario==='over210010'||scenario==='byte-limit'
  try{
   await act(async()=>root.render(<KnowledgeSection onNotify={notify}/>))
   const draft=mount.querySelector<HTMLTextAreaElement>('textarea')!,title=mount.querySelector<HTMLInputElement>('.agent-settings-grid input')!
   await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(draft,seed);draft.dispatchEvent(new Event('input',{bubbles:true}))
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(title,'Keep title');title.dispatchEvent(new Event('input',{bubbles:true}))
   })
   const input=mount.querySelector<HTMLInputElement>('input[type=file]')!
   const file=new File([text],'spec.md',{type:'text/markdown'})
   await act(async()=>{Object.defineProperty(input,'files',{configurable:true,value:[file]});input.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,60))})
   if(rejected){
    expect(draft.value.length).toBe(seed.length);expect(draft.value).toBe(seed);expect(title.value).toBe('Keep title')
    expect(notify).toHaveBeenCalledWith('error',expect.any(String))
    if(scenario==='byte-limit')expect(reader).not.toHaveBeenCalled()
   }else{
    expect(draft.value.length).toBe(text.length);expect(draft.value.slice(-1)).toBe(text.slice(-1))
    expect(notify.mock.calls.filter(c=>c[0]==='error')).toHaveLength(0)
   }
  }finally{await act(async()=>root.unmount());mount.remove();reader.mockRestore();interfacePreference.reset();vi.unstubAllGlobals()}
 })
}

test('#6014 imports 200000 chars then stores all bytes through the actual knowledge host', async () => {
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
  interfacePreference.set({locale:'en'})
  const folder=mkdtempSync(join(tmpdir(),'futureox-kb-6014-')),storePath=join(folder,'knowledge.json')
  const {createDesignKnowledgeHost}=await import('../../../design-desktop/src/knowledge-host.mjs')
  const host=createDesignKnowledgeHost({storePath})
  Object.defineProperty(window,'coreDesktop',{configurable:true,value:{version:1,designKnowledge:host}})
  const add=vi.spyOn(host,'add'),notify=vi.fn(),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
  const suffix='UniqueTail6014'
  const text='a'.repeat(200000-suffix.length)+suffix
  try{
   await act(async()=>root.render(<KnowledgeSection onNotify={notify}/>))
   const input=mount.querySelector<HTMLInputElement>('input[type=file]')!
   const draft=mount.querySelector<HTMLTextAreaElement>('textarea')!
   await act(async()=>{Object.defineProperty(input,'files',{configurable:true,value:[new File([text],'full.md',{type:'text/markdown'})]});input.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,50))})
   expect(draft.value.length).toBe(200000)
   const button=[...mount.querySelectorAll<HTMLButtonElement>('button')].find(btn=>btn.textContent==='Add to Knowledge Base')!
   await act(async()=>{button.click();await new Promise(r=>setTimeout(r,30))})
   expect(add).toHaveBeenCalledTimes(1)
   const result=await host.list()
   expect(result.status).toBe('ok')
   if(result.status!=='ok')throw new Error('expected ok')
   expect(result.docs[0].charCount).toBe(200000)
   const persisted=JSON.parse(readFileSync(storePath,'utf8'))
   expect(persisted.docs[0].content).toBe(text)
   // Manual oversized text must not bypass the same document limit either.
   const title=mount.querySelector<HTMLInputElement>('.agent-settings-grid input')!
   await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(title,'Too long');title.dispatchEvent(new Event('input',{bubbles:true}))
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(draft,'b'.repeat(200001));draft.dispatchEvent(new Event('input',{bubbles:true}))
   })
   await act(async()=>{button.click();await new Promise(r=>setTimeout(r,10))})
   expect(add).toHaveBeenCalledTimes(1)
   expect(draft.value.length).toBe(200001)
   expect(notify).toHaveBeenCalledWith('error',expect.any(String))
  }finally{await act(async()=>root.unmount());mount.remove();Reflect.deleteProperty(window,'coreDesktop');interfacePreference.reset();vi.unstubAllGlobals();vi.restoreAllMocks();rmSync(folder,{recursive:true,force:true})}
})
for(const kind of ['read-error','superseded-read','manual-draft-change'] as const){
 test(`#6014 ${kind} retains current knowledge draft`,async()=>{
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
  interfacePreference.set({locale:'en'})
  const notify=vi.fn(),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
  let pending: FileReader|undefined
  const original=FileReader.prototype.readAsText
  vi.spyOn(FileReader.prototype,'readAsText').mockImplementation(function(this:FileReader,blob:Blob,encoding?:string){
   if((blob as File).name==='slow.md'){pending=this;return}
   return original.call(this,blob,encoding)
  })
  try{
   await act(async()=>root.render(<KnowledgeSection onNotify={notify}/>))
   const input=mount.querySelector<HTMLInputElement>('input[type=file]')!,draft=mount.querySelector<HTMLTextAreaElement>('textarea')!
   const type=async(s:string)=>{await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(draft,s);draft.dispatchEvent(new Event('input',{bubbles:true}))})}
   const pick=async(name:string,content:string)=>{await act(async()=>{Object.defineProperty(input,'files',{configurable:true,value:[new File([content],name)]});input.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,40))})}
   await type(seed);await pick('slow.md','old file')
   expect(pending).toBeDefined()
   if(kind==='read-error'){
    await act(async()=>{pending!.dispatchEvent(new ProgressEvent('error'))})
    expect(draft.value).toBe(seed);expect(notify).toHaveBeenCalledWith('error',expect.any(String))
   }else{
    if(kind==='superseded-read')await pick('new.md','New file content')
    else await type('Author typed new draft')
    // Controlled completion for a delayed read: the handler is the actual product one.
    Object.defineProperty(pending!,'result',{configurable:true,value:'STALE'})
    await act(async()=>{pending!.dispatchEvent(new ProgressEvent('load'))})
    expect(draft.value).toBe(kind==='superseded-read'?'New file content':'Author typed new draft')
   }
  }finally{await act(async()=>root.unmount());mount.remove();interfacePreference.reset();vi.unstubAllGlobals();vi.restoreAllMocks()}
 })
}
