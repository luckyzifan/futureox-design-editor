// @vitest-environment jsdom
import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect,vi} from 'vitest'
import { installTestGlobals } from './test-dom'
import {useNavigationZoom} from './kernel/use-navigation-zoom'
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
test.each([{name:'inward',old:2,disabled:.5,next:.55,dir:'in'}, {name:'outward',old:.5,disabled:2,next:1.9,dir:'out'}] as const)('#6563 real React reenable first $name wheel uses disabled baseline and settles',async config=>{
 const pending=new Map<number,FrameRequestCallback>();let nextId=0,now=0
 installTestGlobals({
  requestAnimationFrame:(f:FrameRequestCallback)=>{pending.set(++nextId,f);return nextId},
  cancelAnimationFrame:(id:number)=>pending.delete(id),
 })
 vi.spyOn(performance,'now').mockImplementation(()=>now)
 Object.defineProperty(document,'hidden',{configurable:true,value:false})
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 let value:ReturnType<typeof useNavigationZoom>
 function Harness({zoom,enabled,x=0}:{zoom:number,enabled:boolean,x?:number}){value=useNavigationZoom({x,y:0,zoom},'doc',enabled,true);return <span>{String(value.active)}/{String(value.zoomingIn)}/{String(value.zoomingOut)}</span>}
 const render=async(zoom:number,enabled=true,x=0)=>{await act(async()=>root.render(<Harness zoom={zoom} enabled={enabled} x={x}/>))}
 const frame=async(t:number)=>{now=t;await act(async()=>{const callbacks=[...pending.values()];pending.clear();callbacks.forEach(f=>f(now))})}
 try{
  await render(config.old);expect(value!.active).toBe(false)
  await render(config.disabled,false);expect(value!.active).toBe(false);expect(pending.size).toBe(0)
  await render(config.next);expect(value!.active).toBe(true);expect(value!.zoomingIn).toBe(config.dir==='in');expect(value!.zoomingOut).toBe(config.dir==='out')
  expect(pending.size).toBe(1);await frame(160);await frame(176)
  expect(value!.active).toBe(false);expect(pending.size).toBe(0)
  await render(config.next,false,40);await render(config.next,true,41);expect(value!.active).toBe(true);expect(value!.zoomingIn).toBe(false);expect(value!.zoomingOut).toBe(false)
  await frame(336);await frame(352);expect(value!.active).toBe(false);expect(pending.size).toBe(0)
 }finally{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();delete (document as unknown as Record<string,unknown>).hidden}
})
