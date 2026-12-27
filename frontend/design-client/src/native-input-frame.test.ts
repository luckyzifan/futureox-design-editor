// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { offerNativeInputFrame } from './native-input-frame'
import { WheelModifierHistory } from './wheel-camera-gesture'
import type { CanvasCamera } from './canvas-camera'

afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();vi.useRealTimers()})

function setup() {
  vi.stubEnv('VITE_DESIGN_SHARED_MOTION','1')
  vi.useFakeTimers({toFake:['requestAnimationFrame','cancelAnimationFrame']})
  vi.spyOn(performance, 'now').mockReturnValue(1)
  let visible=true
  const tick=()=>vi.advanceTimersToNextFrame()
  const editor=new Editor(blank())
  const base={x:0,y:0,zoom:1}
  editor.set({view:base})
  const first={x:-3,y:-2,zoom:1.01}
  const latest={x:-6,y:-4,zoom:1.02}
  const applied:CanvasCamera[]=[]
  editor.subscribeCamera(()=>applied.push(editor.effectiveView()))
  function offer(view:CanvasCamera,hz=120) {
    offerNativeInputFrame(editor.state.view,editor.effectiveView(),view,hz,()=>visible)
    editor.setViewCoalesced(view)
  }
  return {editor,base,first,latest,tick,applied,offer,miss:()=>{visible=false}}
}

test('the visible wheel packet gets one paint without committing an old target',()=>{
  const {editor,base,first,latest,tick,applied,offer}=setup()
  editor.setViewCoalesced(first)
  offer(latest)
  expect(applied).toEqual([first])
  expect(editor.effectiveView()).toEqual(latest)
  tick()
  expect(editor.state.view).toEqual(base)
  expect(editor.cameraCommitPending()).toBe(true)
  tick()
  expect(editor.state.view).toEqual(latest)
  expect(applied).toEqual([first,latest])
  expect(editor.cameraCommitPending()).toBe(false)
})
test('new movement supersedes a reserved pan without replaying the intermediate pointer',()=>{
  const {editor,base,tick,applied,offer}=setup()
  editor.setViewCoalesced({...base,x:1})
  offer({...base,x:2})
  tick()
  const last={...base,x:3}
  editor.setViewCoalesced(last)
  tick();tick()
  expect(applied.map(x=>x.x)).toEqual([1,3,3])
  expect(editor.state.view).toEqual(last)
})
test.each(['expired','uncovered','reversed','big','low','disabled','released'] as const)(
  'no hold on %s input', kind=>{
    const {editor,first,latest,tick,offer,miss}=setup()
    const final=kind==='reversed'?{...latest,zoom:1}:kind==='big'?{...latest,zoom:3}:latest
    const history=new WheelModifierHistory()
    const held={ctrlKey:true,metaKey:false,timeStamp:12}
    history.record(held)
    history.acceptZoom(held,final,true)
    editor.setViewCoalesced(first)
    if(kind==='disabled')editor.setViewCoalesced(final)
    else offer(final,kind==='low'?60:120)
    if(kind==='expired')vi.mocked(performance.now).mockReturnValue(12)
    if(kind==='uncovered')miss()
    if(kind==='released')history.record({...held,timeStamp:14,ctrlKey:false})
    tick()
    expect(editor.state.view).toEqual(final)
    expect(editor.cameraCommitPending()).toBe(false)
  })
test.each(['flush','command','discard','replacement'] as const)('a pending pair cannot survive %s',kind=>{
  const {editor,first,latest,tick,offer,base}=setup()
  editor.setViewCoalesced(first)
  offer(latest)
  if(kind==='flush')expect(editor.flushPendingView()).toEqual(latest)
  else if(kind==='command')editor.setViewFromCommand({...base,x:42})
  else if(kind==='discard')editor.discardPendingView()
  else editor.setViewCoalesced({...base,x:90})
  tick();tick()
  expect(editor.state.view).toEqual(kind==='flush'?latest:{...base,x:kind==='command'?42:kind==='replacement'?90:0})
  expect(editor.cameraCommitPending()).toBe(false)
})

test('the default-off editor cannot defer a camera even if it receives an offer',()=>{
  const {editor,first,latest,tick,applied,offer}=setup()
  vi.stubEnv('VITE_DESIGN_SHARED_MOTION','0')
  editor.setViewCoalesced(first)
  offer(latest)
  expect(applied).toEqual([first,latest])
  tick()
  expect(editor.state.view).toEqual(latest)
  expect(editor.cameraCommitPending()).toBe(false)
})
