import { expect, test, vi } from 'vitest'
import { NativeMotion } from './native-motion'
import type { NativeRenderBridgeApi, NativeSharedTextureFrame } from '../desktop'
const camera = {width:8,height:6,pageId:'p',view:{x:0,y:0,zoom:1}}
const tick = async () => { for(let i=0;i<12;i++) await Promise.resolve() }
function harness(enabled=true) {
  let receive!:(frame: NativeSharedTextureFrame)=>void
  const replies: ((id:number)=>void)[]=[]
  const unsubscribe=vi.fn(), report=vi.fn(), encode=vi.fn(()=> '{}')
  const frame=vi.fn((viewport: typeof camera)=>new Promise(resolve=>replies.push(frameId=>resolve({
    ...viewport,ok:true,transport:'shared-texture',frameId,
  }))))
  const stop=vi.fn(async()=>({ok:true}))
  const api={stop,motionAvailable:async()=>enabled,load:async()=>({ok:true}),frame,
    onSharedTextureFrame(callback:typeof receive) {receive=callback;return unsubscribe}}
  const canvas={hidden:true,width:8,height:6,style:{}} as HTMLCanvasElement
  const owner=new NativeMotion(api as unknown as NativeRenderBridgeApi,encode,canvas,report)
  function deliver(frameId:number, width=8, height=6) {
    const paintMotion=vi.fn(()=>true), release=vi.fn()
    receive({...camera,width,height,frameId,paintMotion,release} as unknown as NativeSharedTextureFrame)
    expect(release).toHaveBeenCalledTimes(1)
    return paintMotion
  }
  return {owner,canvas,deliver,frame,report,unsubscribe,encode,replies,stop}
}
test('motion remains unavailable without trusted native transport and never serializes the document',async()=>{
 const h=harness(false)
 h.owner.update(camera);await tick()
 expect(h.encode).not.toHaveBeenCalled()
 expect(h.frame).not.toHaveBeenCalled()
 expect(h.canvas.hidden).toBe(true)
})
test('only the latest unclipped motion frame may publish, regardless of IPC ordering',async()=>{
 const h=harness()
 h.owner.update(camera);await tick()
 h.owner.update({...camera,view:{x:1,y:0,zoom:1}})
 h.owner.update({...camera,view:{x:2,y:0,zoom:1}})
 expect(h.deliver(1)).not.toHaveBeenCalled()
 h.replies[0](1);await tick()
 expect(h.frame).toHaveBeenCalledTimes(2)
 expect(h.frame).toHaveBeenLastCalledWith({...camera,view:{x:2,y:0,zoom:1}},0,'preview','shared-texture')
 h.replies[1](2);await tick()
 expect(h.canvas.hidden).toBe(true)
 expect(h.deliver(2)).toHaveBeenCalledOnce()
 await tick();expect(h.canvas.hidden).toBe(false)
 h.owner.update();expect(h.canvas.hidden).toBe(true)
 h.owner.dispose();h.owner.dispose()
 expect(h.unsubscribe).toHaveBeenCalledOnce()
 expect(h.stop).toHaveBeenCalledOnce()
})
test('a wrong texture reply is never displayed',async()=>{
 const h=harness()
 h.owner.update(camera);await tick()
 h.deliver(4);h.replies[0](5);await tick()
 expect(h.canvas.hidden).toBe(true)
 expect(h.report).toHaveBeenLastCalledWith('invalid')
 expect(h.unsubscribe).toHaveBeenCalledOnce()
 expect(h.stop).toHaveBeenCalledOnce()
})

test('another preview cannot replace the current surface or shut down its session',async()=>{
 const a=harness(), b=harness()
 a.owner.update(camera);await tick()
 b.owner.update(camera);await tick()
 expect(b.frame).not.toHaveBeenCalled()
 expect(b.stop).not.toHaveBeenCalled()
 a.owner.dispose()
 a.replies[0](1);await tick()
 expect(a.stop).toHaveBeenCalledOnce()
 expect(a.canvas.hidden).toBe(true)
})

test('an empty owner map has no chrome, but real overlays must never be covered by a native preview', async()=>{
 const {motionOverlayEmpty}=await import('./NativeMotionPreview')
 expect(motionOverlayEmpty({pixelGrid:false,labels:[],transforms:{}})).toBe(true)
 expect(motionOverlayEmpty({pixelGrid:false,transforms:{a:[1,0,0,1,0,0]}})).toBe(false)
 expect(motionOverlayEmpty({pixelGrid:true})).toBe(false)
 expect(motionOverlayEmpty({pixelGrid:false,measurements:[{from:{x:0,y:0},to:{x:1,y:1}}]})).toBe(false)
 expect(motionOverlayEmpty({pixelGrid:false,selection:{corners:[],handles:false}})).toBe(false)
})

test('a native overscan reply follows the newest covered pan without publishing an obsolete camera',async()=>{
 const h=harness(), view={...camera,width:120,height:60}
 h.owner.update(view,2);await tick()
 h.owner.update({...view,view:{x:4,y:-2,zoom:1}},2)
 h.canvas.width=140;h.canvas.height=80
 expect(h.deliver(1,140,80)).toHaveBeenCalledOnce()
 h.replies[0](1);await tick()
 expect(h.canvas.hidden).toBe(false)
 expect(h.canvas.style.transform).toBe('translate(-3px,-6px) scale(1)')
 h.owner.update({...view,view:{x:5,y:1,zoom:1.05}},2)
 expect(h.frame).toHaveBeenCalledOnce()
 h.owner.update({...view,view:{x:50,y:1,zoom:1}},2)
 expect(h.canvas.hidden).toBe(true)
 expect(h.frame).toHaveBeenCalledTimes(2)
 h.owner.update()
 h.owner.update(view,2)
 expect(h.deliver(2,140,80)).not.toHaveBeenCalled()
 h.replies[1](2);await tick()
 expect(h.canvas.hidden).toBe(true)
 h.owner.dispose()
})
