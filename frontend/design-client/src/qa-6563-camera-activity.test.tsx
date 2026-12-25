// @vitest-environment jsdom
import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect,vi} from 'vitest'
import { installTestGlobals } from './test-dom'
import {useZoomActivity,useCameraActivity} from './kernel/use-zoom-activity'
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
test.each(['zoom','pan'] as const)('#6563 real React %s equal-value reversal settles without forced render',async kind=>{
 const pending=new Map<number,FrameRequestCallback>();let next=0
 installTestGlobals({
  requestAnimationFrame:(f:FrameRequestCallback)=>{pending.set(++next,f);return next},
  cancelAnimationFrame:(id:number)=>pending.delete(id),
 })
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 let renders=0
 function Zoom({value}:{value:number}){renders++;const active=useZoomActivity(value,'doc');return <span>{String(active)}</span>}
 function Pan({value}:{value:number}){renders++;const active=useCameraActivity({x:value,y:0,zoom:1},'doc');return <span>{String(active)}</span>}
 const Component=kind==='zoom'?Zoom:Pan
 const render=async(value:number)=>{await act(async()=>root.render(<Component value={value}/>))}
 const frame=async()=>{await act(async()=>{const callbacks=[...pending.values()];pending.clear();callbacks.forEach(f=>f(0))})}
 try{
  await render(1);expect(host.textContent).toBe('false')
  await render(2);expect(host.textContent).toBe('true')
  await render(1);expect(host.textContent).toBe('true')
  const before=renders;await frame();expect(host.textContent).toBe('true')
  await frame();expect(host.textContent).toBe('false');expect(renders).toBeGreaterThan(before);expect(pending.size).toBe(0)
  await render(3);expect(host.textContent).toBe('true');await frame();await frame();expect(host.textContent).toBe('false')
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals()}
})
