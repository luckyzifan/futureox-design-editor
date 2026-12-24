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
  const selects=[...document.querySelectorAll<HTMLSelectElement>('.plugin-codegen select')]
  // #5768 adds a language selector next to Format and units when the manifest
  // declares more than one codegen language.
  expect(selects).toHaveLength(3);expect(document.querySelector('.plugin-codegen')?.textContent).not.toContain('Excluded HTML option')
  const language=selects.find(s=>s.parentElement?.textContent?.includes('Code generation language'))!
  expect([...language.options].map(option=>option.value)).toEqual(['css','html']);expect(language.value).toBe('css')
  const format=selects.find(s=>s.parentElement?.textContent?.includes('Format'))!,unit=selects.find(s=>s.parentElement?.textContent?.includes('units'))!
  expect(format.value).toBe('compact')
  for(const [select,value,code] of [[format,'pretty','PIXEL/pretty'],[unit,'SCALED','SCALED/pretty'],[format,'compact','SCALED/compact']] as const){
   await act(async()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}))});await observe(code);expect(select.value).toBe(value)
  }
  expect(current.authoredDocument).toBe(before);expect(current.canUndo).toBe(false)
 }finally{await act(async()=>root.render(null));current.dispose()}
})
