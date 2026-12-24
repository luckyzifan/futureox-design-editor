// @vitest-environment jsdom
import { act,useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect,test } from 'vitest'
import { Editor } from './engine'
import { blank,node,stroke } from './model'
import { PendingEditContext } from './pending-edit-context'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { interfacePreference } from './interface-preference'
import { profilePreset } from './stroke-profile'
import { installTestGlobals } from './test-dom'
import { vi } from 'vitest'
for(const mode of ['figma','sketch'] as const)for(const locale of ['en','zh-CN'] as const)test('width point position keyboard focus survives edits '+mode+' '+locale,async()=>{
 installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
 localStorage.clear();interfacePreference.reset();interfacePreference.set({uiMode:mode,locale})
 const d=blank('Stroke width point'),line=node('line',0,0,120,1)
 line.strokes=[{...stroke('#303344',4),widthProfile:profilePreset('spindle',false)}];d.nodes[line.id]=line;d.pages[0].children=[line.id]
 const e=new Editor(d);e.select([line.id]);const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 function Panel(){const doc=useSyncExternalStore(e.subscribe,()=>e.state.doc);return <PendingEditContext.Provider value={e}><StrokeProfilePanel n={doc.nodes[line.id]} index={0} editor={e} update={(fn,label)=>e.updateProperties([line.id],fn,label)}/></PendingEditContext.Provider>}
 try{
  await act(async()=>root.render(<Panel/>))
  const find=()=>host.querySelector<HTMLInputElement>(`input[aria-label="${locale==='en'?'Position 2 (%)':'位置 2 (%)'}"]`)!
  const input=find();expect(input).not.toBeNull();await act(async()=>input.focus())
  const before=e.state.doc.nodes[line.id].strokes[0].widthProfile![1].position
  await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true})))
  const after=e.state.doc.nodes[line.id].strokes[0].widthProfile![1].position
  const same=find()===input,focus=document.activeElement===input
  expect(after).toBeCloseTo(before+.001,6)
  if(same&&focus){await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true})));expect(e.state.doc.nodes[line.id].strokes[0].widthProfile![1].position).toBeCloseTo(before+.002,6)}
  expect(same).toBe(true);expect(focus).toBe(true)
  await act(async()=>e.undo());expect(e.state.doc.nodes[line.id].strokes[0].widthProfile![1].position).toBeCloseTo(before+.001,6)
  await act(async()=>e.undo());expect(e.state.doc.nodes[line.id].strokes[0].widthProfile![1].position).toBeCloseTo(before,6)
 }finally{await act(async()=>root.unmount());e.dispose();interfacePreference.reset();host.remove();vi.unstubAllGlobals()}
},60000)
