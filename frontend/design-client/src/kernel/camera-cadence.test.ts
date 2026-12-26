// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { CameraCadence, ZoomInputCadence } from './camera-cadence'

const camera = { x:4, y:3, zoom:1 }
test.each([120,144,240])('paces active revisions at %d Hz and never wakes a stale owner', hz => {
  vi.useFakeTimers()
  try {
    const gate = new CameraCadence(), owner = {}, redraw = vi.fn(), ms = 1000/hz
    expect(gate.defer(owner,hz,0,redraw)).toBe(false)
    gate.sent(owner,'camera',camera,0)
    for (let i=0; i<100; i++) expect(gate.defer(owner,hz,ms/2,redraw)).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    gate.accept(owner,'camera',{...camera,x:0},ms)
    gate.accept({},'camera',camera,ms)
    expect(gate.defer(owner,hz,ms,redraw)).toBe(true)
    gate.accept(owner,'camera',camera,ms)
    expect(gate.defer(owner,hz,ms,redraw)).toBe(false)
    gate.cancel()
    vi.advanceTimersByTime(100)
    expect(redraw).not.toHaveBeenCalled()
    expect(gate.defer(owner,hz,0,redraw)).toBe(false)
    gate.sent(owner,'lost',camera,0)
    expect(gate.defer(owner,hz,ms,redraw)).toBe(true)
    vi.advanceTimersByTime(20)
    expect(redraw).toHaveBeenCalledOnce()
    expect(gate.defer(owner,hz,4*ms,redraw)).toBe(false)
    expect(gate.defer({},hz,0,redraw)).toBe(false)
  } finally { vi.useRealTimers() }
})
test('unknown and 60 Hz hosts retain direct submission', () => {
  const gate = new CameraCadence(), owner = {}
  for (const hz of [undefined,60,0,NaN,Infinity]) {
    gate.sent(owner,'old',camera,1)
    expect(gate.defer(owner,hz,1,()=>{})).toBe(false)
  }
})

test('GPU zoom cadence counts changing cameras, ignores ACKs and expires on owner changes',()=>{
  const gate=new ZoomInputCadence(), owner={}
  for (let i=0;i<10;i++) {
    expect(gate.update(owner,true,1+i*.01,25*i,120)).toBe(false)
    expect(gate.update(owner,true,1+i*.01,25*i+6,120)).toBe(false)
  }
  for(let i=1;i<4;i++) expect(gate.update(owner,true,2+i*.01,225+8*i,120)).toBe(i===3)
  expect(gate.update(owner,true,3,267,120)).toBe(true)
  expect(gate.update({},true,4,275,120)).toBe(false)
  for(const hz of [60,undefined,NaN,Infinity]) expect(gate.update(owner,true,4,283,hz)).toBe(false)
})

test('covered dense zoom keeps a single wake and never throttles a newly visible cohort', () => {
  vi.useFakeTimers()
  try {
    const gate = new CameraCadence(), owner = {}, wake = vi.fn()
    expect(gate.defer(owner,120,0,wake,true)).toBe(false)
    gate.sent(owner,'zoom',camera,0)
    gate.accept(owner,'zoom',camera,4)
    for (let i=0;i<10;i++) expect(gate.defer(owner,120,9,wake,true)).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    expect(gate.defer(owner,120,9,wake,false)).toBe(false)
    expect(gate.defer(owner,120,16,wake,true)).toBe(false)
    gate.cancel()
    vi.advanceTimersByTime(34)
    expect(wake).not.toHaveBeenCalled()
    expect(gate.defer(owner,120,16,wake,true)).toBe(false)
  } finally { vi.useRealTimers() }
})

test('a newly dispatched camera retires the superseded deferred repaint', () => {
  vi.useFakeTimers()
  try {
    const cadence = new CameraCadence(), owner = {}, wake = vi.fn()
    cadence.defer(owner,120,0,wake,true)
    cadence.sent(owner,'one',camera,0)
    cadence.accept(owner,'one',camera,5)
    expect(cadence.defer(owner,120,9,wake,true)).toBe(true)
    expect(cadence.defer(owner,120,12,wake,false)).toBe(false)
    cadence.sent(owner,'two',camera,12)
    vi.advanceTimersByTime(20)
    expect(wake).not.toHaveBeenCalled()
    expect(cadence.defer(owner,120,22,wake,false)).toBe(true)
    vi.advanceTimersByTime(20)
    expect(wake).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})
