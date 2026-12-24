// @vitest-environment jsdom
import { act,useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect,test,vi } from 'vitest'
import {Editor} from './engine'
import {blank,node,stroke} from './model'
import {PendingEditContext} from './pending-edit-context'
import {StrokeProfilePanel} from './StrokeProfilePanel'
import {interfacePreference} from './interface-preference'
import {profilePreset} from './stroke-profile'
import {installTestGlobals} from './test-dom'
for(const mode of ['figma','sketch'] as const)test('width point scrub is not canceled on first change '+mode,async()=>{
 // Deterministic capture fallback; no pointer-lock or physical-frame claim.
 installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:undefined})
 localStorage.clear();interfacePreference.reset();interfacePreference.set({uiMode:mode,locale:'en'})
 const d=blank('Stroke scrub'),line=node('line',0,0,120,1)
 line.strokes=[{...stroke('#303344',4),widthProfile:profilePreset('spindle',false)}];d.nodes[line.id]=line;d.pages[0].children=[line.id]
 const e=new Editor(d);e.select([line.id]);const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 function Panel(){const doc=useSyncExternalStore(e.subscribe,()=>e.state.doc);return <PendingEditContext.Provider value={e}><StrokeProfilePanel n={doc.nodes[line.id]} index={0} editor={e} update={(fn,label)=>e.updateProperties([line.id],fn,label)}/></PendingEditContext.Provider>}
 const pointer=(target:EventTarget,type:string,x:number)=>{const ev=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:20});Object.defineProperties(ev,{pointerId:{value:11},isPrimary:{value:true},pointerType:{value:'mouse'}});target.dispatchEvent(ev)}
 try{
  await act(async()=>root.render(<Panel/>))
  const find=()=>host.querySelectorAll<HTMLElement>('.profile-point')[1].querySelector<HTMLElement>('.number-scrub')!
  const handle=find(),pos=()=>e.state.doc.nodes[line.id].strokes[0].widthProfile![1].position
  const before=pos()
  await act(async()=>pointer(handle,'pointerdown',100))
  expect(e.interactionActive).toBe(true)
  await act(async()=>pointer(document,'pointermove',110))
  const first=pos(),same=find()===handle,active=e.interactionActive
  expect(first).toBeGreaterThan(before);expect(same).toBe(true);expect(active).toBe(true)
  await act(async()=>pointer(document,'pointermove',120))
  expect(pos()).toBeGreaterThan(first)
  await act(async()=>pointer(document,'pointerup',120))
  expect(e.interactionActive).toBe(false);expect(pos()).toBeGreaterThan(first);expect(e.canUndo).toBe(true)
  await act(async()=>e.undo());expect(pos()).toBeCloseTo(before,6)
 }finally{await act(async()=>root.unmount());e.dispose();interfacePreference.reset();host.remove();vi.unstubAllGlobals()}
},60000)
