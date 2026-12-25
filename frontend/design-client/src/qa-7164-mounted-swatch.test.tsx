// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect,test} from 'vitest'
import {blank,defaultTextStyle,node,paint,validateDocument} from './model'
import {emptySystem} from './design-system'
import {applyAssetTextStyle,type Typography} from './sketch-shared-style'
import {interfacePreference} from './interface-preference'
import {Editor} from './engine'
import {SelectionColorsPanel} from './SelectionColorsPanel'
import {PendingEditContext} from './pending-edit-context'
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
const cases=[
 {name:'typography only',value:{...defaultTextStyle(),fontSize:24},run:'#ff0000'},
 {name:'includeColor false',value:{...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:false},run:'#ff0000'},
 {name:'local rich text override',value:{...defaultTextStyle(),fontSize:24,color:'#112233',includeColor:true},run:'#ff0000'},
] satisfies {name:string;value:Typography;run:string}[]
test.each(cases)('#7164 mounted $name swatch allows local edit without losing typography',async ({value,run})=>{
 interfacePreference.set({uiMode:'sketch',locale:'en'})
 const d=blank('Text style ownership UI');d.schemaVersion=43;d.designSystem=emptySystem()
 const t=node('text',0,0,120,40);t.text='Hello';t.fills=[paint('#445566')]
 const b=node('rectangle',150,0,40,40);b.fills=[paint('#123456')]
 d.nodes={[t.id]:t,[b.id]:b};d.pages[0].children=[t.id,b.id]
 d.designSystem.styles.body={name:'Body',kind:'text',value}
 applyAssetTextStyle(d,t,'body',value);t.styleRefs={textStyle:'body'}
 t.textRuns=[{start:0,end:5,color:run}];validateDocument(d)
 const e=new Editor(d);e.select([t.id,b.id]);const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 try {
  await act(async()=>root.render(<PendingEditContext.Provider value={e}><SelectionColorsPanel editor={e}/></PendingEditContext.Provider>))
  const row=host.querySelector<HTMLElement>('[data-selection-color="#ff0000"]')
  expect(row).not.toBeNull()
  const linked=row!.querySelector('.linked-color')
  const field=row!.querySelector<HTMLInputElement>('input[type="text"]')
  expect.soft(linked).toBeNull();expect.soft(field).not.toBeNull()
  if(field){
   await act(async()=>{field.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'00ff00');field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))})
  }else{
   // A wrong reference badge removes the local input. Exercise the actual offered detach control.
   const detach=[...row!.querySelectorAll<HTMLButtonElement>('button')].find(x=>x.getAttribute('aria-label')?.toLowerCase().includes('local'))
   expect(detach,'linked row must provide a detach action').toBeDefined()
   if(detach)await act(async()=>detach.click())
  }
  const next=e.authoredDocument.nodes[t.id]
  expect.soft(next.styleRefs?.textStyle).toBe('body')
  expect.soft(next.fontSize).toBe(24)
  expect.soft(next.textRuns?.[0].color).toBe('#00ff00')
 }finally{await act(async()=>root.unmount());e.dispose();host.remove();interfacePreference.reset()}
})
