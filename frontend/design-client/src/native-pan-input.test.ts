// @vitest-environment jsdom
import {expect, test, vi} from 'vitest'
import {alreadyPanned, listenForCapturedPan} from './native-pan-input'
import {setStageProjection} from './canvas-camera-free'
import type {Drag} from './canvas-types'
import type {Editor} from './engine'

const host = vi.hoisted(()=>({platform:'darwin'}))
vi.mock('./desktop',()=>({desktopBridge:()=>host}))

test('only an older event or the matching pointermove is folded after early delivery',()=>{
  const first={type:'pointerrawupdate',pointerId:7,timeStamp:10,clientX:1,clientY:2,buttons:1}
  const next={...first,type:'pointermove'}
  expect(alreadyPanned(first,next)).toBe(true)
  expect(alreadyPanned(first,{...next,timeStamp:9,clientX:0})).toBe(true)
  for(const change of [{timeStamp:11},{clientX:3},{clientY:4},{pointerId:8},{buttons:0},{type:'pointerup'}])
    expect(alreadyPanned(first,{...next,...change})).toBe(false)
  expect(alreadyPanned(next,next)).toBe(false)
})
test('early mouse pan requires trusted capture and a live projection, and removes its listener',()=>{
  const stage=document.createElementNS('http://www.w3.org/2000/svg','svg')
  document.body.append(stage)
  const projection={hasNativePose:()=>true}
  const move=vi.fn(), subscribe=vi.fn(), remove=vi.fn(), capture=vi.fn(()=>true)
  const canvas={addEventListener:subscribe,removeEventListener:remove,hasPointerCapture:capture} as unknown as HTMLElement
  const drag={current:{kind:'pan',pointerId:3,session:2,page:'p',pointerButton:0} as Drag}
  const editor={effectiveView:()=>({x:0,y:0,zoom:1}),state:{page:'p'},sessionGeneration:2} as unknown as Editor
  const listen=()=>listenForCapturedPan(canvas,editor,drag,{current:stage},{current:move})
  try {
    host.platform='linux'
    expect(listen()).toBeUndefined()
    host.platform='darwin'
    const dispose=listen()
    const receive=subscribe.mock.calls[0][1]
    const e={type:'pointerrawupdate',isTrusted:true,pointerType:'mouse',clientX:42,clientY:17,pointerId:3,buttons:1,timeStamp:6}
    receive(e)
    setStageProjection(stage,projection,true)
    capture.mockReturnValueOnce(false);receive(e)
    for(const change of [{pointerType:'pen'},{isTrusted:false},{pointerId:4},{buttons:0},{clientX:NaN}])
      receive({...e,...change})
    expect(move).not.toHaveBeenCalled()
    receive(e)
    expect(move).toHaveBeenCalledExactlyOnceWith(e)
    dispose?.()
    expect(remove).toHaveBeenCalledWith('pointerrawupdate',receive)
  }finally{host.platform='darwin';setStageProjection(stage,projection,false);stage.remove()}
})
