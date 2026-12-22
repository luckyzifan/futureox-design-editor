// @ts-expect-error jsdom is a test-only runtime dependency.
import {JSDOM} from 'jsdom'
import {strToU8,zipSync} from 'fflate'
import {act} from 'react'
import type {Root} from 'react-dom/client'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {Editor} from '../engine'
import {blank} from '../model'
import {interfacePreference} from '../interface-preference'
import {PluginPanel} from './PluginPanel'
const {suggest,closeDiscovery,openDiscovery}=vi.hoisted(()=>{
 const suggest=vi.fn(),closeDiscovery=vi.fn()
 return {suggest,closeDiscovery,openDiscovery:vi.fn(async()=>({suggest,close:closeDiscovery}))}
})
vi.mock('./rich-host/runtime',async importOriginal=>{
 const actual=await importOriginal<typeof import('./rich-host/runtime')>()
 return {...actual,openPluginParameterDiscovery:openDiscovery}
})
let dom:JSDOM,root:Root,editor:Editor
beforeEach(async()=>{
 dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://design.invalid/'})
 for(const name of ['window','document','navigator','HTMLElement','Node','Element','Event','InputEvent','KeyboardEvent','MouseEvent','File']){
  vi.stubGlobal(name,name==='window'?dom.window:dom.window[name as 'document'])
 }
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 // React can select its legacy input shim when ReactDOM is evaluated before jsdom.
 // These inert methods match the DOM shim expected before synthetic input is used.
 Object.defineProperty(dom.window.HTMLElement.prototype,'attachEvent',{value:()=>{},configurable:true})
 Object.defineProperty(dom.window.HTMLElement.prototype,'detachEvent',{value:()=>{},configurable:true})
 const {createRoot}=await import('react-dom/client')
 const mount=document.createElement('div');document.body.append(mount);root=createRoot(mount)
 editor=new Editor(blank('Suggestion failure does not change this document'))
 suggest.mockReset();openDiscovery.mockClear();closeDiscovery.mockClear()
})
afterEach(async()=>{
 await act(async()=>root.unmount());editor.dispose();interfacePreference.reset()
 vi.unstubAllGlobals();dom.window.close()
})
async function showPrompt(locale:'en'|'zh-CN'){
 interfacePreference.set({locale})
 const source=zipSync({
  'manifest.json':strToU8(JSON.stringify({name:'Local Navigation',id:'qa.local.navigation',api:'1.0.0',main:'code.js',editorType:['figma'],parameters:[{name:'Target',key:'target'}]})),
  'code.js':strToU8('figma.on("run",()=>figma.closePlugin())'),
 })
 await act(async()=>root.render(<PluginPanel editor={editor} onClose={()=>{}}/>))
 const archive=document.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')!
 Object.defineProperty(archive,'files',{configurable:true,value:[{name:'navigation.zip',arrayBuffer:async()=>source.slice().buffer}]})
 await act(async()=>archive.dispatchEvent(new Event('change',{bubbles:true})))
 const input=document.querySelector<HTMLInputElement>('[data-testid="plugin-param-target"]')
 expect(input).toBeTruthy()
 return input!
}
test.each([['en','Suggestions are unavailable. Reopen the plugin and try again.'],['zh-CN','无法获取建议。请重新打开插件后再试。']] as const)(
 'shows a current parameter lookup failure in %s rather than a silent empty list', async(locale,hint)=>{
  suggest.mockRejectedValue(new Error('Temporary suggestion failure'))
  const before=editor.authoredDocument
  const input=await showPrompt(locale)
  await act(async()=>input.focus())
  expect(suggest).toHaveBeenCalledWith('target','',{target:''})
  expect((document.querySelector('.plugin-local-list')?.textContent ?? '')).not.toContain('undefined')
  expect([...document.querySelectorAll('[role="status"]')].map(x=>x.textContent)).toContain(hint)
  expect(editor.authoredDocument).toBe(before)
  expect(editor.canUndo).toBe(false)
  suggest.mockResolvedValue({suggestions:[{name:'Target Frame',data:{id:'frame'}}],error:null})
  await act(async()=>{input.blur();input.focus()})
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain('Target Frame')
  expect([...document.querySelectorAll('[role="status"]')].map(x=>x.textContent)).not.toContain(hint)
 },
)
