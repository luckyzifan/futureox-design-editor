// @vitest-environment jsdom
import {afterEach, expect, test, vi} from 'vitest'
import {nativeWheelSubscription} from './native-wheel-subscription'
import {setStageProjection} from './canvas-camera-free'
import {WheelModifierHistory, transferWheelEnd} from './wheel-camera-gesture'

const policy = vi.hoisted(() => ({displayFrequencyHz:120}))
vi.mock('./kernel/tile-schedule-source', () => ({currentTileSchedulePolicy:()=>policy}))
afterEach(() => { vi.useRealTimers(); policy.displayFrequencyHz=120 })

function setup() {
  vi.useFakeTimers()
  const stage=document.createElementNS('http://www.w3.org/2000/svg','svg')
  document.body.append(stage)
  let current={x:0,y:0,zoom:1}, state={}, command=false, covered=true
  let emit:()=>void = ()=>{}
  let pending: typeof current | undefined
  const editor={effectiveView:()=>pending ?? current,viewSnapshot:()=>current, canvasSnapshot:()=>state,
    isCommandView:()=>command, subscribe:(f:()=>void)=>{emit=f;return ()=>{emit=()=>{}}}}
  const rendered:number[]=[]
  const history=new WheelModifierHistory()
  const modifier=(ctrlKey:boolean)=>history.record({ctrlKey,metaKey:false,timeStamp:10})
  modifier(true)
  const owner={hasNativePose:()=>covered}
  setStageProjection(stage,owner,true)
  const stop=nativeWheelSubscription(editor as unknown as Parameters<typeof nativeWheelSubscription>[0],
    {current:stage})(()=>rendered.push(current.zoom))
  const send=(zoom:number,physical=true)=>{
    const raw={...current,zoom}
    if (physical) history.acceptZoom({ctrlKey:true,metaKey:false,timeStamp:20},raw,true)
    current={...raw}
    transferWheelEnd(raw,current)
    emit()
  }
  return {send,rendered,stop,stage,modifier,park:()=>{
    pending={...current,zoom:1.03}
    history.acceptZoom({ctrlKey:true,metaKey:false,timeStamp:20},pending,true)
  },edit:()=>{state={}}, miss:()=>{covered=false}, jump:()=>{command=true},
    dispose:()=>{stop();setStageProjection(stage,owner,false);stage.remove()}}
}
test('covered wheel commits can fold only one notification and never replay an older pose',()=>{
  const h=setup()
  try {
    h.send(1.01);h.send(1.02)
    expect(h.rendered).toEqual([1.01])
    h.send(1.03)
    vi.advanceTimersByTime(40)
    expect(h.rendered).toEqual([1.01,1.03])
    h.send(1.04);h.send(1.05);h.modifier(false)
    vi.advanceTimersByTime(18)
    expect(h.rendered).toEqual([1.01,1.03,1.04,1.05])
  } finally {h.dispose()}
})
test.each(['edit','miss','jump','detach','low','release','reverse','unmarked','large'] as const)(
  'covered renderer publishes immediately on %s', kind=>{
    const h=setup()
    try {
      h.send(1.01)
      if(kind==='edit'||kind==='miss'||kind==='jump')h[kind]()
      if(kind==='detach')h.stage.remove()
      if(kind==='low')policy.displayFrequencyHz=60
      if(kind==='release')h.modifier(false)
      h.send(kind==='reverse'?1:kind==='large'?3:1.02,kind!=='unmarked')
      expect(h.rendered).toHaveLength(2)
    }finally{h.dispose()}
  })
test('unmount cancels a pending renderer wakeup',()=>{
  const h=setup()
  try {
    h.send(1.01);h.send(1.02);h.stop()
    vi.advanceTimersByTime(30)
    expect(h.rendered).toEqual([1.01])
  }finally{h.dispose()}
})

test('a newer physical wheel packet cancels the wake for an already superseded camera',()=>{
  const h=setup()
  try {
    h.send(1.01);h.send(1.02);h.park()
    vi.advanceTimersByTime(17)
    expect(h.rendered).toEqual([1.01])
    h.send(1.03)
    vi.advanceTimersByTime(32)
    expect(h.rendered).toEqual([1.01,1.03])
  }finally{h.dispose()}
})
