// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Root } from 'react-dom/client'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from '../figma-dev-mode'
import { PluginPanel } from './PluginPanel'
let root:Root, mount:HTMLDivElement, dom:{window:Window & typeof globalThis}
beforeEach(async()=>{
 dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://design.invalid/'})
 for(const name of ['window','document','navigator','HTMLElement','Node','Event','KeyboardEvent','MouseEvent'])vi.stubGlobal(name,name==='window'?dom.window:dom.window[name as 'document'])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 const {createRoot}=await import('react-dom/client');mount=document.createElement('div');document.body.append(mount);root=createRoot(mount)
})
afterEach(async()=>{await act(async()=>root.unmount());interfacePreference.reset();resetFigmaDevMode();vi.unstubAllGlobals();dom.window.close()})
test('mounted select choices regenerate code, preserve unit choices, and retain read-only FD',async()=>{
 interfacePreference.set({locale:'en',uiMode:'figma'});setFigmaDevMode(true)
 const grant='00000000-0000-4000-8000-000000000001'
 const manifestText=JSON.stringify({name:'Select sample',id:'5659',api:'1.0.0',main:'code.js',editorType:['dev'],capabilities:['codegen'],codegenLanguages:[{label:'CSS',value:'css'},{label:'HTML',value:'html'}],codegenPreferences:[
  {itemType:'select',propertyName:'format',label:'Format',options:[{label:'Compact',value:'compact',isDefault:true},{label:'Pretty',value:'pretty'}]},
  {itemType:'select',propertyName:'excluded',label:'Excluded HTML option',includedLanguages:['html'],options:[{label:'Off',value:'off'}]},
  {itemType:'unit',scaledUnit:'Rem',defaultScaleFactor:16}
 ]})
 const desktop={plugins:{list:async()=>({status:'ok' as const,plugins:[{grant,manifestText}]}),read:async()=>({status:'ok' as const,files:{'code.js':`figma.codegen.on('generate',({codegenPreferences:p})=>[{language:'PLAINTEXT',code:p.unit+'/'+p.customSettings.format}])`}}),closeUi:async()=>({status:'ok' as const}),onUiMessage:()=>()=>{},onUiClosed:()=>()=>{}}} as unknown as DesktopBridge
 const {Editor}=await import('../engine');const {blank,node}=await import('../model')
 const doc=blank('Select UI');const shape=node('rectangle',0,0,40,50);doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id];const current=new Editor(doc);current.select([shape.id]);const before=current.authoredDocument
 try{
  await act(async()=>{root.render(<PluginPanel editor={current} desktop={desktop} onClose={()=>{}}/>)})
  let launch:HTMLButtonElement|undefined
  await vi.waitFor(async()=>{await act(async()=>{await Promise.resolve()});launch=[...document.querySelectorAll('button')].find(button=>button.textContent==='Generate code');expect(launch,document.body.textContent??'').toBeDefined()},{timeout:6000})
  await act(async()=>{launch!.click()})
  const observe=async(code:string)=>vi.waitFor(async()=>{await act(async()=>{await Promise.resolve()});expect(document.querySelector('.plugin-codegen code')?.textContent).toBe(code)},{timeout:6000})
  await observe('PIXEL/compact')
  const triggers=[...document.querySelectorAll<HTMLButtonElement>('.plugin-codegen [role="combobox"]')]
  expect(document.querySelectorAll('.plugin-codegen select')).toHaveLength(0)
  // #5768 adds a language selector next to Format and units when the manifest
  // declares more than one codegen language.
  expect(triggers).toHaveLength(3);expect(document.querySelector('.plugin-codegen')?.textContent).not.toContain('Excluded HTML option')
  const language=triggers.find(s=>s.getAttribute('aria-label')==='Code generation language')!
  expect(language.dataset.value).toBe('css')
  await act(async()=>{language.click()})
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map(option=>option.dataset.value)).toEqual(['css','html'])
  await act(async()=>{language.click()})
  const format=triggers.find(s=>s.getAttribute('aria-label')==='Format')!,unit=triggers.find(s=>s.getAttribute('aria-label')==='Code generation units')!
  expect(format.dataset.value).toBe('compact')
  for(const [trigger,value,code] of [[format,'pretty','PIXEL/pretty'],[unit,'SCALED','SCALED/pretty'],[format,'compact','SCALED/compact']] as const){
   await act(async()=>{trigger.click()})
   await act(async()=>{
    const option=[...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(item=>item.dataset.value===value)!
    expect(option).toBeTruthy()
    option.click()
   })
   await observe(code);expect(trigger.dataset.value).toBe(value)
  }
  expect(current.authoredDocument).toBe(before);expect(current.canUndo).toBe(false)
 }finally{await act(async()=>root.render(null));current.dispose()}
})
